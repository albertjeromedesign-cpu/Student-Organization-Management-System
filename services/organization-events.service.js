const { randomUUID } = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const { pool } = require('../config/database');
const { DOCUMENT_TYPES, isValidDocumentContent, resolveStoredDocumentPath } = require('../utils/document-files');
const { logAuditEvent } = require('./audit.service');
const { createNotification } = require('./notification.service');
const { notifyOrganizationFollowers } = require('./organization-follow.service');
const { toSqlDateTime } = require('../utils/organization-validation');
const { canEditEvent, getEventTransition } = require('../utils/event-workflow');
const { shiftCalendarMonth } = require('../utils/calendar');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { isPublicRelationsOfficer } = require('./organization-branding.service');

const LEADERSHIP_ROLES = ['officer', 'president'];

class EventManagementError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'EventManagementError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new EventManagementError(`Invalid ${label}.`);
  return id;
}

async function requireOrganizationActor(connection, organizationId, actorId) {
  const [rows] = await connection.execute(
    `SELECT om.membership_role
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
       AND o.organization_status = 'active'
     FOR UPDATE`,
    [organizationId, actorId]
  );
  if (!rows.length) throw new EventManagementError('Active organization membership is required.', 403);
  if (!LEADERSHIP_ROLES.includes(rows[0].membership_role)) {
    throw new EventManagementError('Your organization role does not permit this action.', 403);
  }
}

async function requireOrganizationPublicRelationsOfficer(connection, organizationId, actorId, action) {
  const [rows] = await connection.execute(
    `SELECT om.position_title
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
       AND o.organization_status = 'active'
     FOR UPDATE`,
    [organizationId, actorId]
  );
  if (!rows.length || !isPublicRelationsOfficer(rows[0].position_title)) {
    throw new EventManagementError(`Only the active Public Relations Officer of this organization can ${action}.`, 403);
  }
}

async function requirePermission(connection, userId, permissionKey) {
  const keys = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
  const [rows] = await connection.execute(
    `SELECT id FROM user_permissions WHERE user_id = ? AND permission_key IN (${keys.map(() => '?').join(',')}) LIMIT 1 FOR UPDATE`,
    [userId, ...keys]
  );
  if (!rows.length) throw new EventManagementError('Your account does not have permission to perform this action.', 403);
}

async function recordEventHistory(connection, {
  eventId,
  organizationId,
  actorId,
  action,
  previousStatus,
  newStatus,
  comment = null,
}) {
  return connection.execute(
    `INSERT INTO event_review_history
     (event_id, organization_id, actor_user_id, action, comment, previous_status, new_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [eventId, organizationId, actorId, action, comment, previousStatus, newStatus]
  );
}

function slugFor(title) {
  const base = title.toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 200) || 'event';
  return `${base}-${randomUUID()}`;
}

function normalizeCollaboratorIds(values) {
  const raw = values?.collaboratorOrganizationIds;
  const input = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  const ids = [];
  const seen = new Set();
  for (const value of input) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new EventManagementError('Select valid collaborating organizations.');
    }
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

async function validateAndReplaceEventCollaborators(connection, eventId, primaryOrganizationId, collaboratorIds) {
  const uniqueIds = normalizeCollaboratorIds({ collaboratorOrganizationIds: collaboratorIds });
  if (uniqueIds.includes(primaryOrganizationId)) {
    throw new EventManagementError('The primary organizing organization cannot also be a collaborator.');
  }

  if (uniqueIds.length) {
    const placeholders = uniqueIds.map(() => '?').join(', ');
    const [organizations] = await connection.execute(
      `SELECT id FROM organizations
       WHERE id IN (${placeholders}) AND organization_status = 'active'
       FOR UPDATE`,
      uniqueIds
    );
    if (organizations.length !== uniqueIds.length) {
      throw new EventManagementError('One or more collaborating organizations are invalid or inactive.');
    }
  }

  await connection.execute(
    'DELETE FROM event_collaborators WHERE event_id = ?',
    [eventId]
  );
  for (const collaboratorId of uniqueIds) {
    await connection.execute(
      'INSERT INTO event_collaborators (event_id, organization_id) VALUES (?, ?)',
      [eventId, collaboratorId]
    );
  }
}

async function getEventCollaborators(eventId) {
  const [rows] = await pool.execute(
    `SELECT o.id, o.name, o.organization_code, o.logo_path
     FROM event_collaborators ec
     INNER JOIN organizations o ON o.id = ec.organization_id
     WHERE ec.event_id = ? AND o.organization_status = 'active'
     ORDER BY ec.created_at ASC, ec.id ASC`,
    [eventId]
  );
  return Array.isArray(rows) ? rows : [];
}

function assertCompleteEventDetails(values) {
  const missing = [];
  for (const [field, label] of [
    ['title', 'event title'],
    ['summary', 'summary'],
    ['description', 'description'],
    ['location', 'venue'],
  ]) {
    if (typeof values[field] !== 'string' || !values[field].trim()) missing.push(label);
  }

  const startAt = values.startAt ? new Date(values.startAt) : null;
  const endAt = values.endAt ? new Date(values.endAt) : null;
  if (!startAt || Number.isNaN(startAt.getTime())) missing.push('valid start date and time');
  if (!endAt || Number.isNaN(endAt.getTime())) missing.push('valid end date and time');
  else if (startAt && !Number.isNaN(startAt.getTime()) && endAt <= startAt) {
    missing.push('end time after start time');
  }
  if (missing.length) {
    throw new EventManagementError(`Complete the following event details before publishing: ${missing.join(', ')}.`, 400);
  }
}

async function listOrganizationEvents(organizationId, month = null, statusFilter = null) {
  if (statusFilter !== null && statusFilter !== 'draft') {
    throw new EventManagementError('Choose a valid event status filter.');
  }
  let monthFilter = '';
  let orderBy = 'e.updated_at DESC, e.id DESC';
  const params = [organizationId];
  let limitClause = '';
  const statusClause = statusFilter === 'draft' ? "AND e.status = 'draft'" : '';
  if (month !== null) {
    if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw new EventManagementError('Choose a valid calendar month.');
    }
    const monthStart = `${month}-01 00:00:00`;
    const nextMonthStart = `${shiftCalendarMonth(month, 1)}-01 00:00:00`;
    monthFilter = `AND (
      (e.start_at IS NULL AND e.status = 'draft')
      OR (e.status = 'draft' AND e.start_at >= ? AND e.start_at < ?)
      OR (e.start_at < ? AND e.end_at > ?)
    )`;
    params.push(nextMonthStart, monthStart, nextMonthStart, monthStart);
    orderBy = 'e.start_at ASC, e.id ASC';
    limitClause = ' LIMIT 500';
  }
  const [rows] = await pool.execute(
    `SELECT e.id, e.organization_id, e.title, e.summary, e.description,
            e.poster_path, e.location, e.category, e.start_at, e.end_at,
            e.registration_opens_at, e.registration_closes_at, e.capacity, e.waitlist_enabled,
            e.registration_required,
            e.status, e.updated_at,
            e.publication_approved_at, event_document.document_id AS approved_proposal_document_id,
            approved_document.original_filename AS approved_proposal_document_name,
            DATE_FORMAT(e.start_at, '%Y-%m-%d') AS calendar_date,
            DATE_FORMAT(e.end_at, '%Y-%m-%d') AS calendar_end_date,
            ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
     FROM events e
     LEFT JOIN event_approved_proposal_documents event_document ON event_document.event_id = e.id
       AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents approved_document ON approved_document.id = event_document.document_id
       AND approved_document.organization_id = event_document.organization_id
     WHERE e.organization_id = ? AND e.deleted_at IS NULL ${statusClause} ${monthFilter}
     ORDER BY ${orderBy}${limitClause}`,
    params
  );
  return rows;
}

async function getOrganizationEvent(organizationId, eventId) {
  const safeEventId = positiveId(eventId, 'event');
  const [rows] = await pool.execute(
    `SELECT e.id, e.organization_id, e.created_by, e.title, e.slug, e.summary, e.description,
            e.poster_path, e.location, e.category, e.start_at, e.end_at,
            e.registration_opens_at, e.registration_closes_at, e.capacity, e.waitlist_enabled,
            e.registration_required,
            e.status, e.published_at, e.publication_approved_at, e.created_at, e.updated_at,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name,
            event_document.document_id AS approved_proposal_document_id,
            approved_document.original_filename AS approved_proposal_document_name,
            approved_document.mime_type AS approved_proposal_document_mime_type,
            approved_document.visibility AS approved_proposal_document_visibility,
            ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
     FROM events e
     LEFT JOIN users u ON u.id = e.created_by
     LEFT JOIN event_approved_proposal_documents event_document ON event_document.event_id = e.id
       AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents approved_document ON approved_document.id = event_document.document_id
       AND approved_document.organization_id = event_document.organization_id
     WHERE e.id = ? AND e.organization_id = ? AND e.deleted_at IS NULL LIMIT 1`,
    [safeEventId, organizationId]
  );
  if (!rows.length) return null;
  const collaborators = await getEventCollaborators(safeEventId);
  const [history] = await pool.execute(
    `SELECT h.action, h.comment, h.previous_status, h.new_status, h.created_at,
            CONCAT(u.first_name, ' ', u.last_name) AS actor_name
     FROM event_review_history h LEFT JOIN users u ON u.id = h.actor_user_id
     WHERE h.event_id = ? AND h.organization_id = ?
     ORDER BY h.created_at DESC LIMIT 50`,
    [safeEventId, organizationId]
  );
  return { event: rows[0], collaborators, history };
}

async function getAvailableProposalDocuments(organizationId, membershipRole) {
  const canSeeLeadershipDocuments = LEADERSHIP_ROLES.includes(membershipRole);
  const [rows] = await pool.execute(
    `SELECT d.id, d.original_filename, d.mime_type, d.file_size, d.visibility
     FROM organization_documents d
     WHERE d.organization_id = ? AND d.archived_at IS NULL
       AND (d.visibility = 'organization' OR ? = 1)
     ORDER BY d.updated_at DESC LIMIT 100`,
    [organizationId, canSeeLeadershipDocuments ? 1 : 0]
  );
  return rows;
}

async function getEligibleEventDocuments(organizationId) {
  const [rows] = await pool.execute(
    `SELECT d.id, d.original_filename, d.mime_type, d.category, d.file_size,
            d.visibility, d.created_at
     FROM organization_documents d
     WHERE d.organization_id = ? AND d.archived_at IS NULL
     ORDER BY d.updated_at DESC, d.id DESC`,
    [organizationId]
  );
  return rows;
}

async function saveOrganizationEvent({
  organizationId,
  eventId = null,
  actorId,
  values,
  collaboratorOrganizationIds = [],
  posterPath = null,
  approvedEventDocumentId = null,
  ipAddress,
}) {
  if (eventId) eventId = positiveId(eventId, 'event');
  if (approvedEventDocumentId) approvedEventDocumentId = positiveId(approvedEventDocumentId, 'document');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireOrganizationPublicRelationsOfficer(
      connection,
      organizationId,
      actorId,
      eventId ? 'edit events' : 'create and publish events'
    );
    assertCompleteEventDetails(values);
    if (approvedEventDocumentId) {
      const [selectedDocuments] = await connection.execute(
        `SELECT id FROM organization_documents
         WHERE id = ? AND organization_id = ? AND archived_at IS NULL
         LIMIT 1 FOR UPDATE`,
        [approvedEventDocumentId, organizationId]
      );
      if (!selectedDocuments.length) {
        throw new EventManagementError('Select a document from this organization’s repository.', 400);
      }
    }
    let savedEventId = eventId;
    let previousPosterPath = null;
    let previousStatus = 'draft';
    let currentDocumentId = approvedEventDocumentId;
    if (!eventId && !approvedEventDocumentId) {
      throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
    }

    if (eventId) {
      const [rows] = await connection.execute(
        `SELECT id, status, poster_path FROM events
         WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
        [eventId, organizationId]
      );
      if (!rows.length) throw new EventManagementError('Event not found.', 404);
      const current = rows[0];
      if (!canEditEvent(current.status)) {
        throw new EventManagementError('This event cannot be edited in its current status.', 409);
      }
      previousStatus = current.status;
      previousPosterPath = current.poster_path;
      const [currentDocuments] = await connection.execute(
        `SELECT d.id
         FROM event_approved_proposal_documents event_document
         INNER JOIN organization_documents d
           ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
         WHERE event_document.event_id = ? AND event_document.organization_id = ?
           AND d.archived_at IS NULL LIMIT 1 FOR UPDATE`,
        [eventId, organizationId]
      );
      currentDocumentId = approvedEventDocumentId || currentDocuments[0]?.id || null;
      if (!currentDocumentId) {
        throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
      }
      await connection.execute(
        `UPDATE events SET title = ?, summary = ?, description = ?, location = ?, category = ?,
             start_at = ?, end_at = ?, registration_opens_at = ?, registration_closes_at = ?,
             capacity = ?, waitlist_enabled = ?, registration_required = ?,
             poster_path = COALESCE(?, poster_path),
             status = 'published', published_at = COALESCE(published_at, CURRENT_TIMESTAMP),
             publication_approved_at = CURRENT_TIMESTAMP
         WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
        [
          values.title || null, values.summary || null, values.description || null, values.location || null, values.category,
          toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
          values.capacity, values.waitlistEnabled ? 1 : 0, values.registrationRequired ? 1 : 0,
          posterPath, eventId, organizationId,
        ]
      );
      await logAuditEvent({
        actorUserId: actorId, action: 'organization.event.edited', targetType: 'event',
        targetId: eventId, details: { organizationId, previousStatus: current.status, status: 'published' }, ipAddress, connection,
      });
      await validateAndReplaceEventCollaborators(connection, eventId, organizationId, collaboratorOrganizationIds);
    } else {
      const [result] = await connection.execute(
        `INSERT INTO events
          (organization_id, created_by, title, slug, summary, description, location, category,
           start_at, end_at, registration_opens_at, registration_closes_at, capacity, waitlist_enabled,
           registration_required, status, poster_path, published_at, publication_approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          organizationId, actorId, values.title, slugFor(values.title), values.summary, values.description,
          values.location, values.category, toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
          values.capacity, values.waitlistEnabled ? 1 : 0, values.registrationRequired ? 1 : 0, posterPath,
        ]
      );
      savedEventId = result.insertId;
      await logAuditEvent({
        actorUserId: actorId, action: 'organization.event.created', targetType: 'event',
        targetId: savedEventId, details: { organizationId, status: 'published' }, ipAddress, connection,
      });
      await validateAndReplaceEventCollaborators(connection, savedEventId, organizationId, collaboratorOrganizationIds);
    }

    if (!currentDocumentId) {
      throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
    }
    const [documents] = await connection.execute(
      `SELECT d.id, d.stored_filename, d.original_filename, d.mime_type
       FROM organization_documents d
       WHERE d.id = ? AND d.organization_id = ? AND d.archived_at IS NULL FOR UPDATE`,
      [currentDocumentId, organizationId]
    );
    if (!documents.length || !Object.values(DOCUMENT_TYPES).includes(documents[0].mime_type)) {
      throw new EventManagementError('The selected organization document is missing or invalid.', 400);
    }
    const documentPath = await resolveStoredDocumentPath(
      documents[0].stored_filename,
      documents[0].original_filename
    );
    try {
      const content = await fs.readFile(documentPath);
      const extension = path.extname(documents[0].original_filename).toLowerCase();
      if (DOCUMENT_TYPES[extension] !== documents[0].mime_type || !isValidDocumentContent(extension, content)) {
        throw new EventManagementError('The selected organization document is invalid.', 400);
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new EventManagementError('The selected organization document is missing from storage.', 400);
      }
      throw error;
    }
    if (currentDocumentId) {
      await connection.execute(
        `INSERT INTO event_approved_proposal_documents
           (event_id, organization_id, document_id, linked_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE document_id = VALUES(document_id), linked_by = VALUES(linked_by),
           linked_at = CURRENT_TIMESTAMP`,
        [savedEventId, organizationId, currentDocumentId, actorId]
      );
    }
    await recordEventHistory(connection, {
      eventId: savedEventId, organizationId, actorId, action: 'published_by_public_relations_officer',
      previousStatus, newStatus: 'published',
      comment: `Approved Event Document #${currentDocumentId} attached.`,
    });
    if (!eventId || previousStatus !== 'published') {
      await notifyOrganizationFollowers({
        organizationId,
        contentType: 'event',
        contentId: savedEventId,
        contentTitle: values.title,
        destinationPath: `/student/activities/${savedEventId}`,
        connection,
      });
    }
    await connection.commit();
    return { eventId: savedEventId, previousPosterPath };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[events] Failed to roll back event publication.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function saveOrganizationEventDraft({
  organizationId,
  eventId = null,
  actorId,
  values,
  collaboratorOrganizationIds = [],
  posterPath = null,
  approvedEventDocumentId = null,
  ipAddress,
}) {
  if (eventId) eventId = positiveId(eventId, 'event');
  if (approvedEventDocumentId) approvedEventDocumentId = positiveId(approvedEventDocumentId, 'document');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireOrganizationPublicRelationsOfficer(
      connection,
      organizationId,
      actorId,
      'save event drafts'
    );
    if (approvedEventDocumentId) {
      const [documents] = await connection.execute(
        `SELECT id FROM organization_documents
         WHERE id = ? AND organization_id = ? AND archived_at IS NULL
         LIMIT 1 FOR UPDATE`,
        [approvedEventDocumentId, organizationId]
      );
      if (!documents.length) {
        throw new EventManagementError('Select a document from this organization’s repository.', 400);
      }
    }

    let previousPosterPath = null;
    let savedEventId = eventId;
    if (eventId) {
      const [rows] = await connection.execute(
        `SELECT id, status, poster_path FROM events
         WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
        [eventId, organizationId]
      );
      if (!rows.length) throw new EventManagementError('Event not found.', 404);
      if (rows[0].status !== 'draft') {
        throw new EventManagementError('Only an event draft can be saved as a draft.', 409);
      }
      previousPosterPath = rows[0].poster_path;
      await connection.execute(
        `UPDATE events
         SET title = ?, summary = ?, description = ?, location = ?, category = ?,
             start_at = ?, end_at = ?, registration_opens_at = ?, registration_closes_at = ?,
             capacity = ?, waitlist_enabled = ?, registration_required = ?,
             poster_path = COALESCE(?, poster_path)
         WHERE id = ? AND organization_id = ? AND status = 'draft' AND deleted_at IS NULL`,
         [
           values.title || null, values.summary || null, values.description || null, values.location || null, values.category,
          toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
          values.capacity, values.waitlistEnabled ? 1 : 0, values.registrationRequired ? 1 : 0,
          posterPath, eventId, organizationId,
        ]
      );
      await validateAndReplaceEventCollaborators(connection, eventId, organizationId, collaboratorOrganizationIds);
    } else {
      const [result] = await connection.execute(
        `INSERT INTO events
          (organization_id, created_by, title, slug, summary, description, location, category,
           start_at, end_at, registration_opens_at, registration_closes_at, capacity,
           waitlist_enabled, registration_required, status, poster_path, published_at, publication_approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL, NULL)`,
        [
          organizationId, actorId, values.title || null, slugFor(values.title || 'event'), values.summary || null,
          values.description || null, values.location || null, values.category, toSqlDateTime(values.startAt),
          toSqlDateTime(values.endAt), toSqlDateTime(values.registrationOpensAt),
          toSqlDateTime(values.registrationClosesAt), values.capacity,
          values.waitlistEnabled ? 1 : 0, values.registrationRequired ? 1 : 0, posterPath,
        ]
      );
      savedEventId = result.insertId;
      await validateAndReplaceEventCollaborators(connection, savedEventId, organizationId, collaboratorOrganizationIds);
    }

    if (approvedEventDocumentId) {
      await connection.execute(
        `INSERT INTO event_approved_proposal_documents
           (event_id, organization_id, document_id, linked_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE document_id = VALUES(document_id), linked_by = VALUES(linked_by),
           linked_at = CURRENT_TIMESTAMP`,
        [savedEventId, organizationId, approvedEventDocumentId, actorId]
      );
    }

    await recordEventHistory(connection, {
      eventId: savedEventId,
      organizationId,
      actorId,
      action: 'draft_saved',
      previousStatus: eventId ? 'draft' : null,
      newStatus: 'draft',
      comment: approvedEventDocumentId
        ? `Organization Document #${approvedEventDocumentId} attached to draft.`
        : null,
    });
    await logAuditEvent({
      actorUserId: actorId,
      action: eventId ? 'organization.event.draft_updated' : 'organization.event.draft_created',
      targetType: 'event',
      targetId: savedEventId,
      details: { organizationId, status: 'draft' },
      ipAddress,
      connection,
    });
    await connection.commit();
    return { eventId: savedEventId, previousPosterPath };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[events] Failed to roll back event draft save.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteOrganizationEvent({ organizationId, eventId, actorId, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireOrganizationPublicRelationsOfficer(
      connection,
      organizationId,
      actorId,
      'delete draft events'
    );
    await requirePermission(connection, actorId, 'organization.event_delete');
    const [rows] = await connection.execute(
      `SELECT id, status FROM events
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    if (rows[0].status !== 'draft' || getEventTransition(rows[0].status, 'delete') !== 'deleted') {
      throw new EventManagementError('Only draft events can be deleted. Cancel legacy unpublished or published events to preserve their history.', 409);
    }
    await connection.execute(
      `UPDATE events SET deleted_at = CURRENT_TIMESTAMP
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [eventId, organizationId]
    );
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.event.deleted', targetType: 'event',
      targetId: eventId, details: { organizationId }, ipAddress, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getDocumentPath(storedFilename, originalFilename) {
  try {
    return await resolveStoredDocumentPath(storedFilename, originalFilename);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new EventManagementError('The linked organization document is unavailable.', 404);
    }
    throw error;
  }
}

async function assertPublicationReviewer(executor, actorId, lock = false) {
  const [rows] = await executor.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     INNER JOIN user_permissions up
       ON up.user_id = u.id AND up.permission_key = 'system.event_publication_review'
     WHERE u.id = ? AND u.account_status = 'active'
     LIMIT 1 ${lock ? 'FOR UPDATE' : ''}`,
    [actorId]
  );
  if (!rows.length) {
    throw new EventManagementError('An active System Administrator with explicit event-publication review permission is required.', 403);
  }
}

async function getEventPublicationQueue(actorId) {
  await assertPublicationReviewer(pool, actorId);
  const [rows] = await pool.execute(
    `SELECT e.id, e.organization_id, e.title, e.summary, e.location, e.start_at, e.end_at,
            e.updated_at, o.name AS organization_name,
            d.original_filename AS approved_proposal_document_name,
            (SELECT MAX(h.created_at) FROM event_review_history h
             WHERE h.event_id = e.id AND h.action = 'submitted_for_publication') AS submitted_at
     FROM events e
     INNER JOIN organizations o ON o.id = e.organization_id
     LEFT JOIN event_approved_proposal_documents event_document
       ON event_document.event_id = e.id AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents d
       ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
      AND d.archived_at IS NULL
     WHERE e.status = 'pending_approval' AND e.deleted_at IS NULL
     ORDER BY submitted_at ASC, e.updated_at ASC, e.id ASC`
  );
  return rows;
}

async function getEventPublicationReview(actorId, eventId) {
  await assertPublicationReviewer(pool, actorId);
  eventId = positiveId(eventId, 'event');
  const [rows] = await pool.execute(
    `SELECT e.*, o.name AS organization_name, o.organization_code,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name,
            d.id AS approved_proposal_document_id, d.original_filename AS approved_proposal_document_name,
            d.stored_filename AS approved_proposal_document_stored_filename,
            d.mime_type AS approved_proposal_document_mime_type, d.file_size AS approved_proposal_document_file_size
     FROM events e
     INNER JOIN organizations o ON o.id = e.organization_id
     LEFT JOIN users u ON u.id = e.created_by
     LEFT JOIN event_approved_proposal_documents event_document
       ON event_document.event_id = e.id AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents d
       ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
      AND d.archived_at IS NULL
     WHERE e.id = ? AND e.status = 'pending_approval' AND e.deleted_at IS NULL
     LIMIT 1`,
    [eventId]
  );
  if (!rows.length) throw new EventManagementError('Pending event publication request not found.', 404);
  const event = rows[0];
  let documentAvailable = false;
  if (
    event.approved_proposal_document_id &&
    ['application/pdf', 'image/png', 'image/jpeg'].includes(event.approved_proposal_document_mime_type) &&
    event.approved_proposal_document_stored_filename
  ) {
    try {
      await fs.access(await getDocumentPath(
        event.approved_proposal_document_stored_filename,
        event.approved_proposal_document_name
      ));
      documentAvailable = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  const [history] = await pool.execute(
    `SELECT h.action, h.comment, h.previous_status, h.new_status, h.created_at,
            CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name
     FROM event_review_history h
     LEFT JOIN users actor ON actor.id = h.actor_user_id
     WHERE h.event_id = ? AND h.organization_id = ?
     ORDER BY h.created_at DESC LIMIT 50`,
    [eventId, rows[0].organization_id]
  );
  return {
    event: { ...event, approved_proposal_document_available: documentAvailable },
    history,
  };
}

async function getEventPublicationDocument(actorId, eventId) {
  await assertPublicationReviewer(pool, actorId);
  eventId = positiveId(eventId, 'event');
  const [rows] = await pool.execute(
    `SELECT d.original_filename, d.stored_filename, d.mime_type
     FROM events e
     INNER JOIN event_approved_proposal_documents event_document
       ON event_document.event_id = e.id AND event_document.organization_id = e.organization_id
     INNER JOIN organization_documents d
       ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
     WHERE e.id = ? AND e.status = 'pending_approval' AND e.deleted_at IS NULL
       AND d.archived_at IS NULL
     LIMIT 1`,
    [eventId]
  );
  if (!rows.length) throw new EventManagementError('The pending event Approved Document was not found.', 404);
  const filePath = await getDocumentPath(rows[0].stored_filename, rows[0].original_filename);
  try {
    await fs.access(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new EventManagementError('The linked Approved Event Document is unavailable.', 404);
    }
    throw error;
  }
  return { ...rows[0], filePath };
}

async function notifyPublicationReviewers(connection, event, eventId) {
  const [reviewers] = await connection.execute(
    `SELECT DISTINCT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     INNER JOIN user_permissions up
       ON up.user_id = u.id AND up.permission_key = 'system.event_publication_review'
     WHERE u.account_status = 'active'`
  );
  for (const reviewer of reviewers) {
    await createNotification({
      userId: reviewer.id,
      type: 'event_publication_submitted',
      title: 'Event publication review requested',
      message: `"${event.title}" from ${event.organization_name} is awaiting publication review.`,
      targetType: 'event',
      targetId: eventId,
      destinationPath: `/admin/event-publications/${eventId}`,
      dedupeKey: `event:${eventId}:publication-submitted:${event.historyId}:${reviewer.id}`,
      connection,
    });
  }
}

async function notifyOrganizationReviewResult(connection, event, eventId, action, comment) {
  const [users] = await connection.execute(
    `SELECT DISTINCT u.id
     FROM users u
     LEFT JOIN organization_members om
       ON om.user_id = u.id AND om.organization_id = ? AND om.membership_status = 'active'
     LEFT JOIN user_permissions up
       ON up.user_id = u.id AND up.permission_key IN ('organization.event_edit', 'organization.event_submit')
     WHERE u.account_status = 'active'
       AND (u.id = ? OR (om.id IS NOT NULL AND up.id IS NOT NULL))`,
    [event.organization_id, event.created_by]
  );
  for (const user of users) {
    await createNotification({
      userId: user.id,
      type: `event_publication_${action}`,
      title: action === 'approved' ? 'Event publication approved' : 'Event returned for corrections',
      message: action === 'approved'
        ? `"${event.title}" has been approved and is now visible to students.`
        : `"${event.title}" was returned for corrections: ${comment}`,
      targetType: 'event',
      targetId: eventId,
      destinationPath: `/organizations/${event.organization_id}/events/${eventId}`,
      dedupeKey: `event:${eventId}:publication-${action}:${event.historyId}:${user.id}`,
      connection,
    });
  }
}

async function submitOrganizationEvent({ organizationId, eventId, actorId, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireOrganizationPublicRelationsOfficer(
      connection,
      organizationId,
      actorId,
      'publish events'
    );
    const [rows] = await connection.execute(
      `SELECT e.id, e.title, e.summary, e.description, e.location, e.start_at, e.end_at,
              e.status, o.name AS organization_name
       FROM events e INNER JOIN organizations o ON o.id = e.organization_id
       WHERE e.id = ? AND e.organization_id = ? AND e.deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    const event = rows[0];
    assertCompleteEventDetails({
      title: event.title,
      summary: event.summary,
      description: event.description,
      location: event.location,
      startAt: event.start_at,
      endAt: event.end_at,
    });
    const newStatus = getEventTransition(event.status, 'submit');
    if (newStatus !== 'published') {
      throw new EventManagementError('Only a draft or returned event can be published this way.', 409);
    }
    const [documents] = await connection.execute(
      `SELECT d.id, d.stored_filename, d.original_filename, d.mime_type
       FROM event_approved_proposal_documents event_document
       INNER JOIN organization_documents d
         ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
       WHERE event_document.event_id = ? AND event_document.organization_id = ?
         AND d.archived_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!documents.length) {
      throw new EventManagementError('An Approved Event Document is required before publishing this event.', 409);
    }
    const extension = path.extname(documents[0].original_filename).toLowerCase();
    const expectedMimeType = DOCUMENT_TYPES[extension];
    if (!expectedMimeType || expectedMimeType !== documents[0].mime_type) {
      throw new EventManagementError('The attached Approved Event Document is invalid.', 409);
    }
    try {
      const content = await fs.readFile(await getDocumentPath(
        documents[0].stored_filename,
        documents[0].original_filename
      ));
      if (!isValidDocumentContent(extension, content)) {
        throw new EventManagementError('The attached Approved Event Document is invalid.', 409);
      }
    } catch (error) {
      if (error.code === 'ENOENT') {
        throw new EventManagementError('The attached Approved Event Document is missing. Upload it again before publishing.', 409);
      }
      throw error;
    }
    await connection.execute(
      `UPDATE events SET status = 'published', published_at = CURRENT_TIMESTAMP,
           publication_approved_at = CURRENT_TIMESTAMP
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [eventId, organizationId]
    );
    const [historyResult] = await recordEventHistory(connection, {
      eventId, organizationId, actorId, action: 'published_by_public_relations_officer',
      previousStatus: event.status, newStatus, comment: `Approved Event Document #${documents[0].id} attached.`,
    });
    event.historyId = historyResult.insertId;
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.event.published',
      targetType: 'event', targetId: eventId,
      details: { organizationId, documentId: documents[0].id, previousStatus: event.status },
      ipAddress, connection,
    });
    await notifyOrganizationFollowers({
      organizationId,
      contentType: 'event',
      contentId: eventId,
      contentTitle: event.title,
      destinationPath: `/student/activities/${eventId}`,
      connection,
    });
    await connection.commit();
    return { eventId, status: newStatus };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function transitionEventPublication({ eventId, actorId, action, comment, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  if (!['approve', 'return'].includes(action)) {
    throw new EventManagementError('Choose an approve or return action.');
  }
  const normalizedComment = typeof comment === 'string' ? comment.trim() : '';
  if (action === 'return' && (!normalizedComment || normalizedComment.length > 1000)) {
    throw new EventManagementError('Provide a return reason of no more than 1,000 characters.');
  }
  if (normalizedComment.length > 1000) {
    throw new EventManagementError('Review notes must be no more than 1,000 characters.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await assertPublicationReviewer(connection, actorId, true);
    const [rows] = await connection.execute(
      `SELECT e.id, e.organization_id, e.title, e.summary, e.description, e.location,
              e.start_at, e.end_at, e.status, e.created_by,
              o.name AS organization_name, d.id AS document_id,
              d.stored_filename, d.original_filename, d.mime_type
       FROM events e
       INNER JOIN organizations o ON o.id = e.organization_id
       LEFT JOIN event_approved_proposal_documents event_document
         ON event_document.event_id = e.id AND event_document.organization_id = e.organization_id
       LEFT JOIN organization_documents d
         ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
        AND d.archived_at IS NULL
       WHERE e.id = ? AND e.status = 'pending_approval' AND e.deleted_at IS NULL
       FOR UPDATE`,
      [eventId]
    );
    if (!rows.length) throw new EventManagementError('Pending event publication request not found.', 404);
    const event = rows[0];
    const newStatus = getEventTransition(event.status, action);
    if (!newStatus) throw new EventManagementError('This event cannot transition to the requested status.', 409);
    if (action === 'approve') {
      assertCompleteEventDetails({
        title: event.title,
        summary: event.summary,
        description: event.description,
        location: event.location,
        startAt: event.start_at,
        endAt: event.end_at,
      });
      if (!event.document_id || !event.stored_filename || !['application/pdf', 'image/png', 'image/jpeg'].includes(event.mime_type)) {
        throw new EventManagementError('A valid Approved Event Document is required before this event can be approved.', 409);
      }
      try {
        await fs.access(await getDocumentPath(event.stored_filename, event.original_filename));
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw new EventManagementError('The linked Approved Event Document file is missing; the organization must upload it again.', 409);
        }
        throw error;
      }
    }
    if (action === 'approve') {
      await connection.execute(
        `UPDATE events SET status = 'published', published_at = CURRENT_TIMESTAMP,
             publication_approved_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'pending_approval' AND deleted_at IS NULL`,
        [eventId]
      );
    } else {
      await connection.execute(
        `UPDATE events SET status = 'rejected', publication_approved_at = NULL
         WHERE id = ? AND status = 'pending_approval' AND deleted_at IS NULL`,
        [eventId]
      );
    }
    const historyAction = action === 'approve' ? 'publication_approved' : 'publication_returned';
    const [historyResult] = await recordEventHistory(connection, {
      eventId, organizationId: event.organization_id, actorId, action: historyAction,
      previousStatus: event.status, newStatus, comment: normalizedComment || null,
    });
    event.historyId = historyResult.insertId;
    await notifyOrganizationReviewResult(connection, event, eventId, action === 'approve' ? 'approved' : 'returned', normalizedComment);
    if (action === 'approve') {
      await notifyOrganizationFollowers({
        organizationId: event.organization_id,
        contentType: 'event',
        contentId: eventId,
        contentTitle: event.title,
        destinationPath: `/student/activities/${eventId}`,
        connection,
      });
    }
    await logAuditEvent({
      actorUserId: actorId,
      action: `admin.event_publication.${action === 'approve' ? 'approved' : 'returned'}`,
      targetType: 'event', targetId: eventId,
      details: {
        organizationId: event.organization_id, previousStatus: event.status,
        newStatus, comment: normalizedComment || null,
      },
      ipAddress, connection,
    });
    await connection.commit();
    return { eventId, status: newStatus };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function cancelOrganizationEvent({ organizationId, eventId, actorId, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireOrganizationActor(connection, organizationId, actorId);
    await requirePermission(connection, actorId, 'organization.event_cancel');
    const [rows] = await connection.execute(
      `SELECT id, title, status FROM events
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    const event = rows[0];
    if (!getEventTransition(event.status, 'cancel')) {
      throw new EventManagementError('Only unpublished legacy or published events can be cancelled.', 409);
    }
    await connection.execute(
      `UPDATE events SET status = 'cancelled'
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [eventId, organizationId]
    );
    await recordEventHistory(connection, {
      eventId, organizationId, actorId, action: 'cancelled',
      previousStatus: event.status, newStatus: 'cancelled',
    });
    const [registrants] = await connection.execute(
      `SELECT DISTINCT user_id FROM event_registrations
       WHERE event_id = ? AND status IN ('registered', 'waitlisted')`,
      [eventId]
    );
    for (const registrant of registrants) {
      await createNotification({
        userId: registrant.user_id,
        type: 'event_cancelled',
        title: 'Event cancelled',
        message: `"${event.title}" has been cancelled by its organization.`,
        targetType: 'event',
        targetId: eventId,
        destinationPath: `/student/activities/${eventId}`,
        dedupeKey: `event:${eventId}:cancelled:${registrant.user_id}`,
        connection,
      });
    }
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.event.cancelled', targetType: 'event',
      targetId: eventId, details: { organizationId, previousStatus: event.status }, ipAddress, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  EventManagementError,
  listOrganizationEvents,
  getOrganizationEvent,
  getEventCollaborators,
  getAvailableProposalDocuments,
  getEligibleEventDocuments,
  saveOrganizationEvent,
  saveOrganizationEventDraft,
  deleteOrganizationEvent,
  submitOrganizationEvent,
  getEventPublicationQueue,
  getEventPublicationReview,
  getEventPublicationDocument,
  transitionEventPublication,
  cancelOrganizationEvent,
};

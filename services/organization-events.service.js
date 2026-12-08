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
const { REGISTRATION_REQUIRED_SQL } = require('../utils/event-registration-policy');
const {
  ATTENDANCE_FREQUENCIES,
  localDate,
  sqlDateTime,
} = require('../utils/event-attendance-schedule');
const {
  hasOrganizationPermission,
  isActiveSystemAdministrator,
} = require('./organization-authorization-policy');
const { getCurrentOrganizationYearAssignment } = require('./organization-academic-year.service');
const {
  getOrganizationYearIdForResource,
  assertOrganizationResourceMutationAllowed,
} = require('./organization-resource-year.service');

const ORGANIZATION_EVENT_PAGE_SIZE = 5;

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

function normalizeAttendanceConfiguration(values) {
  const frequency = values.attendanceFrequency ?? 'once_per_event';
  if (!ATTENDANCE_FREQUENCIES.includes(frequency)) {
    throw new EventManagementError('Choose a valid attendance frequency.');
  }
  return {
    ...values,
    attendanceEnabled: values.attendanceEnabled === true
      || values.attendanceEnabled === 1
      || values.attendanceEnabled === '1',
    attendanceFrequency: frequency,
  };
}

function sameEventDateTime(left, right) {
  if (!left || !right) return !left && !right;
  const leftDate = localDate(left);
  const rightDate = localDate(right);
  return Boolean(leftDate && rightDate && sqlDateTime(leftDate) === sqlDateTime(rightDate));
}

function nullableEventDateTime(value) {
  const date = value ? localDate(value) : null;
  return date ? sqlDateTime(date) : null;
}

async function getEventCreationAcademicYearId({
  executor,
  organizationId,
  actorId,
  requestedAcademicYearId,
}) {
  const academicYearId = await getOrganizationYearIdForResource({
    executor,
    organizationId,
    actorId,
  });
  const requestedYearId = requestedAcademicYearId
    ? positiveId(requestedAcademicYearId, 'academic year')
    : null;
  if (requestedYearId && requestedYearId !== Number(academicYearId)) {
    throw new EventManagementError('New events must use the active Academic Year of this workspace.', 403);
  }
  return Number(academicYearId);
}

async function allowActiveSystemAdministrator(connection, organizationId, actorId) {
  if (!await isActiveSystemAdministrator(connection, actorId)) return false;
  const [rows] = await connection.execute(
    `SELECT id FROM organizations
     WHERE id = ? AND organization_status = 'active'
     FOR UPDATE`,
    [organizationId]
  );
  if (!rows.length) throw new EventManagementError('Organization not found or inactive.', 404);
  return true;
}

async function requireActiveOrganizationMember(connection, organizationId, actorId) {
  if (await allowActiveSystemAdministrator(connection, organizationId, actorId)) return;
  const [rows] = await connection.execute(
    `SELECT om.id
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
  if (!await getCurrentOrganizationYearAssignment(organizationId, actorId, connection)) {
    throw new EventManagementError('A current academic-year assignment is required.', 403);
  }
}

async function requirePermission(connection, organizationId, userId, permissionKey) {
  const keys = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
  for (const key of keys) {
    if (!await hasOrganizationPermission(connection, {
      userId,
      organizationId,
      permissionKey: key,
      lock: true,
    })) {
      throw new EventManagementError('Your account does not have permission to perform this action.', 403);
    }
  }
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
    `SELECT o.id, o.name, o.logo_path
     FROM event_collaborators ec
     INNER JOIN organizations o ON o.id = ec.organization_id
     WHERE ec.event_id = ?
     ORDER BY ec.created_at ASC, ec.id ASC`,
    [eventId]
  );
  return Array.isArray(rows) ? rows : [];
}

async function attachOrganizationEventCollaborators(events) {
  if (!events.length) return events;
  const eventIds = [...new Set(events.map((event) => Number(event.id)))];
  const placeholders = eventIds.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT ec.event_id, o.id, o.name, o.logo_path
     FROM event_collaborators ec
     INNER JOIN organizations o ON o.id = ec.organization_id
     WHERE ec.event_id IN (${placeholders})
     ORDER BY ec.event_id ASC, ec.created_at ASC, ec.id ASC`,
    eventIds
  );
  const collaboratorsByEventId = new Map();
  for (const row of rows) {
    const eventId = Number(row.event_id);
    if (!collaboratorsByEventId.has(eventId)) collaboratorsByEventId.set(eventId, []);
    collaboratorsByEventId.get(eventId).push({
      id: row.id,
      name: row.name,
      logo_path: row.logo_path || null,
    });
  }
  return events.map((event) => ({
    ...event,
    collaborators: collaboratorsByEventId.get(Number(event.id)) || [],
  }));
}

async function lockEditableOrganizationEvent(connection, eventId, organizationId) {
  const [rows] = await connection.execute(
    `SELECT e.id, e.organization_id, e.academic_year_id, e.status, e.poster_path,
            e.attendance_enabled, e.attendance_frequency, e.start_at, e.end_at
     FROM events e
     WHERE e.id = ? AND e.deleted_at IS NULL
       AND (
         e.organization_id = ?
         OR EXISTS (
           SELECT 1 FROM event_collaborators ec
           WHERE ec.event_id = e.id AND ec.organization_id = ?
         )
       )
     FOR UPDATE`,
    [eventId, organizationId, organizationId]
  );
  if (!rows.length) throw new EventManagementError('Event not found.', 404);
  return rows[0];
}

async function getCurrentApprovedEventDocumentId(connection, eventId, eventOrganizationId) {
  const [rows] = await connection.execute(
    `SELECT d.id
     FROM event_approved_proposal_documents event_document
     INNER JOIN organization_documents d
       ON d.id = event_document.document_id AND d.organization_id = event_document.organization_id
     WHERE event_document.event_id = ? AND event_document.organization_id = ?
       AND d.archived_at IS NULL LIMIT 1 FOR UPDATE`,
    [eventId, eventOrganizationId]
  );
  return rows[0]?.id || null;
}

function assertCompleteEventDetails(values) {
  const missing = [];
  for (const [field, label] of [
    ['title', 'event title'],
    ['description', 'event description'],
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

async function listOrganizationEvents(organizationId, month = null, statusFilter = null, paginationOptions = null) {
  if (statusFilter !== null && statusFilter !== 'draft') {
    throw new EventManagementError('Choose a valid event status filter.');
  }
  let monthFilter = '';
  let orderBy = 'e.updated_at DESC, e.id DESC';
  let eventFilters = null;
  let filterClause = '';
  const params = [organizationId, organizationId];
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
  if (paginationOptions) {
    const rawOrganizationId = paginationOptions.orgId;
    const normalizedOrganizationId = typeof rawOrganizationId === 'number'
      ? String(rawOrganizationId)
      : rawOrganizationId;
    const organizationFilterId = typeof normalizedOrganizationId === 'string' &&
      /^[1-9]\d*$/.test(normalizedOrganizationId) &&
      Number.isSafeInteger(Number(normalizedOrganizationId))
      ? normalizedOrganizationId
      : '';
    const search = typeof paginationOptions.search === 'string'
      ? paginationOptions.search.trim().slice(0, 100)
      : '';
    const category = typeof paginationOptions.category === 'string'
      ? paginationOptions.category.trim().slice(0, 100)
      : '';
    const availability = ['upcoming', 'open', 'past'].includes(paginationOptions.availability)
      ? paginationOptions.availability
      : '';
    const sort = ['recent', 'published', 'soonest', 'title_asc', 'title_desc'].includes(paginationOptions.sort)
      ? paginationOptions.sort
      : 'recent';
    const filterConditions = [];
    const filterParams = [];

    if (search) {
      const searchTerm = `%${search}%`;
      filterConditions.push(`(
        e.title LIKE ? OR e.description LIKE ? OR e.summary LIKE ?
        OR e.location LIKE ? OR e.category LIKE ?
        OR EXISTS (
          SELECT 1 FROM organizations search_primary
          WHERE search_primary.id = e.organization_id AND search_primary.name LIKE ?
        )
        OR EXISTS (
          SELECT 1
          FROM event_collaborators search_ec
          INNER JOIN organizations search_collaborator ON search_collaborator.id = search_ec.organization_id
          WHERE search_ec.event_id = e.id AND search_collaborator.name LIKE ?
        )
      )`);
      filterParams.push(...Array(7).fill(searchTerm));
    }
    if (organizationFilterId) {
      filterConditions.push(`(
        e.organization_id = ?
        OR EXISTS (
          SELECT 1 FROM event_collaborators selected_ec
          WHERE selected_ec.event_id = e.id AND selected_ec.organization_id = ?
        )
      )`);
      filterParams.push(Number(organizationFilterId), Number(organizationFilterId));
    }
    if (category) {
      filterConditions.push('e.category = ?');
      filterParams.push(category);
    }
    if (availability === 'upcoming') {
      filterConditions.push('e.start_at >= CURRENT_TIMESTAMP');
    } else if (availability === 'past') {
      filterConditions.push('e.end_at < CURRENT_TIMESTAMP');
    } else if (availability === 'open') {
      filterConditions.push('e.start_at >= CURRENT_TIMESTAMP');
      filterConditions.push('(e.registration_opens_at IS NULL OR e.registration_opens_at <= CURRENT_TIMESTAMP)');
      filterConditions.push('(e.registration_closes_at IS NULL OR e.registration_closes_at >= CURRENT_TIMESTAMP)');
    }
    if (filterConditions.length) filterClause = ` AND ${filterConditions.join(' AND ')}`;
    params.push(...filterParams);

    const sortOrders = {
      recent: 'e.updated_at DESC, e.id DESC',
      published: 'e.published_at DESC, e.id DESC',
      soonest: '(e.start_at IS NULL) ASC, e.start_at ASC, e.id ASC',
      title_asc: 'e.title ASC, e.id ASC',
      title_desc: 'e.title DESC, e.id DESC',
    };
    orderBy = sortOrders[sort];
    eventFilters = {
      search,
      orgId: organizationFilterId,
      availability,
      category,
      sort,
    };
  }
  const whereClause = `(
       e.organization_id = ?
       OR EXISTS (
         SELECT 1 FROM event_collaborators ec
         WHERE ec.event_id = e.id AND ec.organization_id = ?
       )
     )
       AND e.deleted_at IS NULL ${statusClause} ${monthFilter}${filterClause}`;
  let queryParams = params;
  let pageDetails = null;
  if (paginationOptions) {
    const [countRows] = await pool.execute(
      `SELECT COUNT(*) AS total FROM events e WHERE ${whereClause}`,
      params
    );
    const totalCount = Number(countRows[0]?.total || 0);
    const totalPages = Math.ceil(totalCount / ORGANIZATION_EVENT_PAGE_SIZE);
    const pageValue = typeof paginationOptions.page === 'number'
      ? String(paginationOptions.page)
      : paginationOptions.page;
    const parsedPage = typeof pageValue === 'string' && /^[1-9]\d*$/.test(pageValue)
      ? Number(pageValue)
      : 1;
    const requestedPage = Number.isSafeInteger(parsedPage) ? parsedPage : 1;
    const page = totalPages > 0 ? Math.min(requestedPage, totalPages) : 1;
    const offset = (page - 1) * ORGANIZATION_EVENT_PAGE_SIZE;
    pageDetails = { totalCount, page, totalPages, filters: eventFilters };
    queryParams = [...params, ORGANIZATION_EVENT_PAGE_SIZE, offset];
    limitClause = ' LIMIT ? OFFSET ?';
  }
  const eventQuery = `SELECT e.id, e.organization_id, e.academic_year_id, e.title,
            COALESCE(NULLIF(e.description, ''), e.summary) AS description,
            e.poster_path, e.location, e.category, e.start_at, e.end_at,
            e.registration_opens_at, e.registration_closes_at, e.capacity,
            e.attendance_enabled, e.attendance_frequency,
            COALESCE(event_year_scope.display_name, event_academic_year.name) AS academic_year_name,
            CASE WHEN ${REGISTRATION_REQUIRED_SQL} THEN 1 ELSE 0 END AS registration_required,
            e.status, e.created_at, e.updated_at,
            event_document.document_id AS approved_proposal_document_id,
            approved_document.original_filename AS approved_proposal_document_name,
            DATE_FORMAT(e.start_at, '%Y-%m-%d') AS calendar_date,
            DATE_FORMAT(e.end_at, '%Y-%m-%d') AS calendar_end_date,
            ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
     FROM events e
     LEFT JOIN organization_year_catalog event_year_scope
       ON event_year_scope.organization_id = e.organization_id
       AND event_year_scope.academic_year_id = e.academic_year_id
     LEFT JOIN organization_academic_years event_academic_year
       ON event_academic_year.id = e.academic_year_id
     LEFT JOIN event_approved_proposal_documents event_document ON event_document.event_id = e.id
       AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents approved_document ON approved_document.id = event_document.document_id
       AND approved_document.organization_id = event_document.organization_id
     WHERE ${whereClause}
     ORDER BY ${orderBy}${limitClause}`;
  const connection = await pool.getConnection();
  let rows;
  try {
    let diagnosticRows;
    try {
      [diagnosticRows] = await connection.execute(
        `SELECT DATABASE() AS database_name,
                CURRENT_USER() AS current_user_name,
                @@hostname AS hostname,
                @@port AS port,
                CONNECTION_ID() AS connection_id,
                EXISTS (
                  SELECT 1 FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE()
                    AND TABLE_NAME = 'events'
                    AND COLUMN_NAME = 'academic_year_id'
                ) AS has_academic_year_id,
                (
                  SELECT TABLE_TYPE FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events'
                  LIMIT 1
                ) AS events_object_type`
      );
    } catch (error) {
      console.error('[organization-events-diagnostic] Diagnostic query failed:', {
        code: error.code,
        message: error.message,
      });
    }
    if (diagnosticRows) {
      console.info('[organization-events-diagnostic]', diagnosticRows[0]);
    }

    try {
      [rows] = await connection.execute(eventQuery, queryParams);
    } catch (error) {
      console.error('[organization-events-diagnostic] Event SELECT failed:', {
        code: error.code,
        message: error.message,
      });
      throw error;
    }
  } finally {
    connection.release();
  }
  const events = await attachOrganizationEventCollaborators(rows);
  return pageDetails ? { ...pageDetails, events } : events;
}

async function getOrganizationEventFilterOptions(organizationId) {
  const [organizationResult, categoryResult] = await Promise.all([
    pool.execute(
      `SELECT DISTINCT participating_organization.id, participating_organization.name
     FROM (
       SELECT e.organization_id AS organization_id
       FROM events e
       WHERE e.deleted_at IS NULL
         AND (
           e.organization_id = ?
           OR EXISTS (
             SELECT 1 FROM event_collaborators workspace_ec
             WHERE workspace_ec.event_id = e.id AND workspace_ec.organization_id = ?
           )
         )
       UNION
       SELECT ec.organization_id
       FROM events e
       INNER JOIN event_collaborators ec ON ec.event_id = e.id
       WHERE e.deleted_at IS NULL
         AND (
           e.organization_id = ?
           OR EXISTS (
             SELECT 1 FROM event_collaborators workspace_ec
             WHERE workspace_ec.event_id = e.id AND workspace_ec.organization_id = ?
           )
         )
     ) event_organizations
     INNER JOIN organizations participating_organization
       ON participating_organization.id = event_organizations.organization_id
     ORDER BY participating_organization.name ASC, participating_organization.id ASC`,
      [organizationId, organizationId, organizationId, organizationId]
    ),
    pool.execute(
      `SELECT DISTINCT e.category
     FROM events e
     WHERE e.deleted_at IS NULL
       AND (
         e.organization_id = ?
         OR EXISTS (
           SELECT 1 FROM event_collaborators ec
           WHERE ec.event_id = e.id AND ec.organization_id = ?
         )
       )
       AND e.category IS NOT NULL AND TRIM(e.category) <> ''
     ORDER BY e.category ASC`,
      [organizationId, organizationId]
    ),
  ]);
  const organizationRows = organizationResult[0];
  const categoryRows = categoryResult[0];
  return {
    organizations: organizationRows,
    categories: categoryRows.map(({ category }) => category),
  };
}

async function getOrganizationEvent(organizationId, eventId) {
  const safeEventId = positiveId(eventId, 'event');
  const [rows] = await pool.execute(
    `SELECT e.id, e.organization_id, e.academic_year_id, e.created_by, e.title, e.slug,
            COALESCE(NULLIF(e.description, ''), e.summary) AS description,
            e.poster_path, e.location, e.category, e.start_at, e.end_at,
            e.registration_opens_at, e.registration_closes_at, e.capacity,
            e.attendance_enabled, e.attendance_frequency,
            CASE WHEN ${REGISTRATION_REQUIRED_SQL} THEN 1 ELSE 0 END AS registration_required,
            e.status, e.published_at, e.created_at, e.updated_at,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name,
            event_organization.name AS event_organization_name,
            event_organization.logo_path AS event_organization_logo_path,
            COALESCE(event_year_scope.display_name, event_academic_year.name) AS academic_year_name,
            event_document.document_id AS approved_proposal_document_id,
            approved_document.original_filename AS approved_proposal_document_name,
            approved_document.mime_type AS approved_proposal_document_mime_type,
            approved_document.visibility AS approved_proposal_document_visibility,
            ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
     FROM events e
     LEFT JOIN users u ON u.id = e.created_by
     INNER JOIN organizations event_organization ON event_organization.id = e.organization_id
     LEFT JOIN organization_year_catalog event_year_scope
       ON event_year_scope.organization_id = e.organization_id
       AND event_year_scope.academic_year_id = e.academic_year_id
     LEFT JOIN organization_academic_years event_academic_year
       ON event_academic_year.id = e.academic_year_id
     LEFT JOIN event_approved_proposal_documents event_document ON event_document.event_id = e.id
       AND event_document.organization_id = e.organization_id
     LEFT JOIN organization_documents approved_document ON approved_document.id = event_document.document_id
       AND approved_document.organization_id = event_document.organization_id
     WHERE e.id = ? AND e.deleted_at IS NULL
       AND (
         e.organization_id = ?
         OR EXISTS (
           SELECT 1 FROM event_collaborators ec
           WHERE ec.event_id = e.id AND ec.organization_id = ?
         )
       )
     LIMIT 1`,
    [safeEventId, organizationId, organizationId]
  );
  if (!rows.length) return null;
  const collaborators = await getEventCollaborators(safeEventId);
  const [history] = await pool.execute(
    `SELECT h.action, h.comment, h.previous_status, h.new_status, h.created_at,
            CONCAT(u.first_name, ' ', u.last_name) AS actor_name
     FROM event_review_history h LEFT JOIN users u ON u.id = h.actor_user_id
     WHERE h.event_id = ? AND h.organization_id = ?
     ORDER BY h.created_at DESC LIMIT 50`,
    [safeEventId, rows[0].organization_id]
  );
  return { event: rows[0], collaborators, history };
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
  values = normalizeAttendanceConfiguration(values);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requirePermission(connection, organizationId, actorId, [
      'organization.event_view',
      eventId ? 'organization.event_edit' : 'organization.event_create',
    ]);
    await requireActiveOrganizationMember(connection, organizationId, actorId);
    assertCompleteEventDetails(values);
    const newResourceAcademicYearId = eventId
      ? null
      : await getEventCreationAcademicYearId({
        executor: connection,
        organizationId,
        actorId,
        requestedAcademicYearId: values.academicYearId,
      });
    let savedEventId = eventId;
    let previousPosterPath = null;
    let previousStatus = 'draft';
    let eventOrganizationId = organizationId;
    let existingDocumentId = null;
    let current = null;
    let currentAttendanceEnabled = false;
    let currentAttendanceFrequency = 'once_per_event';
    let attendanceScheduleChanged = false;

    if (eventId) {
      current = await lockEditableOrganizationEvent(connection, eventId, organizationId);
      if (!canEditEvent(current.status)) {
        throw new EventManagementError('This event cannot be edited in its current status.', 409);
      }
      eventOrganizationId = current.organization_id;
      await assertOrganizationResourceMutationAllowed(connection, {
        organizationId,
        academicYearId: current.academic_year_id,
        actorId,
      });
      previousStatus = current.status;
      previousPosterPath = current.poster_path;
      currentAttendanceEnabled = Boolean(Number(current.attendance_enabled || 0));
      currentAttendanceFrequency = current.attendance_frequency || 'once_per_event';
      attendanceScheduleChanged = currentAttendanceEnabled !== values.attendanceEnabled
        || currentAttendanceFrequency !== values.attendanceFrequency
        || !sameEventDateTime(current.start_at, values.startAt)
        || !sameEventDateTime(current.end_at, values.endAt);
      if (attendanceScheduleChanged && (currentAttendanceEnabled || values.attendanceEnabled)) {
        const [sessionRows] = await connection.execute(
          `SELECT id FROM event_attendance_sessions
           WHERE event_id = ? LIMIT 1 FOR UPDATE`,
          [eventId]
        );
        if (sessionRows.length) {
          throw new EventManagementError(
            'Attendance settings and event dates cannot be changed after attendance sessions have been created.',
            409
          );
        }
      }
      existingDocumentId = await getCurrentApprovedEventDocumentId(connection, eventId, eventOrganizationId);

      if (
        Number(eventOrganizationId) !== Number(organizationId)
        && approvedEventDocumentId
        && Number(approvedEventDocumentId) !== Number(existingDocumentId)
      ) {
        throw new EventManagementError('Only the primary organizing organization can replace the approved event document.', 403);
      }
      if (Number(eventOrganizationId) !== Number(organizationId)) approvedEventDocumentId = null;
    }

    if (approvedEventDocumentId) {
      const [selectedDocuments] = await connection.execute(
        `SELECT id FROM organization_documents
         WHERE id = ? AND organization_id = ? AND archived_at IS NULL
         LIMIT 1 FOR UPDATE`,
        [approvedEventDocumentId, eventOrganizationId]
      );
      if (!selectedDocuments.length) {
        throw new EventManagementError('Select a document from this organization’s repository.', 400);
      }
    }

    let currentDocumentId = approvedEventDocumentId || existingDocumentId;
    if (!eventId && !approvedEventDocumentId) {
      throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
    }

    if (eventId) {
      if (!currentDocumentId) {
        throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
      }
      await connection.execute(
        `UPDATE events SET title = ?, description = ?, location = ?, category = ?,
             start_at = ?, end_at = ?, registration_opens_at = ?, registration_closes_at = ?,
               capacity = ?, waitlist_enabled = 0, registration_required = ?,
             attendance_enabled = ?, attendance_frequency = ?,
             poster_path = COALESCE(?, poster_path),
             status = 'published', published_at = COALESCE(published_at, CURRENT_TIMESTAMP)
         WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
        [
          values.title || null, values.description || null, values.location || null, values.category,
          toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
          values.capacity, values.registrationRequired ? 1 : 0,
          values.attendanceEnabled ? 1 : 0, values.attendanceFrequency,
          posterPath, eventId, eventOrganizationId,
        ]
      );
      await logAuditEvent({
        actorUserId: actorId, action: 'organization.event.edited', targetType: 'event',
        targetId: eventId,
        details: { organizationId, eventOrganizationId, previousStatus: current.status, status: 'published' },
        ipAddress, connection,
      });
      if (
        attendanceScheduleChanged
        && (currentAttendanceEnabled || values.attendanceEnabled)
      ) {
        await logAuditEvent({
          actorUserId: actorId,
          action: 'organization.event.attendance_configuration_changed',
          targetType: 'event',
          targetId: eventId,
          details: {
            organizationId,
            previousEnabled: currentAttendanceEnabled,
            enabled: Boolean(values.attendanceEnabled),
            previousFrequency: currentAttendanceFrequency,
            frequency: values.attendanceFrequency,
            previousStartAt: nullableEventDateTime(current.start_at),
            previousEndAt: nullableEventDateTime(current.end_at),
            startAt: values.startAt || null,
            endAt: values.endAt || null,
          },
          ipAddress,
          connection,
        });
      }
      if (Number(eventOrganizationId) === Number(organizationId)) {
        await validateAndReplaceEventCollaborators(connection, eventId, eventOrganizationId, collaboratorOrganizationIds);
      }
    } else {
      const [result] = await connection.execute(
        `INSERT INTO events
          (organization_id, academic_year_id, created_by, title, slug, description, location, category,
           start_at, end_at, registration_opens_at, registration_closes_at, capacity, waitlist_enabled,
           registration_required, attendance_enabled, attendance_frequency, status, poster_path, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'published', ?, CURRENT_TIMESTAMP)`,
        [
          organizationId, newResourceAcademicYearId, actorId, values.title, slugFor(values.title), values.description,
          values.location, values.category, toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
          values.capacity, values.registrationRequired ? 1 : 0,
          values.attendanceEnabled ? 1 : 0, values.attendanceFrequency, posterPath,
        ]
      );
      savedEventId = result.insertId;
      await logAuditEvent({
        actorUserId: actorId, action: 'organization.event.created', targetType: 'event',
        targetId: savedEventId, details: { organizationId, status: 'published' }, ipAddress, connection,
      });
      if (values.attendanceEnabled) {
        await logAuditEvent({
          actorUserId: actorId,
          action: 'organization.event.attendance_configuration_changed',
          targetType: 'event',
          targetId: savedEventId,
          details: {
            organizationId,
            previousEnabled: false,
            enabled: true,
            previousFrequency: null,
            frequency: values.attendanceFrequency,
          },
          ipAddress,
          connection,
        });
      }
      await validateAndReplaceEventCollaborators(connection, savedEventId, organizationId, collaboratorOrganizationIds);
    }

    if (!currentDocumentId) {
      throw new EventManagementError('Select a document from this organization’s repository before publishing the event.', 400);
    }
    const [documents] = await connection.execute(
      `SELECT d.id, d.stored_filename, d.original_filename, d.mime_type
       FROM organization_documents d
       WHERE d.id = ? AND d.organization_id = ? AND d.archived_at IS NULL FOR UPDATE`,
      [currentDocumentId, eventOrganizationId]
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
    if (
      currentDocumentId
      && (!eventId || Number(eventOrganizationId) === Number(organizationId))
    ) {
      await connection.execute(
        `INSERT INTO event_approved_proposal_documents
           (event_id, organization_id, document_id, linked_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE document_id = VALUES(document_id), linked_by = VALUES(linked_by),
           linked_at = CURRENT_TIMESTAMP`,
        [savedEventId, eventOrganizationId, currentDocumentId, actorId]
      );
    }
    await recordEventHistory(connection, {
      eventId: savedEventId, organizationId: eventOrganizationId, actorId, action: 'published',
      previousStatus, newStatus: 'published',
      comment: `Approved Event Document #${currentDocumentId} attached.`,
    });
    if (!eventId || previousStatus !== 'published') {
      await notifyOrganizationFollowers({
        organizationId: eventOrganizationId,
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
  values = normalizeAttendanceConfiguration(values);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requirePermission(connection, organizationId, actorId, [
      'organization.event_view',
      eventId ? 'organization.event_edit' : 'organization.event_create',
    ]);
    await requireActiveOrganizationMember(connection, organizationId, actorId);

    let savedEventId = eventId;
    let eventOrganizationId = organizationId;
    let existingDocumentId = null;
    let existingEvent = null;
    let attendanceScheduleChanged = false;
    let previousAttendanceEnabled = false;
    let previousAttendanceFrequency = 'once_per_event';
    if (eventId) {
      existingEvent = await lockEditableOrganizationEvent(connection, eventId, organizationId);
      if (existingEvent.status !== 'draft') {
        throw new EventManagementError('Only an event draft can be saved as a draft.', 409);
      }
      eventOrganizationId = existingEvent.organization_id;
      await assertOrganizationResourceMutationAllowed(connection, {
        organizationId,
        academicYearId: existingEvent.academic_year_id,
        actorId,
      });
      previousAttendanceEnabled = Boolean(Number(existingEvent.attendance_enabled || 0));
      previousAttendanceFrequency = existingEvent.attendance_frequency || 'once_per_event';
      attendanceScheduleChanged = previousAttendanceEnabled !== values.attendanceEnabled
        || previousAttendanceFrequency !== values.attendanceFrequency
        || !sameEventDateTime(existingEvent.start_at, values.startAt)
        || !sameEventDateTime(existingEvent.end_at, values.endAt);
      if (attendanceScheduleChanged && (previousAttendanceEnabled || values.attendanceEnabled)) {
        const [sessionRows] = await connection.execute(
          `SELECT id FROM event_attendance_sessions
           WHERE event_id = ? LIMIT 1 FOR UPDATE`,
          [eventId]
        );
        if (sessionRows.length) {
          throw new EventManagementError(
            'Attendance settings and event dates cannot be changed after attendance sessions have been created.',
            409
          );
        }
      }
      existingDocumentId = await getCurrentApprovedEventDocumentId(connection, eventId, eventOrganizationId);
      if (
        Number(eventOrganizationId) !== Number(organizationId)
        && approvedEventDocumentId
        && Number(approvedEventDocumentId) !== Number(existingDocumentId)
      ) {
        throw new EventManagementError('Only the primary organizing organization can replace the approved event document.', 403);
      }
      if (Number(eventOrganizationId) !== Number(organizationId)) approvedEventDocumentId = null;
    }

    const newResourceAcademicYearId = eventId
      ? null
      : await getEventCreationAcademicYearId({
        executor: connection,
        organizationId,
        actorId,
        requestedAcademicYearId: values.academicYearId,
      });

    if (approvedEventDocumentId) {
      const [documents] = await connection.execute(
        `SELECT id FROM organization_documents
         WHERE id = ? AND organization_id = ? AND archived_at IS NULL
         LIMIT 1 FOR UPDATE`,
        [approvedEventDocumentId, eventOrganizationId]
      );
      if (!documents.length) {
        throw new EventManagementError('Select a document from this organization’s repository.', 400);
      }
    }

    let previousPosterPath = existingEvent?.poster_path || null;
    if (eventId) {
      await connection.execute(
        `UPDATE events
         SET title = ?, description = ?, location = ?, category = ?,
             start_at = ?, end_at = ?, registration_opens_at = ?, registration_closes_at = ?,
             capacity = ?, waitlist_enabled = 0, registration_required = ?,
             attendance_enabled = ?, attendance_frequency = ?,
             poster_path = COALESCE(?, poster_path)
         WHERE id = ? AND organization_id = ? AND status = 'draft' AND deleted_at IS NULL`,
         [
           values.title || null, values.description || null, values.location || null, values.category,
          toSqlDateTime(values.startAt), toSqlDateTime(values.endAt),
          toSqlDateTime(values.registrationOpensAt), toSqlDateTime(values.registrationClosesAt),
           values.capacity, values.registrationRequired ? 1 : 0,
          values.attendanceEnabled ? 1 : 0, values.attendanceFrequency,
          posterPath, eventId, eventOrganizationId,
        ]
      );
      if (attendanceScheduleChanged && (previousAttendanceEnabled || values.attendanceEnabled)) {
        await logAuditEvent({
          actorUserId: actorId,
          action: 'organization.event.attendance_configuration_changed',
          targetType: 'event',
          targetId: eventId,
          details: {
            organizationId,
            previousEnabled: previousAttendanceEnabled,
            enabled: Boolean(values.attendanceEnabled),
            previousFrequency: previousAttendanceFrequency,
            frequency: values.attendanceFrequency,
            previousStartAt: nullableEventDateTime(existingEvent.start_at),
            previousEndAt: nullableEventDateTime(existingEvent.end_at),
            startAt: values.startAt || null,
            endAt: values.endAt || null,
            status: 'draft',
          },
          ipAddress,
          connection,
        });
      }
      if (Number(eventOrganizationId) === Number(organizationId)) {
        await validateAndReplaceEventCollaborators(connection, eventId, eventOrganizationId, collaboratorOrganizationIds);
      }
    } else {
      const [result] = await connection.execute(
        `INSERT INTO events
          (organization_id, academic_year_id, created_by, title, slug, description, location, category,
           start_at, end_at, registration_opens_at, registration_closes_at, capacity,
           waitlist_enabled, registration_required, attendance_enabled, attendance_frequency, status, poster_path, published_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'draft', ?, NULL)`,
        [
          organizationId, newResourceAcademicYearId, actorId, values.title || null, slugFor(values.title || 'event'),
          values.description || null, values.location || null, values.category, toSqlDateTime(values.startAt),
          toSqlDateTime(values.endAt), toSqlDateTime(values.registrationOpensAt),
          toSqlDateTime(values.registrationClosesAt), values.capacity,
          values.registrationRequired ? 1 : 0,
          values.attendanceEnabled ? 1 : 0, values.attendanceFrequency, posterPath,
        ]
      );
      savedEventId = result.insertId;
      if (values.attendanceEnabled) {
        await logAuditEvent({
          actorUserId: actorId,
          action: 'organization.event.attendance_configuration_changed',
          targetType: 'event',
          targetId: savedEventId,
          details: {
            organizationId,
            previousEnabled: false,
            enabled: true,
            previousFrequency: null,
            frequency: values.attendanceFrequency,
            status: 'draft',
          },
          ipAddress,
          connection,
        });
      }
      await validateAndReplaceEventCollaborators(connection, savedEventId, organizationId, collaboratorOrganizationIds);
    }

    if (approvedEventDocumentId) {
      await connection.execute(
        `INSERT INTO event_approved_proposal_documents
           (event_id, organization_id, document_id, linked_by)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE document_id = VALUES(document_id), linked_by = VALUES(linked_by),
           linked_at = CURRENT_TIMESTAMP`,
        [savedEventId, eventOrganizationId, approvedEventDocumentId, actorId]
      );
    }

    await recordEventHistory(connection, {
      eventId: savedEventId,
      organizationId: eventOrganizationId,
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
      details: { organizationId, eventOrganizationId, status: 'draft' },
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
    await requireActiveOrganizationMember(connection, organizationId, actorId);
    await requirePermission(connection, organizationId, actorId, ['organization.event_view', 'organization.event_delete']);
    const [rows] = await connection.execute(
      `SELECT id, status, academic_year_id FROM events
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId,
      academicYearId: rows[0].academic_year_id,
      actorId,
    });
    if (getEventTransition(rows[0].status, 'delete') !== 'deleted') {
      throw new EventManagementError('Only draft or cancelled events can be deleted.', 409);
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

async function submitOrganizationEvent({ organizationId, eventId, actorId, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActiveOrganizationMember(connection, organizationId, actorId);
    await requirePermission(connection, organizationId, actorId, ['organization.event_view', 'organization.event_submit']);
    const [rows] = await connection.execute(
      `SELECT e.id, e.academic_year_id, e.title, COALESCE(NULLIF(e.description, ''), e.summary) AS description,
              e.location, e.start_at, e.end_at,
              e.status, o.name AS organization_name
       FROM events e INNER JOIN organizations o ON o.id = e.organization_id
       WHERE e.id = ? AND e.organization_id = ? AND e.deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    const event = rows[0];
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId,
      academicYearId: event.academic_year_id,
      actorId,
    });
    assertCompleteEventDetails({
      title: event.title,
      description: event.description,
      location: event.location,
      startAt: event.start_at,
      endAt: event.end_at,
    });
    const newStatus = getEventTransition(event.status, 'submit');
    if (newStatus !== 'published') {
      throw new EventManagementError('Only a draft event can be published directly.', 409);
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
      `UPDATE events SET status = 'published', published_at = CURRENT_TIMESTAMP
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [eventId, organizationId]
    );
    const [historyResult] = await recordEventHistory(connection, {
      eventId, organizationId, actorId, action: 'published',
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

async function cancelOrganizationEvent({ organizationId, eventId, actorId, ipAddress }) {
  eventId = positiveId(eventId, 'event');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActiveOrganizationMember(connection, organizationId, actorId);
    await requirePermission(connection, organizationId, actorId, ['organization.event_view', 'organization.event_cancel']);
    const [rows] = await connection.execute(
      `SELECT id, title, status, academic_year_id FROM events
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE`,
      [eventId, organizationId]
    );
    if (!rows.length) throw new EventManagementError('Event not found.', 404);
    const event = rows[0];
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId,
      academicYearId: event.academic_year_id,
      actorId,
    });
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
  getOrganizationEventFilterOptions,
  getOrganizationEvent,
  getEventCollaborators,
  getEligibleEventDocuments,
  saveOrganizationEvent,
  saveOrganizationEventDraft,
  deleteOrganizationEvent,
  submitOrganizationEvent,
  cancelOrganizationEvent,
};

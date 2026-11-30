const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { pool } = require('../config/database');
const { loadConfig } = require('../config/env');
const { logAuditEvent } = require('./audit.service');
const { createNotification } = require('./notification.service');
const { syncOrganizationMemberRole } = require('./system-role.service');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const {
  DOCUMENT_TYPES,
  isValidDocumentContent,
  resolveStoredDocumentPath: resolveDocumentFilePath,
  safeFilename,
} = require('../utils/document-files');

const LEADERSHIP_ROLES = ['officer', 'president'];
const MEMBER_DIRECTORY_POSITION_PRIORITIES = Object.freeze({
  SSC: Object.freeze([
    Object.freeze({ priority: 1, titles: ['SSC President'] }),
    Object.freeze({ priority: 2, titles: ['VP for Internal Affairs', 'Vice President for Internal Affairs'] }),
    Object.freeze({ priority: 3, titles: ['VP for External Affairs', 'Vice President for External Affairs'] }),
    Object.freeze({ priority: 4, titles: ['Executive Secretary'] }),
    Object.freeze({ priority: 5, titles: ['Chief Finance Officer'] }),
    Object.freeze({ priority: 6, titles: ['Deputy Finance Officer'] }),
    Object.freeze({ priority: 7, titles: ['Audit Commissioner'] }),
    Object.freeze({ priority: 8, titles: ['Business Manager'] }),
    Object.freeze({ priority: 9, titles: ['Public Relations Officer'] }),
    Object.freeze({ priority: 10, titles: ['Chief Ethical Standards Officer'] }),
  ]),
  'COLLEGE_COUNCIL': Object.freeze([
    Object.freeze({ priority: 1, titles: ['Governor'] }),
    Object.freeze({ priority: 2, titles: ['Vice Governor'] }),
    Object.freeze({ priority: 3, titles: ['Executive Secretary'] }),
    Object.freeze({ priority: 4, titles: ['Deputy Secretary'] }),
    Object.freeze({ priority: 5, titles: ['Chief Finance Officer'] }),
    Object.freeze({ priority: 6, titles: ['Deputy Finance Officer'] }),
    Object.freeze({ priority: 7, titles: ['Auditor'] }),
    Object.freeze({ priority: 8, titles: ['Business Manager'] }),
    Object.freeze({ priority: 9, titles: ['Public Relations Officer'] }),
    Object.freeze({ priority: 10, titles: ['Chief Ethical Standards Officer'] }),
    Object.freeze({ priority: 11, titles: ['Council Adviser'] }),
  ]),
});
const COLLEGE_COUNCIL_ORGANIZATION_CODES = Object.freeze([
  'CAS-CSC',
  'CCS-SC',
  'CEA-CSC',
  'CTDE-CSC',
  'CTHBM-CSC',
  'CHS-SC',
]);
const DOCUMENT_CATEGORIES = Object.freeze([
  { value: 'treasurer_files', label: 'Treasurer Files' },
  { value: 'legislative_files', label: 'Legislative Files' },
  { value: 'secretary_files', label: 'Secretary Files' },
]);

class WorkspaceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'WorkspaceError';
    this.status = status;
  }
}

function getDocumentUploadCategories() {
  return DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label }));
}

async function resolveStoredDocumentPath(storedFilename, originalFilename) {
  try {
    return await resolveDocumentFilePath(storedFilename, originalFilename);
  } catch (error) {
    if (error instanceof TypeError) throw new WorkspaceError('Document not found.', 404);
    throw error;
  }
}

function integerId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function pagination(page, limit = 20) {
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);
  return { page: safePage, limit, offset: (safePage - 1) * limit };
}

function sqlPositionPriorityCase(positionMap) {
  const branches = positionMap.flatMap(({ priority, titles }) => titles.map((title) => (
    `WHEN '${title.toLowerCase().replace(/'/g, "''")}' THEN ${priority}`
  )));
  return `CASE LOWER(TRIM(COALESCE(om.position_title, ''))) ${branches.join(' ')} ELSE 100 END`;
}

function memberDirectoryPositionPrioritySql() {
  const branches = [
    `WHEN 'SSC' THEN ${sqlPositionPriorityCase(MEMBER_DIRECTORY_POSITION_PRIORITIES.SSC)}`,
    ...COLLEGE_COUNCIL_ORGANIZATION_CODES.map((code) => (
      `WHEN '${code}' THEN ${sqlPositionPriorityCase(MEMBER_DIRECTORY_POSITION_PRIORITIES.COLLEGE_COUNCIL)}`
    )),
  ];
  return `CASE o.organization_code ${branches.join(' ')} ELSE 100 END`;
}

async function requireActorRole(connection, organizationId, actorId, roles) {
  const [rows] = await connection.execute(
    `SELECT om.membership_role, om.membership_status
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
       AND o.organization_status = 'active'
     FOR UPDATE`,
    [organizationId, actorId]
  );
  if (!rows.length) throw new WorkspaceError('Organization membership is no longer active.', 403);
  if (!roles.includes(rows[0].membership_role)) throw new WorkspaceError('Your organization role does not permit this action.', 403);
  return rows[0];
}

async function requireActorPermission(connection, actorId, permissionKey) {
  const [rows] = await connection.execute(
    'SELECT id FROM user_permissions WHERE user_id = ? AND permission_key = ? LIMIT 1 FOR UPDATE',
    [actorId, permissionKey]
  );
  if (!rows.length) throw new WorkspaceError('Your account does not have permission to perform this action.', 403);
}

async function getDashboard(organizationId, membershipRole, userId, permissions = []) {
  const permissionSet = new Set(permissions);
  const canManageMembers = membershipRole === 'president' && permissionSet.has('organization.membership_manage');
  const canViewDocuments = permissionSet.has('organization.document_view');
  const canViewEvents = permissionSet.has('organization.event_view');
  const documentVisibility = canSeeLeadershipDocuments(membershipRole) ? 1 : 0;
  const emptyCount = Promise.resolve([[{ count: 0 }]]);
  const emptyRows = Promise.resolve([[]]);
  const queries = [
    pool.execute("SELECT COUNT(*) AS count FROM organization_members WHERE organization_id = ? AND membership_status = 'active'", [organizationId]),
    canManageMembers
      ? pool.execute("SELECT COUNT(*) AS count FROM membership_applications WHERE organization_id = ? AND status = 'pending'", [organizationId])
      : emptyCount,
    canViewEvents ? pool.execute(`SELECT COUNT(*) AS count FROM events e
      WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
        AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
        AND e.end_at >= CURRENT_TIMESTAMP`, [organizationId]) : emptyCount,
    canViewDocuments ? pool.execute(
      `SELECT COUNT(*) AS count FROM organization_documents
       WHERE organization_id = ? AND archived_at IS NULL AND (visibility = 'organization' OR ? = 1)`,
      [organizationId, documentVisibility]
    ) : emptyCount,
    canViewEvents ? pool.execute(
      `SELECT e.id, e.title, e.poster_path,
              COALESCE(NULLIF(e.description, ''), e.summary) AS description,
              e.location, e.start_at, e.end_at, e.status
       FROM events e WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
         AND e.end_at >= CURRENT_TIMESTAMP
       ORDER BY e.start_at ASC LIMIT 5`,
      [organizationId]
    ) : emptyRows,
    canViewDocuments ? pool.execute(
      `SELECT id, original_filename, visibility, updated_at
       FROM organization_documents WHERE organization_id = ? AND archived_at IS NULL
         AND (visibility = 'organization' OR ? = 1)
       ORDER BY updated_at DESC LIMIT 5`,
      [organizationId, documentVisibility]
    ) : emptyRows,
  ];
  const results = await Promise.all(queries);
  const count = (index) => Number(results[index][0][0].count);
  return {
    counts: {
      activeMembers: count(0),
      pendingApplications: count(1),
      upcomingActivities: count(2),
      documents: count(3),
    },
    upcomingActivities: results[4][0],
    recentDocuments: results[5][0],
  };
}

async function getMembers(organizationId, {
  keyword = '',
  membershipRole = '',
  membershipStatus = '',
} = {}) {
  const term = typeof keyword === 'string' ? keyword.trim().slice(0, 100) : '';
  const conditions = ['om.organization_id = ?'];
  const params = [organizationId];
  const allowedRoles = ['member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser'];
  const allowedStatuses = ['active', 'pending', 'inactive'];
  const roleFilter = allowedRoles.includes(membershipRole) ? membershipRole : '';
  const statusFilter = allowedStatuses.includes(membershipStatus) ? membershipStatus : '';
  if (term) {
    conditions.push('(u.first_name LIKE ? OR u.last_name LIKE ? OR u.middle_name LIKE ?)');
    params.push(`%${term}%`, `%${term}%`, `%${term}%`);
  }
  if (roleFilter) {
    conditions.push('om.membership_role = ?');
    params.push(roleFilter);
  }
  if (statusFilter) {
    conditions.push('om.membership_status = ?');
    params.push(statusFilter);
  }
  const where = conditions.join(' AND ');
  const [rows] = await pool.execute(
    `SELECT om.id AS membership_id, om.user_id, om.membership_role, om.position_title, om.membership_status, om.joined_at,
            ${memberDirectoryPositionPrioritySql()} AS position_priority,
            u.first_name, u.middle_name, u.last_name
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE ${where}
     ORDER BY position_priority,
              CASE WHEN position_priority = 100 THEN LOWER(TRIM(COALESCE(om.position_title, ''))) ELSE '' END,
              LOWER(u.last_name), LOWER(u.first_name), om.user_id, om.id`,
    params
  );
  return {
    members: rows,
    totalCount: rows.length,
    keyword: term,
    filters: { membershipRole: roleFilter, membershipStatus: statusFilter },
  };
}

async function getPublicOrganizationMembers(organizationId) {
  const [rows] = await pool.execute(
    `SELECT om.membership_role, om.position_title,
            u.first_name, u.middle_name, u.last_name,
            ${memberDirectoryPositionPrioritySql()} AS position_priority
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.membership_status = 'active'
       AND u.account_status = 'active' AND o.organization_status = 'active'
     ORDER BY position_priority,
              CASE om.membership_role
                WHEN 'president' THEN 1
                WHEN 'vice_president' THEN 2
                WHEN 'officer' THEN 3
                WHEN 'secretary' THEN 4
                WHEN 'treasurer' THEN 5
                WHEN 'adviser' THEN 6
                ELSE 100
              END,
              CASE WHEN position_priority = 100 THEN LOWER(TRIM(COALESCE(om.position_title, ''))) ELSE '' END,
              LOWER(u.last_name), LOWER(u.first_name), om.user_id, om.id`,
    [organizationId]
  );
  return rows;
}

async function changeMembershipStatus({ organizationId, membershipId, actorId, status, ipAddress }) {
  if (status !== 'inactive') throw new WorkspaceError('Only deactivation is available from this workspace.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, ['president']);
    await requireActorPermission(connection, actorId, 'organization.membership_manage');
    const [rows] = await connection.execute(
      `SELECT id, user_id, membership_role, membership_status
       FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE`,
      [membershipId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Member not found.', 404);
    const member = rows[0];
    if (member.membership_role === 'president') throw new WorkspaceError('A president cannot be deactivated before a succession process.');
    if (member.membership_status !== 'active') throw new WorkspaceError('This membership is no longer active.', 409);
    await connection.execute(
      "UPDATE organization_members SET membership_status = 'inactive' WHERE id = ?",
      [membershipId]
    );
    await syncOrganizationMemberRole(connection, member.user_id);
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.member.deactivated', targetType: 'organization_membership',
      targetId: membershipId, details: { organizationId, userId: member.user_id }, ipAddress, connection,
    });
    await createNotification({
      userId: member.user_id, type: 'organization_membership', title: 'Organization membership updated',
      message: 'Your membership status in this organization has changed. Contact an organization leader if you have questions.',
      targetType: 'organization', targetId: organizationId, destinationPath: '/student/profile', connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function assignMembershipRole({ organizationId, membershipId, actorId, role, ipAddress }) {
  if (!['member', 'officer'].includes(role)) {
    throw new WorkspaceError('Only the member and officer positions can be assigned here.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, ['president']);
    await requireActorPermission(connection, actorId, 'organization.membership_manage');
    const [rows] = await connection.execute(
      `SELECT id, user_id, membership_role, membership_status
       FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE`,
      [membershipId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Member not found.', 404);
    const target = rows[0];
    if (target.membership_status !== 'active') throw new WorkspaceError('Only active members can be assigned a position.', 409);
    if (Number(target.user_id) === Number(actorId)) throw new WorkspaceError('You cannot change your own organization position.');
    if (target.membership_role === 'president') throw new WorkspaceError('The president position requires a separate succession process.', 409);
    if (target.membership_role === role) throw new WorkspaceError('This member already has that position.', 409);

    await connection.execute(
      'UPDATE organization_members SET membership_role = ? WHERE id = ? AND organization_id = ?',
      [role, membershipId, organizationId]
    );
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.member.role_assigned', targetType: 'organization_membership',
      targetId: membershipId, details: { organizationId, userId: target.user_id, previousRole: target.membership_role, newRole: role },
      ipAddress, connection,
    });
    await createNotification({
      userId: target.user_id, type: 'organization_role', title: 'Organization position updated',
      message: `Your organization position has been updated to ${role}.`,
      targetType: 'organization', targetId: organizationId,
      destinationPath: `/organizations/${organizationId}/workspace`, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getApplications(organizationId, { page = 1, status = 'pending' } = {}) {
  const allowedStatuses = ['pending', 'approved', 'rejected', 'withdrawn'];
  if (!allowedStatuses.includes(status)) throw new WorkspaceError('Choose a valid application status filter.');
  const safeStatus = status;
  const paging = pagination(page);
  const [countRows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM membership_applications WHERE organization_id = ? AND status = ?',
    [organizationId, safeStatus]
  );
  const [rows] = await pool.execute(
    `SELECT ma.id, ma.user_id, ma.message, ma.status, ma.submitted_at, ma.reviewed_at, ma.review_note,
            ma.reviewed_by, COALESCE(u.first_name, 'Deleted user') AS first_name,
            COALESCE(u.last_name, '') AS last_name, u.student_id
     FROM membership_applications ma LEFT JOIN users u ON u.id = ma.user_id
     WHERE ma.organization_id = ? AND ma.status = ?
     ORDER BY ma.submitted_at DESC LIMIT ? OFFSET ?`,
    [organizationId, safeStatus, paging.limit, paging.offset]
  );
  const totalCount = Number(countRows[0].total);
  return { applications: rows, totalCount, status: safeStatus, page: paging.page, totalPages: Math.ceil(totalCount / paging.limit) || 1 };
}

async function updateMembershipApplicationsStatus({ organizationId, actorId, isOpen, ipAddress = null }) {
  const safeOrganizationId = integerId(organizationId);
  const safeActorId = integerId(actorId);
  if (!safeOrganizationId || !safeActorId || typeof isOpen !== 'boolean') {
    throw new WorkspaceError('Choose a valid membership application status.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [organizationRows] = await connection.execute(
      `SELECT id, name, organization_status, membership_applications_open
       FROM organizations WHERE id = ? FOR UPDATE`,
      [safeOrganizationId]
    );
    if (!organizationRows.length || organizationRows[0].organization_status !== 'active') {
      throw new WorkspaceError('Organization not found or inactive.', 404);
    }

    const [membershipRows] = await connection.execute(
      `SELECT om.membership_role, om.membership_status, u.account_status
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.user_id = ? FOR UPDATE`,
      [safeOrganizationId, safeActorId]
    );
    const membership = membershipRows[0];
    if (!membership || membership.membership_status !== 'active' || membership.account_status !== 'active') {
      throw new WorkspaceError('Active organization membership is required.', 403);
    }
    if (membership.membership_role !== 'president') {
      throw new WorkspaceError('Only the organization President or Governor may change application availability.', 403);
    }

    const [permissionRows] = await connection.execute(
      `SELECT id FROM user_permissions
       WHERE user_id = ? AND permission_key = 'organization.membership_manage'
       LIMIT 1 FOR UPDATE`,
      [safeActorId]
    );
    if (!permissionRows.length) {
      throw new WorkspaceError('Your account does not have permission to manage membership applications.', 403);
    }

    const [systemAdminRows] = await connection.execute(
      `SELECT ur.user_id
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? AND r.name = 'system_admin'
       LIMIT 1 FOR UPDATE`,
      [safeActorId]
    );
    if (systemAdminRows.length) {
      throw new WorkspaceError('System Administrators cannot change organization membership application availability.', 403);
    }

    await connection.execute(
      'UPDATE organizations SET membership_applications_open = ? WHERE id = ?',
      [isOpen ? 1 : 0, safeOrganizationId]
    );
    await logAuditEvent({
      actorUserId: safeActorId,
      action: `organization.membership_applications.${isOpen ? 'opened' : 'closed'}`,
      targetType: 'organization',
      targetId: safeOrganizationId,
      details: { organizationName: organizationRows[0].name },
      ipAddress,
      connection,
    });
    await connection.commit();
    return { isOpen };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function reviewApplication({ organizationId, applicationId, actorId, decision, reviewNote, ipAddress }) {
  if (!['approved', 'rejected'].includes(decision)) throw new WorkspaceError('Choose an approval or rejection decision.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, ['president']);
    await requireActorPermission(connection, actorId, 'organization.membership_manage');
    const [rows] = await connection.execute(
      `SELECT ma.id, ma.user_id, ma.status, o.name AS organization_name
       FROM membership_applications ma INNER JOIN organizations o ON o.id = ma.organization_id
       WHERE ma.id = ? AND ma.organization_id = ? FOR UPDATE`,
      [applicationId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Application not found.', 404);
    const application = rows[0];
    if (application.status !== 'pending') throw new WorkspaceError('This application has already been reviewed.', 409);
    if (decision === 'approved') {
      const [userRows] = await connection.execute(
        "SELECT id FROM users WHERE id = ? AND account_status = 'active' FOR UPDATE",
        [application.user_id]
      );
      if (!userRows.length) throw new WorkspaceError('The applicant account is no longer eligible.', 409);
      const [members] = await connection.execute(
        'SELECT id, membership_status FROM organization_members WHERE organization_id = ? AND user_id = ? FOR UPDATE',
        [organizationId, application.user_id]
      );
      if (members.some((row) => row.membership_status === 'active')) {
        throw new WorkspaceError('The applicant is already an active member.', 409);
      }
      if (members.length) {
        await connection.execute(
          `UPDATE organization_members
           SET membership_role = 'member', membership_status = 'active', joined_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [members[0].id]
        );
      } else {
        await connection.execute(
          `INSERT INTO organization_members (organization_id, user_id, membership_role, membership_status, joined_at)
           VALUES (?, ?, 'member', 'active', CURRENT_TIMESTAMP)`,
          [organizationId, application.user_id]
        );
      }
      await syncOrganizationMemberRole(connection, application.user_id);
    }
    await connection.execute(
      `UPDATE membership_applications
       SET status = ?, reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ?, review_note = ?
       WHERE id = ? AND organization_id = ? AND status = 'pending'`,
      [decision, actorId, reviewNote ? reviewNote.trim().slice(0, 2000) : null, applicationId, organizationId]
    );
    await createNotification({
      userId: application.user_id, type: 'membership_application',
      title: decision === 'approved' ? `Application approved: ${application.organization_name}` : `Application update: ${application.organization_name}`,
      message: decision === 'approved'
        ? `Your membership application to ${application.organization_name} was approved.`
        : `Your membership application to ${application.organization_name} was not approved.`,
      targetType: 'organization', targetId: organizationId, connection,
      destinationPath: '/student/membership-applications',
      dedupeKey: `membership-application:${applicationId}:reviewed:${application.user_id}`,
    });
    await logAuditEvent({
      actorUserId: actorId, action: `organization.application.${decision}`,
      targetType: 'membership_application', targetId: applicationId,
      details: { organizationId, applicantUserId: application.user_id }, ipAddress, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function canSeeLeadershipDocuments(membershipRole) {
  return LEADERSHIP_ROLES.includes(membershipRole);
}

async function listDocuments(organizationId, membershipRole) {
  const [rows] = await pool.execute(
    `SELECT d.id, d.category, d.original_filename, d.mime_type, d.file_size, d.visibility, d.description,
            d.created_at, d.updated_at, CONCAT(u.first_name, ' ', u.last_name) AS uploader_name
     FROM organization_documents d LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.organization_id = ? AND d.archived_at IS NULL
       AND (d.visibility = 'organization' OR ? = 1)
     ORDER BY d.updated_at DESC LIMIT 100`,
    [organizationId, canSeeLeadershipDocuments(membershipRole) ? 1 : 0]
  );
  return rows;
}

async function listPublicOrganizationDocuments(organizationId) {
  const [rows] = await pool.execute(
    `SELECT d.id, d.category, d.original_filename, d.mime_type, d.file_size,
            d.description, d.created_at, d.updated_at,
            CONCAT(u.first_name, ' ', u.last_name) AS uploader_name
     FROM organization_documents d
     INNER JOIN organizations o ON o.id = d.organization_id
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.organization_id = ? AND o.organization_status = 'active'
       AND d.archived_at IS NULL AND d.visibility = 'organization'
       AND d.category IN ('treasurer_files', 'legislative_files', 'secretary_files')
     ORDER BY d.created_at DESC
     LIMIT 200`,
    [organizationId]
  );
  return rows;
}

function organizationDocumentId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function removeStoredFile(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[documents] Failed to remove a rejected upload file.', error);
    }
  }
}

async function storeDocument({ organizationId, actorId, file, values, ipAddress }) {
  const extension = path.extname(file.originalname).toLowerCase();
  const expectedMimeType = DOCUMENT_TYPES[extension];
  const storedFilename = `${randomUUID()}${extension}`;
  const storageDirectory = loadConfig().documents.storagePath;
  const finalPath = path.join(storageDirectory, storedFilename);
  let connection;
  try {
    const content = await fs.readFile(file.path);
    if (
      !expectedMimeType
      || file.mimetype !== expectedMimeType
      || !isValidDocumentContent(extension, content)
    ) {
      throw new WorkspaceError('Upload a valid PDF, PNG, JPEG, DOC, DOCX, XLS, or XLSX file.', 400);
    }
    const category = typeof values.category === 'string' ? values.category.trim() : '';
    if (!DOCUMENT_CATEGORIES.some((item) => item.value === category)) {
      throw new WorkspaceError('Choose a valid document category.');
    }
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [membershipRows] = await connection.execute(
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
    if (!membershipRows.length) throw new WorkspaceError('Organization membership is no longer active.', 403);
    await requireActorPermission(connection, actorId, 'organization.document_view');
    await requireActorPermission(connection, actorId, 'organization.document_upload');
    await fs.rename(file.path, finalPath);
    const [result] = await connection.execute(
      `INSERT INTO organization_documents
       (organization_id, uploaded_by, original_filename, stored_filename, mime_type, file_size, visibility, category, description)
       VALUES (?, ?, ?, ?, ?, ?, 'organization', ?, ?)`,
      [
        organizationId, actorId, path.posix.basename(file.originalname.replace(/\\/g, '/')).slice(0, 255), storedFilename,
        expectedMimeType, file.size, category,
        typeof values.description === 'string' ? values.description.trim().slice(0, 1000) || null : null,
      ]
    );
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.document.uploaded', targetType: 'organization_document',
      targetId: result.insertId, details: { organizationId, category, visibility: 'organization' }, ipAddress, connection,
    });
    await connection.commit();
    return result.insertId;
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('[documents] Failed to roll back a rejected upload transaction.', rollbackError);
      }
    }
    await removeStoredFile(file.path);
    await removeStoredFile(finalPath);
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

async function getDocumentForDownload(organizationId, documentId, membershipRole) {
  const [rows] = await pool.execute(
    `SELECT id, category, original_filename, stored_filename, mime_type
     FROM organization_documents
     WHERE id = ? AND organization_id = ? AND archived_at IS NULL
       AND (visibility = 'organization' OR ? = 1)
     LIMIT 1`,
    [documentId, organizationId, canSeeLeadershipDocuments(membershipRole) ? 1 : 0]
  );
  if (!rows.length) return null;
  const filePath = await resolveStoredDocumentPath(rows[0].stored_filename, rows[0].original_filename);
  return { ...rows[0], filePath };
}

async function getPublicOrganizationDocument(organizationId, documentId) {
  const safeOrganizationId = organizationDocumentId(organizationId);
  const safeDocumentId = organizationDocumentId(documentId);
  if (!safeOrganizationId || !safeDocumentId) return null;
  const [rows] = await pool.execute(
    `SELECT d.id, d.category, d.original_filename, d.stored_filename, d.mime_type, d.file_size,
            d.description, d.created_at, CONCAT(u.first_name, ' ', u.last_name) AS uploader_name
     FROM organization_documents d
     INNER JOIN organizations o ON o.id = d.organization_id
     LEFT JOIN users u ON u.id = d.uploaded_by
     WHERE d.id = ? AND d.organization_id = ? AND o.organization_status = 'active'
       AND d.archived_at IS NULL AND d.visibility = 'organization'
       AND d.category IN ('treasurer_files', 'legislative_files', 'secretary_files')
     LIMIT 1`,
    [safeDocumentId, safeOrganizationId]
  );
  if (!rows.length) return null;
  return {
    ...rows[0],
    filePath: await resolveStoredDocumentPath(rows[0].stored_filename, rows[0].original_filename),
  };
}

async function archiveDocument({ organizationId, documentId, actorId, ipAddress }) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, LEADERSHIP_ROLES);
    await requireActorPermission(connection, actorId, 'organization.document_view');
    await requireActorPermission(connection, actorId, 'organization.document_manage');
    const [rows] = await connection.execute(
      `SELECT id FROM organization_documents
       WHERE id = ? AND organization_id = ? AND archived_at IS NULL FOR UPDATE`,
      [documentId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Document not found.', 404);
    const [eventReferences] = await connection.execute(
      `SELECT event_id FROM event_approved_proposal_documents
       WHERE document_id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [documentId, organizationId]
    );
    if (eventReferences.length) {
      throw new WorkspaceError('This document is linked to an event publication record and cannot be archived.', 409);
    }
    await connection.execute(
      'UPDATE organization_documents SET archived_at = CURRENT_TIMESTAMP WHERE id = ? AND organization_id = ?',
      [documentId, organizationId]
    );
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.document.archived', targetType: 'organization_document',
      targetId: documentId, details: { organizationId }, ipAddress, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function removeStoredDocument(filePath) {
  await fs.unlink(filePath);
}

module.exports = {
  WorkspaceError,
  getDashboard,
  getMembers,
  getPublicOrganizationMembers,
  changeMembershipStatus,
  assignMembershipRole,
  getApplications,
  updateMembershipApplicationsStatus,
  reviewApplication,
  listDocuments,
  listPublicOrganizationDocuments,
  getPublicOrganizationDocument,
  storeDocument,
  getDocumentForDownload,
  archiveDocument,
  removeStoredDocument,
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
};

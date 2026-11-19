const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { pool } = require('../config/database');
const { normalizePageSize } = require('../utils/pagination');
const { loadConfig } = require('../config/env');
const { logAuditEvent } = require('./audit.service');
const { createNotification } = require('./notification.service');
const { toSqlDateTime } = require('../utils/organization-validation');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { shiftCalendarMonth } = require('../utils/calendar');
const {
  DOCUMENT_TYPES,
  isValidDocumentContent,
  resolveStoredDocumentPath: resolveDocumentFilePath,
  safeFilename,
} = require('../utils/document-files');

const LEADERSHIP_ROLES = ['officer', 'president'];
const ORGANIZATION_OFFICER_ROLES = [...LEADERSHIP_ROLES, 'vice_president', 'secretary', 'treasurer'];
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
  {
    value: 'treasurer_files',
    label: 'Treasurer Files',
    positions: [
      { label: 'Executive Secretary', titles: ['executive secretary'] },
      { label: 'Chief Finance Officer', titles: ['chief finance officer'] },
    ],
  },
  {
    value: 'legislative_files',
    label: 'Legislative Files',
    positions: [{
      label: 'VP for Internal Affairs',
      titles: ['vp for internal affairs', 'vice president for internal affairs'],
    }],
  },
  {
    value: 'secretary_files',
    label: 'Secretary Files',
    positions: [{ label: 'Secretary', titles: ['secretary'] }],
  },
]);

class WorkspaceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'WorkspaceError';
    this.status = status;
  }
}

function normalizePositionTitle(positionTitle) {
  return typeof positionTitle === 'string'
    ? positionTitle.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    : '';
}

function getDocumentUploadCategories(positionTitle) {
  const normalizedPosition = normalizePositionTitle(positionTitle);
  return DOCUMENT_CATEGORIES
    .filter(({ positions }) => positions.some(({ titles }) => titles.includes(normalizedPosition)))
    .map(({ value, label, positions }) => ({
      value,
      label,
      authorizedPositions: positions.map(({ label: positionLabel }) => positionLabel),
    }));
}

function isDocumentUploadPositionAllowed(positionTitle, categoryValue) {
  const normalizedPosition = normalizePositionTitle(positionTitle);
  return DOCUMENT_CATEGORIES.some((category) =>
    category.value === categoryValue
      && category.positions.some(({ titles }) => titles.includes(normalizedPosition))
  );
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
  const isMember = membershipRole === 'member';
  const permissionSet = new Set(permissions);
  const canManageMembers = membershipRole === 'president' && permissionSet.has('organization.membership_manage');
  const canViewTasks = LEADERSHIP_ROLES.includes(membershipRole) || permissionSet.has('organization.task_view');
  const canViewDocuments = ORGANIZATION_OFFICER_ROLES.includes(membershipRole)
    || permissionSet.has('organization.document_view');
  const documentVisibility = canSeeLeadershipDocuments(membershipRole) ? 1 : 0;
  const emptyCount = Promise.resolve([[{ count: 0 }]]);
  const emptyRows = Promise.resolve([[]]);
  const queries = [
    pool.execute("SELECT COUNT(*) AS count FROM organization_members WHERE organization_id = ? AND membership_status = 'active'", [organizationId]),
    canManageMembers
      ? pool.execute("SELECT COUNT(*) AS count FROM membership_applications WHERE organization_id = ? AND status = 'pending'", [organizationId])
      : emptyCount,
    pool.execute(`SELECT COUNT(*) AS count FROM events e
      WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
        AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
        AND e.end_at >= CURRENT_TIMESTAMP`, [organizationId]),
    canViewTasks ? pool.execute(
      `SELECT COUNT(*) AS count FROM organization_tasks
       WHERE organization_id = ? AND status IN ('todo', 'in_progress', 'pending_verification', 'needs_more_work')
         AND (? = 0 OR assigned_to = ?)`,
      [organizationId, isMember ? 1 : 0, userId]
    ) : emptyCount,
    canViewDocuments ? pool.execute(
      `SELECT COUNT(*) AS count FROM organization_documents
       WHERE organization_id = ? AND archived_at IS NULL AND (visibility = 'organization' OR ? = 1)`,
      [organizationId, documentVisibility]
    ) : emptyCount,
    pool.execute(
      `SELECT e.id, e.title, e.poster_path, e.start_at, e.end_at, e.status
       FROM events e WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
         AND e.end_at >= CURRENT_TIMESTAMP
       ORDER BY e.start_at ASC LIMIT 5`,
      [organizationId]
    ),
    canViewTasks ? pool.execute(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at,
              CONCAT(u.first_name, ' ', u.last_name) AS assignee_name,
              CONCAT(ab.first_name, ' ', ab.last_name) AS assigned_by_name
       FROM organization_tasks t LEFT JOIN users u ON u.id = t.assigned_to
       LEFT JOIN users ab ON ab.id = t.assigned_by
       WHERE t.organization_id = ? AND t.status IN ('todo', 'in_progress', 'pending_verification', 'needs_more_work')
         AND (? = 0 OR t.assigned_to = ?)
       ORDER BY t.due_at IS NULL, t.due_at ASC, t.updated_at DESC LIMIT 5`,
      [organizationId, isMember ? 1 : 0, userId]
    ) : emptyRows,
    canViewDocuments ? pool.execute(
      `SELECT id, original_filename, visibility, updated_at
       FROM organization_documents WHERE organization_id = ? AND archived_at IS NULL
         AND (visibility = 'organization' OR ? = 1)
       ORDER BY updated_at DESC LIMIT 5`,
      [organizationId, documentVisibility]
    ) : emptyRows,
    canViewTasks ? pool.execute(
      `SELECT t.id, t.title, t.status, t.priority, t.due_at,
              CONCAT(ab.first_name, ' ', ab.last_name) AS assigned_by_name
       FROM organization_tasks t LEFT JOIN users ab ON ab.id = t.assigned_by
       WHERE t.organization_id = ? AND t.assigned_to = ?
         AND t.status IN ('todo', 'in_progress', 'pending_verification', 'needs_more_work')
       ORDER BY t.due_at IS NULL, t.due_at ASC, t.updated_at DESC LIMIT 5`,
      [organizationId, userId]
    ) : emptyRows,
  ];
  const results = await Promise.all(queries);
  const count = (index) => Number(results[index][0][0].count);
  return {
    counts: {
      activeMembers: count(0),
      pendingApplications: count(1),
      upcomingActivities: count(2),
      openTasks: count(3),
      documents: count(4),
    },
    upcomingActivities: results[5][0],
    recentTasks: results[6][0],
    recentDocuments: results[7][0],
    myOpenTasks: results[8][0],
  };
}

async function getMembers(organizationId, {
  page = 1,
  pageSize = 20,
  keyword = '',
  membershipRole = '',
  membershipStatus = '',
} = {}) {
  const safePageSize = normalizePageSize(pageSize, 20);
  const paging = pagination(page, safePageSize);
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
  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM organization_members om INNER JOIN users u ON u.id = om.user_id WHERE ${where}`,
    params
  );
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
              LOWER(u.last_name), LOWER(u.first_name), om.user_id, om.id
     LIMIT ? OFFSET ?`,
    [...params, paging.limit, paging.offset]
  );
  const totalCount = Number(countRows[0].total);
  return {
    members: rows,
    totalCount,
    page: paging.page,
    pageSize: paging.limit,
    totalPages: Math.ceil(totalCount / paging.limit) || 1,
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
    await requireActorRole(connection, organizationId, actorId, LEADERSHIP_ROLES);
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

async function getProposal(organizationId, proposalId) {
  const [rows] = await pool.execute(
    `SELECT p.*, ap.name AS academic_period_name,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name
     FROM event_proposals p LEFT JOIN users u ON u.id = p.created_by
     LEFT JOIN academic_periods ap ON ap.id = p.academic_period_id
     WHERE p.id = ? AND p.organization_id = ? AND p.deleted_at IS NULL LIMIT 1`,
    [proposalId, organizationId]
  );
  if (!rows.length) return null;
  const [history] = await pool.execute(
    `SELECT h.action, h.stage_key, h.actor_role, h.comment, h.previous_status, h.new_status, h.created_at,
            CONCAT(u.first_name, ' ', u.last_name) AS actor_name
     FROM proposal_review_history h LEFT JOIN users u ON u.id = h.actor_user_id
     WHERE h.proposal_id = ? AND h.organization_id = ?
     ORDER BY h.created_at DESC LIMIT 50`,
    [proposalId, organizationId]
  );
  const [participants] = await pool.execute(
    `SELECT o.id, o.name, o.organization_code
     FROM event_proposal_participants ep
     INNER JOIN organizations o ON o.id = ep.organization_id
     WHERE ep.proposal_id = ? ORDER BY o.name`,
    [proposalId]
  );
  return { proposal: rows[0], history, participants };
}

async function getTaskCalendarEntries(organizationId, {
  month,
  status = '',
  priority = '',
  assignee = '',
  membershipRole = '',
  userId = null,
} = {}) {
  if (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new WorkspaceError('Choose a valid calendar month.');
  }
  if (status && !['todo', 'in_progress', 'pending_verification', 'verified_complete', 'needs_more_work', 'completed', 'cancelled'].includes(status)) {
    throw new WorkspaceError('Choose a valid task status filter.');
  }
  if (priority && !['low', 'normal', 'high', 'urgent'].includes(priority)) {
    throw new WorkspaceError('Choose a valid task priority filter.');
  }
  const assigneeId = assignee && integerId(assignee);
  if (assignee && !assigneeId) throw new WorkspaceError('Choose a valid task assignee filter.');

  const nextMonth = shiftCalendarMonth(month, 1);
  const monthStart = `${month}-01 00:00:00`;
  const nextMonthStart = `${nextMonth}-01 00:00:00`;
  const conditions = [
    't.organization_id = ?',
    't.due_at IS NOT NULL',
    't.due_at >= ?',
    't.due_at < ?',
  ];
  const params = [organizationId, monthStart, nextMonthStart];

  if (membershipRole === 'member') {
    conditions.push('t.assigned_to = ?');
    params.push(userId);
  }
  if (status === 'completed') {
    conditions.push("t.status IN ('completed', 'verified_complete')");
  } else if (status) {
    conditions.push('t.status = ?');
    params.push(status);
  }
  if (assigneeId) {
    conditions.push('t.assigned_to = ?');
    params.push(assigneeId);
  }
  if (priority) {
    conditions.push('t.priority = ?');
    params.push(priority);
  }

  const [rows] = await pool.execute(
    `SELECT t.id, t.title, t.description, t.status, t.priority, t.due_at,
            DATE_FORMAT(t.due_at, '%Y-%m-%d') AS calendar_date,
            CASE WHEN t.status NOT IN ('completed', 'verified_complete', 'cancelled')
                      AND t.due_at < CURRENT_TIMESTAMP THEN 1 ELSE 0 END AS is_overdue,
            t.assigned_to,
            CONCAT(a.first_name, ' ', a.last_name) AS assignee_name,
            am.position_title AS assignee_position_title,
            am.membership_role AS assignee_membership_role,
            CONCAT(ab.first_name, ' ', ab.last_name) AS assigned_by_name,
            CONCAT(r.first_name, ' ', r.last_name) AS reviewer_name,
            e.title AS related_event_title
     FROM organization_tasks t
     LEFT JOIN users a ON a.id = t.assigned_to
     LEFT JOIN organization_members am ON am.organization_id = t.organization_id
       AND am.user_id = t.assigned_to AND am.membership_status = 'active'
     LEFT JOIN users ab ON ab.id = t.assigned_by
     LEFT JOIN users r ON r.id = t.reviewer_id
     LEFT JOIN events e ON e.id = t.event_id AND e.organization_id = t.organization_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY t.due_at ASC, t.priority DESC, t.id ASC`,
    params
  );
  return rows.map((task) => ({
    ...task,
    isOverdue: Boolean(task.is_overdue),
  }));
}

async function getTaskPage(organizationId, {
  page = 1,
  status = '',
  assignee = '',
  priority = '',
  search = '',
  overdue = '',
  membershipRole = '',
  userId = null,
} = {}) {
  const paging = pagination(page);
  const conditions = ['t.organization_id = ?'];
  const params = [organizationId];
  if (status && !['todo', 'in_progress', 'pending_verification', 'verified_complete', 'needs_more_work', 'completed', 'cancelled'].includes(status)) {
    throw new WorkspaceError('Choose a valid task status filter.');
  }
  if (priority && !['low', 'normal', 'high', 'urgent'].includes(priority)) {
    throw new WorkspaceError('Choose a valid task priority filter.');
  }
  const overdueOnly = String(overdue) === '1';
  const taskSearch = typeof search === 'string' ? search.trim().slice(0, 100) : '';
  if (taskSearch) {
    conditions.push('(t.title LIKE ? OR t.description LIKE ?)');
    params.push(`%${taskSearch}%`, `%${taskSearch}%`);
  }
  if (membershipRole === 'member') {
    conditions.push('t.assigned_to = ?');
    params.push(userId);
  }
  if (status === 'completed') {
    conditions.push("t.status IN ('completed', 'verified_complete')");
  } else if (['todo', 'in_progress', 'pending_verification', 'verified_complete', 'needs_more_work', 'cancelled'].includes(status)) {
    conditions.push('t.status = ?');
    params.push(status);
  }
  const assigneeId = assignee && integerId(assignee);
  if (assignee && !assigneeId) throw new WorkspaceError('Choose a valid task assignee filter.');
  if (assigneeId) {
    conditions.push('t.assigned_to = ?');
    params.push(assigneeId);
  }
  if (['low', 'normal', 'high', 'urgent'].includes(priority)) {
    conditions.push('t.priority = ?');
    params.push(priority);
  }
  if (overdueOnly) {
    conditions.push("t.status NOT IN ('completed', 'verified_complete', 'cancelled') AND t.due_at IS NOT NULL AND t.due_at < CURRENT_TIMESTAMP");
  }
  const where = conditions.join(' AND ');
  const [countRows] = await pool.execute(`SELECT COUNT(*) AS total FROM organization_tasks t WHERE ${where}`, params);
  const summaryConditions = ['organization_id = ?'];
  const summaryParams = [userId, organizationId];
  if (membershipRole === 'member') {
    summaryConditions.push('assigned_to = ?');
    summaryParams.push(userId);
  }
  const [summaryRows] = await pool.execute(
    `SELECT COUNT(*) AS all_tasks,
            SUM(assigned_to = ?) AS my_tasks,
            SUM(status = 'pending_verification') AS for_review,
            SUM(status NOT IN ('completed', 'verified_complete', 'cancelled')
                AND due_at IS NOT NULL AND due_at < CURRENT_TIMESTAMP) AS overdue
     FROM organization_tasks WHERE ${summaryConditions.join(' AND ')}`,
    summaryParams
  );
  const [tasks] = await pool.execute(
    `SELECT t.*, CONCAT(a.first_name, ' ', a.last_name) AS assignee_name,
            CONCAT(c.first_name, ' ', c.last_name) AS creator_name,
            CONCAT(ab.first_name, ' ', ab.last_name) AS assigned_by_name,
            CONCAT(r.first_name, ' ', r.last_name) AS reviewer_name,
            CONCAT(v.first_name, ' ', v.last_name) AS verified_by_name,
            e.title AS related_event_title
     FROM organization_tasks t
     LEFT JOIN users a ON a.id = t.assigned_to
     LEFT JOIN users c ON c.id = t.created_by
     LEFT JOIN users ab ON ab.id = t.assigned_by
     LEFT JOIN users r ON r.id = t.reviewer_id
     LEFT JOIN users v ON v.id = t.verified_by
     LEFT JOIN events e ON e.id = t.event_id AND e.organization_id = t.organization_id
     WHERE ${where} ORDER BY t.due_at IS NULL, t.due_at, t.updated_at DESC
     LIMIT ? OFFSET ?`,
    [...params, paging.limit, paging.offset]
  );
  if (tasks.length) {
    const taskIds = tasks.map(({ id }) => Number(id));
    const placeholders = taskIds.map(() => '?').join(', ');
    const [historyRows] = await pool.execute(
      `SELECT h.id, h.task_id, h.actor_user_id, h.event_type, h.submission_version, h.note,
              h.revision_reason, h.previous_status, h.new_status, h.created_at,
              CONCAT(u.first_name, ' ', u.last_name) AS actor_name,
              a.id AS attachment_id, a.original_filename, a.mime_type, a.file_size
       FROM organization_task_history h
       LEFT JOIN users u ON u.id = h.actor_user_id
       LEFT JOIN organization_task_attachments a ON a.history_id = h.id
       WHERE h.organization_id = ? AND h.task_id IN (${placeholders})
       ORDER BY h.created_at, h.id, a.id`,
      [organizationId, ...taskIds]
    );
    const historyByTask = new Map();
    for (const row of historyRows) {
      const taskKey = Number(row.task_id);
      if (!historyByTask.has(taskKey)) historyByTask.set(taskKey, new Map());
      const historyById = historyByTask.get(taskKey);
      if (!historyById.has(Number(row.id))) {
        historyById.set(Number(row.id), {
          ...row,
          attachments: [],
        });
      }
      if (row.attachment_id) {
        historyById.get(Number(row.id)).attachments.push({
          id: row.attachment_id,
          original_filename: row.original_filename,
          mime_type: row.mime_type,
          file_size: row.file_size,
        });
      }
    }
    for (const task of tasks) {
      task.completionHistory = [...(historyByTask.get(Number(task.id))?.values() || [])];
    }
  } else {
    tasks.forEach((task) => { task.completionHistory = []; });
  }
  const [members] = await pool.execute(
    `SELECT om.user_id, om.membership_role, u.first_name, u.last_name
     FROM organization_members om INNER JOIN users u ON u.id = om.user_id
     WHERE om.organization_id = ? AND om.membership_status = 'active' AND u.account_status = 'active'
     ORDER BY u.last_name, u.first_name`,
    [organizationId]
  );
  const [events] = await pool.execute(
    `SELECT id, title FROM events
     WHERE organization_id = ? AND deleted_at IS NULL
     ORDER BY start_at DESC, title`,
    [organizationId]
  );
  const totalCount = Number(countRows[0].total);
  return {
    tasks,
    members,
    events,
    totalCount,
    page: paging.page,
    totalPages: Math.ceil(totalCount / paging.limit) || 1,
    filters: { status, assignee, priority, search: taskSearch, overdue: overdueOnly ? '1' : '' },
    taskOverview: {
      all: Number(summaryRows[0]?.all_tasks || 0),
      forReview: Number(summaryRows[0]?.for_review || 0),
      overdue: Number(summaryRows[0]?.overdue || 0),
      myTasks: Number(summaryRows[0]?.my_tasks || 0),
    },
  };
}

async function saveTask({ organizationId, actorId, values, ipAddress, files = [] }) {
  const connection = await pool.getConnection();
  const movedFiles = [];
  const temporaryFiles = files.map((file) => file.path).filter(Boolean);
  let transactionCommitted = false;
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, LEADERSHIP_ROLES);
    const assignedTo = integerId(values.assignedTo);
    if (!assignedTo) throw new WorkspaceError('Choose an assignee for this task.');
    const [eligible] = await connection.execute(
      `SELECT om.user_id FROM organization_members om INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.user_id = ?
         AND om.membership_status = 'active' AND u.account_status = 'active'`,
      [organizationId, assignedTo]
    );
    if (!eligible.length) throw new WorkspaceError('Tasks can only be assigned to an active member of this organization.', 400);

    const reviewerId = integerId(values.reviewerId) || Number(actorId);
    if (reviewerId === assignedTo) throw new WorkspaceError('The assignee cannot review their own work.');
    const [eligibleReviewers] = await connection.execute(
      `SELECT om.user_id FROM organization_members om INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.user_id = ?
         AND om.membership_status = 'active' AND u.account_status = 'active'
         AND om.membership_role IN ('officer', 'president')`,
      [organizationId, reviewerId]
    );
    if (!eligibleReviewers.length) {
      throw new WorkspaceError('Choose an active organization officer or president as the reviewer.');
    }

    const priority = values.priority === 'medium' ? 'normal' : values.priority;
    if (!['low', 'normal', 'high', 'urgent'].includes(priority)) {
      throw new WorkspaceError('Choose a valid task priority.');
    }
    let eventId = null;
    if (values.eventId) {
      eventId = integerId(values.eventId);
      if (!eventId) throw new WorkspaceError('Choose a valid related event.', 400);
      const [eligibleEvents] = await connection.execute(
        'SELECT id FROM events WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE',
        [eventId, organizationId]
      );
      if (!eligibleEvents.length) throw new WorkspaceError('Related events must belong to this organization.', 400);
    }
    const [result] = await connection.execute(
      `INSERT INTO organization_tasks
       (organization_id, title, description, assigned_to, created_by, assigned_by, reviewer_id, due_at, priority, event_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [organizationId, values.title, values.description || null, assignedTo, actorId, actorId,
        reviewerId, toSqlDateTime(values.dueAt), priority, eventId]
    );
    await recordTaskHistory(connection, {
      organizationId,
      taskId: result.insertId,
      actorId,
      eventType: 'created',
      previousStatus: null,
      newStatus: 'todo',
      note: 'Task created and assigned.',
      files,
      movedFiles,
    });
    if (assignedTo && assignedTo !== Number(actorId)) {
      await createNotification({
        userId: assignedTo, type: 'organization_task', title: 'You were assigned an organization task',
        message: values.title, targetType: 'organization', targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/my-tasks`, connection,
      });
    }
    if (reviewerId !== Number(actorId) && reviewerId !== assignedTo) {
      await createNotification({
        userId: reviewerId,
        type: 'organization_task',
        title: 'You are the reviewer for an organization task',
        message: values.title,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/tasks`,
        connection,
      });
    }
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.task.created', targetType: 'organization_task',
      targetId: result.insertId, details: { organizationId, assignedTo, reviewerId, eventId }, ipAddress, connection,
    });
    await connection.commit();
    transactionCommitted = true;
    return result.insertId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
    await removeTaskFiles(temporaryFiles);
    if (!transactionCommitted) await removeTaskFiles(movedFiles);
  }
}

async function recordTaskHistory(connection, {
  organizationId,
  taskId,
  actorId,
  eventType,
  submissionVersion = null,
  note = null,
  revisionReason = null,
  previousStatus = null,
  newStatus = null,
  files = [],
  movedFiles,
}) {
  if (files.length > 5) throw new WorkspaceError('Upload no more than 5 supporting files.', 400);
  const [result] = await connection.execute(
    `INSERT INTO organization_task_history
     (organization_id, task_id, actor_user_id, event_type, submission_version,
      note, revision_reason, previous_status, new_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [organizationId, taskId, actorId, eventType, submissionVersion, note, revisionReason, previousStatus, newStatus]
  );
  if (!files.length) return result.insertId;

  const storagePath = loadConfig().documents.storagePath;
  for (const file of files) {
    const extension = path.extname(file.originalname || '').toLowerCase();
    if (DOCUMENT_TYPES[extension] !== file.mimetype) {
      throw new WorkspaceError('Upload a supported document with a matching file type.', 400);
    }
    const content = await fs.readFile(file.path);
    if (!isValidDocumentContent(extension, content)) {
      throw new WorkspaceError(`The uploaded file "${safeFilename(file.originalname)}" is invalid or corrupted.`, 400);
    }
    const storedFilename = `${randomUUID()}${extension}`;
    const destination = path.join(storagePath, storedFilename);
    await fs.rename(file.path, destination);
    movedFiles.push(destination);
    await connection.execute(
      `INSERT INTO organization_task_attachments
       (history_id, stored_filename, original_filename, mime_type, file_size)
       VALUES (?, ?, ?, ?, ?)`,
      [result.insertId, storedFilename, safeFilename(file.originalname).slice(0, 255), file.mimetype, content.length]
    );
  }
  return result.insertId;
}

async function removeTaskFiles(paths) {
  for (const filePath of paths) {
    try {
      await fs.unlink(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

async function deleteTask({ organizationId, taskId, actorId, ipAddress }) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await requireActorRole(connection, organizationId, actorId, LEADERSHIP_ROLES);
    const [rows] = await connection.execute(
      'SELECT * FROM organization_tasks WHERE id = ? AND organization_id = ? FOR UPDATE',
      [taskId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Task not found.', 404);
    const task = rows[0];
    if (Number(task.assigned_by || task.created_by) !== Number(actorId)) {
      throw new WorkspaceError('Only the original task assigner can cancel this task.', 403);
    }
    if (['completed', 'verified_complete', 'cancelled'].includes(task.status)) {
      throw new WorkspaceError('Completed or cancelled tasks cannot be cancelled again.', 409);
    }
    const [cancelResult] = await connection.execute(
      `UPDATE organization_tasks SET status = 'cancelled'
       WHERE id = ? AND organization_id = ? AND status = ?`,
      [taskId, organizationId, task.status]
    );
    if (cancelResult.affectedRows !== 1) throw new WorkspaceError('The task changed before it could be cancelled. Refresh and try again.', 409);
    await recordTaskHistory(connection, {
      organizationId,
      taskId,
      actorId,
      eventType: 'cancelled',
      previousStatus: task.status,
      newStatus: 'cancelled',
      note: 'Task cancelled by its assigner.',
    });
    if (task.assigned_to && Number(task.assigned_to) !== Number(actorId)) {
      await createNotification({
        userId: task.assigned_to,
        type: 'organization_task',
        title: 'An assigned task was cancelled',
        message: task.title,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/my-tasks`,
        connection,
      });
    }
    await logAuditEvent({
      actorUserId: actorId, action: 'organization.task.cancelled', targetType: 'organization_task',
      targetId: taskId, details: { organizationId, title: task.title }, ipAddress, connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getTaskAttachment({ organizationId, taskId, historyId, attachmentId, actorId }) {
  const [rows] = await pool.execute(
    `SELECT a.stored_filename, a.original_filename, a.mime_type, t.assigned_to, t.reviewer_id,
            t.assigned_by, t.created_by, om.membership_role
     FROM organization_task_attachments a
     INNER JOIN organization_task_history h ON h.id = a.history_id
     INNER JOIN organization_tasks t ON t.id = h.task_id
     INNER JOIN organization_members om ON om.organization_id = t.organization_id
       AND om.user_id = ? AND om.membership_status = 'active'
     INNER JOIN users u ON u.id = om.user_id AND u.account_status = 'active'
     WHERE t.organization_id = ? AND t.id = ? AND h.id = ? AND a.id = ?
     LIMIT 1`,
    [actorId, organizationId, taskId, historyId, attachmentId]
  );
  if (!rows.length) throw new WorkspaceError('Task attachment not found.', 404);
  const attachment = rows[0];
  const isParticipant = [attachment.assigned_to, attachment.reviewer_id, attachment.assigned_by, attachment.created_by]
    .some((userId) => userId && Number(userId) === Number(actorId));
  const canViewAllTasks = LEADERSHIP_ROLES.includes(attachment.membership_role);
  if (!isParticipant && !canViewAllTasks) {
    await requireActorPermission(pool, actorId, 'organization.task_view');
  }
  return {
    ...attachment,
    filePath: await resolveStoredDocumentPath(attachment.stored_filename, attachment.original_filename),
  };
}

async function updateTask({ organizationId, taskId, actorId, input, assignedTaskOnly = false, ipAddress, files = [] }) {
  const connection = await pool.getConnection();
  const movedFiles = [];
  const temporaryFiles = files.map((file) => file.path).filter(Boolean);
  let transactionCommitted = false;
  try {
    await connection.beginTransaction();
    const currentRole = await requireActorRole(connection, organizationId, actorId, ['member', ...LEADERSHIP_ROLES, 'adviser']);
    const [rows] = await connection.execute(
      'SELECT * FROM organization_tasks WHERE id = ? AND organization_id = ? FOR UPDATE',
      [taskId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Task not found.', 404);
    const task = rows[0];
    const isLeadership = LEADERSHIP_ROLES.includes(currentRole.membership_role);
    const originalAssignerId = Number(task.assigned_by || task.created_by || 0);
    const isOriginalAssigner = originalAssignerId === Number(actorId);
    const canEditTask = !assignedTaskOnly && isLeadership && isOriginalAssigner;
    if (input.action === 'verify' || input.action === 'return') {
      if (assignedTaskOnly || !isLeadership) {
        throw new WorkspaceError('Only an authorized organization officer can review task completion.', 403);
      }
      if (task.status !== 'pending_verification') {
        throw new WorkspaceError('Only tasks pending review can be reviewed.', 409);
      }
      if (!task.assigned_to) throw new WorkspaceError('This task has no assignee to notify.', 409);
      if (Number(task.assigned_to) === Number(actorId)) {
        throw new WorkspaceError('You cannot review your own task submission.', 403);
      }
      const submissionVersion = Number(task.submission_version || 0);
      if (!Number.isSafeInteger(submissionVersion) || submissionVersion < 1) {
        throw new WorkspaceError('The latest task submission is unavailable for review.', 409);
      }
      const [latestSubmissionRows] = await connection.execute(
        `SELECT submission_version, actor_user_id
         FROM organization_task_history
         WHERE organization_id = ? AND task_id = ?
           AND event_type IN ('submitted', 'resubmitted')
         ORDER BY submission_version DESC, id DESC
         LIMIT 1 FOR UPDATE`,
        [organizationId, taskId]
      );
      if (
        !latestSubmissionRows.length
        || Number(latestSubmissionRows[0].submission_version) !== submissionVersion
        || Number(latestSubmissionRows[0].actor_user_id) !== Number(task.assigned_to)
      ) {
        throw new WorkspaceError('The latest task submission is unavailable for review.', 409);
      }

      let nextStatus;
      let revisionReason = null;
      let revisionFileRequired = false;
      if (input.action === 'verify') {
        nextStatus = 'completed';
      } else {
        revisionReason = typeof input.revisionReason === 'string' ? input.revisionReason.trim() : '';
        if (!revisionReason) throw new WorkspaceError('Provide a reason when returning a task for revision.');
        if (revisionReason.length > 2000) throw new WorkspaceError('The revision reason must be 2,000 characters or fewer.');
        revisionFileRequired = input.requireFile === true || input.requireFile === 'on' || input.requireFile === '1';
        nextStatus = 'needs_more_work';
      }
      await recordTaskHistory(connection, {
        organizationId, taskId, actorId,
        eventType: input.action === 'verify' ? 'approved' : 'revision_requested',
        submissionVersion,
        revisionReason,
        previousStatus: task.status,
        newStatus: nextStatus,
        movedFiles,
      });
      const [reviewUpdate] = await connection.execute(
        `UPDATE organization_tasks
         SET status = ?, verified_by = ?,
             verified_at = CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END,
             revision_reason = ?,
             revision_file_required = ?,
             completed_at = CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE NULL END
         WHERE id = ? AND organization_id = ? AND status = 'pending_verification'
           AND submission_version = ?`,
        [nextStatus, input.action === 'verify' ? actorId : null, nextStatus, revisionReason,
          revisionFileRequired ? 1 : 0, nextStatus, taskId, organizationId, submissionVersion]
      );
      if (reviewUpdate.affectedRows !== 1) {
        throw new WorkspaceError('The task submission changed before it could be reviewed. Refresh and try again.', 409);
      }
      await createNotification({
        userId: task.assigned_to,
        type: 'organization_task',
        title: input.action === 'verify' ? 'Your task completion was approved' : 'Your task needs revision',
        message: input.action === 'verify' ? task.title : `${task.title}: ${revisionReason}`,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/my-tasks`,
        dedupeKey: `organization-task:${taskId}:${input.action}:${submissionVersion}:${task.assigned_to}`,
        connection,
      });
      await logAuditEvent({
        actorUserId: actorId,
        action: input.action === 'verify' ? 'organization.task.approved' : 'organization.task.revision_requested',
        targetType: 'organization_task',
        targetId: taskId,
        details: { organizationId, assignedTo: task.assigned_to, reviewerId: actorId, revisionReason, revisionFileRequired, submissionVersion },
        ipAddress,
        connection,
      });
      await connection.commit();
      transactionCommitted = true;
      return;
    }

    if (assignedTaskOnly) {
      if (Number(task.assigned_to) !== Number(actorId) || currentRole.membership_role === 'adviser') {
        throw new WorkspaceError('Only the assigned member can update this task status.', 403);
      }
      if (!isLeadership) {
        await requireActorPermission(connection, actorId, 'organization.task_view');
      }
    } else if (!canEditTask) {
      throw new WorkspaceError('Only the original task assigner can edit this task.', 403);
    }

    let nextStatus = task.status;
    let assignedTo = task.assigned_to;
    let title = task.title;
    let description = task.description;
    let dueAt = task.due_at;
    let priority = task.priority;
    let eventId = task.event_id || null;
    const assignedBy = task.assigned_by || task.created_by || null;
    let reviewerId = Number(task.reviewer_id || originalAssignerId);
    let submissionVersion = Number(task.submission_version || 0);
    let historyEvent = null;
    let progressNote = null;
    if (assignedTaskOnly) {
      if (input.action === 'submit') {
        const completionNote = typeof input.completionNote === 'string' ? input.completionNote.trim() : '';
        if (completionNote.length > 5000) throw new WorkspaceError('The completion note must be 5,000 characters or fewer.');
        if (!reviewerId || reviewerId === Number(task.assigned_to)) {
          throw new WorkspaceError('Assign a different active organization officer as reviewer before submitting this task.', 409);
        }
        const [eligibleReviewers] = await connection.execute(
          `SELECT om.user_id FROM organization_members om INNER JOIN users u ON u.id = om.user_id
           WHERE om.organization_id = ? AND om.user_id = ?
             AND om.membership_status = 'active' AND u.account_status = 'active'
             AND om.membership_role IN ('officer', 'president')`,
          [organizationId, reviewerId]
        );
        if (!eligibleReviewers.length) {
          throw new WorkspaceError('The assigned reviewer is no longer an active organization officer. Assign another reviewer before submitting.', 409);
        }
        if (task.revision_file_required && files.length === 0) {
          throw new WorkspaceError('The reviewer requested a supporting file. Attach at least one file before resubmitting.');
        }
        if (task.status === 'needs_more_work') {
          if (input.status !== 'in_progress') {
            throw new WorkspaceError('Move the task back to In Progress before resubmitting it for review.', 409);
          }
          progressNote = typeof input.progressNote === 'string' ? input.progressNote.trim() : '';
          if (progressNote.length > 5000) {
            throw new WorkspaceError('The progress note must be 5,000 characters or fewer.');
          }
          const [resumeUpdate] = await connection.execute(
            `UPDATE organization_tasks
             SET status = 'in_progress'
             WHERE id = ? AND organization_id = ? AND status = 'needs_more_work'
               AND submission_version = ?`,
            [taskId, organizationId, submissionVersion]
          );
          if (resumeUpdate.affectedRows !== 1) {
            throw new WorkspaceError('The task changed before it could be resubmitted. Refresh and try again.', 409);
          }
          await recordTaskHistory(connection, {
            organizationId, taskId, actorId,
            eventType: 'progress_saved',
            note: progressNote || 'Corrections saved before resubmission.',
            previousStatus: 'needs_more_work',
            newStatus: 'in_progress',
            movedFiles,
          });
          task.status = 'in_progress';
        }
        if (task.status !== 'in_progress') {
          throw new WorkspaceError('Save progress to move the task to In Progress before submitting it for review.', 409);
        }
        submissionVersion += 1;
        nextStatus = 'pending_verification';
        historyEvent = submissionVersion === 1 ? 'submitted' : 'resubmitted';
      } else {
        if (!['todo', 'in_progress'].includes(input.status)) {
          throw new WorkspaceError('Choose Assigned or In Progress, or submit the task for review.', 403);
        }
        progressNote = typeof input.progressNote === 'string' ? input.progressNote.trim() : '';
        if (progressNote.length > 5000) {
          throw new WorkspaceError('The progress note must be 5,000 characters or fewer.');
        }
        if (!['todo', 'in_progress', 'needs_more_work'].includes(task.status)) {
          throw new WorkspaceError('This task cannot be changed while it is pending review or completed.', 409);
        }
        if (
          (task.status === 'needs_more_work' && input.status !== 'in_progress')
          || (task.status === 'in_progress' && input.status !== 'in_progress')
        ) {
          throw new WorkspaceError('Tasks with requested revisions must return to In Progress; progress cannot be moved backward.', 409);
        }
        nextStatus = input.status;
        historyEvent = 'progress_saved';
      }
    } else if (canEditTask) {
      if (task.status === 'pending_verification') {
        throw new WorkspaceError('Resolve the pending review before editing this task.', 409);
      }
      if (['completed', 'verified_complete', 'cancelled'].includes(task.status)) {
        throw new WorkspaceError('Completed or cancelled tasks cannot be edited.', 409);
      }
      if (input.status === task.status) {
        nextStatus = task.status;
      } else if (input.status === 'cancelled' && !['pending_verification', 'verified_complete', 'completed'].includes(task.status)) {
        nextStatus = 'cancelled';
      } else {
        throw new WorkspaceError('Use the completion verification actions to change task completion status.');
      }
      title = input.title;
      description = input.description || null;
      dueAt = toSqlDateTime(input.dueAt);
      priority = input.priority === 'medium' ? 'normal' : input.priority;
      assignedTo = input.assignedTo ? integerId(input.assignedTo) : null;
      if (input.assignedTo && !assignedTo) throw new WorkspaceError('Choose a valid assignee.');
      reviewerId = integerId(input.reviewerId || task.reviewer_id || originalAssignerId);
      if (!reviewerId) throw new WorkspaceError('Choose an authorized organization officer as reviewer.');
      if (assignedTo && reviewerId === assignedTo) throw new WorkspaceError('The assignee cannot review their own work.');
      const [eligibleReviewers] = await connection.execute(
        `SELECT om.user_id FROM organization_members om INNER JOIN users u ON u.id = om.user_id
         WHERE om.organization_id = ? AND om.user_id = ?
           AND om.membership_status = 'active' AND u.account_status = 'active'
           AND om.membership_role IN ('officer', 'president')`,
        [organizationId, reviewerId]
      );
      if (!eligibleReviewers.length) {
        throw new WorkspaceError('Choose an active organization officer or president as the reviewer.');
      }
      input.reviewerId = reviewerId;
      if (
        Number(assignedTo || 0) !== Number(task.assigned_to || 0)
        && ['verified_complete', 'completed'].includes(task.status)
      ) {
        throw new WorkspaceError('A completed task cannot be reassigned.', 409);
      }
      if (assignedTo && Number(assignedTo) !== Number(task.assigned_to)) {
        const [eligible] = await connection.execute(
          `SELECT om.user_id FROM organization_members om INNER JOIN users u ON u.id = om.user_id
           WHERE om.organization_id = ? AND om.user_id = ?
             AND om.membership_status = 'active' AND u.account_status = 'active'`,
          [organizationId, assignedTo]
        );
        if (!eligible.length) throw new WorkspaceError('Tasks can only be assigned to an active member of this organization.');
      }
      eventId = input.eventId ? integerId(input.eventId) : null;
      if (input.eventId && !eventId) throw new WorkspaceError('Choose a valid related event.');
      if (eventId && Number(eventId) !== Number(task.event_id || 0)) {
        const [eligibleEvents] = await connection.execute(
          'SELECT id FROM events WHERE id = ? AND organization_id = ? AND deleted_at IS NULL FOR UPDATE',
          [eventId, organizationId]
        );
        if (!eligibleEvents.length) throw new WorkspaceError('Related events must belong to this organization.');
      }
    }
    const [taskUpdate] = await connection.execute(
      `UPDATE organization_tasks
       SET title = ?, description = ?, assigned_to = ?, due_at = ?, priority = ?, status = ?, event_id = ?, assigned_by = ?,
           reviewer_id = ?, revision_file_required = CASE WHEN ? = 'pending_verification' THEN 0 ELSE revision_file_required END,
           submission_version = ?, revision_reason = CASE WHEN ? = 'pending_verification' THEN NULL ELSE revision_reason END,
           completed_at = CASE WHEN ? IN ('verified_complete', 'completed') THEN completed_at ELSE NULL END
       WHERE id = ? AND organization_id = ? AND status = ? AND submission_version = ?`,
      [title, description, assignedTo, dueAt, priority, nextStatus, eventId, assignedBy,
        reviewerId,
        nextStatus, submissionVersion, nextStatus, nextStatus, taskId, organizationId, task.status,
        Number(task.submission_version || 0)]
    );
    if (
      taskUpdate.affectedRows !== 1
      && (task.status !== nextStatus || Number(task.submission_version || 0) !== submissionVersion)
    ) {
      throw new WorkspaceError('The task changed before your update was saved. Refresh and try again.', 409);
    }
    if (assignedTaskOnly && historyEvent) {
      await recordTaskHistory(connection, {
        organizationId,
        taskId,
        actorId,
        eventType: historyEvent,
        submissionVersion: historyEvent === 'submitted' || historyEvent === 'resubmitted' ? submissionVersion : null,
        note: historyEvent === 'progress_saved' ? progressNote || null : (input.completionNote || '').trim() || null,
        previousStatus: task.status,
        newStatus: nextStatus,
        files,
        movedFiles,
      });
    }
    if (canEditTask && assignedTo && Number(assignedTo) !== Number(task.assigned_to)) {
      await createNotification({
        userId: assignedTo, type: 'organization_task', title: 'You were assigned an organization task',
        message: title, targetType: 'organization', targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/my-tasks`, connection,
      });
    }
    if (assignedTaskOnly && nextStatus === 'pending_verification') {
      await createNotification({
        userId: reviewerId,
        type: 'organization_task',
        title: 'A task is ready for review',
        message: title,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/tasks`,
        dedupeKey: `organization-task:${taskId}:submission:${submissionVersion}:${reviewerId}`,
        connection,
      });
    }
    const changedFields = [];
    if (task.title !== title) changedFields.push('title');
    if ((task.description || '') !== (description || '')) changedFields.push('description');
    if (Number(task.assigned_to) !== Number(assignedTo)) changedFields.push('assignee');
    if (Number(task.assigned_by || 0) !== Number(assignedBy || 0)) changedFields.push('assigned_by');
    if (Number(task.reviewer_id || 0) !== reviewerId) changedFields.push('reviewer');
    if (task.status !== nextStatus) changedFields.push('status');
    if (task.priority !== priority) changedFields.push('priority');
    if (Number(task.event_id || 0) !== Number(eventId || 0)) changedFields.push('event');
    const dateKey = (value) => {
      if (!value) return '';
      if (!(value instanceof Date)) return String(value).replace('T', ' ').slice(0, 19);
      const pad = (part) => String(part).padStart(2, '0');
      return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
    };
    if (dateKey(task.due_at) !== dateKey(dueAt)) changedFields.push('due_at');
    if (canEditTask && changedFields.includes('reviewer') && reviewerId !== Number(actorId)) {
      await createNotification({
        userId: reviewerId,
        type: 'organization_task',
        title: 'You are the reviewer for an organization task',
        message: title,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/tasks`,
        connection,
      });
    }
    if (
      canEditTask
      && assignedTo
      && Number(assignedTo) !== Number(actorId)
      && ['title', 'due_at', 'priority', 'description'].some((field) => changedFields.includes(field))
    ) {
      await createNotification({
        userId: assignedTo,
        type: 'organization_task',
        title: 'An assigned task was updated',
        message: title,
        targetType: 'organization',
        targetId: organizationId,
        destinationPath: `/organizations/${organizationId}/my-tasks`,
        connection,
      });
    }
    if (changedFields.length > 0) {
      if (canEditTask && historyEvent === null) {
        await recordTaskHistory(connection, {
          organizationId,
          taskId,
          actorId,
          eventType: nextStatus === 'cancelled' ? 'cancelled' : 'details_updated',
          previousStatus: task.status,
          newStatus: nextStatus,
          note: nextStatus === 'cancelled' ? 'Task cancelled by its assigner.' : `Updated: ${changedFields.join(', ')}.`,
        });
      }
      await logAuditEvent({
        actorUserId: actorId, action: 'organization.task.updated', targetType: 'organization_task',
        targetId: taskId,
        details: { organizationId, previousStatus: task.status, newStatus: nextStatus, assignedTo, assignedBy, reviewerId, changedFields },
        ipAddress, connection,
      });
    }
    await connection.commit();
    transactionCommitted = true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
    await removeTaskFiles(temporaryFiles);
    if (!transactionCommitted) await removeTaskFiles(movedFiles);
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
    if (!membershipRows.length) throw new WorkspaceError('Organization membership is no longer active.', 403);
    if (!isDocumentUploadPositionAllowed(membershipRows[0].position_title, category)) {
      throw new WorkspaceError('Your recorded organization position cannot upload to this document category.', 403);
    }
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
    const [rows] = await connection.execute(
      `SELECT id FROM organization_documents
       WHERE id = ? AND organization_id = ? AND archived_at IS NULL FOR UPDATE`,
      [documentId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Document not found.', 404);
    const [references] = await connection.execute(
      `SELECT id FROM proposal_compliance_items
       WHERE document_id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [documentId, organizationId]
    );
    if (references.length) {
      throw new WorkspaceError('This document is linked to proposal compliance history and cannot be archived.', 409);
    }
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
  getProposal,
  getTaskPage,
  getTaskCalendarEntries,
  saveTask,
  updateTask,
  deleteTask,
  getTaskAttachment,
  listDocuments,
  listPublicOrganizationDocuments,
  getPublicOrganizationDocument,
  storeDocument,
  getDocumentForDownload,
  archiveDocument,
  removeStoredDocument,
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
  isDocumentUploadPositionAllowed,
};

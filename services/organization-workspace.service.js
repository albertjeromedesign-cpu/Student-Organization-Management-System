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
  hasActivePresidentAuthority,
  hasOrganizationPermission,
  isActiveSystemAdministrator,
} = require('./organization-authorization-policy');
const {
  getCurrentOrganizationYear,
  getCurrentOrganizationYearAssignment,
  listOrganizationDirectoryYears,
  listCurrentOrganizationYearPositions,
  validateNewOrganizationYearMemberAssignment,
  insertNewOrganizationYearMemberAssignment,
  DirectoryError,
} = require('./organization-academic-year.service');
const {
  DOCUMENT_TYPES,
  isValidDocumentContent,
  resolveStoredDocumentPath: resolveDocumentFilePath,
  safeFilename,
} = require('../utils/document-files');
const {
  getOrganizationYearIdForResource,
  assertOrganizationResourceMutationAllowed,
} = require('./organization-resource-year.service');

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

function memberDirectoryPositionPrioritySql() {
  return `COALESCE((
    SELECT current_position.sort_order
    FROM organization_year_positions current_position
    INNER JOIN organization_year_catalog current_year
      ON current_year.organization_id = current_position.organization_id
      AND current_year.academic_year_id = current_position.academic_year_id
      AND current_year.is_active = 1
    INNER JOIN organization_academic_years academic_year
      ON academic_year.id = current_year.academic_year_id
    WHERE current_position.organization_id = o.id
      AND current_position.is_active = 1
      AND LOWER(TRIM(current_position.title)) = LOWER(TRIM(COALESCE(om.position_title, '')))
    ORDER BY academic_year.start_year DESC, academic_year.id DESC,
      current_position.sort_order, current_position.id
    LIMIT 1
  ), (
    SELECT opt.sort_order
    FROM organization_position_templates opt
    WHERE opt.organization_id = o.id
      AND opt.is_active = 1
      AND LOWER(TRIM(opt.title)) = LOWER(TRIM(COALESCE(om.position_title, '')))
    LIMIT 1
  ), 100)`;
}

async function requireActiveOrganization(connection, organizationId) {
  const [rows] = await connection.execute(
    `SELECT id FROM organizations
     WHERE id = ? AND organization_status = 'active'
     FOR UPDATE`,
    [organizationId]
  );
  if (!rows.length) throw new WorkspaceError('Organization is not active.', 403);
}

async function requireActiveOrganizationMember(connection, organizationId, actorId, { allowSystemAdmin = false } = {}) {
  if (allowSystemAdmin && await isActiveSystemAdministrator(connection, actorId)) {
    await requireActiveOrganization(connection, organizationId);
    return { isSystemAdmin: true };
  }
  const [rows] = await connection.execute(
    `SELECT om.id, om.user_id, om.membership_status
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
  const assignment = await getCurrentOrganizationYearAssignment(organizationId, actorId, connection);
  if (!assignment) {
    throw new WorkspaceError('A valid current academic-year assignment is required for this action.', 403);
  }
  return { ...rows[0], assignment };
}

async function requireActorPermission(
  connection,
  organizationId,
  actorId,
  permissionKey,
  { academicYearId } = {}
) {
  let authorized = await hasOrganizationPermission(connection, {
    userId: actorId,
    organizationId,
    permissionKey,
    lock: true,
  });
  if (
    !authorized
    && permissionKey === 'organization.membership_manage'
    && academicYearId
  ) {
    authorized = await hasActivePresidentAuthority(connection, {
      userId: actorId,
      organizationId,
      academicYearId,
      lock: true,
    });
  }
  if (!authorized) {
    throw new WorkspaceError('Your account does not have permission to perform this action.', 403);
  }
}

async function getDashboard(
  organizationId,
  permissions = [],
  isSystemAdmin = false,
  isPresidentAuthority = false
) {
  const permissionSet = new Set(permissions);
  const canManageApplications = isSystemAdmin
    || isPresidentAuthority
    || permissionSet.has('organization.membership_manage');
  const canViewDocuments = permissionSet.has('organization.document_view');
  const canViewEvents = permissionSet.has('organization.event_view');
  const documentVisibility = canSeeLeadershipDocuments(permissions, isSystemAdmin) ? 1 : 0;
  const emptyCount = Promise.resolve([[{ count: 0 }]]);
  const emptyRows = Promise.resolve([[]]);
  const queries = [
    pool.execute("SELECT COUNT(*) AS count FROM organization_members WHERE organization_id = ? AND membership_status = 'active'", [organizationId]),
    canManageApplications
      ? pool.execute("SELECT COUNT(*) AS count FROM membership_applications WHERE organization_id = ? AND status = 'pending'", [organizationId])
      : emptyCount,
    canViewEvents ? pool.execute(`SELECT COUNT(*) AS count FROM events e
      WHERE (e.organization_id = ? OR EXISTS (
          SELECT 1 FROM event_collaborators ec
          WHERE ec.event_id = e.id AND ec.organization_id = ?
        ))
        AND e.status = 'published' AND e.deleted_at IS NULL
        AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
        AND e.end_at >= CURRENT_TIMESTAMP`, [organizationId, organizationId]) : emptyCount,
    canViewDocuments ? pool.execute(
      `SELECT COUNT(*) AS count FROM organization_documents
       WHERE organization_id = ? AND archived_at IS NULL AND (visibility = 'organization' OR ? = 1)`,
      [organizationId, documentVisibility]
    ) : emptyCount,
    canViewEvents ? pool.execute(
      `SELECT e.id, e.title, e.poster_path,
              COALESCE(NULLIF(e.description, ''), e.summary) AS description,
              e.location, e.start_at, e.end_at, e.status
       FROM events e
       WHERE (e.organization_id = ? OR EXISTS (
           SELECT 1 FROM event_collaborators ec
           WHERE ec.event_id = e.id AND ec.organization_id = ?
         ))
         AND e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
         AND e.start_at >= CURRENT_TIMESTAMP
       ORDER BY e.start_at ASC, e.id ASC LIMIT 3`,
      [organizationId, organizationId]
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
  academicYearId,
  position = '',
  page = 1,
} = {}) {
  const [academicYears, currentAcademicYear] = await Promise.all([
    listOrganizationDirectoryYears(organizationId),
    getCurrentOrganizationYear(organizationId),
  ]);
  let academicYear = null;
  if (academicYearId !== undefined) {
    const validAcademicYearId = typeof academicYearId === 'string'
      && /^[1-9]\d*$/.test(academicYearId);
    academicYear = validAcademicYearId
      ? academicYears.find((year) => String(year.id) === academicYearId) || null
      : null;
    if (!academicYear) throw new WorkspaceError('Academic Year not found.', 404);
  } else if (currentAcademicYear) {
    academicYear = academicYears.find(
      (year) => String(year.id) === String(currentAcademicYear.id)
    ) || null;
  }

  const isCurrentAcademicYear = Boolean(
    academicYear
    && currentAcademicYear
    && Number(academicYear.id) === Number(currentAcademicYear.id)
  );
  const [positionRows] = academicYear
    ? await pool.execute(
      `SELECT year_position.title, MIN(year_position.sort_order) AS sort_order
       FROM organization_year_members position_member
       INNER JOIN organization_year_positions year_position
         ON year_position.id = position_member.position_id
        AND year_position.organization_id = position_member.organization_id
        AND year_position.academic_year_id = position_member.academic_year_id
       WHERE position_member.organization_id = ?
         AND position_member.academic_year_id = ?
         AND (? = 0 OR year_position.is_active = 1)
         AND year_position.title IS NOT NULL
         AND TRIM(year_position.title) <> ''
       GROUP BY year_position.title
       ORDER BY MIN(year_position.sort_order), LOWER(year_position.title)`,
      [organizationId, academicYear.id, isCurrentAcademicYear ? 1 : 0]
    )
    : [[]];
  const requestedPosition = typeof position === 'string' ? position.trim().slice(0, 100) : '';
  const selectedPosition = positionRows.find((row) => (
    String(row.title).trim().toLowerCase() === requestedPosition.toLowerCase()
  ));
  const positionFilter = selectedPosition ? String(selectedPosition.title).trim() : '';
  const term = typeof keyword === 'string' ? keyword.trim().slice(0, 100) : '';
  const conditions = [
    'year_member.organization_id = ?',
    'year_member.academic_year_id = ?',
    '(? = 0 OR year_position.is_active = 1)',
  ];
  const params = [
    organizationId,
    academicYear ? academicYear.id : null,
    isCurrentAcademicYear ? 1 : 0,
  ];
  if (isCurrentAcademicYear) conditions.push("om.membership_status = 'active'");
  if (term) {
    conditions.push('(u.first_name LIKE ? OR u.last_name LIKE ? OR u.middle_name LIKE ?)');
    params.push(`%${term}%`, `%${term}%`, `%${term}%`);
  }
  if (positionFilter) {
    conditions.push('LOWER(TRIM(year_position.title)) = LOWER(TRIM(?))');
    params.push(positionFilter);
  }
  const where = conditions.join(' AND ');
  const from = `FROM organization_year_members year_member
       INNER JOIN organization_year_positions year_position
         ON year_position.id = year_member.position_id
        AND year_position.organization_id = year_member.organization_id
        AND year_position.academic_year_id = year_member.academic_year_id
       INNER JOIN organization_members om
         ON om.organization_id = year_member.organization_id
        AND om.user_id = year_member.user_id
       INNER JOIN users u ON u.id = year_member.user_id`;
  const [[countRow]] = academicYear
    ? await pool.execute(
      `SELECT COUNT(DISTINCT year_member.id) AS total
       ${from}
       WHERE ${where}`,
      params
    )
    : [[{ total: 0 }]];
  const totalCount = Math.max(0, Number(countRow?.total) || 0);
  const pageSize = 15;
  const totalPages = Math.ceil(totalCount / pageSize);
  const requestedPageNumber = Number(page);
  const requestedPage = Number.isSafeInteger(requestedPageNumber) && requestedPageNumber > 0
    ? requestedPageNumber
    : 1;
  const currentPage = totalPages ? Math.min(requestedPage, totalPages) : 1;
  const offset = (currentPage - 1) * pageSize;
  const [rows] = academicYear && totalCount
    ? await pool.execute(
      `SELECT om.id AS membership_id, om.user_id,
              year_position.title AS position_title, om.membership_status, om.joined_at,
              year_position.sort_order AS position_priority,
              EXISTS (
                SELECT 1
                FROM organization_president_authorities opa
                WHERE opa.organization_id = year_member.organization_id
                  AND opa.academic_year_id = year_member.academic_year_id
                  AND opa.user_id = year_member.user_id
                  AND opa.ended_at IS NULL
                  AND opa.revoked_at IS NULL
              ) AS is_president_authority,
              u.first_name, u.middle_name, u.last_name
       ${from}
       WHERE ${where}
       ORDER BY year_position.sort_order, LOWER(u.last_name), LOWER(u.first_name),
                year_member.user_id, year_member.id
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    )
    : [[]];
  const rangeStart = rows.length ? offset + 1 : 0;
  const rangeEnd = rows.length ? Math.min(offset + rows.length, totalCount) : 0;
  return {
    members: rows,
    totalCount,
    page: currentPage,
    pageSize,
    totalPages,
    rangeStart,
    rangeEnd,
    keyword: term,
    filters: { position: positionFilter },
    positionOptions: positionRows.map((row) => String(row.title).trim()),
    academicYears,
    academicYear,
    currentAcademicYear,
    activeAcademicYearCount: academicYears.filter((year) => Number(year.is_active) === 1).length,
    isCurrentAcademicYear,
    isHistoricalAcademicYear: Boolean(academicYear && !isCurrentAcademicYear),
  };
}

async function getPublicOrganizationMembers(organizationId) {
  const [rows] = await pool.execute(
    `SELECT om.position_title,
            u.first_name, u.middle_name, u.last_name,
            ${memberDirectoryPositionPrioritySql()} AS position_priority
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.membership_status = 'active'
       AND u.account_status = 'active' AND o.organization_status = 'active'
     ORDER BY position_priority,
              CASE WHEN position_priority = 100 THEN LOWER(TRIM(COALESCE(om.position_title, ''))) ELSE '' END,
              LOWER(u.last_name), LOWER(u.first_name), om.user_id, om.id`,
    [organizationId]
  );
  return rows;
}

async function changeMembershipStatus({
  organizationId,
  membershipId,
  actorId,
  status,
  academicYearId,
  ipAddress,
}) {
  if (status !== 'inactive') throw new WorkspaceError('Only removal is available from this workspace.');
  const requestedAcademicYearId = Number(academicYearId);
  if (!Number.isSafeInteger(requestedAcademicYearId) || requestedAcademicYearId <= 0) {
    throw new WorkspaceError('Select the active Academic Year to remove a member.', 403);
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const activeAcademicYear = await getCurrentOrganizationYear(organizationId, connection, true);
    if (!activeAcademicYear || Number(activeAcademicYear.id) !== requestedAcademicYearId) {
      throw new WorkspaceError('Members can only be removed while viewing the active Academic Year.', 403);
    }
    await requireActiveOrganizationMember(connection, organizationId, actorId);
    await requireActorPermission(connection, organizationId, actorId, 'organization.membership_manage', {
      academicYearId: requestedAcademicYearId,
    });
    const [rows] = await connection.execute(
      `SELECT id, user_id, membership_status
       FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE`,
      [membershipId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Member not found.', 404);
    const member = rows[0];
    if (member.membership_status !== 'active') throw new WorkspaceError('This membership is no longer active.', 409);
    if (Number(member.user_id) === Number(actorId)) {
      throw new WorkspaceError('You cannot remove your own organization membership.', 403);
    }
    if (await hasActivePresidentAuthority(connection, {
      userId: member.user_id,
      organizationId,
      academicYearId: requestedAcademicYearId,
      lock: true,
    })) {
      throw new WorkspaceError('The organization President cannot be removed from the workspace.', 403);
    }
    const [targetAssignments] = await connection.execute(
      `SELECT target_assignment.id
       FROM organization_year_members target_assignment
       INNER JOIN organization_year_positions target_position
         ON target_position.id = target_assignment.position_id
        AND target_position.organization_id = target_assignment.organization_id
        AND target_position.academic_year_id = target_assignment.academic_year_id
        AND target_position.is_active = 1
       WHERE target_assignment.organization_id = ?
         AND target_assignment.academic_year_id = ?
         AND target_assignment.user_id = ?
         AND target_assignment.position_id IS NOT NULL
       LIMIT 1 FOR UPDATE`,
      [organizationId, requestedAcademicYearId, member.user_id]
    );
    if (!targetAssignments.length) {
      throw new WorkspaceError('Only officers assigned to the active Academic Year can be removed from this directory.', 403);
    }
    await connection.execute(
      "UPDATE organization_members SET membership_status = 'inactive', academic_year_deactivated_id = NULL WHERE id = ?",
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
  const positionData = await listCurrentOrganizationYearPositions(organizationId);
  return {
    applications: rows,
    availableOrganizationPositions: positionData.positions,
    academicYear: positionData.academicYear,
    totalCount,
    status: safeStatus,
    page: paging.page,
    totalPages: Math.ceil(totalCount / paging.limit) || 1,
  };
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

    const actorContext = await requireActiveOrganizationMember(connection, safeOrganizationId, safeActorId, {
      allowSystemAdmin: true,
    });
    await requireActorPermission(connection, safeOrganizationId, safeActorId, 'organization.membership_manage', {
      academicYearId: actorContext.assignment && actorContext.assignment.academic_year_id,
    });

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

async function reviewApplication({
  organizationId,
  applicationId,
  actorId,
  decision,
  reviewNote,
  positionId: submittedPositionId,
  ipAddress,
  diagnostics,
}) {
  if (!['approved', 'rejected'].includes(decision)) throw new WorkspaceError('Choose an approval or rejection decision.');
  const positionId = decision === 'approved' ? integerId(submittedPositionId) : null;
  let connection;
  let transactionStarted = false;
  let queryCount = 0;
  const report = typeof diagnostics === 'function' ? diagnostics : () => {};
  const timed = async (stageName, operation) => {
    const startedAt = process.hrtime.bigint();
    report(stageName, 0, 'started');
    try {
      const result = await operation();
      report(stageName, Number(process.hrtime.bigint() - startedAt) / 1e6, 'success');
      return result;
    } catch (error) {
      report(
        stageName,
        Number(process.hrtime.bigint() - startedAt) / 1e6,
        `error:${error.code || 'application_error'}`
      );
      throw error;
    }
  };
  try {
    connection = await timed('connection_acquisition', () => pool.getConnection());
    const instrumentedConnection = new Proxy(connection, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== 'execute') {
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return async function executeWithDiagnostics(...args) {
          queryCount += 1;
          const queryName = `database_query_${queryCount}`;
          return timed(queryName, () => value.apply(target, args));
        };
      },
    });

    await timed('transaction_start', () => instrumentedConnection.beginTransaction());
    transactionStarted = true;
    const actorContext = await timed('authorization', async () => {
      const context = await requireActiveOrganizationMember(
        instrumentedConnection,
        organizationId,
        actorId,
        { allowSystemAdmin: true }
      );
      await requireActorPermission(
        instrumentedConnection,
        organizationId,
        actorId,
        'organization.membership_manage',
        { academicYearId: context.assignment && context.assignment.academic_year_id }
      );
      return context;
    });
    const application = await timed('application_validation', async () => {
      const [rows] = await instrumentedConnection.execute(
        `SELECT ma.id, ma.user_id, ma.status, o.name AS organization_name,
                o.organization_status, o.join_eligibility, o.join_department_id
         FROM membership_applications ma INNER JOIN organizations o ON o.id = ma.organization_id
         WHERE ma.id = ? AND ma.organization_id = ? FOR UPDATE`,
        [applicationId, organizationId]
      );
      if (!rows.length) throw new WorkspaceError('Application not found.', 404);
      const row = rows[0];
      if (row.status !== 'pending') {
        throw new WorkspaceError('This application has already been reviewed.', 409);
      }
      if (row.organization_status !== 'active') {
        throw new WorkspaceError('Organization not found or inactive.', 404);
      }
      if (decision !== 'approved') return row;

      const [userRows] = await instrumentedConnection.execute(
        "SELECT id, college_department_id FROM users WHERE id = ? AND account_status = 'active' FOR UPDATE",
        [row.user_id]
      );
      if (!userRows.length) throw new WorkspaceError('The applicant account is no longer eligible.', 409);
      if (
        row.join_eligibility === 'department_only'
        && Number(row.join_department_id) !== Number(userRows[0].college_department_id)
      ) {
        throw new WorkspaceError('The applicant is no longer eligible for membership in this organization.', 403);
      }
      const [members] = await instrumentedConnection.execute(
        'SELECT id, membership_status FROM organization_members WHERE organization_id = ? AND user_id = ? FOR UPDATE',
        [organizationId, row.user_id]
      );
      if (members.some((member) => member.membership_status === 'active')) {
        throw new WorkspaceError('The applicant is already an active member.', 409);
      }
      return { ...row, existingMembership: members[0] || null };
    });

    if (decision === 'approved') {
      if (!positionId) throw new WorkspaceError('Select an available organization position.');
      const { academicYear, positionRow } = await timed('position_validation', async () => {
        const year = await getCurrentOrganizationYear(organizationId, instrumentedConnection, true);
        if (!year) {
          throw new WorkspaceError('This organization has no active school year. Configure one before accepting members.', 409);
        }
        const position = await validateNewOrganizationYearMemberAssignment(instrumentedConnection, {
          organizationId,
          academicYearId: year.id,
          userId: application.user_id,
          positionId,
        });
        return { academicYear: year, positionRow: position };
      });
      const membershipRole = ['officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser'].includes(positionRow.membership_role)
        ? positionRow.membership_role
        : 'member';

      await timed('membership_creation', async () => {
        if (application.existingMembership) {
          await instrumentedConnection.execute(
            `UPDATE organization_members
             SET membership_status = 'active',
                 academic_year_deactivated_id = NULL,
                 position_title = ?,
                 membership_role = ?,
                 joined_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [positionRow.title, membershipRole, application.existingMembership.id]
          );
        } else {
          const [membershipResult] = await instrumentedConnection.execute(
            `INSERT INTO organization_members (organization_id, user_id, membership_status, joined_at)
             VALUES (?, ?, 'active', CURRENT_TIMESTAMP)`,
            [organizationId, application.user_id]
          );
          await instrumentedConnection.execute(
            `UPDATE organization_members
             SET position_title = ?, membership_role = ?
             WHERE id = ?`,
            [positionRow.title, membershipRole, membershipResult.insertId]
          );
        }
        await syncOrganizationMemberRole(instrumentedConnection, application.user_id);
      });
      await timed('position_assignment', () => insertNewOrganizationYearMemberAssignment(
        instrumentedConnection,
        {
          organizationId,
          academicYearId: academicYear.id,
          userId: application.user_id,
          positionId,
          actorId,
        }
      ));
    }

    await timed('application_status_update', () => instrumentedConnection.execute(
      `UPDATE membership_applications
       SET status = ?, reviewed_at = CURRENT_TIMESTAMP, reviewed_by = ?, review_note = ?
       WHERE id = ? AND organization_id = ? AND status = 'pending'`,
      [decision, actorId, reviewNote ? reviewNote.trim().slice(0, 2000) : null, applicationId, organizationId]
    ));
    await timed('notification_and_audit', async () => {
      await createNotification({
        userId: application.user_id, type: 'membership_application',
        title: decision === 'approved' ? `Application approved: ${application.organization_name}` : `Application update: ${application.organization_name}`,
        message: decision === 'approved'
          ? `Your membership application to ${application.organization_name} was approved.`
          : `Your membership application to ${application.organization_name} was not approved.`,
        targetType: 'organization', targetId: organizationId, connection: instrumentedConnection,
        destinationPath: '/student/membership-applications',
        dedupeKey: `membership-application:${applicationId}:reviewed:${application.user_id}`,
      });
      await logAuditEvent({
        actorUserId: actorId, action: `organization.application.${decision}`,
        targetType: 'membership_application', targetId: applicationId,
        details: { organizationId, applicantUserId: application.user_id }, ipAddress, connection: instrumentedConnection,
      });
    });
    await timed('transaction_commit', () => instrumentedConnection.commit());
    transactionStarted = false;
  } catch (error) {
    if (connection && transactionStarted) {
      try {
        await timed('transaction_rollback', () => connection.rollback());
      } catch (rollbackError) {
        report('transaction_rollback_failure', 0, `error:${rollbackError.code || 'rollback_error'}`);
      }
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new WorkspaceError(
        'This position or membership was assigned while you were submitting. Refresh and select another available position.',
        409
      );
    }
    if (error instanceof DirectoryError) {
      throw new WorkspaceError(error.message, error.status || 409);
    }
    throw error;
  } finally {
    if (connection) connection.release();
  }
}

function canSeeLeadershipDocuments(permissions, isSystemAdmin = false) {
  return isSystemAdmin
    || (Array.isArray(permissions) && permissions.includes('organization.document_leadership_view'));
}

async function listDocuments(organizationId, permissions = [], isSystemAdmin = false) {
  const [rows] = await pool.execute(
    `SELECT d.id, d.academic_year_id, d.category, d.original_filename, d.mime_type, d.file_size, d.visibility, d.description,
            d.created_at, d.updated_at, COALESCE(oy.display_name, y.name) AS academic_year_name,
            CONCAT(u.first_name, ' ', u.last_name) AS uploader_name
     FROM organization_documents d LEFT JOIN users u ON u.id = d.uploaded_by
     LEFT JOIN organization_year_catalog oy
       ON oy.organization_id = d.organization_id AND oy.academic_year_id = d.academic_year_id
     LEFT JOIN organization_academic_years y ON y.id = d.academic_year_id
     WHERE d.organization_id = ? AND d.archived_at IS NULL
       AND (d.visibility = 'organization' OR ? = 1)
     ORDER BY d.updated_at DESC LIMIT 100`,
    [organizationId, canSeeLeadershipDocuments(permissions, isSystemAdmin) ? 1 : 0]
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
    await requireActiveOrganizationMember(connection, organizationId, actorId, { allowSystemAdmin: true });
    await requireActorPermission(connection, organizationId, actorId, 'organization.document_view');
    await requireActorPermission(connection, organizationId, actorId, 'organization.document_upload');
    const academicYearId = await getOrganizationYearIdForResource({
      executor: connection,
      organizationId,
      actorId,
      requestedAcademicYearId: values.academicYearId,
    });
    await fs.rename(file.path, finalPath);
    const [result] = await connection.execute(
      `INSERT INTO organization_documents
       (organization_id, academic_year_id, uploaded_by, original_filename, stored_filename, mime_type, file_size, visibility, category, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'organization', ?, ?)`,
      [
        organizationId, academicYearId, actorId, path.posix.basename(file.originalname.replace(/\\/g, '/')).slice(0, 255), storedFilename,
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

async function getDocumentForDownload(organizationId, documentId, permissions = [], isSystemAdmin = false) {
  const [rows] = await pool.execute(
    `SELECT id, category, original_filename, stored_filename, mime_type
     FROM organization_documents
     WHERE id = ? AND organization_id = ? AND archived_at IS NULL
       AND (visibility = 'organization' OR ? = 1)
     LIMIT 1`,
    [documentId, organizationId, canSeeLeadershipDocuments(permissions, isSystemAdmin) ? 1 : 0]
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

async function deleteDocument({ organizationId, documentId, actorId, ipAddress }) {
  const connection = await pool.getConnection();
  let originalFilePath = null;
  let stagedFilePath = null;
  let fileStaged = false;
  try {
    await connection.beginTransaction();
    await requireActiveOrganizationMember(connection, organizationId, actorId, {
      allowSystemAdmin: true,
    });
    await requireActorPermission(connection, organizationId, actorId, 'organization.document_view');
    await requireActorPermission(connection, organizationId, actorId, 'organization.document_upload');
    const [rows] = await connection.execute(
      `SELECT id, academic_year_id, original_filename, stored_filename, category, file_size
       FROM organization_documents
       WHERE id = ? AND organization_id = ? AND archived_at IS NULL FOR UPDATE`,
      [documentId, organizationId]
    );
    if (!rows.length) throw new WorkspaceError('Document not found.', 404);
    const document = rows[0];
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId,
      academicYearId: document.academic_year_id,
      actorId,
    });
    const [eventReferences] = await connection.execute(
      `SELECT event_id FROM event_approved_proposal_documents
       WHERE document_id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [documentId, organizationId]
    );
    if (eventReferences.length) {
      throw new WorkspaceError('This document is linked to an event publication record and cannot be deleted.', 409);
    }

    originalFilePath = await resolveStoredDocumentPath(document.stored_filename, document.original_filename);
    stagedFilePath = path.join(path.dirname(originalFilePath), `.deleting-${randomUUID()}`);
    try {
      await fs.rename(originalFilePath, stagedFilePath);
      fileStaged = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const [deleteResult] = await connection.execute(
      'DELETE FROM organization_documents WHERE id = ? AND organization_id = ? AND archived_at IS NULL',
      [documentId, organizationId]
    );
    if (deleteResult.affectedRows !== 1) throw new WorkspaceError('Document not found.', 404);
    await logAuditEvent({
      actorUserId: actorId,
      action: 'organization.document.deleted',
      targetType: 'organization_document',
      targetId: documentId,
      details: {
        organizationId,
        academicYearId: document.academic_year_id,
        filename: document.original_filename,
        category: document.category,
        fileSize: document.file_size,
      },
      ipAddress,
      connection,
    });
    await connection.commit();
  } catch (error) {
    let rollbackError = null;
    try {
      await connection.rollback();
    } catch (caughtRollbackError) {
      rollbackError = caughtRollbackError;
      console.error('[documents] Failed to roll back document deletion.', {
        documentId,
        errorCode: caughtRollbackError.code,
      });
    }

    if (fileStaged) {
      try {
        await fs.rename(stagedFilePath, originalFilePath);
        fileStaged = false;
      } catch (restoreError) {
        console.error('[documents] Failed to restore document file after deletion rollback.', {
          documentId,
          errorCode: restoreError.code,
        });
        throw new WorkspaceError(
          'Document deletion failed and the stored file could not be restored. Contact an administrator.',
          500
        );
      }
    }

    if (rollbackError) throw rollbackError;
    if (error.code === 'ER_ROW_IS_REFERENCED_2' || error.errno === 1451) {
      throw new WorkspaceError('This document is still referenced by another organization record and cannot be deleted.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }

  if (fileStaged) {
    try {
      await fs.unlink(stagedFilePath);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.error('[documents] Failed to remove staged deleted document file.', {
          documentId,
          errorCode: error.code,
        });
        throw new WorkspaceError(
          'The document was deleted, but its stored file could not be removed. Contact an administrator.',
          500
        );
      }
    }
  }
}

module.exports = {
  WorkspaceError,
  getDashboard,
  getMembers,
  getPublicOrganizationMembers,
  changeMembershipStatus,
  getApplications,
  updateMembershipApplicationsStatus,
  reviewApplication,
  listDocuments,
  listPublicOrganizationDocuments,
  getPublicOrganizationDocument,
  storeDocument,
  getDocumentForDownload,
  deleteDocument,
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
};

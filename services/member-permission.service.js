const { pool } = require('../config/database');
const {
  ORGANIZATION_PERMISSION_KEYS,
  findPermissionDependencyViolations,
} = require('../config/permission-keys');
const { logAuditEvent } = require('./audit.service');
const {
  getEffectiveOrganizationPermissions,
  hasActivePresidentAuthority,
  hasOrganizationPermission,
  isActiveSystemAdministrator,
} = require('./organization-authorization-policy');
const {
  getCurrentOrganizationYear,
  getCurrentOrganizationYearAssignment,
} = require('./organization-academic-year.service');

class MemberPermissionError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'MemberPermissionError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = typeof value === 'string' && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : value;
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new MemberPermissionError(`Invalid ${label}.`, 400);
  }
  return id;
}

async function assertWorkspacePermissionActor(
  executor,
  organizationId,
  actorId,
  { lock = false, academicYearId } = {}
) {
  const lockClause = lock ? ' FOR UPDATE' : '';
  const [membershipRows] = await executor.execute(
    `SELECT om.id
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o
       ON o.id = om.organization_id AND o.organization_status = 'active'
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
     LIMIT 1${lockClause}`,
    [organizationId, actorId]
  );
  if (!membershipRows.length) {
    throw new MemberPermissionError('An active organization membership is required.', 403);
  }

  const academicYear = await getCurrentOrganizationYear(organizationId, executor, lock);
  if (!academicYear) {
    throw new MemberPermissionError('A valid current academic year is required.', 403);
  }
  const requestedAcademicYearId = Number(academicYearId);
  if (
    !Number.isSafeInteger(requestedAcademicYearId)
    || requestedAcademicYearId <= 0
    || requestedAcademicYearId !== Number(academicYear.id)
  ) {
    throw new MemberPermissionError('Permission changes are available only in the active Academic Year.', 403);
  }
  const assignment = await getCurrentOrganizationYearAssignment(
    organizationId,
    actorId,
    executor
  );
  if (!assignment) {
    throw new MemberPermissionError('A valid current academic-year assignment is required.', 403);
  }

  let authorized = await hasOrganizationPermission(executor, {
    userId: actorId,
    organizationId,
    permissionKey: 'organization.membership_manage',
    lock,
  });
  if (!authorized) {
    authorized = await hasActivePresidentAuthority(executor, {
      userId: actorId,
      organizationId,
      academicYearId: academicYear.id,
      lock,
    });
  }
  if (!authorized) {
    throw new MemberPermissionError('Manage organization membership permission is required.', 403);
  }
}

async function assertMemberAssignedToAcademicYear(
  executor,
  organizationId,
  academicYearId,
  userId,
  { lock = false } = {}
) {
  const [assignmentRows] = await executor.execute(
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
     LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [organizationId, academicYearId, userId]
  );
  if (!assignmentRows.length) {
    throw new MemberPermissionError('The selected member is not assigned to the active Academic Year.', 403);
  }
}

async function listOrganizationMembers(organizationId) {
  const orgId = positiveId(organizationId, 'organization');
  const [organizationRows] = await pool.execute(
    'SELECT id, name, organization_status FROM organizations WHERE id = ? LIMIT 1',
    [orgId]
  );
  if (!organizationRows.length) throw new MemberPermissionError('Organization not found.', 404);

  const academicYear = await getCurrentOrganizationYear(orgId, pool);
  const [rows] = await pool.execute(
    `SELECT om.id AS membership_id, om.organization_id,
            om.position_title AS stored_position_title, om.membership_status,
            u.id AS user_id, u.email, u.student_id,
            CONCAT(u.first_name, ' ', u.last_name) AS full_name,
            COALESCE(year_position.title, om.position_title) AS position_title
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     LEFT JOIN organization_year_members year_member
       ON year_member.organization_id = om.organization_id
      AND year_member.user_id = om.user_id
      AND year_member.academic_year_id = ?
     LEFT JOIN organization_year_positions year_position
       ON year_position.id = year_member.position_id
      AND year_position.organization_id = year_member.organization_id
      AND year_position.academic_year_id = year_member.academic_year_id
     WHERE om.organization_id = ?
     ORDER BY u.last_name, u.first_name, u.id`,
    [academicYear?.id || null, orgId]
  );
  return { organization: organizationRows[0], academicYear, members: rows };
}

async function getMemberPermissionPage(organizationId, membershipId) {
  const orgId = positiveId(organizationId, 'organization');
  const memberId = positiveId(membershipId, 'membership');
  const [organizationRows] = await pool.execute(
    'SELECT id, name, organization_status FROM organizations WHERE id = ? LIMIT 1',
    [orgId]
  );
  if (!organizationRows.length) throw new MemberPermissionError('Organization not found.', 404);

  const [memberRows] = await pool.execute(
    `SELECT om.id AS membership_id, om.organization_id, om.membership_status,
            COALESCE(year_position.title, om.position_title) AS position_title,
            u.id AS user_id, u.email, u.student_id,
            CONCAT(u.first_name, ' ', u.last_name) AS full_name
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     LEFT JOIN organization_year_catalog year_catalog
       ON year_catalog.organization_id = om.organization_id
      AND year_catalog.is_active = 1
     LEFT JOIN organization_year_members year_member
       ON year_member.organization_id = om.organization_id
      AND year_member.user_id = om.user_id
      AND year_member.academic_year_id = year_catalog.academic_year_id
     LEFT JOIN organization_year_positions year_position
       ON year_position.id = year_member.position_id
      AND year_position.organization_id = year_member.organization_id
      AND year_position.academic_year_id = year_member.academic_year_id
     WHERE om.id = ? AND om.organization_id = ?
       AND om.membership_status = 'active' AND u.account_status = 'active'
     LIMIT 1`,
    [memberId, orgId]
  );
  if (!memberRows.length) throw new MemberPermissionError('Member not found in this organization.', 404);

  const member = memberRows[0];

  const [overrideRows] = await pool.execute(
    `SELECT permission_key, effect, expires_at
     FROM organization_member_permission_overrides
     WHERE membership_id = ?
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
    [memberId]
  );
  const effective = await getEffectiveOrganizationPermissions(pool, member.user_id, orgId);

  return {
    organization: organizationRows[0],
    member,
    overrides: overrideRows,
    effectivePermissions: effective,
    permissionKeys: ORGANIZATION_PERMISSION_KEYS,
  };
}

async function getWorkspaceMemberPermissionPage(organizationId, membershipId, actorId, academicYearId) {
  const orgId = positiveId(organizationId, 'organization');
  const actor = positiveId(actorId, 'user');
  await assertWorkspacePermissionActor(pool, orgId, actor, { academicYearId });

  const result = await getMemberPermissionPage(orgId, membershipId);
  await assertMemberAssignedToAcademicYear(
    pool,
    orgId,
    Number(academicYearId),
    result.member.user_id
  );
  const isSelfTarget = Number(result.member.user_id) === actor;
  const isPresident = await hasActivePresidentAuthority(pool, {
    userId: result.member.user_id,
    organizationId: orgId,
    academicYearId,
  });
  const isSystemAdministrator = await isActiveSystemAdministrator(pool, result.member.user_id);
  if (!isSelfTarget && isPresident) {
    throw new MemberPermissionError('Only a System Administrator may manage the organization President’s permissions.', 403);
  }
  if (!isSelfTarget && isSystemAdministrator) {
    throw new MemberPermissionError('System Administrator permissions cannot be managed here.', 403);
  }
  return { ...result, isSelfTarget, isPresident, isSystemAdministrator };
}

async function saveMemberPermissions({
  organizationId,
  membershipId,
  actorId,
  enabledPermissionKeys,
  academicYearId,
  ipAddress = null,
  workspaceManaged = false,
}) {
  const orgId = positiveId(organizationId, 'organization');
  const memberId = positiveId(membershipId, 'membership');
  const actor = positiveId(actorId, 'administrator');
  if (!Array.isArray(enabledPermissionKeys)) {
    throw new MemberPermissionError('Choose a valid permission selection.');
  }
  const enabled = new Set(enabledPermissionKeys);
  for (const key of enabled) {
    if (!ORGANIZATION_PERMISSION_KEYS.includes(key)) {
      throw new MemberPermissionError('Choose supported organization permissions.');
    }
  }
  const dependencyViolations = findPermissionDependencyViolations([...enabled]);
  if (dependencyViolations.length) {
    const { permission, dependency } = dependencyViolations[0];
    throw new MemberPermissionError(`${permission} requires ${dependency}. Select both permissions explicitly.`);
  }

  const connection = await pool.getConnection();
  let transactionStage = 'begin_transaction';
  try {
    await connection.beginTransaction();
    if (workspaceManaged) {
      transactionStage = 'authorize_actor';
      await assertWorkspacePermissionActor(connection, orgId, actor, {
        lock: true,
        academicYearId,
      });
    }
    transactionStage = 'load_target';
    const [memberRows] = await connection.execute(
      `SELECT om.id, om.organization_id, om.user_id,
              COALESCE(year_position.title, om.position_title) AS position_title
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       LEFT JOIN organization_year_catalog year_catalog
         ON year_catalog.organization_id = om.organization_id
        AND year_catalog.is_active = 1
       LEFT JOIN organization_year_members year_member
         ON year_member.organization_id = om.organization_id
        AND year_member.user_id = om.user_id
        AND year_member.academic_year_id = year_catalog.academic_year_id
       LEFT JOIN organization_year_positions year_position
         ON year_position.id = year_member.position_id
        AND year_position.organization_id = year_member.organization_id
        AND year_position.academic_year_id = year_member.academic_year_id
       WHERE om.id = ? AND om.organization_id = ?
         AND om.membership_status = 'active' AND u.account_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [memberId, orgId]
    );
    if (!memberRows.length) {
      throw new MemberPermissionError('Member not found in this organization.', 404);
    }
    if (workspaceManaged) {
      transactionStage = 'validate_target_assignment';
      await assertMemberAssignedToAcademicYear(
        connection,
        orgId,
        Number(academicYearId),
        memberRows[0].user_id,
        { lock: true }
      );
    }
    transactionStage = 'protect_system_administrator';
    if (
      workspaceManaged
      && await isActiveSystemAdministrator(connection, memberRows[0].user_id)
    ) {
      throw new MemberPermissionError('System Administrator permissions cannot be managed here.', 403);
    }
    transactionStage = 'protect_president';
    if (workspaceManaged) {
      const targetIsPresident = await hasActivePresidentAuthority(connection, {
        userId: memberRows[0].user_id,
        organizationId: orgId,
        academicYearId,
        lock: true,
      });
      if (targetIsPresident && Number(memberRows[0].user_id) === actor) {
        throw new MemberPermissionError('You cannot change your own delegated permissions.', 403);
      }
      if (targetIsPresident) {
        throw new MemberPermissionError('Only a System Administrator may manage the organization President’s permissions.', 403);
      }
    }

    transactionStage = 'delete_overrides';
    await connection.execute(
      'DELETE FROM organization_member_permission_overrides WHERE membership_id = ?',
      [memberId]
    );
    for (const permissionKey of ORGANIZATION_PERMISSION_KEYS) {
      transactionStage = 'insert_overrides';
      await connection.execute(
        `INSERT INTO organization_member_permission_overrides
         (membership_id, permission_key, effect, expires_at, granted_by, updated_by)
         VALUES (?, ?, ?, NULL, ?, ?)`,
        [memberId, permissionKey, enabled.has(permissionKey) ? 'allow' : 'deny', actor, actor]
      );
    }

    transactionStage = 'write_audit';
    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.member_organization_permissions_updated',
      targetType: 'organization_member_permission_override',
      targetId: memberId,
      details: {
        organizationId: orgId,
        membershipId: memberId,
        userId: memberRows[0].user_id,
        enabledPermissionKeys: [...enabled],
      },
      ipAddress,
      connection,
    });
    transactionStage = 'commit';
    await connection.commit();
    return workspaceManaged
      ? { isSelfTarget: Number(memberRows[0].user_id) === actor }
      : undefined;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[member-permissions] Permission save rollback failed.', {
        stage: transactionStage,
        errorName: error.name,
        errorCode: error.code || null,
        rollbackErrorName: rollbackError.name,
        rollbackErrorCode: rollbackError.code || null,
      });
      throw rollbackError;
    }
    if (!(error instanceof MemberPermissionError)) {
      console.error('[member-permissions] Permission save transaction failed.', {
        stage: transactionStage,
        errorName: error.name,
        errorCode: error.code || null,
      });
    }
    throw error;
  } finally {
    connection.release();
  }
}

function saveWorkspaceMemberPermissions(options) {
  return saveMemberPermissions({ ...options, workspaceManaged: true });
}

module.exports = {
  MemberPermissionError,
  listOrganizationMembers,
  getMemberPermissionPage,
  getWorkspaceMemberPermissionPage,
  saveMemberPermissions,
  saveWorkspaceMemberPermissions,
};

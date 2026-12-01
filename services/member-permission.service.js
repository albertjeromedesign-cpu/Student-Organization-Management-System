const { pool } = require('../config/database');
const {
  ORGANIZATION_PERMISSION_KEYS,
  findPermissionDependencyViolations,
} = require('../config/permission-keys');
const { logAuditEvent } = require('./audit.service');
const { getEffectiveOrganizationPermissions } = require('./organization-authorization-policy');
const {
  getCurrentOrganizationYear,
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

async function saveMemberPermissions({
  organizationId,
  membershipId,
  actorId,
  enabledPermissionKeys,
  ipAddress = null,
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
  try {
    await connection.beginTransaction();
    const [memberRows] = await connection.execute(
      `SELECT om.id, om.organization_id, om.user_id
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.id = ? AND om.organization_id = ?
         AND om.membership_status = 'active' AND u.account_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [memberId, orgId]
    );
    if (!memberRows.length) {
      throw new MemberPermissionError('Member not found in this organization.', 404);
    }

    await connection.execute(
      'DELETE FROM organization_member_permission_overrides WHERE membership_id = ?',
      [memberId]
    );
    for (const permissionKey of ORGANIZATION_PERMISSION_KEYS) {
      await connection.execute(
        `INSERT INTO organization_member_permission_overrides
         (membership_id, permission_key, effect, expires_at, granted_by, updated_by)
         VALUES (?, ?, ?, NULL, ?, ?)`,
        [memberId, permissionKey, enabled.has(permissionKey) ? 'allow' : 'deny', actor, actor]
      );
    }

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
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  MemberPermissionError,
  listOrganizationMembers,
  getMemberPermissionPage,
  saveMemberPermissions,
};

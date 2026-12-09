const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');

function isValidPositiveId(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0;
}

function evaluateOrganizationPermission(grants, permissionKey) {
  if (!ORGANIZATION_PERMISSION_KEYS.includes(permissionKey)) return false;
  const relevantGrants = (Array.isArray(grants) ? grants : []).filter((grant) =>
    grant.permission_key === permissionKey
    && (!grant.expires_at || new Date(grant.expires_at).getTime() > Date.now())
  );
  if (relevantGrants.some((grant) => grant.effect === 'deny')) return false;
  return relevantGrants.some((grant) => grant.effect === 'allow');
}

async function isActiveSystemAdministrator(executor, userId) {
  const [rows] = await executor.execute(
    `SELECT 1
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     WHERE u.id = ? AND u.account_status = 'active'
     LIMIT 1`,
    [userId]
  );
  return rows.length > 0;
}

async function getActiveOrganizationMembershipId(executor, userId, organizationId, lock = false) {
  const [rows] = await executor.execute(
    `SELECT om.id
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id AND u.account_status = 'active'
     INNER JOIN organizations o
       ON o.id = om.organization_id AND o.organization_status = 'active'
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active'
     LIMIT 1
     ${lock ? 'FOR UPDATE' : ''}`,
    [Number(organizationId), Number(userId)]
  );
  return rows.length ? Number(rows[0].id) : null;
}

async function hasActivePresidentAuthority(executor, {
  userId,
  organizationId,
  academicYearId,
  lock = false,
}) {
  if (
    !isValidPositiveId(userId)
    || !isValidPositiveId(organizationId)
    || !isValidPositiveId(academicYearId)
  ) {
    return false;
  }
  const [rows] = await executor.execute(
    `SELECT authority.id
     FROM organization_president_authorities authority
     INNER JOIN organizations authority_org
       ON authority_org.id = authority.organization_id
      AND authority_org.organization_status = 'active'
     INNER JOIN organization_year_catalog authority_year
       ON authority_year.organization_id = authority.organization_id
      AND authority_year.academic_year_id = authority.academic_year_id
      AND authority_year.is_active = 1
     INNER JOIN organization_members active_member
       ON active_member.id = authority.membership_id
      AND active_member.organization_id = authority.organization_id
      AND active_member.user_id = authority.user_id
      AND active_member.membership_status = 'active'
     INNER JOIN users active_user
       ON active_user.id = authority.user_id AND active_user.account_status = 'active'
     INNER JOIN organization_year_members active_assignment
       ON active_assignment.id = authority.assignment_id
      AND active_assignment.organization_id = authority.organization_id
      AND active_assignment.academic_year_id = authority.academic_year_id
      AND active_assignment.user_id = authority.user_id
      AND active_assignment.position_id IS NOT NULL
     INNER JOIN organization_year_positions active_position
       ON active_position.id = active_assignment.position_id
      AND active_position.organization_id = active_assignment.organization_id
      AND active_position.academic_year_id = active_assignment.academic_year_id
      AND active_position.is_active = 1
     WHERE authority.organization_id = ? AND authority.academic_year_id = ?
       AND authority.user_id = ?
       AND authority.ended_at IS NULL AND authority.revoked_at IS NULL
     LIMIT 1
     ${lock ? 'FOR UPDATE' : ''}`,
    [Number(organizationId), Number(academicYearId), Number(userId)]
  );
  return rows.length > 0;
}

async function hasCurrentPresidentAuthority(executor, {
  userId,
  organizationId,
  lock = false,
}) {
  if (!isValidPositiveId(userId) || !isValidPositiveId(organizationId)) return false;
  const [years] = await executor.execute(
    `SELECT academic_year_id
     FROM organization_year_catalog
     WHERE organization_id = ? AND is_active = 1
     ORDER BY academic_year_id DESC
     LIMIT 2
     ${lock ? 'FOR UPDATE' : ''}`,
    [Number(organizationId)]
  );
  if (years.length !== 1) return false;
  return hasActivePresidentAuthority(executor, {
    userId,
    organizationId,
    academicYearId: years[0].academic_year_id,
    lock,
  });
}

async function getOrganizationPermissionGrants(executor, organizationId, {
  lock = false,
  permissionKey,
} = {}) {
  if (!isValidPositiveId(organizationId)) {
    throw new TypeError('A valid organization ID is required.');
  }
  if (permissionKey !== undefined && !ORGANIZATION_PERMISSION_KEYS.includes(permissionKey)) {
    return [];
  }
  const permissionFilter = permissionKey === undefined ? '' : 'AND permission_key = ?';
  const params = permissionKey === undefined
    ? [Number(organizationId)]
    : [Number(organizationId), permissionKey];
  const [rows] = await executor.execute(
    `SELECT permission_key, effect, expires_at
     FROM organization_permission_grants
     WHERE organization_id = ?
       ${permissionFilter}
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
     ${lock ? 'FOR UPDATE' : ''}`,
    params
  );
  return rows;
}

async function hasOrganizationPermission(executor, {
  userId,
  organizationId,
  permissionKey,
  lock = false,
}) {
  if (!isValidPositiveId(userId) || !isValidPositiveId(organizationId)) return false;
  if (!ORGANIZATION_PERMISSION_KEYS.includes(permissionKey)) return false;
  if (await isActiveSystemAdministrator(executor, Number(userId))) return true;

  const membershipId = await getActiveOrganizationMembershipId(
    executor,
    userId,
    organizationId,
    lock
  );
  if (!membershipId) return false;
  if (await hasCurrentPresidentAuthority(executor, {
    userId,
    organizationId,
    lock,
  })) return true;

  const grants = await getOrganizationPermissionGrants(executor, organizationId, {
    lock,
    permissionKey,
  });
  const [overrides] = await executor.execute(
    `SELECT effect
     FROM organization_member_permission_overrides
     WHERE membership_id = ?
       AND permission_key = ?
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
     LIMIT 1`,
    [membershipId, permissionKey]
  );

  if (grants.some((grant) => grant.effect === 'deny')
    || overrides.some((override) => override.effect === 'deny')) {
    return false;
  }
  if (overrides.some((override) => override.effect === 'allow')) return true;
  if (grants.some((grant) => grant.effect === 'allow')) return true;

  return false;
}

async function getEffectiveOrganizationPermissions(executor, userId, organizationId) {
  if (!isValidPositiveId(userId) || !isValidPositiveId(organizationId)) {
    throw new TypeError('Valid user and organization IDs are required.');
  }
  if (await isActiveSystemAdministrator(executor, Number(userId))) {
    return [...ORGANIZATION_PERMISSION_KEYS];
  }
  const membershipId = await getActiveOrganizationMembershipId(executor, userId, organizationId);
  if (!membershipId) return [];
  if (await hasCurrentPresidentAuthority(executor, { userId, organizationId })) {
    return [...ORGANIZATION_PERMISSION_KEYS];
  }

  const grants = await getOrganizationPermissionGrants(executor, organizationId);
  const [overrides] = await executor.execute(
    `SELECT permission_key, effect, expires_at
     FROM organization_member_permission_overrides
     WHERE membership_id = ?
       AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
    [membershipId]
  );

  return ORGANIZATION_PERMISSION_KEYS.filter((permissionKey) => {
    const relevantOverrides = overrides.filter((override) =>
      override.permission_key === permissionKey
    );
    if (relevantOverrides.some((override) => override.effect === 'deny')) return false;
    if (grants.some((grant) =>
      grant.permission_key === permissionKey
      && grant.effect === 'deny'
    )) return false;
    if (relevantOverrides.some((override) => override.effect === 'allow')) return true;
    return evaluateOrganizationPermission(grants, permissionKey);
  });
}

module.exports = {
  evaluateOrganizationPermission,
  getActiveOrganizationMembershipId,
  getEffectiveOrganizationPermissions,
  getOrganizationPermissionGrants,
  hasActivePresidentAuthority,
  hasOrganizationPermission,
  isActiveSystemAdministrator,
};

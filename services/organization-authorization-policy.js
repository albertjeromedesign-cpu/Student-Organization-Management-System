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

  const grants = await getOrganizationPermissionGrants(executor, organizationId, {
    lock,
    permissionKey,
  });
  const [membershipRows] = await executor.execute(
    `SELECT id
     FROM organization_members
     WHERE organization_id = ? AND user_id = ? AND membership_status = 'active'
     LIMIT 1`,
    [Number(organizationId), Number(userId)]
  );
  const membershipId = membershipRows[0] ? Number(membershipRows[0].id) : null;

  let overrides = [];
  if (membershipId) {
    const [overrideRows] = await executor.execute(
      `SELECT effect
       FROM organization_member_permission_overrides
       WHERE membership_id = ?
         AND permission_key = ?
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       LIMIT 1`,
      [membershipId, permissionKey]
    );
    overrides = overrideRows;
  }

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
  const grants = await getOrganizationPermissionGrants(executor, organizationId);
  let membershipId = null;
  const [membershipRows] = await executor.execute(
    `SELECT id
     FROM organization_members
     WHERE organization_id = ? AND user_id = ? AND membership_status = 'active'
     LIMIT 1`,
    [Number(organizationId), Number(userId)]
  );
  if (membershipRows[0]) {
    membershipId = Number(membershipRows[0].id);
  }

  let overrides = [];
  if (membershipId) {
    const [overrideRows] = await executor.execute(
      `SELECT permission_key, effect, expires_at
       FROM organization_member_permission_overrides
       WHERE membership_id = ?
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`,
      [membershipId]
    );
    overrides = overrideRows;
  }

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
  getEffectiveOrganizationPermissions,
  getOrganizationPermissionGrants,
  hasOrganizationPermission,
  isActiveSystemAdministrator,
};

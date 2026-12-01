const { SYSTEM_PERMISSION_KEYS } = require('../config/permission-keys');

const SYSTEM_ADMIN_IMPLICIT_PERMISSIONS = new Set([
  'system.organization_manage',
]);

function userHasPermission(user, permissionKey) {
  if (
    SYSTEM_PERMISSION_KEYS.includes(permissionKey)
    && Array.isArray(user?.permissions)
    && user.permissions.includes(permissionKey)
  ) {
    return true;
  }

  return user?.accountStatus === 'active'
    && Array.isArray(user.roles)
    && user.roles.includes('system_admin')
    && SYSTEM_ADMIN_IMPLICIT_PERMISSIONS.has(permissionKey);
}

module.exports = {
  userHasPermission,
};

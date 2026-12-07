const { SYSTEM_PERMISSION_KEYS } = require('../config/permission-keys');

const SYSTEM_ADMIN_IMPLICIT_PERMISSIONS = new Set(SYSTEM_PERMISSION_KEYS);

function userHasPermission(user, permissionKey) {
  return SYSTEM_ADMIN_IMPLICIT_PERMISSIONS.has(permissionKey)
    && user?.accountStatus === 'active'
    && Array.isArray(user.roles)
    && user.roles.includes('system_admin');
}

module.exports = {
  userHasPermission,
};

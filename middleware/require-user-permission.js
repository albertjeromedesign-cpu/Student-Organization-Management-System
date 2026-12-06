const { logAuditEvent } = require('../services/audit.service');
const { userHasPermission } = require('../utils/permissions');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');

function requireUserPermission(permissionKey) {
  const keys = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
  return async (req, res, next) => {
    if (!req.currentUser) {
      return res.status(401).json({ status: 'error', message: 'Authentication required.' });
    }

    const hasPermission = keys.some((key) => {
      if (!ORGANIZATION_PERMISSION_KEYS.includes(key)) {
        return userHasPermission(req.currentUser, key);
      }
      const requestedOrganizationId = Number(req.params?.organizationId);
      return Number.isSafeInteger(requestedOrganizationId)
        && Number(req.currentOrganization?.id) === requestedOrganizationId
        && (
          (
            key === 'organization.membership_manage'
            && req.isPresidentAuthority === true
          )
          || (
            Array.isArray(req.currentOrganizationPermissions)
            && req.currentOrganizationPermissions.includes(key)
          )
        );
    });
    if (!hasPermission) {
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'auth.permission_denied',
        targetType: 'permission',
        targetId: keys.join(','),
        details: { requestedPath: req.originalUrl },
        ipAddress: req.ip,
      });
      const error = new Error('Your account does not have permission to perform this action.');
      error.status = 403;
      return next(error);
    }

    return next();
  };
}

module.exports = requireUserPermission;

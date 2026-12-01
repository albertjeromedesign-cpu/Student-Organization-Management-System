const { logAuditEvent } = require('../services/audit.service');
const { userHasPermission } = require('../utils/permissions');

function requireUserPermission(permissionKey) {
  const keys = Array.isArray(permissionKey) ? permissionKey : [permissionKey];
  return async (req, res, next) => {
    if (!req.currentUser) {
      return res.status(401).json({ status: 'error', message: 'Authentication required.' });
    }

    const hasPermission = keys.some((key) => userHasPermission(req.currentUser, key));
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

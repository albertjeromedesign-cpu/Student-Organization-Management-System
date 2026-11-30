const { sanitizeReturnUrl } = require('../utils/validation');
const { logAuditEvent } = require('../services/audit.service');
const { isSystemRoleName } = require('../config/system-roles');

/**
 * Reusable role-based authorization guard.
 * Validates that the authenticated user possesses one or more required global roles.
 * Returns HTTP 403 Forbidden if unauthorized.
 */
function requireRole(allowedRoles) {
  const requestedRoles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
  const rolesArray = requestedRoles.filter(isSystemRoleName);

  return async (req, res, next) => {
    if (!req.currentUser) {
      if (req.accepts(['html', 'json']) === 'json') {
        return res.status(401).json({ status: 'error', message: 'Authentication required.' });
      }
      const returnTo = sanitizeReturnUrl(req.originalUrl);
      return res.redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    }

    const userRoles = req.currentUser.roles || [];
    const hasRole = rolesArray.some((role) => userRoles.includes(role));

    if (!hasRole) {
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'auth.access_denied',
        targetType: 'role_check',
        details: {
          requiredRoles: rolesArray,
          assignedRoles: userRoles,
          requestedPath: req.originalUrl,
        },
        ipAddress: req.ip,
      });

      res.status(403);
      if (req.accepts(['html', 'json']) === 'json') {
        return res.json({
          status: 'error',
          message: 'You do not have the required role to access this resource.',
        });
      }

      return res.renderPage('pages/403', {
        pageTitle: 'Access Denied | CSPC ORBIT',
        forbiddenTitle: 'Insufficient Permissions',
        forbiddenMessage:
          'Your account does not have the required role permissions to perform this action.',
      });
    }

    return next();
  };
}

module.exports = requireRole;


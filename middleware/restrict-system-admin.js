const { logAuditEvent } = require('../services/audit.service');

function restrictSystemAdmin(req, res, next) {
  if (!req.currentUser?.roles?.includes('system_admin')) {
    return next();
  }

  if (req.method === 'GET' && /^\/activities(?:\/\d+)?\/?$/.test(req.path)) {
    return next();
  }

  logAuditEvent({
    actorUserId: req.currentUser.id,
    action: 'auth.access_denied',
    targetType: 'role_check',
    details: {
      requiredRoles: ['non-system-admin'],
      assignedRoles: req.currentUser.roles,
      requestedPath: req.originalUrl,
    },
    ipAddress: req.ip,
  }).then(() => {
    if (req.accepts(['html', 'json']) === 'json') {
      return res.status(403).json({
        status: 'error',
        message: 'System administrators must use the administration interface.',
      });
    }
    return res.redirect('/admin');
  }).catch(next);
}

module.exports = restrictSystemAdmin;

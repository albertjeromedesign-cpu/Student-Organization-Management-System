const userService = require('../services/user.service');
const auditService = require('../services/audit.service');

/**
 * Middleware that loads the authenticated user's current profile, roles, and memberships
 * from the database on every request, attaching a safe object to req.currentUser and res.locals.currentUser.
 *
 * This ensures that role revocations or account suspensions take effect immediately without waiting
 * for long-lived session expiration.
 */
async function attachCurrentUser(req, res, next) {
  req.currentUser = null;
  res.locals.currentUser = null;

  if (!req.session || !req.session.userId) {
    return next();
  }

  try {
    const userContext = await userService.getUserAuthContext(req.session.userId);

    if (!userContext) {
      // User ID in session no longer exists in database
      req.session.destroy(() => {});
      return next();
    }

    const pendingSystemAdmin = userContext.accountStatus === 'pending'
      && userContext.roles.includes('system_admin');
    if (userContext.accountStatus !== 'active' && !pendingSystemAdmin) {
      await auditService.logAuditEvent({
        actorUserId: userContext.id,
        action: 'auth.access_denied',
        details: {
          reason: 'account_not_active_session_cleared',
          accountStatus: userContext.accountStatus,
        },
        ipAddress: req.ip,
      });

      req.session.destroy(() => {});
      return next();
    }

    req.currentUser = userContext;
    res.locals.currentUser = userContext;
    return next();
  } catch (error) {
    // In degraded mode or DB connectivity loss, fail safe: proceed unauthenticated without crashing
    console.warn('[auth] Could not load user auth context from database:', error.message || error);
    req.currentUser = null;
    res.locals.currentUser = null;
    return next();
  }
}

module.exports = attachCurrentUser;

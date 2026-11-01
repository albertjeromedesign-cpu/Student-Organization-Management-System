const { sanitizeReturnUrl } = require('../utils/validation');

/**
 * Reusable authentication guard.
 * Verifies that the user is authenticated with an active account.
 * Redirects browser requests to /login with a safe returnTo parameter.
 * Returns HTTP 401 for JSON requests.
 */
function requireAuth(req, res, next) {
  if (req.currentUser) {
    const missingRequiredProfile = typeof req.currentUser.firstName !== 'string'
      || !req.currentUser.firstName.trim()
      || typeof req.currentUser.lastName !== 'string'
      || !req.currentUser.lastName.trim()
      || !req.currentUser.collegeDepartmentId;
    if (
      req.session?.googleAuthenticated &&
      missingRequiredProfile
    ) {
      const path = `${req.baseUrl || ''}${req.path || ''}`;
      if (!['/student/profile', '/account/profile', '/logout'].includes(path)) {
        if (req.accepts(['html', 'json']) === 'json') {
          return res.status(403).json({
            status: 'error',
            message: 'Complete your required profile information before continuing.',
            redirect: '/student/profile?complete=1',
          });
        }
        return res.redirect('/student/profile?complete=1');
      }
    }
    return next();
  }

  if (req.accepts(['html', 'json']) === 'json') {
    return res.status(401).json({ status: 'error', message: 'Authentication required.' });
  }

  let returnTo = '';
  if (!req.method || ['GET', 'HEAD'].includes(req.method)) {
    returnTo = sanitizeReturnUrl(req.originalUrl, '');
  } else {
    const referer = typeof req.get === 'function' ? req.get('referer') : null;
    const host = typeof req.get === 'function' ? req.get('host') : null;
    if (referer && host) {
      try {
        const refererUrl = new URL(referer);
        if (refererUrl.host === host) {
          returnTo = sanitizeReturnUrl(
            `${refererUrl.pathname}${refererUrl.search}${refererUrl.hash}`,
            ''
          );
        }
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
  }

  if (returnTo === '/login' || returnTo.startsWith('/login?')) {
    returnTo = '';
  }
  return res.redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
}

module.exports = requireAuth;

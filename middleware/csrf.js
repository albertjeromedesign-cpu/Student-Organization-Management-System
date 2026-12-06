const csrfModule = require('@dr.pogodin/csurf');
const csrf = csrfModule.default || csrfModule;

const csrfProtectionMiddleware = csrf();
const multipartCsrfProtection = csrfProtectionMiddleware;

function isUnauthenticatedProtectedMutation(req) {
  if (req.currentUser || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return false;
  }

  return /^\/(?:logout(?:\/|$)|account(?:\/|$)|student(?:\/|$)|organizations(?:\/|$)|ssc(?:\/|$)|admin(?:\/|$)|dev(?:\/|$))/.test(
    req.path
  );
}

function csrfProtection(req, res, next) {
  // Multer must parse the multipart form before its CSRF token can be validated.
  if (
    req.method === 'POST' &&
    (typeof req.is !== 'function' || req.is('multipart/form-data')) &&
    (
      /^\/organizations\/\d+\/(?:documents\/?|minutes\/?|events\/?|events\/\d+\/update)$/.test(req.path) ||
      /^\/organizations\/\d+\/posts(?:\/\d+\/update)?$/.test(req.path) ||
      /^\/organizations\/\d+\/branding\/(?:logo|cover)$/.test(req.path) ||
      /^\/admin\/organizations\/\d+\/branding\/(?:logo|cover)$/.test(req.path) ||
      /^\/account\/profile(?:\/photo)?$/.test(req.path)
    )
  ) {
    return next();
  }
  if (isUnauthenticatedProtectedMutation(req)) {
    return next();
  }
  return csrfProtectionMiddleware(req, res, next);
}

/**
 * Attaches the CSRF token to res.locals for easy consumption in EJS templates.
 */
function attachCsrfToken(req, res, next) {
  try {
    if (typeof req.csrfToken === 'function') {
      res.locals.csrfToken = req.csrfToken();
    } else {
      res.locals.csrfToken = '';
    }
  } catch (err) {
    // Session may be unavailable or uninitialized
    res.locals.csrfToken = '';
  }
  next();
}

/**
 * Custom error handler for CSRF validation failures.
 */
function handleCsrfError(err, req, res, next) {
  if (err.code !== 'EBADCSRFTOKEN') {
    return next(err);
  }

  console.warn(`[csrf] Invalid CSRF token on ${req.method} ${req.originalUrl}`);

  res.status(403);
  if (req.accepts(['html', 'json']) === 'json') {
    return res.json({
      status: 'error',
      message: 'Invalid or expired security token. Please refresh the page and try again.',
    });
  }

  return res.renderPage('pages/403', {
    pageTitle: 'Session Expired or Invalid | CSPC ORBIT',
    forbiddenTitle: 'Form Session Expired',
    forbiddenMessage:
      'Your security token expired or is invalid. Please refresh the page and submit the form again.',
  });
}

module.exports = {
  csrfProtection,
  multipartCsrfProtection,
  isUnauthenticatedProtectedMutation,
  attachCsrfToken,
  handleCsrfError,
};

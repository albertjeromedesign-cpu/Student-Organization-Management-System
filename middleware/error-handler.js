const { loadConfig } = require('../config/env');

/**
 * Centralized error handler. Technical details go to the server log only;
 * the browser receives a safe message. The message is shown in development
 * to help debugging, never in production.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  console.error(`[error] ${req.method} ${req.originalUrl}`);
  console.error(error);

  const { isProduction } = loadConfig();
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
  res.status(status);

  const sendPlainFallback = (renderError) => {
    // The error page itself failed. Do not call next() here, it would loop.
    console.error('[error] Could not render the error page:', renderError);
    res.type('text/plain').send('Something went wrong on our side. Please try again later.');
  };

  if (error.code === 'EBADCSRFTOKEN') {
    res.status(403);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({
        status: 'error',
        message: 'Invalid or expired security token. Please refresh the page and try again.',
      });
    }
    return res.renderPage(
      'pages/403',
      {
        pageTitle: 'Session Expired or Invalid | CSPC ORBIT',
        forbiddenTitle: 'Form Session Expired',
        forbiddenMessage:
          'Your security token expired or is invalid. Please refresh the page and submit the form again.',
      },
      sendPlainFallback
    );
  }

  if (status === 403) {
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message: error.message || 'Access denied.' });
    }
    return res.renderPage(
      'pages/403',
      {
        pageTitle: 'Access Denied | CSPC ORBIT',
        forbiddenTitle: 'Access Denied',
        forbiddenMessage: error.message || 'You do not have permission to access the requested resource.',
      },
      sendPlainFallback
    );
  }

  if (req.accepts(['html', 'json']) === 'json') {
    return res.json({ status: 'error', message: 'Something went wrong on our side.' });
  }

  res.renderPage(
    'errors/500',
    {
      pageTitle: 'Something went wrong | CSPC ORBIT',
      pageDescription: 'An unexpected error occurred.',
      errorDetail: isProduction ? null : error.message,
    },
    sendPlainFallback
  );
}

module.exports = errorHandler;

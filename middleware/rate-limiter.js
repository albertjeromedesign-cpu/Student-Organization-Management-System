const rateLimit = require('express-rate-limit');
const { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } = require('../utils/password');

function recoveryRateLimitHandler(view, message, locals) {
  return (req, res) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Referrer-Policy', 'no-referrer');
    res.status(429);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message });
    }
    return res.renderPage(view, {
      hideChrome: true,
      activeNav: 'signin',
      pageTitle: 'Too Many Requests | CSPC ORBIT',
      ...locals(message),
    });
  };
}

/**
 * Rate limiter for login endpoint to protect against brute-force password guessing.
 * Allows 10 attempts per 15 minutes per IP address.
 */
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many login attempts from this IP address. Please try again after 15 minutes.',
  handler: (req, res, next, options) => {
    res.status(options.statusCode);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message: options.message });
    }
    return res.renderPage('pages/403', {
      pageTitle: 'Too Many Requests | CSPC ORBIT',
      forbiddenTitle: 'Too Many Attempts',
      forbiddenMessage: options.message,
    });
  },
});

/**
 * Rate limiter for registration endpoint to prevent bot registrations and form flooding.
 * Allows 10 registration requests per hour per IP address.
 */
const registerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many registration attempts from this IP address. Please try again later.',
  handler: (req, res, next, options) => {
    res.status(options.statusCode);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message: options.message });
    }
    return res.renderPage('pages/403', {
      pageTitle: 'Too Many Requests | CSPC ORBIT',
      forbiddenTitle: 'Too Many Attempts',
      forbiddenMessage: options.message,
    });
  },
});

const passwordResetRequestRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message = 'Too many password reset requests. Please try again later.';
    res.status(429);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message });
    }
    return res.renderPage('pages/auth/forgot-password', {
      hideChrome: true,
      pageTitle: 'Forgot Password?',
      activeNav: 'signin',
      errors: { general: message },
      values: { email: '' },
      extraStyles: ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'],
      extraScripts: ['/js/auth-form.js'],
    });
  },
});

const passwordResetSubmitRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    const message = 'Too many password reset attempts. Request a new reset link and try again.';
    res.status(429);
    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({ status: 'error', message });
    }
    return res.renderPage('pages/auth/reset-password', {
      hideChrome: true,
      pageTitle: 'Reset Password',
      activeNav: 'signin',
      token: '',
      validToken: false,
      errors: { general: message },
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      extraStyles: ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'],
      extraScripts: ['/js/auth-form.js'],
    });
  },
});

const accountRecoveryRequestRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: recoveryRateLimitHandler(
    'pages/auth/account-recovery-request',
    'Too many ICTU recovery requests. Please try again later.',
    (message) => ({
      errors: { general: message },
      values: {},
      extraStyles: ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'],
      extraScripts: ['/js/auth-form.js'],
    })
  ),
});

const accountRecoveryStatusRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  handler: recoveryRateLimitHandler(
    'pages/auth/account-recovery-status',
    'Too many recovery status lookups. Please try again later.',
    (message) => ({
      error: message,
      recoveryStatus: null,
      lookupPerformed: false,
      values: {},
      extraStyles: ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'],
    })
  ),
});

const accountRecoveryResetRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: recoveryRateLimitHandler(
    'pages/auth/account-recovery-reset',
    'Too many recovery authorization attempts. Request assistance from ICTU if you need a new code.',
    (message) => ({
      errors: { general: message },
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
      extraStyles: ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'],
      extraScripts: ['/js/auth-form.js', '/js/password-reset.js'],
    })
  ),
});

module.exports = {
  loginRateLimiter,
  registerRateLimiter,
  passwordResetRequestRateLimiter,
  passwordResetSubmitRateLimiter,
  accountRecoveryRequestRateLimiter,
  accountRecoveryStatusRateLimiter,
  accountRecoveryResetRateLimiter,
};


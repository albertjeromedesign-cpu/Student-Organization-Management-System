const rateLimit = require('express-rate-limit');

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

module.exports = {
  loginRateLimiter,
  registerRateLimiter,
};


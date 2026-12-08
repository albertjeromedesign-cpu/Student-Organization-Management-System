const { loadConfig } = require('../config/env');
const emailService = require('../services/email.service');
const passwordResetService = require('../services/password-reset.service');
const { isValidEmail, normalizeEmail } = require('../utils/validation');
const {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  validatePasswordPolicy,
} = require('../utils/password');

const RESET_CONFIRMATION = 'If an account exists with that email address, a password reset link has been sent.';
const AUTH_STYLES = ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'];

function renderForgotPasswordPage(res, {
  status = 200,
  errors = {},
  email = '',
} = {}) {
  return res.status(status).renderPage('pages/auth/forgot-password', {
    hideChrome: true,
    pageTitle: 'Forgot Password?',
    activeNav: 'signin',
    errors,
    values: { email },
    extraStyles: AUTH_STYLES,
    extraScripts: ['/js/auth-form.js'],
  });
}

function renderResetPasswordPage(res, {
  status = 200,
  token = '',
  validToken = false,
  errors = {},
} = {}) {
  return res.status(status).renderPage('pages/auth/reset-password', {
    hideChrome: true,
    pageTitle: 'Reset Password',
    activeNav: 'signin',
    token,
    validToken,
    errors,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
    extraStyles: AUTH_STYLES,
    extraScripts: ['/js/auth-form.js', '/js/password-reset.js'],
  });
}

function logEmailDeliveryFailure(error) {
  const code = typeof error?.code === 'string' && /^[a-z0-9_-]{1,40}$/i.test(error.code)
    ? error.code
    : 'SMTP_FAILURE';
  const responseCode = Number.isInteger(error?.responseCode)
    ? error.responseCode
    : undefined;
  console.error('[password-reset] Email delivery failed', {
    code,
    ...(responseCode ? { responseCode } : {}),
  });
}

function showForgotPassword(_req, res) {
  return renderForgotPasswordPage(res);
}

async function processForgotPassword(req, res, next) {
  const email = normalizeEmail(req.body?.email);
  if (!isValidEmail(email)) {
    return renderForgotPasswordPage(res, {
      status: 400,
      errors: { email: 'Please provide a valid email address.' },
      email,
    });
  }

  try {
    const resetRequest = await passwordResetService.createPasswordResetToken(email);
    if (resetRequest) {
      Promise.resolve()
        .then(() => emailService.sendPasswordResetEmail(resetRequest))
        .catch(logEmailDeliveryFailure);
    }

    req.session.flash = { type: 'success', message: RESET_CONFIRMATION };
    return res.redirect('/forgot-password');
  } catch (error) {
    return next(error);
  }
}

async function showResetPassword(req, res, next) {
  res.set('Referrer-Policy', 'no-referrer');
  const token = typeof req.query?.token === 'string' ? req.query.token : '';

  try {
    if (!await passwordResetService.isPasswordResetTokenValid(token)) {
      return renderResetPasswordPage(res, {
        status: 400,
        errors: {
          general: 'This reset link is invalid, expired, or has already been used.',
        },
      });
    }

    return renderResetPasswordPage(res, { token, validToken: true });
  } catch (error) {
    return next(error);
  }
}

function renderInvalidResetLink(res) {
  return renderResetPasswordPage(res, {
    status: 400,
    errors: {
      general: 'This reset link is invalid, expired, or has already been used.',
    },
  });
}

async function processResetPassword(req, res, next) {
  const token = typeof req.body?.token === 'string' ? req.body.token : '';

  try {
    if (!await passwordResetService.isPasswordResetTokenValid(token)) {
      return renderInvalidResetLink(res);
    }

    const { newPassword, confirmPassword } = req.body || {};
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return renderResetPasswordPage(res, {
        status: 400,
        token,
        validToken: true,
        errors: { general: 'Enter and confirm your new password.' },
      });
    }

    const passwordCheck = validatePasswordPolicy(newPassword);
    if (!passwordCheck.isValid) {
      return renderResetPasswordPage(res, {
        status: 400,
        token,
        validToken: true,
        errors: { newPassword: passwordCheck.message },
      });
    }
    if (newPassword !== confirmPassword) {
      return renderResetPasswordPage(res, {
        status: 400,
        token,
        validToken: true,
        errors: { confirmPassword: 'The new password and confirmation do not match.' },
      });
    }

    await passwordResetService.completePasswordReset({
      token,
      newPassword,
      confirmPassword,
    }, { ipAddress: req.ip });

    const config = loadConfig();
    return req.session.destroy((error) => {
      if (error) return next(error);
      res.clearCookie(config.session.cookieName, {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.isProduction,
        path: '/',
      });
      return res.redirect('/login?reset=success');
    });
  } catch (error) {
    if (!(error instanceof passwordResetService.PasswordResetError)) {
      return next(error);
    }
    if (error.code === 'INVALID_TOKEN') return renderInvalidResetLink(res);
    if (error.code === 'PASSWORD_MISMATCH') {
      return renderResetPasswordPage(res, {
        status: 400,
        token,
        validToken: true,
        errors: { confirmPassword: error.message },
      });
    }
    if (['INVALID_PASSWORD', 'PASSWORD_UNCHANGED'].includes(error.code)) {
      return renderResetPasswordPage(res, {
        status: 400,
        token,
        validToken: true,
        errors: { newPassword: error.message },
      });
    }
    return next(error);
  }
}

module.exports = {
  RESET_CONFIRMATION,
  showForgotPassword,
  processForgotPassword,
  showResetPassword,
  processResetPassword,
  renderForgotPasswordPage,
  renderResetPasswordPage,
  logEmailDeliveryFailure,
};

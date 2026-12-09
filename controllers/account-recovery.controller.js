const { loadConfig } = require('../config/env');
const accountRecoveryService = require('../services/account-recovery.service');
const {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  validatePasswordPolicy,
} = require('../utils/password');
const { isValidEmail, normalizeEmail } = require('../utils/validation');

const AUTH_STYLES = ['/css/crt-warp.css', '/css/auth-login-controls.css', '/css/auth-password-reset.css'];
const ALLOWED_STATUS_REFERENCE = /^ICTU-\d{4}-[A-F0-9]{32}$/;

function noStore(res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Referrer-Policy', 'no-referrer');
}

function renderRequestPage(res, {
  status = 200,
  errors = {},
  values = {},
} = {}) {
  noStore(res);
  return res.status(status).renderPage('pages/auth/account-recovery-request', {
    hideChrome: true,
    pageTitle: 'Request ICTU Password Recovery',
    activeNav: 'signin',
    errors,
    values,
    extraStyles: AUTH_STYLES,
    extraScripts: ['/js/auth-form.js'],
  });
}

function renderStatusPage(res, {
  status = 200,
  error = '',
  recoveryStatus = null,
  lookupPerformed = false,
  values = {},
} = {}) {
  noStore(res);
  return res.status(status).renderPage('pages/auth/account-recovery-status', {
    hideChrome: true,
    pageTitle: 'Check Recovery Request',
    activeNav: 'signin',
    error,
    recoveryStatus,
    lookupPerformed,
    values,
    extraStyles: AUTH_STYLES,
  });
}

function renderResetPage(res, {
  status = 200,
  errors = {},
} = {}) {
  noStore(res);
  return res.status(status).renderPage('pages/auth/account-recovery-reset', {
    hideChrome: true,
    pageTitle: 'Set a New Password',
    activeNav: 'signin',
    errors,
    minPasswordLength: MIN_PASSWORD_LENGTH,
    maxPasswordLength: MAX_PASSWORD_LENGTH,
    extraStyles: AUTH_STYLES,
    extraScripts: ['/js/auth-form.js', '/js/password-reset.js'],
  });
}

function cleanText(value, maxLength, { allowLineBreaks = false } = {}) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const controlPattern = allowLineBreaks ? /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/ : /[\u0000-\u001F\u007F]/;
  if (!text || text.length > maxLength || controlPattern.test(text)) return null;
  return text;
}

function showRequest(_req, res) {
  return renderRequestPage(res);
}

async function submitRequest(req, res, next) {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body
    : {};
  const studentNumber = cleanText(body.studentNumber, 50);
  const requesterName = cleanText(body.requesterName, 255);
  const submittedEmail = normalizeEmail(body.email);
  const reason = cleanText(body.reason, 2000, { allowLineBreaks: true });
  const errors = {};

  if (!studentNumber) errors.studentNumber = 'Enter a valid student number.';
  if (!requesterName) errors.requesterName = 'Enter your name as shown in your institutional records.';
  if (!isValidEmail(submittedEmail)) errors.email = 'Enter a valid email address.';
  if (!reason || reason.length < 10) errors.reason = 'Briefly explain why you need assistance (at least 10 characters).';

  const values = {
    studentNumber: studentNumber || '',
    requesterName: requesterName || '',
    email: submittedEmail || '',
    reason: reason || '',
  };
  if (Object.keys(errors).length) return renderRequestPage(res, { status: 400, errors, values });

  try {
    const result = await accountRecoveryService.createRecoveryRequest({
      studentNumber,
      requesterName,
      submittedEmail,
      reason,
    });
    noStore(res);
    return res.status(200).renderPage('pages/auth/account-recovery-confirmation', {
      hideChrome: true,
      pageTitle: 'ICTU Recovery Request Received',
      activeNav: 'signin',
      reference: result.reference,
      extraStyles: AUTH_STYLES,
    });
  } catch (error) {
    return next(error);
  }
}

function showStatus(_req, res) {
  return renderStatusPage(res);
}

async function submitStatus(req, res, next) {
  const studentNumber = cleanText(req.body?.studentNumber, 50);
  const reference = typeof req.body?.reference === 'string'
    ? req.body.reference.trim().toUpperCase()
    : '';
  if (!studentNumber || !ALLOWED_STATUS_REFERENCE.test(reference)) {
    return renderStatusPage(res, {
      status: 400,
      error: 'Enter the student number and recovery reference provided when the request was submitted.',
      values: { studentNumber: studentNumber || '', reference },
    });
  }

  try {
    const recoveryStatus = await accountRecoveryService.getPublicRequestStatus(studentNumber, reference);
    return renderStatusPage(res, {
      recoveryStatus,
      lookupPerformed: true,
      values: { studentNumber, reference },
    });
  } catch (error) {
    return next(error);
  }
}

function showReset(_req, res) {
  return renderResetPage(res);
}

async function submitReset(req, res, next) {
  const code = typeof req.body?.authorizationCode === 'string'
    ? req.body.authorizationCode.trim().toLowerCase()
    : '';
  const { newPassword, confirmPassword } = req.body || {};
  try {
    if (!await accountRecoveryService.isRecoveryAuthorizationValid(code)) {
      return renderResetPage(res, {
        status: 400,
        errors: { general: 'This recovery authorization is invalid, expired, or has already been used.' },
      });
    }
    if (typeof newPassword !== 'string' || typeof confirmPassword !== 'string') {
      return renderResetPage(res, {
        status: 400,
        errors: { general: 'Enter the recovery authorization, new password, and confirmation.' },
      });
    }
    const passwordCheck = validatePasswordPolicy(newPassword);
    if (!passwordCheck.isValid) {
      return renderResetPage(res, {
        status: 400,
        errors: { newPassword: passwordCheck.message },
      });
    }
    if (newPassword !== confirmPassword) {
      return renderResetPage(res, {
        status: 400,
        errors: { confirmPassword: 'The new password and confirmation do not match.' },
      });
    }

    await accountRecoveryService.completeAccountRecovery(
      { code, newPassword, confirmPassword },
      { ipAddress: req.ip }
    );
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
    if (!(error instanceof accountRecoveryService.AccountRecoveryError)) return next(error);
    if (error.code === 'INVALID_AUTHORIZATION') {
      return renderResetPage(res, {
        status: 400,
        errors: { general: error.message },
      });
    }
    if (error.code === 'PASSWORD_MISMATCH') {
      return renderResetPage(res, {
        status: 400,
        errors: { confirmPassword: error.message },
      });
    }
    if (['INVALID_PASSWORD', 'PASSWORD_UNCHANGED'].includes(error.code)) {
      return renderResetPage(res, {
        status: 400,
        errors: { newPassword: error.message },
      });
    }
    return next(error);
  }
}

module.exports = {
  showRequest,
  submitRequest,
  showStatus,
  submitStatus,
  showReset,
  submitReset,
  renderRequestPage,
  renderStatusPage,
  renderResetPage,
};

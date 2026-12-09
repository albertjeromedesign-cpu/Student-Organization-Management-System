const express = require('express');
const authController = require('../controllers/auth.controller');
const passwordResetController = require('../controllers/password-reset.controller');
const accountRecoveryController = require('../controllers/account-recovery.controller');
const requireAuth = require('../middleware/require-auth');
const {
  loginRateLimiter,
  registerRateLimiter,
  passwordResetRequestRateLimiter,
  passwordResetSubmitRateLimiter,
  accountRecoveryRequestRateLimiter,
  accountRecoveryStatusRateLimiter,
  accountRecoveryResetRateLimiter,
} = require('../middleware/rate-limiter');

const router = express.Router();

router.get('/login', authController.showLogin);
router.post('/login', loginRateLimiter, authController.processLogin);
router.get('/forgot-password', passwordResetController.showForgotPassword);
router.post(
  '/forgot-password',
  passwordResetRequestRateLimiter,
  passwordResetController.processForgotPassword
);
router.get('/reset-password', passwordResetController.showResetPassword);
router.post(
  '/reset-password',
  passwordResetSubmitRateLimiter,
  passwordResetController.processResetPassword
);
router.get('/account-recovery/request', accountRecoveryController.showRequest);
router.post(
  '/account-recovery/request',
  accountRecoveryRequestRateLimiter,
  accountRecoveryController.submitRequest
);
router.get('/account-recovery/status', accountRecoveryController.showStatus);
router.post(
  '/account-recovery/status',
  accountRecoveryStatusRateLimiter,
  accountRecoveryController.submitStatus
);
router.get('/account-recovery/reset', accountRecoveryController.showReset);
router.post(
  '/account-recovery/reset',
  accountRecoveryResetRateLimiter,
  accountRecoveryController.submitReset
);

router.get('/register', authController.showRegister);
router.post('/register', registerRateLimiter, authController.processRegister);
router.get('/auth/google/login', loginRateLimiter, authController.startGoogleLogin);
router.get('/auth/google/register', registerRateLimiter, authController.startGoogleRegistration);
router.get('/auth/google/callback', authController.processGoogleCallback);

router.post('/logout', requireAuth, authController.processLogout);

module.exports = router;

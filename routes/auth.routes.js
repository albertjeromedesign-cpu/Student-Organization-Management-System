const express = require('express');
const authController = require('../controllers/auth.controller');
const requireAuth = require('../middleware/require-auth');
const { loginRateLimiter, registerRateLimiter } = require('../middleware/rate-limiter');

const router = express.Router();

router.get('/login', authController.showLogin);
router.post('/login', loginRateLimiter, authController.processLogin);

router.get('/register', authController.showRegister);
router.post('/register', registerRateLimiter, authController.processRegister);
router.get('/auth/google/login', loginRateLimiter, authController.startGoogleLogin);
router.get('/auth/google/register', registerRateLimiter, authController.startGoogleRegistration);
router.get('/auth/google/callback', authController.processGoogleCallback);

router.post('/logout', requireAuth, authController.processLogout);

module.exports = router;

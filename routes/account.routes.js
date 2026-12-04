const express = require('express');
const requireAuth = require('../middleware/require-auth');
const accountController = require('../controllers/account.controller');
const profileController = require('../controllers/student-profile.controller');
const profilePhotoController = require('../controllers/profile-photo.controller');
const settingsController = require('../controllers/settings.controller');

const router = express.Router();

router.get('/profile', requireAuth, accountController.showProfile);
router.get('/password-security', requireAuth, settingsController.showPasswordSecurity);
router.post('/password-security', requireAuth, settingsController.processPasswordChange);
router.get('/help-support', requireAuth, settingsController.showHelpSupport);
router.get('/privacy-policy-terms', requireAuth, settingsController.showPrivacyPolicyTerms);
router.get('/profile-photo/:filename', requireAuth, profilePhotoController.serveProfilePhoto);
router.post(
  '/profile',
  requireAuth,
  profilePhotoController.uploadProfilePhoto,
  profileController.processProfileUpdate
);

module.exports = router;

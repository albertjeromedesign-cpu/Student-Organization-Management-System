const express = require('express');
const requireAuth = require('../middleware/require-auth');
const accountController = require('../controllers/account.controller');
const profileController = require('../controllers/student-profile.controller');
const { rejectProfilePhotoChange } = require('../controllers/profile-photo-readonly.controller');

const router = express.Router();

router.get('/profile', requireAuth, accountController.showProfile);
router.post('/profile', requireAuth, profileController.processProfileUpdate);
router.post('/profile/photo', requireAuth, rejectProfilePhotoChange);
router.post('/profile/photo/remove', requireAuth, rejectProfilePhotoChange);

module.exports = router;

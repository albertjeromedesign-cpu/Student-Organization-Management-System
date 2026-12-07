const express = require('express');
const requireAuth = require('../middleware/require-auth');
const requireRole = require('../middleware/require-role');
const restrictSystemAdmin = require('../middleware/restrict-system-admin');

const studentDashboardController = require('../controllers/student-dashboard.controller');
const activitiesController = require('../controllers/activities.controller');
const eventRegistrationController = require('../controllers/event-registration.controller');
const organizationsController = require('../controllers/organizations.controller');
const membershipApplicationsController = require('../controllers/membership-applications.controller');
const notificationsController = require('../controllers/notifications.controller');
const studentProfileController = require('../controllers/student-profile.controller');
const participationController = require('../controllers/participation.controller');
const organizationFeedController = require('../controllers/organization-feed.controller');
const eventAttendanceController = require('../controllers/event-attendance.controller');

const router = express.Router();
router.use(restrictSystemAdmin);

// Public discovery pages; account actions and personal data remain protected.
router.get('/activities', activitiesController.listActivities);
router.get('/activities/:id', activitiesController.showActivityDetail);
router.get(
  '/attendance/check-in/:token',
  (req, res, next) => {
    res.set('Referrer-Policy', 'no-referrer');
    next();
  },
  requireAuth,
  requireRole('student'),
  eventAttendanceController.showCheckInConfirmation
);
router.post(
  '/attendance/check-in/:token',
  requireAuth,
  requireRole('student'),
  eventAttendanceController.checkInFromQr
);
router.get('/organizations', organizationsController.listOrganizations);
router.get(
  '/organizations/:id/academic-years/:academicYearId/officers/:userId/profile-photo',
  organizationsController.servePublicOfficerProfilePhoto
);
router.get('/organizations/:id/members/:academicYearId', organizationsController.showOrganizationMembers);
router.get('/organizations/:id/members', organizationsController.showOrganizationMembers);
router.get('/organizations/:id', organizationsController.showOrganizationDetail);
router.post('/organizations/:id/follow', requireAuth, organizationsController.processFollowOrganization);
router.post('/organizations/:id/unfollow', requireAuth, organizationsController.processUnfollowOrganization);
router.post(
  '/organizations/:id/posts/:postId/like',
  requireAuth,
  organizationFeedController.toggleLike
);
router.get('/organizations/:id/documents/:documentId/download', organizationsController.downloadPublicDocument);
router.get('/organizations/:id/documents/:documentId', organizationsController.openPublicDocument);

// 1. Dashboard
router.get('/dashboard', requireAuth, studentDashboardController.showDashboard);

// 2. Event registration
router.post('/activities/:id/register', requireAuth, eventRegistrationController.processRegister);
router.post('/activities/:id/cancel-registration', requireAuth, eventRegistrationController.processCancelRegistration);
router.post('/activities/:id/interest', requireAuth, eventRegistrationController.processSetEventInterest);

// 3. Membership applications
router.post('/organizations/:id/apply', requireAuth, membershipApplicationsController.processApply);
router.post('/organizations/:id/withdraw-application', requireAuth, membershipApplicationsController.processWithdraw);
router.get('/membership-applications', requireAuth, membershipApplicationsController.listApplications);

// 4. Notifications
router.get('/notifications', requireAuth, notificationsController.listNotifications);
router.get('/notifications/unread-count', requireAuth, notificationsController.getUnreadCount);
router.post('/notifications/:id/open', requireAuth, notificationsController.processOpenNotification);
router.post('/notifications/:id/read', requireAuth, notificationsController.processMarkAsRead);
router.post('/notifications/read-all', requireAuth, notificationsController.processMarkAllAsRead);

// 5. Personal account pages
router.get('/profile', requireAuth, studentProfileController.showProfile);
router.post('/profile', requireAuth, studentProfileController.processProfileUpdate);
router.get('/participation', requireAuth, participationController.showParticipation);

module.exports = router;

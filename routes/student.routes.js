const express = require('express');
const requireAuth = require('../middleware/require-auth');
const restrictSystemAdmin = require('../middleware/restrict-system-admin');

const studentDashboardController = require('../controllers/student-dashboard.controller');
const activitiesController = require('../controllers/activities.controller');
const eventRegistrationController = require('../controllers/event-registration.controller');
const eventFeedbackController = require('../controllers/event-feedback.controller');
const eventEvaluationResponsesController = require('../controllers/event-evaluation-responses.controller');
const organizationsController = require('../controllers/organizations.controller');
const membershipApplicationsController = require('../controllers/membership-applications.controller');
const notificationsController = require('../controllers/notifications.controller');
const studentProfileController = require('../controllers/student-profile.controller');
const participationController = require('../controllers/participation.controller');

const router = express.Router();
router.use(restrictSystemAdmin);

// Public discovery pages; account actions and personal data remain protected.
router.get('/activities', activitiesController.listActivities);
router.get('/activities/:id', activitiesController.showActivityDetail);
router.get('/organizations', organizationsController.listOrganizations);
router.get('/organizations/:id/members/:academicYearId', organizationsController.showOrganizationMembers);
router.get('/organizations/:id/members', organizationsController.showOrganizationMembers);
router.get('/organizations/:id', organizationsController.showOrganizationDetail);
router.post('/organizations/:id/follow', requireAuth, organizationsController.processFollowOrganization);
router.post('/organizations/:id/unfollow', requireAuth, organizationsController.processUnfollowOrganization);
router.get('/organizations/:id/documents/:documentId/download', organizationsController.downloadPublicDocument);
router.get('/organizations/:id/documents/:documentId', organizationsController.openPublicDocument);

// 1. Dashboard
router.get('/dashboard', requireAuth, studentDashboardController.showDashboard);

// 2. Event registration
router.post('/activities/:id/register', requireAuth, eventRegistrationController.processRegister);
router.post('/activities/:id/cancel-registration', requireAuth, eventRegistrationController.processCancelRegistration);
router.post('/activities/:id/interest', requireAuth, eventRegistrationController.processSetEventInterest);
router.post('/activities/:id/feedback', requireAuth, eventFeedbackController.processSubmitEventFeedback);
router.get('/activities/:id/evaluation', requireAuth, eventEvaluationResponsesController.showParticipantEvaluation);
router.post('/activities/:id/evaluation', requireAuth, eventEvaluationResponsesController.processSubmitEvaluation);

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

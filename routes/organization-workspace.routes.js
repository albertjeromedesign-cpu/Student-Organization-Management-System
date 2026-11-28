const express = require('express');
const requireAuth = require('../middleware/require-auth');
const restrictSystemAdmin = require('../middleware/restrict-system-admin');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const requireUserPermission = require('../middleware/require-user-permission');
const requirePublicRelationsOfficer = require('../middleware/require-public-relations-officer');
const controller = require('../controllers/organization-workspace.controller');
const eventController = require('../controllers/organization-events.controller');
const eventEvaluationController = require('../controllers/organization-event-evaluations.controller');
const eventEvaluationResponsesController = require('../controllers/event-evaluation-responses.controller');
const brandingController = require('../controllers/organization-branding.controller');

const router = express.Router();
const workspaceAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowedRoles: ['member', 'officer', 'president', 'adviser', 'vice_president', 'secretary', 'treasurer'],
});
const brandingMembershipAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowedRoles: [],
});
const leadershipAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowedRoles: ['officer', 'president'],
});
const presidentAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowedRoles: ['president'],
});
router.use(requireAuth);
router.use(restrictSystemAdmin);
router.post(
  '/:organizationId/branding/:asset',
  brandingMembershipAccess,
  brandingController.validateAsset,
  brandingController.requireBrandingPermission,
  brandingController.uploadBranding
);
router.use('/:organizationId', workspaceAccess);
router.use('/:organizationId', controller.loadWorkspaceContext);

router.get('/:organizationId/workspace', controller.showWorkspace);
router.get('/:organizationId/minutes', controller.showMeetingMinutes);
router.get('/:organizationId/minutes/new', controller.showNewMeetingMinutes);
router.post('/:organizationId/minutes', controller.requireMeetingMinutesManage, controller.uploadMeetingMinutes);
router.get('/:organizationId/minutes/:minutesId/document/download', controller.downloadMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId/document', controller.openMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId', controller.showMeetingMinutesDetail);
router.get('/:organizationId/members', controller.showMembers);
router.post('/:organizationId/members/:membershipId/status', presidentAccess, requireUserPermission('organization.membership_manage'), controller.processMemberStatus);
router.post('/:organizationId/members/:membershipId/role', presidentAccess, requireUserPermission('organization.membership_manage'), controller.processMemberRole);

router.get('/:organizationId/applications', presidentAccess, requireUserPermission('organization.membership_manage'), controller.showApplications);
router.post('/:organizationId/applications/:applicationId/review', presidentAccess, requireUserPermission('organization.membership_manage'), controller.processApplicationReview);
router.post(
  '/:organizationId/membership-applications/status',
  presidentAccess,
  requireUserPermission('organization.membership_manage'),
  controller.processMembershipApplicationsStatus
);

router.get(
  '/:organizationId/proposals/:proposalId',
  requireOrganizationMembership({ paramName: 'organizationId', allowedRoles: ['officer', 'president', 'adviser'] }),
  requireUserPermission('organization.activity_view'),
  controller.showProposal
);

router.get('/:organizationId/calendar', requireUserPermission('organization.event_view'), eventController.showCalendar);
router.get('/:organizationId/events', requireUserPermission('organization.event_view'), eventController.showEvents);
router.get(
  '/:organizationId/events/:eventId/registrations',
  requireUserPermission('organization.event_view'),
  eventController.showRegistrations
);
router.get(
  '/:organizationId/events/:eventId/registrations/export.csv',
  requireUserPermission('organization.event_view'),
  eventController.exportRegistrations
);
router.get(
  '/:organizationId/events/:eventId/evaluation',
  requirePublicRelationsOfficer,
  requireUserPermission('organization.event_edit'),
  eventEvaluationController.showEvaluation
);
router.get(
  '/:organizationId/events/:eventId/evaluation/versions',
  requirePublicRelationsOfficer,
  requireUserPermission('organization.event_edit'),
  eventEvaluationController.showPublishedVersions
);
router.get(
  '/:organizationId/events/:eventId/evaluation/responses',
  requirePublicRelationsOfficer,
  requireUserPermission('organization.event_edit'),
  eventEvaluationResponsesController.showEvaluationResponses
);
router.post(
  '/:organizationId/events/:eventId/evaluation/draft',
  requirePublicRelationsOfficer,
  requireUserPermission('organization.event_edit'),
  eventEvaluationController.saveDraft
);
router.post(
  '/:organizationId/events/:eventId/evaluation/publish',
  requirePublicRelationsOfficer,
  requireUserPermission('organization.event_edit'),
  eventEvaluationController.publishDraft
);
router.get('/:organizationId/events/new', requirePublicRelationsOfficer, eventController.showNewEvent);
router.post('/:organizationId/events', requirePublicRelationsOfficer, eventController.createEvent);
router.get('/:organizationId/events/:eventId/edit', requirePublicRelationsOfficer, eventController.showEditEvent);
router.post('/:organizationId/events/:eventId/update', requirePublicRelationsOfficer, eventController.updateEvent);
router.post('/:organizationId/events/:eventId/delete', workspaceAccess, requirePublicRelationsOfficer, requireUserPermission('organization.event_delete'), eventController.processDeleteEvent);
router.post('/:organizationId/events/:eventId/submit', requirePublicRelationsOfficer, eventController.processSubmitEvent);
router.post('/:organizationId/events/:eventId/cancel', leadershipAccess, requireUserPermission('organization.event_cancel'), eventController.processCancelEvent);
router.get('/:organizationId/events/:eventId', requireUserPermission('organization.event_view'), eventController.showEvent);

router.get('/:organizationId/my-tasks', controller.showMyTasks);
router.post('/:organizationId/my-tasks/:taskId/update', controller.updateMyTask);
router.get('/:organizationId/tasks', controller.showTasks);
router.post('/:organizationId/tasks', leadershipAccess, controller.createTask);
router.get('/:organizationId/tasks/:taskId/history/:historyId/attachments/:attachmentId', controller.downloadTaskAttachment);
router.post('/:organizationId/tasks/:taskId/delete', leadershipAccess, controller.deleteTask);
router.post('/:organizationId/tasks/:taskId/update', controller.updateTask);

router.get('/:organizationId/documents', controller.requireDocumentView, controller.showDocuments);
router.post('/:organizationId/documents', controller.uploadDocument);
router.get('/:organizationId/documents/:documentId', controller.requireDocumentView, controller.openDocument);
router.get('/:organizationId/documents/:documentId/download', controller.requireDocumentView, controller.downloadDocument);
router.post('/:organizationId/documents/:documentId/archive', leadershipAccess, requireUserPermission('organization.document_manage'), controller.processDocumentArchive);

module.exports = router;

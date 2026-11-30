const express = require('express');
const requireAuth = require('../middleware/require-auth');
const restrictSystemAdmin = require('../middleware/restrict-system-admin');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const requireUserPermission = require('../middleware/require-user-permission');
const requirePublicRelationsOfficer = require('../middleware/require-public-relations-officer');
const controller = require('../controllers/organization-workspace.controller');
const eventController = require('../controllers/organization-events.controller');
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
router.get('/:organizationId/minutes', requireUserPermission('organization.minutes_view'), controller.showMeetingMinutes);
router.get('/:organizationId/minutes/new', requireUserPermission('organization.minutes_view'), requireUserPermission('organization.minutes_manage'), controller.showNewMeetingMinutes);
router.post('/:organizationId/minutes', requireUserPermission('organization.minutes_view'), requireUserPermission('organization.minutes_manage'), controller.requireMeetingMinutesManage, controller.uploadMeetingMinutes);
router.get('/:organizationId/minutes/:minutesId/document/download', requireUserPermission('organization.minutes_view'), controller.downloadMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId/document', requireUserPermission('organization.minutes_view'), controller.openMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId', requireUserPermission('organization.minutes_view'), controller.showMeetingMinutesDetail);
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
router.get('/:organizationId/events/new', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_create'), requirePublicRelationsOfficer, eventController.showNewEvent);
router.post('/:organizationId/events', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_create'), requirePublicRelationsOfficer, eventController.createEvent);
router.get('/:organizationId/events/:eventId/edit', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_edit'), requirePublicRelationsOfficer, eventController.showEditEvent);
router.post('/:organizationId/events/:eventId/update', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_edit'), requirePublicRelationsOfficer, eventController.updateEvent);
router.post('/:organizationId/events/:eventId/delete', workspaceAccess, requireUserPermission('organization.event_view'), requirePublicRelationsOfficer, requireUserPermission('organization.event_delete'), eventController.processDeleteEvent);
router.post('/:organizationId/events/:eventId/submit', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_submit'), eventController.processSubmitEvent);
router.post('/:organizationId/events/:eventId/cancel', leadershipAccess, requireUserPermission('organization.event_view'), requireUserPermission('organization.event_cancel'), eventController.processCancelEvent);
router.get('/:organizationId/events/:eventId', requireUserPermission('organization.event_view'), eventController.showEvent);

router.get('/:organizationId/documents', controller.requireDocumentView, controller.showDocuments);
router.post('/:organizationId/documents', controller.requireDocumentView, requireUserPermission('organization.document_upload'), controller.uploadDocument);
router.get('/:organizationId/documents/:documentId', controller.requireDocumentView, controller.openDocument);
router.get('/:organizationId/documents/:documentId/download', controller.requireDocumentView, controller.downloadDocument);
router.post('/:organizationId/documents/:documentId/archive', leadershipAccess, controller.requireDocumentView, requireUserPermission('organization.document_manage'), controller.processDocumentArchive);

module.exports = router;

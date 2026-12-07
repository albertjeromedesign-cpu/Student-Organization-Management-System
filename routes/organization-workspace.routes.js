const express = require('express');
const requireAuth = require('../middleware/require-auth');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const requireUserPermission = require('../middleware/require-user-permission');
const controller = require('../controllers/organization-workspace.controller');
const eventController = require('../controllers/organization-events.controller');
const eventAttendanceController = require('../controllers/event-attendance.controller');
const brandingController = require('../controllers/organization-branding.controller');
const feedController = require('../controllers/organization-feed.controller');
const memberPermissionsController = require('../controllers/admin-member-permissions.controller');
const auditLogsController = require('../controllers/audit-logs.controller');

const router = express.Router();
const workspaceAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowSystemAdmin: true,
});
const brandingMembershipAccess = requireOrganizationMembership({
  paramName: 'organizationId',
  allowSystemAdmin: true,
});
router.use(requireAuth);
router.post(
  '/:organizationId/branding/:asset',
  brandingMembershipAccess,
  brandingController.validateAsset,
  brandingController.requireBrandingPermission,
  brandingController.uploadBranding
);
router.use('/:organizationId', workspaceAccess);
router.use('/:organizationId', controller.loadWorkspaceContext);

router.get(
  '/:organizationId/audit-logs/export.csv',
  auditLogsController.requireOrganizationAuditAccess,
  auditLogsController.exportOrganizationAuditLogs
);
router.get(
  '/:organizationId/audit-logs',
  auditLogsController.requireOrganizationAuditAccess,
  auditLogsController.showOrganizationAuditLogs
);
router.get('/:organizationId/workspace', controller.showWorkspace);
router.get('/:organizationId/posts', feedController.showWorkspacePosts);
router.post('/:organizationId/posts', feedController.createPost);
router.post('/:organizationId/posts/:postId/update', feedController.updatePost);
router.post('/:organizationId/posts/:postId/delete', feedController.deletePost);
router.get('/:organizationId/minutes', requireUserPermission('organization.minutes_view'), controller.showMeetingMinutes);
router.get('/:organizationId/minutes/new', requireUserPermission('organization.minutes_view'), requireUserPermission('organization.minutes_manage'), controller.showNewMeetingMinutes);
router.post('/:organizationId/minutes', requireUserPermission('organization.minutes_view'), requireUserPermission('organization.minutes_manage'), controller.requireMeetingMinutesManage, controller.uploadMeetingMinutes);
router.get('/:organizationId/minutes/:minutesId/document/download', requireUserPermission('organization.minutes_view'), controller.downloadMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId/document', requireUserPermission('organization.minutes_view'), controller.openMeetingMinutesDocument);
router.get('/:organizationId/minutes/:minutesId', requireUserPermission('organization.minutes_view'), controller.showMeetingMinutesDetail);
router.get('/:organizationId/members', controller.showMembers);
router.post('/:organizationId/members/:membershipId/status', requireUserPermission('organization.membership_manage'), controller.processMemberStatus);
router.get(
  '/:organizationId/members/:membershipId/permissions',
  requireUserPermission('organization.membership_manage'),
  memberPermissionsController.showWorkspaceMemberPermissions
);
router.post(
  '/:organizationId/members/:membershipId/permissions',
  requireUserPermission('organization.membership_manage'),
  memberPermissionsController.saveWorkspaceMemberPermissionChanges
);

router.get('/:organizationId/applications', requireUserPermission('organization.membership_manage'), controller.showApplications);
router.post('/:organizationId/applications/:applicationId/review', requireUserPermission('organization.membership_manage'), controller.processApplicationReview);
router.post(
  '/:organizationId/membership-applications/status',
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
router.get(
  '/:organizationId/events/:eventId/attendance',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.showAttendance
);
router.get(
  '/:organizationId/events/:eventId/attendance/export.csv',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.exportAttendanceCsv
);
router.get(
  '/:organizationId/events/:eventId/attendance/export.xlsx',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.exportAttendanceXlsx
);
router.post(
  '/:organizationId/events/:eventId/attendance/sessions/:sessionId/open',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.processOpenSession
);
router.post(
  '/:organizationId/events/:eventId/attendance/sessions/:sessionId/close',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.processCloseSession
);
router.post(
  '/:organizationId/events/:eventId/attendance/sessions/:sessionId/qr',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.processGenerateQr
);
router.get(
  '/:organizationId/events/:eventId/attendance/sessions/:sessionId/logs',
  requireUserPermission('organization.event_view'),
  requireUserPermission('organization.event_attendance_manage'),
  eventAttendanceController.getLiveLogs
);
router.get('/:organizationId/events/new', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_create'), eventController.showNewEvent);
router.post('/:organizationId/events', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_create'), eventController.createEvent);
router.get('/:organizationId/events/:eventId/edit', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_edit'), eventController.showEditEvent);
router.post('/:organizationId/events/:eventId/update', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_edit'), eventController.updateEvent);
router.post('/:organizationId/events/:eventId/delete', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_delete'), eventController.processDeleteEvent);
router.post('/:organizationId/events/:eventId/submit', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_submit'), eventController.processSubmitEvent);
router.post('/:organizationId/events/:eventId/cancel', requireUserPermission('organization.event_view'), requireUserPermission('organization.event_cancel'), eventController.processCancelEvent);
router.get('/:organizationId/events/:eventId', requireUserPermission('organization.event_view'), eventController.showEvent);

router.get('/:organizationId/documents', controller.requireDocumentView, controller.showDocuments);
router.post('/:organizationId/documents', controller.requireDocumentView, requireUserPermission('organization.document_upload'), controller.uploadDocument);
router.post(
  '/:organizationId/resources/:resourceType/:resourceId/academic-year',
  controller.processResourceAcademicYearAssignment
);
router.get('/:organizationId/documents/:documentId', controller.requireDocumentView, controller.openDocument);
router.get('/:organizationId/documents/:documentId/download', controller.requireDocumentView, controller.downloadDocument);
router.post('/:organizationId/documents/:documentId/delete', controller.requireDocumentView, requireUserPermission('organization.document_upload'), controller.processDocumentDelete);

module.exports = router;

// Admin routes for System Administrator dashboard and management
const express = require('express');
const requireAuth = require('../middleware/require-auth');
const requireRole = require('../middleware/require-role');
const requireUserPermission = require('../middleware/require-user-permission');
const controller = require('../controllers/admin.controller');
const brandingController = require('../controllers/organization-branding.controller');
const organizationDirectoriesController = require('../controllers/admin-organization-directories.controller');
const memberPermissionsController = require('../controllers/admin-member-permissions.controller');
const auditLogsController = require('../controllers/audit-logs.controller');
const presidentAuthorityController = require('../controllers/admin-president-authority.controller');
const accountRecoveryController = require('../controllers/admin-account-recovery.controller');

const router = express.Router();

router.use(requireAuth);
router.use(requireRole('system_admin'));

function validatePositiveIntegerParam(req, res, next, value, name) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    const error = new Error(`Invalid ${name}.`);
    error.status = 400;
    return next(error);
  }
  return next();
}

router.param('userId', validatePositiveIntegerParam);
router.param('orgId', validatePositiveIntegerParam);
router.param('membershipId', validatePositiveIntegerParam);
router.param('eventId', validatePositiveIntegerParam);
router.param('academicYearId', validatePositiveIntegerParam);
router.param('positionId', validatePositiveIntegerParam);
router.param('assignmentId', validatePositiveIntegerParam);
router.param('grantId', validatePositiveIntegerParam);
router.param('presidentAuthorityId', validatePositiveIntegerParam);
router.param('requestId', validatePositiveIntegerParam);

const canViewUsers = requireUserPermission(['system.user_manage', 'system.permission_manage']);
const canManageUsers = requireUserPermission('system.user_manage');
const canManageOrganizations = requireUserPermission('system.organization_manage');
const canViewAuditLogs = requireUserPermission('system.audit_view');

function requireActiveSystemAdmin(req, res, next) {
  if (
    req.currentUser?.accountStatus !== 'active'
    || !req.currentUser.roles?.includes('system_admin')
  ) {
    const error = new Error('Only an active System Administrator can manage President Authority.');
    error.status = 403;
    return next(error);
  }
  return next();
}

router.get('/', controller.showDashboard);
router.get('/audit-logs/export.csv', canViewAuditLogs, auditLogsController.exportSystemAuditLogs);
router.get('/audit-logs', canViewAuditLogs, auditLogsController.showSystemAuditLogs);
router.get('/users', canViewUsers, controller.listUsers);
router.get('/users/:userId/edit-data', canViewUsers, controller.getUserEditData);
router.get('/users/:userId', canViewUsers, controller.showUser);
router.post('/users/:userId/delete', canManageUsers, controller.deleteUser);
router.post('/users/:userId/status', canManageUsers, controller.updateUserStatus);
router.post('/users/:userId/college-department', canManageUsers, controller.updateUserCollegeDepartment);
router.post('/users/:userId/role', canManageUsers, controller.updateStudentRole);
router.post('/users/:userId/permissions', requireUserPermission('system.permission_manage'), controller.updateUserPermissions);
router.post('/users/:userId/memberships', canManageUsers, controller.addUserMembership);
router.post('/users/:userId/memberships/:membershipId', canManageUsers, controller.updateUserMembership);
router.post('/users/:userId/memberships/:membershipId/remove', canManageUsers, controller.removeUserMembership);
router.get('/account-recovery', canManageUsers, accountRecoveryController.showRequests);
router.get('/account-recovery/:requestId', canManageUsers, accountRecoveryController.showRequest);
router.post('/account-recovery/:requestId/approve', canManageUsers, accountRecoveryController.approveRequest);
router.post('/account-recovery/:requestId/reject', canManageUsers, accountRecoveryController.rejectRequest);

router.get('/organizations', canManageOrganizations, controller.listOrganizations);
router.get(
  '/organizations/:orgId/members',
  canManageOrganizations,
  memberPermissionsController.showOrganizationMembers
);
router.post(
  '/organizations/:orgId/members/academic-years',
  canManageOrganizations,
  memberPermissionsController.createOrganizationAcademicYear
);
router.post(
  '/organizations/:orgId/members/academic-years/:academicYearId/activate',
  canManageOrganizations,
  memberPermissionsController.activateOrganizationAcademicYear
);
router.get(
  '/organizations/:orgId/members/:membershipId/permissions',
  canManageOrganizations,
  memberPermissionsController.showMemberPermissions
);
router.post(
  '/organizations/:orgId/members/:membershipId/permissions',
  canManageOrganizations,
  memberPermissionsController.saveMemberPermissionChanges
);
router.get(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority/history',
  requireActiveSystemAdmin,
  presidentAuthorityController.getPresidentHistory
);
router.get(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority',
  requireActiveSystemAdmin,
  presidentAuthorityController.getActivePresident
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority',
  requireActiveSystemAdmin,
  presidentAuthorityController.designatePresident
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority/:presidentAuthorityId/replace',
  requireActiveSystemAdmin,
  presidentAuthorityController.replacePresident
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority/:presidentAuthorityId/revoke',
  requireActiveSystemAdmin,
  presidentAuthorityController.revokePresident
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/president-authority/:presidentAuthorityId/end',
  requireActiveSystemAdmin,
  presidentAuthorityController.endPresidentTerm
);
router.get(
  '/organizations/:orgId/member-account-search',
  canManageOrganizations,
  controller.searchOrganizationMemberAccounts
);
router.get('/organization-academic-years', canManageOrganizations, organizationDirectoriesController.showAcademicYears);
router.post('/organization-academic-years', canManageOrganizations, organizationDirectoriesController.createAcademicYear);
router.post(
  '/organization-academic-years/:orgId/templates',
  canManageOrganizations,
  organizationDirectoriesController.savePositionTemplate
);
router.post(
  '/organization-academic-years/:orgId/templates/reorder',
  canManageOrganizations,
  organizationDirectoriesController.reorderPositionTemplates
);
router.post(
  '/organization-academic-years/:orgId/templates/:templateId/delete',
  canManageOrganizations,
  organizationDirectoriesController.deletePositionTemplate
);
router.post(
  '/organization-academic-years/:orgId/templates/:templateId',
  canManageOrganizations,
  organizationDirectoriesController.savePositionTemplate
);
router.post(
  '/organization-academic-years/:orgId/templates/:templateId/status',
  canManageOrganizations,
  organizationDirectoriesController.setPositionTemplateActive
);
router.get('/organizations/create', canManageOrganizations, controller.showCreateOrganizationForm);
router.post('/organizations/create', canManageOrganizations, controller.createOrganization);
router.post('/organizations/:orgId/update', canManageOrganizations, controller.updateOrganization);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/settings',
  canManageOrganizations,
  organizationDirectoriesController.updateAcademicYear
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/delete',
  canManageOrganizations,
  organizationDirectoriesController.deleteAcademicYear
);
router.get(
  '/organizations/:orgId/academic-years/:academicYearId',
  canManageOrganizations,
  organizationDirectoriesController.showOrganizationAcademicYear
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions',
  canManageOrganizations,
  organizationDirectoriesController.savePosition
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions/reorder',
  canManageOrganizations,
  organizationDirectoriesController.reorderPositions
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/members/reorder',
  canManageOrganizations,
  organizationDirectoriesController.reorderMembers
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions/:positionId/delete',
  canManageOrganizations,
  organizationDirectoriesController.deletePosition
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions/:positionId',
  canManageOrganizations,
  organizationDirectoriesController.savePosition
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions/:positionId/status',
  canManageOrganizations,
  organizationDirectoriesController.setPositionActive
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/positions/:positionId/assignment',
  canManageOrganizations,
  organizationDirectoriesController.saveMember
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/members',
  canManageOrganizations,
  organizationDirectoriesController.saveMember
);
router.post(
  '/organizations/:orgId/academic-years/:academicYearId/members/:assignmentId',
  canManageOrganizations,
  organizationDirectoriesController.saveMember
);
router.post(
  '/organizations/:orgId/branding/:asset',
  canManageOrganizations,
  brandingController.validateAsset,
  brandingController.uploadBranding
);
router.get('/organizations/:orgId', canManageOrganizations, controller.showOrganization);
router.post('/organizations/:orgId/delete', canManageOrganizations, controller.deleteOrganization);
router.post('/organizations/:orgId/members', canManageOrganizations, controller.addMembership);
router.post('/organizations/:orgId/members/:membershipId', canManageOrganizations, controller.updateMembership);
router.post('/organizations/:orgId/members/:membershipId/remove', canManageOrganizations, controller.removeMembership);

module.exports = router;

const {
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
} = require('../services/organization-workspace.service');
const { resolveActiveNav } = require('./navigation');
const { canViewOrganizationAuditLogs } = require('./organization-audit-permissions');

function baseLocals(req) {
  const permissions = new Set(req.currentOrganizationPermissions || []);
  const membership = req.currentMembership || {};
  const isSystemAdmin = req.isSystemAdminForOrganization === true;
  const isPresidentAuthority = req.isPresidentAuthority === true;
  const canViewDocuments = permissions.has('organization.document_view');
  const canViewMinutes = permissions.has('organization.minutes_view');
  const canViewEvents = permissions.has('organization.event_view');
  const canCreateEvent = canViewEvents
    && permissions.has('organization.event_create');
  const canManageMinutes = canViewMinutes
    && permissions.has('organization.minutes_manage');
  const canUploadDocuments = canViewDocuments
    && permissions.has('organization.document_upload');
  const documentUploadCategories = canUploadDocuments ? getDocumentUploadCategories() : [];
  const activeNav = resolveActiveNav(req.originalUrl.split('?')[0]);
  return {
    organization: req.currentOrganization,
    membership,
    organizationId: req.currentOrganization.id,
    isSystemAdmin,
    canManageMembers: isSystemAdmin
      || isPresidentAuthority
      || permissions.has('organization.membership_manage'),
    canViewAuditLogs: canViewOrganizationAuditLogs({
      isSystemAdmin,
      permissions,
      hasPresidentAuthority: isPresidentAuthority,
    }),
    canManageMembershipApplications: isSystemAdmin
      || isPresidentAuthority
      || permissions.has('organization.membership_manage'),
    membershipApplicationsOpen: req.currentOrganization.membership_applications_open == null
      || Number(req.currentOrganization.membership_applications_open) === 1,
    canViewEvents,
    canCreateEvent,
    canViewDocuments,
    documentUploadCategories,
    canUploadDocuments,
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label })),
    canManageBranding: permissions.has('organization.branding_manage'),
    canViewMinutes,
    canManageMinutes,
    brandingReturnTo: `/organizations/${req.currentOrganization.id}/workspace`,
    activeNav,
    extraStyles: ['/css/organization.css'],
  };
}

module.exports = { baseLocals };

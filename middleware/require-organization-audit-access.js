const auditService = require('../services/audit.service');
const { canViewOrganizationAuditLogs } = require('../utils/organization-audit-permissions');

async function requireOrganizationAuditAccess(req, res, next) {
  const allowed = canViewOrganizationAuditLogs({
    isSystemAdmin: req.isSystemAdminForOrganization === true,
    permissions: req.currentOrganizationPermissions || [],
    hasPresidentAuthority: req.isPresidentAuthority === true,
  });
  if (allowed) return next();

  const organizationId = req.currentOrganization && req.currentOrganization.id;
  const error = new Error("You do not have permission to view this organization's audit logs.");
  error.status = 403;
  try {
    await auditService.logAuditEvent({
      actorUserId: req.currentUser && req.currentUser.id,
      action: 'auth.access_denied',
      targetType: 'organization',
      targetId: organizationId,
      details: { reason: 'organization_audit_view_permission_required' },
      ipAddress: req.ip,
    });
  } catch (auditError) {
    return next(auditError);
  }
  return next(error);
}

module.exports = requireOrganizationAuditAccess;

const { isOrganizationPresident } = require('../services/member-permission.service');

function canViewOrganizationAuditLogs({
  isSystemAdmin = false,
  permissions = [],
  membership = {},
} = {}) {
  if (isSystemAdmin) return true;
  const permissionSet = new Set(permissions);
  if (isOrganizationPresident(membership)) {
    return permissionSet.has('organization.membership_manage');
  }
  return permissionSet.has('organization.audit_view');
}

module.exports = { canViewOrganizationAuditLogs };

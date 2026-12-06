function canViewOrganizationAuditLogs({
  isSystemAdmin = false,
  permissions = [],
  hasPresidentAuthority = false,
} = {}) {
  if (isSystemAdmin) return true;
  const permissionSet = new Set(permissions);
  if (hasPresidentAuthority) return true;
  return permissionSet.has('organization.audit_view');
}

module.exports = { canViewOrganizationAuditLogs };

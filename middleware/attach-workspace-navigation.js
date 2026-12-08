const {
  getCurrentOrganizationYearAssignments,
} = require('../services/organization-academic-year.service');

async function attachWorkspaceNavigation(req, res, next) {
  res.locals.workspaceMemberships = [];

  if (
    !req.currentUser
    || req.currentUser.accountStatus !== 'active'
    || !['GET', 'HEAD'].includes(req.method)
    || (Array.isArray(req.currentUser.roles) && req.currentUser.roles.includes('system_admin'))
  ) {
    return next();
  }

  const activeMemberships = (req.currentUser.memberships || []).filter((membership) =>
    membership.membership_status === 'active'
    && membership.organization_status === 'active'
  );

  try {
    if (!activeMemberships.length) return next();

    const assignments = await getCurrentOrganizationYearAssignments(
      activeMemberships.map((membership) => membership.organization_id),
      req.currentUser.id
    );
    const assignedOrganizationIds = new Set(
      assignments.map((assignment) => Number(assignment.organization_id))
    );
    res.locals.workspaceMemberships = activeMemberships.filter((membership) =>
      assignedOrganizationIds.has(Number(membership.organization_id))
    );
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = attachWorkspaceNavigation;

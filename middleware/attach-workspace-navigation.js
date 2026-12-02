const {
  getCurrentOrganizationYearAssignment,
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
    const assignments = await Promise.all(activeMemberships.map((membership) =>
      getCurrentOrganizationYearAssignment(membership.organization_id, req.currentUser.id)
    ));
    res.locals.workspaceMemberships = activeMemberships.filter((_, index) => assignments[index]);
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = attachWorkspaceNavigation;

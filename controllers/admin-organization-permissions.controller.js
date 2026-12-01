const {
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DETAILS,
} = require('../config/permission-keys');
const {
  OrganizationPermissionGrantError,
  createOrganizationPermissionGrant,
  getOrganization,
  listOrganizationPermissionGrants,
  listOrganizations,
  revokeOrganizationPermissionGrant,
  updateOrganizationPermissionGrant,
} = require('../services/organization-permission-grant.service');

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function organizationPermissionsUrl(organizationId = null) {
  return organizationId
    ? `/admin/organization-permissions?organizationId=${encodeURIComponent(organizationId)}`
    : '/admin/organization-permissions';
}

async function showOrganizationPermissions(req, res, next) {
  try {
    const organizations = await listOrganizations();
    const rawOrganizationId = req.query.organizationId;
    let selectedOrganization = null;
    let grants = [];
    if (rawOrganizationId !== undefined && rawOrganizationId !== '') {
      selectedOrganization = await getOrganization(rawOrganizationId);
      if (!selectedOrganization) {
        setFlash(req, 'error', 'Select a valid organization.');
        return res.redirect(organizationPermissionsUrl());
      }
      grants = await listOrganizationPermissionGrants(selectedOrganization.id);
    }

    return res.renderPage('admin/organization-permissions', {
      pageTitle: 'Organization Permission Management',
      extraStyles: ['/css/organization.css'],
      organizations,
      selectedOrganization,
      grants,
      organizationPermissionKeys: ORGANIZATION_PERMISSION_KEYS,
      permissionDetails: PERMISSION_DETAILS,
    });
  } catch (error) {
    return next(error);
  }
}

async function createGrant(req, res, next) {
  const organizationId = req.params.orgId;
  try {
    await createOrganizationPermissionGrant({
      organizationId,
      actorId: req.currentUser.id,
      input: req.body,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Organization permission grant created.');
  } catch (error) {
    if (!(error instanceof OrganizationPermissionGrantError)) return next(error);
    setFlash(req, 'error', error.message);
  }
  return res.redirect(organizationPermissionsUrl(organizationId));
}

async function updateGrant(req, res, next) {
  const organizationId = req.params.orgId;
  try {
    await updateOrganizationPermissionGrant({
      organizationId,
      grantId: req.params.grantId,
      actorId: req.currentUser.id,
      input: req.body,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Organization permission grant updated.');
  } catch (error) {
    if (!(error instanceof OrganizationPermissionGrantError)) return next(error);
    setFlash(req, 'error', error.message);
  }
  return res.redirect(organizationPermissionsUrl(organizationId));
}

async function revokeGrant(req, res, next) {
  const organizationId = req.params.orgId;
  try {
    await revokeOrganizationPermissionGrant({
      organizationId,
      grantId: req.params.grantId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Organization permission grant revoked.');
  } catch (error) {
    if (!(error instanceof OrganizationPermissionGrantError)) return next(error);
    setFlash(req, 'error', error.message);
  }
  return res.redirect(organizationPermissionsUrl(organizationId));
}

module.exports = {
  createGrant,
  revokeGrant,
  showOrganizationPermissions,
  updateGrant,
};

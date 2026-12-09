const {
  MemberPermissionError,
  getMemberPermissionPage,
  getWorkspaceMemberPermissionPage,
  saveMemberPermissions,
  saveWorkspaceMemberPermissions,
} = require('../services/member-permission.service');
const directoryService = require('../services/organization-academic-year.service');
const presidentAuthorityService = require('../services/organization-president-authority.service');
const { PERMISSION_DETAILS } = require('../config/permission-keys');
const {
  getOrganizationMemberDirectoryReturnUrl,
} = require('../utils/organization-member-directory');

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

async function showOrganizationMembers(req, res, next) {
  try {
    const organizationId = req.params.orgId;
    const [organizations, academicYears, currentAcademicYear] = await Promise.all([
      directoryService.listDirectoryOrganizations(),
      directoryService.listOrganizationDirectoryYears(organizationId),
      directoryService.getCurrentOrganizationYear(organizationId),
    ]);
    const organization = organizations.find(
      (item) => String(item.id) === String(organizationId)
    );
    if (!organization) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
    }

    let selectedAcademicYear = null;
    const activeAcademicYearCount = academicYears.filter(
      (year) => Number(year.is_active) === 1
    ).length;
    if (req.query.academicYearId !== undefined) {
      selectedAcademicYear = academicYears.find(
        (year) => String(year.id) === String(req.query.academicYearId)
      );
      if (!selectedAcademicYear) {
        return res.status(404).renderPage('pages/404', { pageTitle: 'Academic Year Not Found' });
      }
    } else {
      const defaultYear = currentAcademicYear
        || (activeAcademicYearCount > 1 ? null : academicYears[0] || null);
      selectedAcademicYear = defaultYear
        ? academicYears.find((year) => String(year.id) === String(defaultYear.id)) || null
        : null;
    }

    const [yearData, members] = await Promise.all([
      selectedAcademicYear
        ? directoryService.getOrganizationYearAdminData(organizationId, selectedAcademicYear.id)
        : Promise.resolve(null),
      selectedAcademicYear
        ? directoryService.listOrganizationMembersForAdmin(organizationId, selectedAcademicYear.id)
        : Promise.resolve([]),
    ]);
    const activePresidentAuthority = yearData
      ? await presidentAuthorityService.getActivePresidentAuthority({
        organizationId,
        academicYearId: selectedAcademicYear.id,
      })
      : null;
    return res.renderPage('admin/organization-members', {
      pageTitle: `Positions | ${organization.name}`,
      organization: yearData ? yearData.organization : organization,
      academicYears,
      academicYear: yearData ? yearData.academicYear : null,
      activeAcademicYearCount,
      positions: yearData ? yearData.positions : [],
      candidates: yearData ? yearData.candidates : [],
      members,
      activePresidentAuthority,
      canManagePresidentAuthority: req.currentUser?.accountStatus === 'active'
        && req.currentUser.roles?.includes('system_admin') === true,
      directoryPath: yearData
        ? `/admin/organizations/${organizationId}/academic-years/${yearData.academicYear.id}`
        : null,
      extraStyles: ['/css/organization.css'],
      extraScripts: [
        '/js/organization-year-admin.js',
        '/js/organization-member-sort.js',
        '/js/president-authority-controls.js',
      ],
    });
  } catch (error) {
    if (error instanceof MemberPermissionError) {
      if (error.status === 404) return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
      return next(error);
    }
    if (error instanceof directoryService.DirectoryError && error.status === 404) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
    }
    return next(error);
  }
}

async function createOrganizationAcademicYear(req, res, next) {
  const organizationId = req.params.orgId;
  const managementPath = `/admin/organizations/${organizationId}/members`;
  try {
    const result = await directoryService.createAcademicYear({
      organizationId,
      startYear: req.body.startYear,
      endYear: req.body.endYear,
      actorId: req.currentUser.id,
    });
    setFlash(
      req,
      'success',
      `Academic Year ${result.name} created. Copied ${result.copiedPositionCount} position${result.copiedPositionCount === 1 ? '' : 's'} with no officer assignments.`
    );
    return res.redirect(`${managementPath}?academicYearId=${result.id}`);
  } catch (error) {
    if (error instanceof directoryService.DirectoryError || error.status) {
      setFlash(req, 'error', error.message);
      return res.redirect(managementPath);
    }
    return next(error);
  }
}

async function activateOrganizationAcademicYear(req, res, next) {
  const { orgId, academicYearId } = req.params;
  try {
    const result = await directoryService.activateOrganizationAcademicYear({
      organizationId: orgId,
      academicYearId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(
      req,
      'success',
      result.changed
        ? `Active Academic Year changed to ${result.academicYearName}. Workspace access now follows officers assigned in this year.`
        : `${result.academicYearName} is already the active Academic Year.`
    );
  } catch (error) {
    if (error instanceof directoryService.DirectoryError || error.status) {
      setFlash(req, 'error', error.message);
    } else {
      return next(error);
    }
  }
  return res.redirect(`/admin/organizations/${orgId}/members?academicYearId=${academicYearId}`);
}

async function showMemberPermissions(req, res, next) {
  try {
    const result = await getMemberPermissionPage(req.params.orgId, req.params.membershipId);
    return res.renderPage('admin/member-permissions', {
      pageTitle: `${result.member.full_name} Permissions | ${result.organization.name}`,
      organization: result.organization,
      member: result.member,
      overrides: result.overrides,
      effectivePermissions: result.effectivePermissions,
      permissionKeys: result.permissionKeys,
      permissionDetails: PERMISSION_DETAILS,
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/admin-member-permissions.js'],
    });
  } catch (error) {
    if (error instanceof MemberPermissionError) {
      setFlash(req, 'error', error.message);
      return res.redirect(`/admin/organizations/${req.params.orgId}/members`);
    }
    return next(error);
  }
}

async function showWorkspaceMemberPermissions(req, res, next) {
  const organizationId = req.currentOrganization.id;
  const membershipId = req.params.membershipId;
  const membersReturnHref = getOrganizationMemberDirectoryReturnUrl(
    organizationId,
    req.query.returnTo,
    { academicYearId: req.query.academicYearId }
  );
  const permissionQuery = new URLSearchParams({
    academicYearId: String(req.query.academicYearId || ''),
    returnTo: membersReturnHref,
  });
  try {
    const result = await getWorkspaceMemberPermissionPage(
      organizationId,
      membershipId,
      req.currentUser.id,
      req.query.academicYearId
    );
    return res.renderPage('admin/member-permissions', {
      pageTitle: `${result.member.full_name} Permissions | ${result.organization.name}`,
      organization: result.organization,
      member: result.member,
      overrides: result.overrides,
      effectivePermissions: result.effectivePermissions,
      permissionKeys: result.permissionKeys,
      permissionDetails: PERMISSION_DETAILS,
      isSelfTarget: result.isSelfTarget,
      isPresident: result.isPresident,
      readOnly: result.isSelfTarget && (result.isPresident || result.isSystemAdministrator),
      membersReturnHref,
      permissionFormAction: `/organizations/${organizationId}/members/${membershipId}/permissions?${permissionQuery.toString()}`,
      extraStyles: ['/css/organization.css'],
      extraScripts: result.isSelfTarget && (result.isPresident || result.isSystemAdministrator)
        ? []
        : ['/js/admin-member-permissions.js'],
    });
  } catch (error) {
    return next(error);
  }
}

async function saveMemberPermissionChanges(req, res, next) {
  const organizationId = req.params.orgId;
  try {
    const enabled = Array.isArray(req.body.permissions)
      ? req.body.permissions
      : req.body.permissions
        ? [req.body.permissions]
        : [];
    await saveMemberPermissions({
      organizationId,
      membershipId: req.params.membershipId,
      actorId: req.currentUser.id,
      enabledPermissionKeys: enabled,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Member permissions saved.');
  } catch (error) {
    if (error instanceof MemberPermissionError) {
      setFlash(req, 'error', error.message);
    } else {
      return next(error);
    }
  }
  return res.redirect(`/admin/organizations/${organizationId}/members/${req.params.membershipId}/permissions`);
}

async function saveWorkspaceMemberPermissionChanges(req, res, next) {
  const organizationId = req.currentOrganization.id;
  const membershipId = req.params.membershipId;
  const membersReturnHref = getOrganizationMemberDirectoryReturnUrl(
    organizationId,
    req.query.returnTo,
    { academicYearId: req.query.academicYearId }
  );
  const permissionQuery = new URLSearchParams({
    academicYearId: String(req.query.academicYearId || ''),
    returnTo: membersReturnHref,
  });
  const returnPath = `/organizations/${organizationId}/members/${membershipId}/permissions?${permissionQuery.toString()}`;
  try {
    const enabled = Array.isArray(req.body.permissions)
      ? req.body.permissions
      : req.body.permissions
        ? [req.body.permissions]
        : [];
    const result = await saveWorkspaceMemberPermissions({
      organizationId,
      membershipId,
      actorId: req.currentUser.id,
      enabledPermissionKeys: enabled,
      academicYearId: req.query.academicYearId,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Member permissions saved.');
    if (result.isSelfTarget && !enabled.includes('organization.membership_manage')) {
      return res.redirect(membersReturnHref);
    }
  } catch (error) {
    if (error instanceof MemberPermissionError && error.status === 400) {
      setFlash(req, 'error', error.message);
    } else {
      return next(error);
    }
  }
  return res.redirect(returnPath);
}

module.exports = {
  showOrganizationMembers,
  createOrganizationAcademicYear,
  activateOrganizationAcademicYear,
  showMemberPermissions,
  saveMemberPermissionChanges,
  showWorkspaceMemberPermissions,
  saveWorkspaceMemberPermissionChanges,
};

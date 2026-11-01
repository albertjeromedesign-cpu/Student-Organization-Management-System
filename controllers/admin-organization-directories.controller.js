const directoryService = require('../services/organization-academic-year.service');
const { removeOrganizationImage } = require('../utils/organization-branding');

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function pagePath(orgId, yearId) {
  return `/admin/organizations/${orgId}/academic-years/${yearId}`;
}

function handleError(req, res, next, error, redirectPath) {
  if (error instanceof directoryService.DirectoryError || error.status) {
    setFlash(req, 'error', error.message);
    return res.redirect(redirectPath);
  }
  return next(error);
}

async function showAcademicYears(req, res, next) {
  try {
    const organizations = await directoryService.listDirectoryOrganizations();
    const requestedOrganizationId = String(req.query.organizationId || '');
    const selectedOrganization = organizations.find(
      (organization) => String(organization.id) === requestedOrganizationId
    );
    const organizationId = selectedOrganization ? String(selectedOrganization.id) : '';
    const [academicYears, previousAcademicYears, positionTemplates] = organizationId
      ? await Promise.all([
        directoryService.listAcademicYears(organizationId),
        directoryService.listOrganizationAcademicYears(organizationId),
        directoryService.listOrganizationPositionTemplates(organizationId),
      ])
      : [[], [], []];
    return res.renderPage('admin/organization-academic-years', {
      pageTitle: 'Organization Positions & Academic Years',
      academicYears,
      organizations,
      selectedOrganizationId: organizationId,
      selectedOrganizationName: selectedOrganization ? selectedOrganization.name : '',
      previousAcademicYears,
      positionTemplates,
      extraScripts: ['/js/organization-year-admin.js'],
    });
  } catch (error) {
    return next(error);
  }
}

async function createAcademicYear(req, res, next) {
  try {
    const result = await directoryService.createAcademicYear({
      organizationId: req.body.organizationId,
      startYear: req.body.startYear,
      endYear: req.body.endYear,
      previousAcademicYearId: req.body.previousAcademicYearId || null,
      actorId: req.currentUser.id,
    });
    setFlash(
      req,
      'success',
      `School year ${result.name} created. Copied ${result.copiedPositionCount} position${result.copiedPositionCount === 1 ? '' : 's'} and no member assignments.`
    );
    return res.redirect(`/admin/organization-academic-years?organizationId=${encodeURIComponent(result.organizationId)}`);
  } catch (error) {
    const organizationId = req.body.organizationId;
    const redirectPath = organizationId
      ? `/admin/organization-academic-years?organizationId=${encodeURIComponent(organizationId)}`
      : '/admin/organization-academic-years';
    return handleError(req, res, next, error, redirectPath);
  }
}

async function savePositionTemplate(req, res, next) {
  const organizationId = req.params.orgId;
  const redirectPath = `/admin/organization-academic-years?organizationId=${encodeURIComponent(organizationId)}`;
  try {
    await directoryService.saveOrganizationPositionTemplate({
      organizationId,
      templateId: req.params.templateId || null,
      title: req.body.title,
      sortOrder: req.body.sortOrder,
      actorId: req.currentUser.id,
    });
    setFlash(req, 'success', 'Default position template saved.');
    return res.redirect(redirectPath);
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

async function reorderPositionTemplates(req, res, next) {
  try {
    await directoryService.reorderOrganizationPositionTemplates({
      organizationId: req.params.orgId,
      templateIds: req.body?.templateIds,
      actorId: req.currentUser.id,
    });
    return res.json({ message: 'Template position order saved.' });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError) {
      return res.status(error.status).json({ message: error.message });
    }
    return next(error);
  }
}

async function deletePositionTemplate(req, res, next) {
  try {
    const result = await directoryService.deleteOrganizationPositionTemplate({
      organizationId: req.params.orgId,
      templateId: req.params.templateId,
      actorId: req.currentUser.id,
    });
    return res.json({ success: true, message: `${result.title} was removed from the default template.` });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    return next(error);
  }
}

async function setPositionTemplateActive(req, res, next) {
  const organizationId = req.params.orgId;
  const redirectPath = `/admin/organization-academic-years?organizationId=${encodeURIComponent(organizationId)}`;
  try {
    if (!['0', '1'].includes(req.body?.isActive)) {
      throw new directoryService.DirectoryError('Choose a valid template position status.');
    }
    const isActive = req.body.isActive === '1';
    await directoryService.setOrganizationPositionTemplateActive({
      organizationId,
      templateId: req.params.templateId,
      isActive,
      actorId: req.currentUser.id,
    });
    setFlash(req, 'success', isActive ? 'Template position restored.' : 'Template position archived.');
    return res.redirect(redirectPath);
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

async function updateAcademicYear(req, res, next) {
  const redirectPath = pagePath(req.params.orgId, req.params.academicYearId);
  try {
    if (!['0', '1'].includes(req.body?.isActive)) {
      throw new directoryService.DirectoryError('Choose a valid academic year status.');
    }
    await directoryService.updateOrganizationAcademicYear({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      displayName: req.body.displayName,
      isActive: req.body.isActive === '1',
      actorId: req.currentUser.id,
    });
    setFlash(req, 'success', 'Academic year settings saved.');
    return res.redirect('/admin/organization-academic-years?organizationId=' + encodeURIComponent(req.params.orgId));
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

async function deleteAcademicYear(req, res, next) {
  try {
    const result = await directoryService.deleteOrganizationAcademicYear({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      actorId: req.currentUser.id,
    });
    return res.json({
      success: true,
      message: `School year ${result.name} was deleted from this organization.`,
    });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    return next(error);
  }
}

async function showOrganizationAcademicYear(req, res, next) {
  try {
    const data = await directoryService.getOrganizationYearAdminData(
      req.params.orgId,
      req.params.academicYearId
    );
    return res.renderPage('admin/organization-academic-year-detail', {
      pageTitle: `${data.organization.name} · ${data.academicYear.name} Directory`,
      ...data,
      directoryPath: pagePath(data.organization.id, data.academicYear.id),
      extraScripts: ['/js/organization-year-admin.js'],
    });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError && error.status === 404) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Directory Not Found' });
    }
    return next(error);
  }
}

async function savePosition(req, res, next) {
  const redirectPath = pagePath(req.params.orgId, req.params.academicYearId);
  try {
    await directoryService.saveOrganizationYearPosition({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      positionId: req.params.positionId || null,
      title: req.body.title,
      sortOrder: req.body.sortOrder,
      actorId: req.currentUser.id,
    });
    setFlash(req, 'success', 'Directory position saved.');
    return res.redirect(redirectPath);
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

async function reorderPositions(req, res, next) {
  try {
    await directoryService.reorderOrganizationYearPositions({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      positionIds: req.body?.positionIds,
      actorId: req.currentUser.id,
    });
    return res.json({ message: 'Position order saved.' });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError) {
      return res.status(error.status).json({ message: error.message });
    }
    return next(error);
  }
}

async function deletePosition(req, res, next) {
  try {
    const result = await directoryService.deleteOrganizationYearPosition({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      positionId: req.params.positionId,
      actorId: req.currentUser.id,
    });
    return res.json({ success: true, message: `${result.title} was removed from this school year's positions.` });
  } catch (error) {
    if (error instanceof directoryService.DirectoryError) {
      return res.status(error.status).json({ success: false, message: error.message });
    }
    return next(error);
  }
}

async function setPositionActive(req, res, next) {
  const redirectPath = pagePath(req.params.orgId, req.params.academicYearId);
  try {
    if (!['0', '1'].includes(req.body?.isActive)) {
      throw new directoryService.DirectoryError('Choose a valid position status.');
    }
    const isActive = req.body.isActive === '1';
    await directoryService.setOrganizationYearPositionActive({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      positionId: req.params.positionId,
      isActive,
      actorId: req.currentUser.id,
    });
    setFlash(req, 'success', isActive ? 'Directory position restored.' : 'Directory position archived.');
    return res.redirect(redirectPath);
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

async function saveMember(req, res, next) {
  const redirectPath = pagePath(req.params.orgId, req.params.academicYearId);
  try {
    const result = await directoryService.saveOrganizationYearMember({
      organizationId: req.params.orgId,
      academicYearId: req.params.academicYearId,
      assignmentId: req.params.assignmentId || null,
      userId: req.body.userId,
      positionId: req.params.positionId || req.body.positionId || null,
      actorId: req.currentUser.id,
    });
    if (result.previousPhoto) await removeOrganizationImage(result.previousPhoto);
    setFlash(req, 'success', 'Directory member assignment saved.');
    return res.redirect(redirectPath);
  } catch (error) {
    return handleError(req, res, next, error, redirectPath);
  }
}

module.exports = {
  showAcademicYears,
  createAcademicYear,
  savePositionTemplate,
  reorderPositionTemplates,
  deletePositionTemplate,
  setPositionTemplateActive,
  updateAcademicYear,
  deleteAcademicYear,
  showOrganizationAcademicYear,
  savePosition,
  reorderPositions,
  deletePosition,
  setPositionActive,
  saveMember,
};

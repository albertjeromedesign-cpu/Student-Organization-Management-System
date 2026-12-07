const {
  getOrganizationsDirectory,
  getOrganizationDetailsById,
} = require('../services/organization.service');
const { getPublishedActivities } = require('../services/activity.service');
const fs = require('fs/promises');

const {
  DOCUMENT_CATEGORIES,
  getPublicOrganizationDocument,
  listPublicOrganizationDocuments,
  WorkspaceError,
} = require('../services/organization-workspace.service');
const directoryService = require('../services/organization-academic-year.service');
const { getEffectiveOrganizationPermissions } = require('../services/organization-authorization-policy');
const { pool } = require('../config/database');
const { sendDocumentFile } = require('../utils/document-files');
const { resolveProfilePhotoPath } = require('../utils/profile-photo');
const { listPublishedOrganizationPosts } = require('../services/organization-feed.service');
const {
  OrganizationFollowError,
  isOrganizationFollowedByUser,
  followOrganization,
  unfollowOrganization,
} = require('../services/organization-follow.service');

function idOr404(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new WorkspaceError(`${label} not found.`, 404);
  }
  return id;
}

function addPublicOfficerPhotoUrls(members, organizationId, academicYearId) {
  return members.map((member) => {
    const userId = Number(member.user_id);
    const hasValidPhoto = Boolean(resolveProfilePhotoPath(member.profile_photo_path));
    return {
      ...member,
      account_profile_photo_url: hasValidPhoto && Number.isSafeInteger(userId) && userId > 0
        ? `/student/organizations/${organizationId}/academic-years/${academicYearId}/officers/${userId}/profile-photo`
        : null,
    };
  });
}

async function listOrganizations(req, res, next) {
  try {
    const keyword = typeof req.query.keyword === 'string' ? req.query.keyword : '';
    const { applications, sort, page } = req.query;

    const data = await getOrganizationsDirectory({
      keyword,
      applications,
      sort,
      page,
      currentUserId: req.currentUser?.id || null,
    });

    res.renderPage('student/organizations', {
      pageTitle: 'Student Organizations Directory',
      activeNav: 'organizations',
      extraStyles: ['/css/organization.css'],
      organizations: data.organizations,
      totalCount: data.totalCount,
      page: data.page,
      totalPages: data.totalPages,
      rangeStart: data.rangeStart,
      rangeEnd: data.rangeEnd,
      filters: {
        keyword: keyword || '',
        applications: data.applications,
        sort: data.sort,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function showOrganizationDetail(req, res, next) {
  try {
    const organization = await getOrganizationDetailsById(req.params.id, {
      currentUserId: req.currentUser?.id || null,
      includeUpcomingEvents: false,
    });

    if (!organization) {
      res.status(404);
      return res.renderPage('pages/404', {
        pageTitle: 'Organization Not Found',
        pageDescription: 'The requested student organization does not exist or is currently inactive.',
      });
    }
    const academicYears = await directoryService.listOrganizationDirectoryYears(organization.id);
    const requestedYearId = req.query.academicYearId;
    const selectedAcademicYear = requestedYearId
      ? academicYears.find((year) => Number(year.id) === Number(requestedYearId))
      : academicYears[0] || null;
    if (requestedYearId && !selectedAcademicYear) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'School Year Not Found' });
    }
    const members = selectedAcademicYear
      ? addPublicOfficerPhotoUrls(
        await directoryService.getPublicOrganizationYearMembers(organization.id, selectedAcademicYear.id),
        organization.id,
        selectedAcademicYear.id
      )
      : [];
    const eventData = await getPublishedActivities({
      orgId: organization.id,
      availability: 'upcoming',
      includeOngoingEvents: true,
      sort: 'soonest',
      page: req.query.eventsPage,
      pageSize: 3,
      includeFilterOptions: false,
      currentUserId: req.currentUser?.id || null,
    });
    const documents = await listPublicOrganizationDocuments(organization.id);
    const canLikePosts = req.currentUser?.accountStatus === 'active'
      && Array.isArray(req.currentUser.roles)
      && req.currentUser.roles.includes('student');
    const organizationPostsData = await listPublishedOrganizationPosts(organization.id, {
      page: req.query.postsPage,
      currentUserId: canLikePosts ? req.currentUser.id : null,
    });
    const isFollowingOrganization = req.currentUser
      ? await isOrganizationFollowedByUser(organization.id, req.currentUser.id)
      : false;
    const organizationPermissions = req.currentUser
      && organization.user_membership_status === 'active'
      ? await getEffectiveOrganizationPermissions(pool, req.currentUser.id, organization.id)
      : [];
    const currentYearAssignment = req.currentUser
      && organization.user_membership_status === 'active'
      ? await directoryService.getCurrentOrganizationYearAssignment(organization.id, req.currentUser.id)
      : null;
    res.renderPage('student/organization-detail', {
      pageTitle: `${organization.name}`,
      activeNav: 'organizations',
      workspaceReturnId: organization.user_membership_status === 'active' ? organization.id : null,
      canAccessOrganizationWorkspace: Boolean(currentYearAssignment),
      extraStyles: ['/css/organization.css'],
      extraScripts: [
        '/js/organization-document-search.js',
        '/js/organization-members-directory.js',
        '/js/public-organization-profile.js',
      ],
      organization,
      directoryUrl: `/student/organizations/${organization.id}/members`,
      academicYears,
      selectedAcademicYear: selectedAcademicYear || null,
      members,
      organizationEvents: eventData.events,
      organizationEventsPage: eventData.page,
      organizationEventsTotalPages: eventData.totalPages,
      organizationPosts: organizationPostsData.posts,
      organizationPostsPage: organizationPostsData.page,
      organizationPostsTotalPages: organizationPostsData.totalPages,
      organizationPostsTotalCount: organizationPostsData.totalCount,
      canLikePosts,
      canManagePosts: req.currentUser?.accountStatus === 'active'
        && organization.user_membership_status === 'active'
        && Boolean(currentYearAssignment),
      organizationCurrentAcademicYearId: currentYearAssignment?.academic_year_id || null,
      isFollowingOrganization,
      documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label })),
      documents,
      canManageBranding: organization.user_membership_status === 'active' &&
        organizationPermissions.includes('organization.branding_manage') &&
        Boolean(currentYearAssignment),
      brandingAction: `/organizations/${organization.id}/branding`,
      brandingReturnTo: `/student/organizations/${organization.id}`,
    });
  } catch (error) {
    next(error);
  }
}

function handleOrganizationFollowError(error, res, next) {
  if (
    (error instanceof WorkspaceError || error instanceof OrganizationFollowError)
    && error.status === 404
  ) {
    return res.status(404).renderPage('pages/404', {
      pageTitle: 'Organization Not Found',
      pageDescription: 'The requested student organization does not exist or is currently inactive.',
    });
  }
  return next(error);
}

async function processFollowOrganization(req, res, next) {
  try {
    const organizationId = idOr404(req.params.id, 'Organization');
    await followOrganization(organizationId, req.currentUser.id);
    return res.redirect(`/student/organizations/${organizationId}`);
  } catch (error) {
    return handleOrganizationFollowError(error, res, next);
  }
}

async function processUnfollowOrganization(req, res, next) {
  try {
    const organizationId = idOr404(req.params.id, 'Organization');
    await unfollowOrganization(organizationId, req.currentUser.id);
    return res.redirect(`/student/organizations/${organizationId}`);
  } catch (error) {
    return handleOrganizationFollowError(error, res, next);
  }
}

async function showOrganizationMembers(req, res, next) {
  try {
    const organizationId = idOr404(req.params.id, 'Organization');
    const organization = await getOrganizationDetailsById(organizationId, {
      currentUserId: req.currentUser?.id || null,
    });
    if (!organization) {
      return res.status(404).renderPage('pages/404', {
        pageTitle: 'Organization Not Found',
        pageDescription: 'The requested student organization does not exist or is currently inactive.',
      });
    }

    const academicYears = await directoryService.listOrganizationDirectoryYears(organizationId);
    const requestedYearId = req.params.academicYearId || req.query.academicYearId;
    const selectedAcademicYear = requestedYearId
      ? academicYears.find((year) => Number(year.id) === Number(requestedYearId))
      : academicYears[0];
    if (requestedYearId && !selectedAcademicYear) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'School Year Not Found' });
    }
    const members = selectedAcademicYear
      ? addPublicOfficerPhotoUrls(
        await directoryService.getPublicOrganizationYearMembers(organizationId, selectedAcademicYear.id),
        organizationId,
        selectedAcademicYear.id
      )
      : [];

    return res.renderPage('student/organization-members', {
      pageTitle: `${organization.name} Officers Directory`,
      activeNav: 'organizations',
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/organization-members-directory.js'],
      organization,
      academicYears,
      selectedAcademicYear: selectedAcademicYear || null,
      members,
    });
  } catch (error) {
    if (error instanceof WorkspaceError && error.status === 404) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
    }
    return next(error);
  }
}

async function deliverPublicDocument(req, res, next, asDownload) {
  try {
    const organizationId = idOr404(req.params.id, 'Organization');
    const documentId = idOr404(req.params.documentId, 'Document');
    const document = await getPublicOrganizationDocument(organizationId, documentId);
    if (!document) throw new WorkspaceError('Public organization document not found.', 404);
    try {
      await fs.access(document.filePath);
    } catch (error) {
      if (error.code === 'ENOENT') throw new WorkspaceError('Public organization document not found.', 404);
      throw error;
    }
    return sendDocumentFile(res, next, {
      filePath: document.filePath,
      filename: document.original_filename,
      mimeType: document.mime_type,
      forceDownload: asDownload,
    });
  } catch (error) {
    if (error instanceof WorkspaceError) return res.status(error.status).renderPage('pages/404', {
      pageTitle: 'Document Not Found | CSPC ORBIT',
      pageDescription: 'The requested public organization document is unavailable.',
    });
    return next(error);
  }
}

async function openPublicDocument(req, res, next) {
  return deliverPublicDocument(req, res, next, false);
}

async function downloadPublicDocument(req, res, next) {
  return deliverPublicDocument(req, res, next, true);
}

async function servePublicOfficerProfilePhoto(req, res, next) {
  try {
    const organizationId = idOr404(req.params.id, 'Organization');
    const academicYearId = idOr404(req.params.academicYearId, 'Academic year');
    const userId = idOr404(req.params.userId, 'Officer');
    const organization = await getOrganizationDetailsById(organizationId, {
      includeUpcomingEvents: false,
    });
    if (!organization) return res.status(404).end();

    const academicYears = await directoryService.listOrganizationDirectoryYears(organizationId);
    if (!academicYears.some((year) => Number(year.id) === academicYearId)) {
      return res.status(404).end();
    }

    const publicOfficers = await directoryService.getPublicOrganizationYearMembers(
      organizationId,
      academicYearId
    );
    const officer = publicOfficers.find((member) => Number(member.user_id) === userId);
    const photoPath = officer && resolveProfilePhotoPath(officer.profile_photo_path);
    if (!photoPath) return res.status(404).end();

    res.set('Cache-Control', 'no-store');
    return res.sendFile(photoPath, (error) => {
      if (!error || res.headersSent) return;
      if (error.code === 'ENOENT') return res.status(404).end();
      return next(error);
    });
  } catch (error) {
    if (error instanceof WorkspaceError) return res.status(404).end();
    return next(error);
  }
}

module.exports = {
  listOrganizations,
  showOrganizationDetail,
  processFollowOrganization,
  processUnfollowOrganization,
  showOrganizationMembers,
  servePublicOfficerProfilePhoto,
  openPublicDocument,
  downloadPublicDocument,
};

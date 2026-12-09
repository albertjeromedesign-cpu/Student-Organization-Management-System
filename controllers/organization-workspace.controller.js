const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { pool } = require('../config/database');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const {
  WorkspaceError,
  getDashboard,
  getMembers,
  changeMembershipStatus,
  getApplications,
  updateMembershipApplicationsStatus,
  reviewApplication,
  listDocuments,
  storeDocument,
  getDocumentForDownload,
  deleteDocument,
} = require('../services/organization-workspace.service');
const {
  listMeetingMinutes,
  listMeetingMinutesForAuthorizedRequest,
  getMeetingMinutes,
  createMeetingMinutes,
  deleteMeetingMinutes,
  verifyMeetingMinutesManage,
  getMeetingMinutesDocument,
  validateMeetingMinutesUpload,
} = require('../services/organization-workspace-modules.service');
const { baseLocals } = require('../utils/organization-workspace-locals');
const { DOCUMENT_TYPES, sendDocumentFile } = require('../utils/document-files');
const { listOrganizationDirectoryYears } = require('../services/organization-academic-year.service');
const {
  beginRequestOperation,
  logRequestOperation,
} = require('../middleware/request-performance');
const {
  buildCalendarCells,
  normalizeCalendarMonth,
  shiftCalendarMonth,
} = require('../utils/calendar');
const {
  getOrganizationWorkspaceContext,
} = require('../services/organization-workspace-context.service');
const {
  buildOrganizationMemberDirectoryUrl,
  getOrganizationMemberDirectoryReturnUrl,
} = require('../utils/organization-member-directory');
const {
  assignOrganizationResourceAcademicYear,
  OrganizationResourceYearError,
} = require('../services/organization-resource-year.service');

const config = loadConfig();
fsSync.mkdirSync(config.documents.storagePath, { recursive: true });
fsSync.mkdirSync(path.join(config.documents.storagePath, '.uploads'), { recursive: true });
const upload = multer({
  limits: { fileSize: config.documents.maxFileBytes, files: 1 },
  storage: multer.diskStorage({
    destination: (req, file, callback) => callback(null, path.join(config.documents.storagePath, '.uploads')),
    filename: (req, file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (DOCUMENT_TYPES[extension] !== file.mimetype) {
      const error = new WorkspaceError('Upload a PDF, image, DOC, DOCX, XLS, or XLSX document.', 400);
      return callback(error);
    }
    callback(null, true);
  },
});
const meetingMinutesUpload = multer({
  limits: { fileSize: config.documents.maxFileBytes, files: 1 },
  storage: multer.diskStorage({
    destination: (req, file, callback) => callback(null, path.join(config.documents.storagePath, '.uploads')),
    filename: (req, file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const allowed = {
      '.pdf': 'application/pdf',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
    if (allowed[extension] !== file.mimetype) {
      return callback(new WorkspaceError('Only PDF and DOCX meeting minutes documents are accepted.', 400));
    }
    callback(null, true);
  },
});
function idOr404(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new WorkspaceError(`${label} not found.`, 404);
  return id;
}

function currentDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function createWorkspaceContextHref(req) {
  const url = new URL(req.originalUrl, 'http://cspc-orbit.local');
  return (month, date) => {
    url.searchParams.set('workspaceMonth', month);
    url.searchParams.set('workspaceDate', date);
    return `${url.pathname}${url.search}`;
  };
}

function prepareOrganizationWorkspaceContext(req) {
  const permissions = req.currentOrganizationPermissions || [];
  const todayDate = currentDateString();
  const currentMonth = todayDate.slice(0, 7);
  let month = currentMonth;
  let selectedDate = todayDate;
  let context = {
    month,
    selectedDate,
    eventDates: [],
    selectedDateEvents: [],
    draftCount: 0,
    canViewEvents: permissions.includes('organization.event_view'),
    calendarHref: `/organizations/${req.currentOrganization.id}/calendar`,
  };

  if (context.canViewEvents) {
    month = normalizeCalendarMonth((req.query || {}).workspaceMonth || currentMonth);
    if (!month) throw new WorkspaceError('Choose a valid calendar month.');

    const requestedDate = (req.query || {}).workspaceDate;
    selectedDate = requestedDate === undefined
      ? (month === currentMonth ? todayDate : `${month}-01`)
      : requestedDate;
    if (!isValidDateString(selectedDate) || !selectedDate.startsWith(`${month}-`)) {
      throw new WorkspaceError('Choose a valid date in the selected calendar month.');
    }
  }

  return { permissions, todayDate, month, selectedDate, context };
}

async function buildOrganizationWorkspaceContext(req, preparedContext) {
  const {
    permissions,
    todayDate,
    month,
    selectedDate,
  } = preparedContext;
  let { context } = preparedContext;

  if (context.canViewEvents) {
    context = await getOrganizationWorkspaceContext({
      organizationId: req.currentOrganization.id,
      permissions,
      month,
      selectedDate,
    });
  }

  const eventCounts = new Map(
    context.eventDates.map((item) => [item.calendar_date, Number(item.event_count)])
  );
  const getContextHref = createWorkspaceContextHref(req);
  const calendarCells = context.canViewEvents
    ? buildCalendarCells(month, []).map((cell) => {
      if (!cell.isCurrentMonth) return null;
      const eventCount = eventCounts.get(cell.date) || 0;
      return {
        ...cell,
        eventCount,
        isToday: cell.date === todayDate,
        isSelected: cell.date === selectedDate,
        href: getContextHref(month, cell.date),
      };
    })
    : [];
  const previousMonth = shiftCalendarMonth(month, -1);
  const nextMonth = shiftCalendarMonth(month, 1);

  return {
    ...context,
    organization: req.currentOrganization,
    membership: req.currentMembership || {},
    todayDate,
    monthLabel: new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
    calendarCells,
    previousMonthHref: getContextHref(previousMonth, `${previousMonth}-01`),
    nextMonthHref: getContextHref(nextMonth, `${nextMonth}-01`),
  };
}

async function loadWorkspaceContext(req, res, next) {
  if (req.method !== 'GET' || req.path.endsWith('.csv')
      || !/(?:^|\/)(?:workspace|posts|minutes|members|applications|calendar|events|documents)(?:\/|$)/.test(req.path)
      || /\/(?:documents\/\d+(?:\/download)?|minutes\/\d+\/document(?:\/download)?)$/.test(req.path)) {
    return next();
  }

  const isWorkspaceOverview = /^\/\d+\/workspace\/?$/.test(req.path);
  const isEventsIndex = /^\/\d+\/events\/?$/.test(req.path);
  const shouldDeferContext = isWorkspaceOverview || isEventsIndex;
  const isDocumentsPage = req.method === 'GET'
    && /^\/organizations\/\d+\/documents\/?$/.test((req.originalUrl || '').split('?')[0]);
  const finishDiagnostic = isDocumentsPage
    ? beginRequestOperation(req, 'workspace_context')
    : null;
  let outcome = 'success';

  try {
    const preparedContext = prepareOrganizationWorkspaceContext(req);
    const contextPromise = buildOrganizationWorkspaceContext(req, preparedContext);
    if (shouldDeferContext) {
      req.organizationWorkspaceContextPromise = contextPromise.then((context) => {
        res.locals.organizationWorkspaceContext = context;
      });
      return next();
    }
    res.locals.organizationWorkspaceContext = await contextPromise;
    return next();
  } catch (error) {
    outcome = 'error';
    return next(error);
  } finally {
    if (finishDiagnostic) finishDiagnostic(outcome);
  }
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

async function removeTemporaryUpload(filePath) {
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[uploads] Failed to remove an unaccepted temporary upload.', error);
    }
  }
}

function renderError(res, error, req) {
  const status = error instanceof WorkspaceError || error instanceof OrganizationResourceYearError
    ? error.status
    : 500;
  if (status === 404) {
    res.status(404);
    res.renderPage('pages/404', {
      pageTitle: 'Not Found',
      pageDescription: 'The requested organization workspace record could not be found.',
    });
    return true;
  }
  if (status === 403) {
    res.status(403);
    res.renderPage('pages/403', {
      pageTitle: 'Access Denied',
      forbiddenTitle: 'Access Denied',
      forbiddenMessage: error.message,
    });
    return true;
  }
  if ([400, 409].includes(status)) {
    setFlash(req, 'error', error.message);
    res.redirect(`/organizations/${req.currentOrganization.id}/workspace`);
    return true;
  }
  return false;
}

function handleError(req, res, next, error) {
  if (renderError(res, error, req)) return;
  return next(error);
}

async function renderMeetingMinutesPage(req, res, status, {
  values = {},
  errors = {},
  uploadModalOpen = false,
} = {}) {
  const [minutes, academicYears] = await Promise.all([
    listMeetingMinutesForAuthorizedRequest(req.currentOrganization.id, req.currentUser.id, req),
    req.isSystemAdminForOrganization === true
      ? listOrganizationDirectoryYears(req.currentOrganization.id)
      : Promise.resolve([]),
  ]);
  const response = status === 200 ? res : res.status(status);
  return response.renderPage('organization/minutes', {
    ...baseLocals(req),
    minutes,
    academicYears,
    uploadValues: values,
    uploadErrors: errors,
    uploadModalOpen,
    extraStyles: ['/css/organization-minutes.css'],
    extraScripts: ['/js/organization-minutes-search.js', '/js/organization-upload-modal.js'],
    maxFileBytes: config.documents.maxFileBytes,
    pageTitle: `Meeting Minutes | ${req.currentOrganization.name}`,
  });
}

async function showMeetingMinutes(req, res, next) {
  try {
    return await renderMeetingMinutesPage(req, res, 200, {
      uploadModalOpen: (req.query || {}).upload === '1',
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function showNewMeetingMinutes(req, res, next) {
  try {
    await verifyMeetingMinutesManage(req.currentOrganization.id, req.currentUser.id);
    return res.redirect(`/organizations/${req.currentOrganization.id}/minutes?upload=1`);
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

function requireMeetingMinutesManage(req, res, next) {
  const permissions = req.currentOrganizationPermissions || [];
  if (
    permissions.includes('organization.minutes_view')
    && permissions.includes('organization.minutes_manage')
  ) {
    return next();
  }
  return next(new WorkspaceError(
    'View and manage meeting-minutes permissions are required to upload minutes.',
    403
  ));
}

async function showMeetingMinutesDetail(req, res, next) {
  try {
    const minutesId = idOr404(req.params.minutesId, 'Meeting minutes');
    const result = await getMeetingMinutes(req.currentOrganization.id, req.currentUser.id, minutesId);
    const academicYears = req.isSystemAdminForOrganization === true
      ? await listOrganizationDirectoryYears(req.currentOrganization.id)
      : [];
    return res.renderPage('organization/minutes-detail', {
      ...baseLocals(req),
      ...result,
      academicYears,
      pageTitle: `${result.minutes.title} | Meeting Minutes`,
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

function uploadMeetingMinutes(req, res, next) {
  meetingMinutesUpload.single('minutesDocument')(req, res, async (uploadError) => {
    if (uploadError) {
      if (req.file) await removeTemporaryUpload(req.file.path);
      if (uploadError.code === 'LIMIT_FILE_SIZE') {
        return renderMeetingMinutesPage(req, res, 413, {
          values: req.body,
          errors: { minutesDocument: `File exceeds the ${Math.floor(config.documents.maxFileBytes / 1048576)} MB upload limit.` },
          uploadModalOpen: true,
        });
      }
      if (uploadError instanceof WorkspaceError) {
        return renderMeetingMinutesPage(req, res, uploadError.status, {
          values: req.body,
          errors: { minutesDocument: uploadError.message },
          uploadModalOpen: true,
        });
      }
      return next(uploadError);
    }
    multipartCsrfProtection(req, res, async (csrfError) => {
      if (csrfError) {
        if (req.file) await removeTemporaryUpload(req.file.path);
        return next(csrfError);
      }
      return processMeetingMinutesUpload(req, res, next);
    });
  });
}

async function processMeetingMinutesUpload(req, res, next) {
  const validation = validateMeetingMinutesUpload(req.body);
  const errors = { ...validation.errors };
  if (!req.file) errors.minutesDocument = 'Choose the official meeting minutes PDF or DOCX document.';
  if (Object.keys(errors).length) {
    if (req.file) await removeTemporaryUpload(req.file.path);
    return renderMeetingMinutesPage(req, res, 400, {
      values: { ...validation.values, academicYearId: req.body.academicYearId },
      errors,
      uploadModalOpen: true,
    });
  }
  try {
    const minutesId = await createMeetingMinutes({
      organizationId: req.currentOrganization.id,
      actorId: req.currentUser.id,
      input: { ...validation.values, academicYearId: req.body.academicYearId },
      file: req.file,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Official meeting minutes uploaded.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/minutes/${minutesId}`);
  } catch (error) {
    if (req.file) await removeTemporaryUpload(req.file.path);
    if (error instanceof WorkspaceError && error.status === 400) {
      return renderMeetingMinutesPage(req, res, error.status, {
        values: { ...validation.values, academicYearId: req.body.academicYearId },
        errors: { minutesDocument: error.message },
        uploadModalOpen: true,
      });
    }
    return handleError(req, res, next, error);
  }
}

async function processMeetingMinutesDelete(req, res, next) {
  try {
    await deleteMeetingMinutes({
      organizationId: req.currentOrganization.id,
      minutesId: idOr404(req.params.minutesId, 'Meeting minutes'),
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Meeting minutes deleted.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/minutes`);
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function deliverMeetingMinutesDocument(req, res, next, asDownload) {
  try {
    const minutesId = idOr404(req.params.minutesId, 'Meeting minutes');
    const document = await getMeetingMinutesDocument(
      req.currentOrganization.id,
      req.currentUser.id,
      minutesId
    );
    try {
      await fs.access(document.filePath);
    } catch (error) {
      if (error.code === 'ENOENT') throw new WorkspaceError('Meeting minutes document not found.', 404);
      throw error;
    }
    const filename = path.basename(document.original_filename).replace(/["\\\r\n]/g, '_');
    return sendDocumentFile(res, next, {
      filePath: document.filePath,
      filename,
      mimeType: document.mime_type,
      forceDownload: asDownload,
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function openMeetingMinutesDocument(req, res, next) {
  return deliverMeetingMinutesDocument(req, res, next, false);
}

async function downloadMeetingMinutesDocument(req, res, next) {
  return deliverMeetingMinutesDocument(req, res, next, true);
}

async function showWorkspace(req, res, next) {
  try {
    const [dashboard] = await Promise.all([
      getDashboard(
        req.currentOrganization.id,
        req.currentOrganizationPermissions || [],
        req.isSystemAdminForOrganization === true,
        req.isPresidentAuthority === true
      ),
      req.organizationWorkspaceContextPromise || Promise.resolve(),
    ]);
    res.renderPage('organization/workspace', {
      ...baseLocals(req),
      ...dashboard,
      pageTitle: `${req.currentOrganization.name} Workspace`,
    });
  } catch (error) {
    next(error);
  }
}

async function showMembers(req, res, next) {
  try {
    const organizationId = req.currentOrganization.id;
    const result = await getMembers(req.currentOrganization.id, {
      keyword: req.query.keyword,
      academicYearId: req.query.academicYearId,
      position: req.query.position,
      page: req.query.page,
      page: req.query.page,
    });
    const queryState = {
      keyword: result.keyword,
      position: result.filters.position,
    };
    const academicYearTabHrefs = result.academicYears.reduce((hrefs, year) => {
      hrefs[String(year.id)] = buildOrganizationMemberDirectoryUrl(organizationId, {
        ...queryState,
        academicYearId: year.id,
      });
      return hrefs;
    }, {});
    const directoryReturnHref = buildOrganizationMemberDirectoryUrl(organizationId, {
      ...queryState,
      academicYearId: result.academicYear?.id,
      page: result.page,
      page: result.page,
    });
    const base = baseLocals(req);
    const canManageCurrentDirectory = base.canManageMembers && result.isCurrentAcademicYear;
    return res.renderPage('organization/members', {
      ...base,
      ...result,
      canManageMembers: canManageCurrentDirectory,
      canManageMemberPermissions: canManageCurrentDirectory,
      academicYearTabHrefs,
      directoryReturnHref,
      directoryClearHref: buildOrganizationMemberDirectoryUrl(organizationId, {
        academicYearId: result.academicYear?.id,
      }),
      pageTitle: `Members | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
  }
}

async function processMemberStatus(req, res, next) {
  try {
    const organizationId = req.currentOrganization.id;
    const membersReturnHref = getOrganizationMemberDirectoryReturnUrl(
      organizationId,
      req.body.returnTo,
      { academicYearId: req.query.academicYearId }
    );
    await changeMembershipStatus({
      organizationId,
      membershipId: idOr404(req.params.membershipId, 'Member'),
      actorId: req.currentUser.id,
      status: req.body.status,
      academicYearId: req.query.academicYearId,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Officer removed from the organization.');
    res.redirect(membersReturnHref);
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function showApplications(req, res, next) {
  try {
    const result = await getApplications(req.currentOrganization.id, req.query);
    res.renderPage('organization/applications', {
      ...baseLocals(req),
      ...result,
      pageTitle: `Membership Applications | ${req.currentOrganization.name}`,
      extraScripts: ['/js/membership-application-review.js'],
    });
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function processApplicationReview(req, res, next) {
  const isJsonAcceptance = req.body.decision === 'approved'
    && (
      req.accepts(['html', 'json']) === 'json'
      || req.get('x-requested-with') === 'XMLHttpRequest'
    );
  const acceptanceStartedAt = process.hrtime.bigint();
  const reportAcceptanceStage = (stage, durationMs, outcome) => {
    logRequestOperation(
      req,
      `membership_application_acceptance.${stage}`,
      durationMs,
      outcome
    );
  };
  if (isJsonAcceptance) {
    reportAcceptanceStage('request_received', 0, 'started');
    res.once('finish', () => {
      reportAcceptanceStage(
        'response_sent',
        Number(process.hrtime.bigint() - acceptanceStartedAt) / 1e6,
        `http_${res.statusCode}`
      );
    });
  }

  try {
    const reviewNote = typeof req.body.reviewNote === 'string' ? req.body.reviewNote.trim() : '';
    if (reviewNote.length > 2000) throw new WorkspaceError('Review notes must be 2,000 characters or fewer.');
    await reviewApplication({
      organizationId: req.currentOrganization.id,
      applicationId: idOr404(req.params.applicationId, 'Application'),
      actorId: req.currentUser.id,
      decision: req.body.decision,
      reviewNote,
      positionId: req.body.positionId,
      ipAddress: req.ip,
      diagnostics: isJsonAcceptance ? reportAcceptanceStage : undefined,
    });
    if (isJsonAcceptance) {
      return res.json({
        success: true,
        redirectUrl: `/organizations/${req.currentOrganization.id}/applications`,
      });
    }
    setFlash(req, 'success', `Application ${req.body.decision}.`);
    res.redirect(`/organizations/${req.currentOrganization.id}/applications`);
  } catch (error) {
    if (isJsonAcceptance) {
      const status = error instanceof WorkspaceError
        && [400, 403, 404, 409].includes(error.status)
        ? error.status
        : 500;
      return res.status(status).json({
        success: false,
        message: status === 500
          ? 'Acceptance could not be completed. Please try again. If the problem continues, contact support.'
          : error.message,
      });
    }
    handleError(req, res, next, error);
  }
}

async function processMembershipApplicationsStatus(req, res, next) {
  try {
    if (req.body.status !== 'open' && req.body.status !== 'closed') {
      throw new WorkspaceError('Choose whether membership applications should be open or closed.');
    }
    const isOpen = req.body.status === 'open';
    await updateMembershipApplicationsStatus({
      organizationId: req.currentOrganization.id,
      actorId: req.currentUser.id,
      isOpen,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', `Membership applications ${isOpen ? 'opened' : 'closed'}.`);
    return res.redirect(`/organizations/${req.currentOrganization.id}/workspace`);
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function showDocuments(req, res, next) {
  try {
    const finishMetadataDiagnostic = req.method === 'GET'
      && /^\/organizations\/\d+\/documents\/?$/.test((req.originalUrl || '').split('?')[0])
      ? beginRequestOperation(req, 'document_metadata_query')
      : null;
    let metadataOutcome = 'success';
    let documents;
    try {
      documents = await listDocuments(
        req.currentOrganization.id,
        req.currentOrganizationPermissions || [],
        req.isSystemAdminForOrganization === true
      );
    } catch (error) {
      metadataOutcome = 'error';
      throw error;
    } finally {
      if (finishMetadataDiagnostic) finishMetadataDiagnostic(metadataOutcome);
    }

    const academicYears = req.isSystemAdminForOrganization === true
      ? await listOrganizationDirectoryYears(req.currentOrganization.id)
      : [];
    res.renderPage('organization/documents', {
      ...baseLocals(req),
      documents,
      academicYears,
      maxFileBytes: config.documents.maxFileBytes,
      extraScripts: [
        '/js/organization-document-search.js',
        '/js/organization-document-actions.js',
        '/js/organization-upload-modal.js',
      ],
      pageTitle: `Documents | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    next(error);
  }
}

function requireDocumentView(req, res, next) {
  const hasPermission = (req.currentOrganizationPermissions || []).includes('organization.document_view');
  if (hasPermission) return next();
  return next(new WorkspaceError(
    'View organization documents permission is required.',
    403
  ));
}

function uploadDocument(req, res, next) {
  upload.single('document')(req, res, async (uploadError) => {
    if (uploadError) {
      if (uploadError.code === 'LIMIT_FILE_SIZE') {
        return renderUploadError(
          req,
          res,
          next,
          413,
          `File exceeds the ${Math.floor(config.documents.maxFileBytes / 1048576)} MB upload limit.`
        );
      }
      if (uploadError instanceof WorkspaceError) {
        return renderUploadError(req, res, next, uploadError.status, uploadError.message);
      }
      return next(uploadError);
    }
    multipartCsrfProtection(req, res, async (csrfError) => {
      if (csrfError) {
        if (req.file) await removeTemporaryUpload(req.file.path);
        return next(csrfError);
      }
      return processUploadedDocument(req, res, next);
    });
  });
}

async function processUploadedDocument(req, res, next) {
  if (!req.file) {
    return renderUploadError(
      req,
      res,
      next,
      400,
      'Choose a PDF, image, DOC, DOCX, XLS, or XLSX file to upload.'
    );
  }
  try {
    const documentId = await storeDocument({
      organizationId: req.currentOrganization.id,
      actorId: req.currentUser.id,
      file: req.file,
      values: req.body,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Document uploaded.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/documents#document-${documentId}`);
  } catch (error) {
    if (error instanceof WorkspaceError && [400, 413].includes(error.status)) {
      return renderUploadError(req, res, next, error.status, error.message);
    }
    handleError(req, res, next, error);
  }
}

async function renderUploadError(req, res, next, status, message) {
  try {
    const documents = await listDocuments(
      req.currentOrganization.id,
      req.currentOrganizationPermissions || [],
      req.isSystemAdminForOrganization === true
    );
    const academicYears = req.isSystemAdminForOrganization === true
      ? await listOrganizationDirectoryYears(req.currentOrganization.id)
      : [];
    return res.status(status).renderPage('organization/documents', {
      ...baseLocals(req),
      documents,
      academicYears,
      maxFileBytes: config.documents.maxFileBytes,
      documentUploadValues: req.body || {},
      documentUploadError: message,
      uploadModalOpen: true,
      extraScripts: [
        '/js/organization-document-search.js',
        '/js/organization-document-actions.js',
        '/js/organization-upload-modal.js',
      ],
      pageTitle: `Documents | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
  }
}

async function processResourceAcademicYearAssignment(req, res, next) {
  const resourceId = idOr404(req.params.resourceId, 'Resource');
  const wantsDocumentJson = req.params.resourceType === 'document'
    && (req.get('accept') || '').includes('application/json');
  const redirects = {
    event: `/organizations/${req.currentOrganization.id}/events/${resourceId}`,
    document: `/organizations/${req.currentOrganization.id}/documents#document-${resourceId}`,
    minutes: `/organizations/${req.currentOrganization.id}/minutes`,
  };
  try {
    await assignOrganizationResourceAcademicYear({
      organizationId: req.currentOrganization.id,
      resourceType: req.params.resourceType,
      resourceId,
      academicYearId: req.body.academicYearId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    if (wantsDocumentJson) {
      return res.json({
        success: true,
        message: 'Academic year saved.',
        academicYearId: String(req.body.academicYearId),
      });
    }
    setFlash(req, 'success', 'Resource academic year saved.');
    return res.redirect(redirects[req.params.resourceType] || `/organizations/${req.currentOrganization.id}/workspace`);
  } catch (error) {
    if (error instanceof OrganizationResourceYearError) {
      if (wantsDocumentJson) {
        return res.status(error.status).json({
          success: false,
          message: error.message,
        });
      }
      setFlash(req, 'error', error.message);
      return res.redirect(redirects[req.params.resourceType] || `/organizations/${req.currentOrganization.id}/workspace`);
    }
    return handleError(req, res, next, error);
  }
}

async function downloadDocument(req, res, next) {
  return deliverOrganizationDocument(req, res, next, true);
}

async function openDocument(req, res, next) {
  return deliverOrganizationDocument(req, res, next, false);
}

async function deliverOrganizationDocument(req, res, next, asDownload) {
  try {
    const document = await getDocumentForDownload(
      req.currentOrganization.id,
      idOr404(req.params.documentId, 'Document'),
      req.currentOrganizationPermissions || [],
      req.isSystemAdminForOrganization === true
    );
    if (!document) throw new WorkspaceError('Document not found.', 404);
    try {
      await fs.access(document.filePath);
    } catch (error) {
      if (error.code === 'ENOENT') throw new WorkspaceError('Document not found.', 404);
      throw error;
    }
    return sendDocumentFile(res, next, {
      filePath: document.filePath,
      filename: document.original_filename,
      mimeType: document.mime_type,
      forceDownload: asDownload,
    });
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function processDocumentDelete(req, res, next) {
  try {
    await deleteDocument({
      organizationId: req.currentOrganization.id,
      documentId: idOr404(req.params.documentId, 'Document'),
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Document deleted.');
    res.redirect(`/organizations/${req.currentOrganization.id}/documents`);
  } catch (error) {
    handleError(req, res, next, error);
  }
}

module.exports = {
  loadWorkspaceContext,
  showWorkspace,
  showMeetingMinutes,
  showNewMeetingMinutes,
  requireMeetingMinutesManage,
  showMeetingMinutesDetail,
  uploadMeetingMinutes,
  processMeetingMinutesDelete,
  openMeetingMinutesDocument,
  downloadMeetingMinutesDocument,
  showMembers,
  processMemberStatus,
  showApplications,
  processApplicationReview,
  processMembershipApplicationsStatus,
  showDocuments,
  requireDocumentView,
  uploadDocument,
  openDocument,
  downloadDocument,
  processDocumentDelete,
  processResourceAcademicYearAssignment,
};

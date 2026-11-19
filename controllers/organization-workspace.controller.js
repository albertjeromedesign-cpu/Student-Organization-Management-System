const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { pool } = require('../config/database');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const { validateTask } = require('../utils/organization-validation');
const {
  WorkspaceError,
  getDashboard,
  getMembers,
  changeMembershipStatus,
  assignMembershipRole,
  getApplications,
  updateMembershipApplicationsStatus,
  reviewApplication,
  getProposal,
  getTaskPage,
  saveTask,
  updateTask,
  deleteTask,
  getTaskAttachment,
  listDocuments,
  storeDocument,
  getDocumentForDownload,
  archiveDocument,
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
} = require('../services/organization-workspace.service');
const {
  listMeetingMinutes,
  getMeetingMinutes,
  createMeetingMinutes,
  verifyMeetingMinutesManage,
  getMeetingMinutesDocument,
  isMinutesUploadPosition,
  validateMeetingMinutesUpload,
} = require('../services/organization-workspace-modules.service');
const { resolveActiveNav } = require('../utils/navigation');
const { isPublicRelationsOfficer } = require('../services/organization-branding.service');
const { DOCUMENT_TYPES, sendDocumentFile } = require('../utils/document-files');
const {
  buildCalendarCells,
  normalizeCalendarMonth,
  shiftCalendarMonth,
} = require('../utils/calendar');
const {
  getOrganizationWorkspaceContext,
} = require('../services/organization-workspace-context.service');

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
const taskSubmissionUpload = multer({
  limits: { fileSize: config.documents.maxFileBytes, files: 5 },
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, path.join(config.documents.storagePath, '.uploads')),
    filename: (_req, _file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (DOCUMENT_TYPES[extension] !== file.mimetype) {
      return callback(new WorkspaceError('Upload a supported document with a matching file type.', 400));
    }
    callback(null, true);
  },
}).array('supportingFiles', 5);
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

function baseLocals(req) {
  const permissions = new Set(req.currentUser.permissions || []);
  const membershipRole = req.currentMembership.membership_role;
  const positionTitle = req.currentMembership.position_title;
  const documentUploadCategories = getDocumentUploadCategories(positionTitle);
  const hasMeetingOfficerAccess = ['officer', 'president'].includes(membershipRole)
    || (typeof positionTitle === 'string' && positionTitle.trim().length > 0);
  const activeNav = resolveActiveNav(req.originalUrl.split('?')[0]);
  return {
    organization: req.currentOrganization,
    membership: req.currentMembership,
    organizationId: req.currentOrganization.id,
    isLeadership: ['officer', 'president'].includes(membershipRole),
    isPresident: membershipRole === 'president',
    canManageMembers: membershipRole === 'president' && permissions.has('organization.membership_manage'),
    canManageMembershipApplications: membershipRole === 'president'
      && permissions.has('organization.membership_manage')
      && !(req.currentUser.roles || []).includes('system_admin'),
    membershipApplicationsOpen: req.currentOrganization.membership_applications_open == null
      || Number(req.currentOrganization.membership_applications_open) === 1,
    canViewEvents: permissions.has('organization.event_view'),
    canCreateEvent: isPublicRelationsOfficer(positionTitle),
    canViewTasks: ['officer', 'president'].includes(membershipRole) || permissions.has('organization.task_view'),
    canUpdateAssignedTasks: ['officer', 'president'].includes(membershipRole)
      || (membershipRole !== 'adviser' && permissions.has('organization.task_view')),
    canManageTasks: ['officer', 'president'].includes(membershipRole),
    canViewDocuments: ['officer', 'president', 'vice_president', 'secretary', 'treasurer'].includes(membershipRole)
      || permissions.has('organization.document_view'),
    canManageDocuments: ['officer', 'president'].includes(membershipRole) && permissions.has('organization.document_manage'),
    documentUploadCategories,
    canUploadDocuments: documentUploadCategories.length > 0,
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label })),
    canManageBranding: isPublicRelationsOfficer(positionTitle),
    canViewMinutes: hasMeetingOfficerAccess || permissions.has('organization.minutes_view'),
    canManageMinutes: isMinutesUploadPosition(positionTitle)
      || permissions.has('organization.minutes_manage'),
    brandingReturnTo: `/organizations/${req.currentOrganization.id}/workspace`,
    activeNav,
    extraStyles: ['/css/organization.css'],
  };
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

function workspaceContextHref(req, month, date) {
  const url = new URL(req.originalUrl, 'http://cspc-orbit.local');
  url.searchParams.set('workspaceMonth', month);
  url.searchParams.set('workspaceDate', date);
  return `${url.pathname}${url.search}`;
}

async function loadWorkspaceContext(req, res, next) {
  if (req.method !== 'GET' || req.path.endsWith('.csv')
      || !/(?:^|\/)(?:workspace|minutes|members|applications|proposals|calendar|events|my-tasks|tasks|documents)(?:\/|$)/.test(req.path)
      || /\/(?:documents\/\d+(?:\/download)?|minutes\/\d+\/document(?:\/download)?|tasks\/\d+\/history\/\d+\/attachments\/\d+)$/.test(req.path)) {
    return next();
  }

  try {
    const permissions = req.currentUser.permissions || [];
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
      month = normalizeCalendarMonth(req.query.workspaceMonth || currentMonth);
      if (!month) throw new WorkspaceError('Choose a valid calendar month.');

      const requestedDate = req.query.workspaceDate;
      selectedDate = requestedDate === undefined
        ? (month === currentMonth ? todayDate : `${month}-01`)
        : requestedDate;
      if (!isValidDateString(selectedDate) || !selectedDate.startsWith(`${month}-`)) {
        throw new WorkspaceError('Choose a valid date in the selected calendar month.');
      }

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
    const calendarCells = context.canViewEvents
      ? buildCalendarCells(month, []).map((cell) => {
        if (!cell) return null;
        const eventCount = eventCounts.get(cell.date) || 0;
        return {
          ...cell,
          eventCount,
          isToday: cell.date === todayDate,
          isSelected: cell.date === selectedDate,
          href: workspaceContextHref(req, month, cell.date),
        };
      })
      : [];

    res.locals.organizationWorkspaceContext = {
      ...context,
      organization: req.currentOrganization,
      membership: req.currentMembership,
      todayDate,
      monthLabel: new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      }),
      calendarCells,
      previousMonthHref: workspaceContextHref(req, shiftCalendarMonth(month, -1), `${shiftCalendarMonth(month, -1)}-01`),
      nextMonthHref: workspaceContextHref(req, shiftCalendarMonth(month, 1), `${shiftCalendarMonth(month, 1)}-01`),
    };
    return next();
  } catch (error) {
    return next(error);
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

function proposalDateTime(value) {
  if (!value) return '';
  if (value instanceof Date) {
    const pad = (part) => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`;
  }
  return String(value).replace(' ', 'T').slice(0, 16);
}

function taskFormValues(input) {
  return {
    action: input.action || '',
    revisionReason: typeof input.revisionReason === 'string' ? input.revisionReason.trim() : '',
    title: typeof input.title === 'string' ? input.title.trim() : '',
    description: typeof input.description === 'string' ? input.description.trim() : '',
    assignedTo: input.assignedTo || '',
    reviewerId: input.reviewerId || '',
    requireFile: input.requireFile === true || input.requireFile === 'on' || input.requireFile === '1',
    eventId: input.eventId || '',
    dueAt: typeof input.dueAt === 'string' ? input.dueAt : '',
    priority: input.priority || 'normal',
    status: input.status || 'todo',
  };
}

function renderError(res, error, req) {
  const status = error instanceof WorkspaceError ? error.status : 500;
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

function renderMeetingMinutesForm(req, res, status, { values = {}, errors = {}, flash = null }) {
  return res.status(status).renderPage('organization/minutes-form', {
    ...baseLocals(req),
    values,
    errors,
    flash,
    maxFileBytes: config.documents.maxFileBytes,
    pageTitle: `Upload Official Meeting Minutes | ${req.currentOrganization.name}`,
  });
}

async function showMeetingMinutes(req, res, next) {
  try {
    const minutes = await listMeetingMinutes(req.currentOrganization.id, req.currentUser.id);
    return res.renderPage('organization/minutes', {
      ...baseLocals(req),
      minutes,
      extraScripts: ['/js/organization-minutes-search.js'],
      pageTitle: `Meeting Minutes | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function showNewMeetingMinutes(req, res, next) {
  try {
    await verifyMeetingMinutesManage(req.currentOrganization.id, req.currentUser.id);
    return renderMeetingMinutesForm(req, res, 200, {
      values: { meetingDate: '', title: '' },
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

function requireMeetingMinutesManage(req, res, next) {
  const permissions = req.currentUser.permissions || [];
  const isAuthorizedPosition = isMinutesUploadPosition(req.currentMembership.position_title);
  if (isAuthorizedPosition || permissions.includes('organization.minutes_manage')) {
    return next();
  }
  return next(new WorkspaceError(
    'Only the Secretary, Executive Secretary, VP for Internal Affairs, or a member with explicit meeting-minutes management permission can upload minutes.',
    403
  ));
}

async function showMeetingMinutesDetail(req, res, next) {
  try {
    const minutesId = idOr404(req.params.minutesId, 'Meeting minutes');
    const result = await getMeetingMinutes(req.currentOrganization.id, req.currentUser.id, minutesId);
    return res.renderPage('organization/minutes-detail', {
      ...baseLocals(req),
      ...result,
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
        return renderMeetingMinutesForm(req, res, 413, {
          values: req.body,
          errors: { minutesDocument: `File exceeds the ${Math.floor(config.documents.maxFileBytes / 1048576)} MB upload limit.` },
        });
      }
      if (uploadError instanceof WorkspaceError) {
        return renderMeetingMinutesForm(req, res, uploadError.status, {
          values: req.body,
          errors: { minutesDocument: uploadError.message },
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
    return renderMeetingMinutesForm(req, res, 400, { values: validation.values, errors });
  }
  try {
    const minutesId = await createMeetingMinutes({
      organizationId: req.currentOrganization.id,
      actorId: req.currentUser.id,
      input: validation.values,
      file: req.file,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Official meeting minutes uploaded.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/minutes/${minutesId}`);
  } catch (error) {
    if (req.file) await removeTemporaryUpload(req.file.path);
    if (error instanceof WorkspaceError && error.status === 400) {
      return renderMeetingMinutesForm(req, res, error.status, {
        values: validation.values,
        errors: { minutesDocument: error.message },
      });
    }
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
    const dashboard = await getDashboard(
      req.currentOrganization.id,
      req.currentMembership.membership_role,
      req.currentUser.id,
      req.currentUser.permissions || []
    );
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
    const result = await getMembers(req.currentOrganization.id, req.query);
    res.renderPage('organization/members', {
      ...baseLocals(req),
      ...result,
      pageTitle: `Members | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    next(error);
  }
}

async function processMemberStatus(req, res, next) {
  try {
    await changeMembershipStatus({
      organizationId: req.currentOrganization.id,
      membershipId: idOr404(req.params.membershipId, 'Member'),
      actorId: req.currentUser.id,
      status: req.body.status,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Member status updated.');
    res.redirect(`/organizations/${req.currentOrganization.id}/members`);
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function processMemberRole(req, res, next) {
  try {
    await assignMembershipRole({
      organizationId: req.currentOrganization.id,
      membershipId: idOr404(req.params.membershipId, 'Member'),
      actorId: req.currentUser.id,
      role: req.body.role,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Organization position updated.');
    res.redirect(`/organizations/${req.currentOrganization.id}/members`);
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
    });
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function processApplicationReview(req, res, next) {
  try {
    const reviewNote = typeof req.body.reviewNote === 'string' ? req.body.reviewNote.trim() : '';
    if (reviewNote.length > 2000) throw new WorkspaceError('Review notes must be 2,000 characters or fewer.');
    await reviewApplication({
      organizationId: req.currentOrganization.id,
      applicationId: idOr404(req.params.applicationId, 'Application'),
      actorId: req.currentUser.id,
      decision: req.body.decision,
      reviewNote,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', `Application ${req.body.decision}.`);
    res.redirect(`/organizations/${req.currentOrganization.id}/applications`);
  } catch (error) {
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

async function showProposal(req, res, next) {
  try {
    const result = await getProposal(
      req.currentOrganization.id,
      idOr404(req.params.proposalId, 'Proposal')
    );
    if (!result) throw new WorkspaceError('Proposal not found.', 404);
    const [eventRows] = await pool.execute(
      `SELECT id, title, status FROM events
       WHERE proposal_id = ? AND organization_id = ? AND deleted_at IS NULL LIMIT 1`,
      [result.proposal.id, req.currentOrganization.id]
    );
    const linkedEvent = eventRows[0] || null;
    res.renderPage('organization/proposal-detail', {
      ...baseLocals(req),
      ...result,
      linkedEvent,
      pageTitle: `${result.proposal.title} | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function showTasks(req, res, next) {
  if (req.currentMembership.membership_role === 'member') {
    return res.redirect(`/organizations/${req.currentOrganization.id}/my-tasks`);
  }
  if (
    !['officer', 'president'].includes(req.currentMembership.membership_role)
    && !(req.currentUser.permissions || []).includes('organization.task_view')
  ) {
    return handleError(req, res, next, new WorkspaceError('Your account does not have permission to view organization tasks.', 403));
  }
  try {
    const result = await getTaskPage(req.currentOrganization.id, {
      ...req.query,
      membershipRole: req.currentMembership.membership_role,
      userId: req.currentUser.id,
    });
    result.tasks = result.tasks.map((task) => ({
      ...task,
      dueAtInput: proposalDateTime(task.due_at),
    }));
    res.renderPage('organization/tasks', {
      ...baseLocals(req),
      ...result,
      taskErrors: {},
      taskValues: {},
      extraScripts: ['/js/organization-task-modal.js', '/js/organization-task-details.js'],
      pageTitle: `Tasks | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function showMyTasks(req, res, next) {
  try {
    const result = await getTaskPage(req.currentOrganization.id, {
      ...req.query,
      assignee: String(req.currentUser.id),
      membershipRole: req.currentMembership.membership_role,
      userId: req.currentUser.id,
    });
    result.tasks = result.tasks.map((task) => ({
      ...task,
      dueAtInput: proposalDateTime(task.due_at),
    }));
    return res.renderPage('organization/my-tasks', {
      ...baseLocals(req),
      ...result,
      extraScripts: ['/js/organization-task-details.js'],
      pageTitle: `My Tasks | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function processCreateTask(req, res, next) {
  const input = { ...req.body, reviewerId: req.body.reviewerId || String(req.currentUser.id) };
  const validation = validateTask(input);
  if (!validation.isValid) {
    await cleanupTaskUploads(req);
    try {
      const result = await getTaskPage(req.currentOrganization.id, {
        ...req.query,
        membershipRole: req.currentMembership.membership_role,
        userId: req.currentUser.id,
      });
      result.tasks = result.tasks.map((task) => ({
        ...task,
        dueAtInput: proposalDateTime(task.due_at),
      }));
      return res.status(400).renderPage('organization/tasks', {
        ...baseLocals(req), ...result, taskErrors: validation.errors,
        taskValues: validation.values,
        extraScripts: ['/js/organization-task-modal.js', '/js/organization-task-details.js'],
        pageTitle: `Tasks | ${req.currentOrganization.name}`,
      });
    } catch (error) {
      return next(error);
    }
  }
  try {
    await saveTask({
      organizationId: req.currentOrganization.id,
      actorId: req.currentUser.id,
      values: validation.values,
      ipAddress: req.ip,
      files: req.files || [],
    });
    setFlash(req, 'success', 'Task created.');
    res.redirect(`/organizations/${req.currentOrganization.id}/tasks`);
  } catch (error) {
    await cleanupTaskUploads(req);
    handleError(req, res, next, error);
  }
}

function createTask(req, res, next) {
  return taskSubmissionUpload(req, res, (uploadError) => {
    if (uploadError) {
      return cleanupTaskUploads(req)
        .then(() => handleError(req, res, next, uploadError))
        .catch(next);
    }
    if (!req.is('multipart/form-data')) return processCreateTask(req, res, next);
    return multipartCsrfProtection(req, res, (csrfError) => {
      if (csrfError) {
        return cleanupTaskUploads(req)
          .then(() => handleError(req, res, next, csrfError))
          .catch(next);
      }
      return processCreateTask(req, res, next);
    });
  });
}

async function updateTaskController(req, res, next) {
  const taskId = idOr404(req.params.taskId, 'Task');
  const values = taskFormValues(req.body);
  const isManager = ['officer', 'president'].includes(req.currentMembership.membership_role);
  if (['verify', 'return'].includes(values.action)) {
    try {
      await updateTask({
        organizationId: req.currentOrganization.id,
        taskId,
        actorId: req.currentUser.id,
        input: values,
        ipAddress: req.ip,
      });
      setFlash(req, 'success', values.action === 'verify' ? 'Task completion approved.' : 'Revision requested.');
      return res.redirect(`/organizations/${req.currentOrganization.id}/tasks`);
    } catch (error) {
      return handleError(req, res, next, error);
    }
  }
  if (isManager) {
    const validation = validateTask(values);
    if (!validation.isValid || ![
      'todo', 'in_progress', 'pending_verification', 'verified_complete',
      'needs_more_work', 'completed', 'cancelled',
    ].includes(values.status)) {
      setFlash(req, 'error', Object.values(validation.errors)[0] || 'Choose a valid task status.');
      return res.redirect(`/organizations/${req.currentOrganization.id}/tasks`);
    }
  }
  try {
    await updateTask({
      organizationId: req.currentOrganization.id,
      taskId,
      actorId: req.currentUser.id,
      input: values,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Task updated.');
    res.redirect(`/organizations/${req.currentOrganization.id}/tasks`);
  } catch (error) {
    handleError(req, res, next, error);
  }
}

async function processMyTaskUpdate(req, res, next) {
  const status = req.body.status || 'in_progress';
  const action = req.body.action;
  if (!['submit', 'save_progress', undefined].includes(action) || !['todo', 'in_progress'].includes(status)) {
    await cleanupTaskUploads(req);
    setFlash(req, 'error', 'Choose a valid task status or task action.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/my-tasks`);
  }
  try {
    const taskId = idOr404(req.params.taskId, 'Task');
    await updateTask({
      organizationId: req.currentOrganization.id,
      taskId,
      actorId: req.currentUser.id,
      input: {
        status,
        action,
        completionNote: req.body.completionNote,
        progressNote: req.body.progressNote,
      },
      assignedTaskOnly: true,
      ipAddress: req.ip,
      files: req.files || [],
    });
    setFlash(req, 'success', action === 'submit' ? 'Task submitted for review.' : 'Task progress saved.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/my-tasks`);
  } catch (error) {
    await cleanupTaskUploads(req);
    return handleError(req, res, next, error);
  }
}

async function cleanupTaskUploads(req) {
  for (const file of req.files || []) {
    try {
      await fs.unlink(file.path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

function updateMyTaskController(req, res, next) {
  return taskSubmissionUpload(req, res, (uploadError) => {
    if (uploadError) {
      return cleanupTaskUploads(req)
        .then(() => handleError(req, res, next, uploadError))
        .catch(next);
    }
    if (!req.is('multipart/form-data')) return processMyTaskUpdate(req, res, next);
    return multipartCsrfProtection(req, res, (csrfError) => {
      if (csrfError) {
        return cleanupTaskUploads(req)
          .then(() => handleError(req, res, next, csrfError))
          .catch(next);
      }
      return processMyTaskUpdate(req, res, next);
    });
  });
}

async function deleteTaskController(req, res, next) {
  try {
    await deleteTask({
      organizationId: req.currentOrganization.id,
      taskId: idOr404(req.params.taskId, 'Task'),
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Task deleted.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/tasks`);
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function downloadTaskAttachment(req, res, next) {
  try {
    const attachment = await getTaskAttachment({
      organizationId: req.currentOrganization.id,
      taskId: idOr404(req.params.taskId, 'Task'),
      historyId: idOr404(req.params.historyId, 'Task submission'),
      attachmentId: idOr404(req.params.attachmentId, 'Attachment'),
      actorId: req.currentUser.id,
    });
    try {
      await fs.access(attachment.filePath);
    } catch (error) {
      if (error.code === 'ENOENT') throw new WorkspaceError('Task attachment not found.', 404);
      throw error;
    }
    return sendDocumentFile(res, next, {
      filePath: attachment.filePath,
      filename: attachment.original_filename,
      mimeType: attachment.mime_type,
      forceDownload: true,
    });
  } catch (error) {
    return handleError(req, res, next, error);
  }
}

async function showDocuments(req, res, next) {
  try {
    const documents = await listDocuments(req.currentOrganization.id, req.currentMembership.membership_role);
    res.renderPage('organization/documents', {
      ...baseLocals(req),
      documents,
      maxFileBytes: config.documents.maxFileBytes,
      extraScripts: ['/js/organization-document-upload.js', '/js/organization-document-search.js'],
      pageTitle: `Documents | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    next(error);
  }
}

function requireDocumentView(req, res, next) {
  const role = req.currentMembership.membership_role;
  const hasPermission = (req.currentUser.permissions || []).includes('organization.document_view');
  if (['officer', 'president', 'vice_president', 'secretary', 'treasurer'].includes(role) || hasPermission) return next();
  return next(new WorkspaceError(
    'An active organization officer or explicit document-view permission is required.',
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
    setFlash(req, 'error', 'Choose a PDF, image, DOC, DOCX, XLS, or XLSX file to upload.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/documents`);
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
    handleError(req, res, next, error);
  }
}

async function renderUploadError(req, res, next, status, message) {
  try {
    const documents = await listDocuments(req.currentOrganization.id, req.currentMembership.membership_role);
    return res.status(status).renderPage('organization/documents', {
      ...baseLocals(req),
      documents,
      maxFileBytes: config.documents.maxFileBytes,
      extraScripts: ['/js/organization-document-upload.js', '/js/organization-document-search.js'],
      flash: { type: 'error', message },
      pageTitle: `Documents | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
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
      req.currentMembership.membership_role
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

async function processDocumentArchive(req, res, next) {
  try {
    await archiveDocument({
      organizationId: req.currentOrganization.id,
      documentId: idOr404(req.params.documentId, 'Document'),
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Document archived.');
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
  openMeetingMinutesDocument,
  downloadMeetingMinutesDocument,
  showMembers,
  processMemberStatus,
  processMemberRole,
  showApplications,
  processApplicationReview,
  processMembershipApplicationsStatus,
  showProposal,
  showTasks,
  showMyTasks,
  createTask,
  updateTask: updateTaskController,
  updateMyTask: updateMyTaskController,
  deleteTask: deleteTaskController,
  downloadTaskAttachment,
  showDocuments,
  requireDocumentView,
  uploadDocument,
  openDocument,
  downloadDocument,
  processDocumentArchive,
};

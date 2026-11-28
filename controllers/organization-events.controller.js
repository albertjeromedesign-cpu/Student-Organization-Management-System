const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const {
  validateProposal,
  EVENT_CATEGORIES,
  normalizeEventCategory,
} = require('../utils/organization-validation');
const { canEditEvent } = require('../utils/event-workflow');
const {
  MAX_EVENT_POSTER_BYTES,
  removeEventPoster,
  storeEventPoster,
  validateEventPoster,
} = require('../utils/event-poster');
const { resolveActiveNav } = require('../utils/navigation');
const { isPublicRelationsOfficer } = require('../services/organization-branding.service');
const {
  buildCalendarCells,
  buildCalendarWeekCells,
  normalizeCalendarDate,
  normalizeCalendarMonth,
  shiftCalendarDate,
  shiftCalendarMonth,
  startOfCalendarWeek,
} = require('../utils/calendar');
const { isMinutesUploadPosition } = require('../services/organization-workspace-modules.service');
const { getTaskCalendarEntries, getMembers } = require('../services/organization-workspace.service');
const { listActiveOrganizations } = require('../services/organization.service');
const {
  getEventRegistrationPage,
  getEventRegistrationsForExport,
} = require('../services/event-registration-management.service');
const {
  EventManagementError,
  listOrganizationEvents,
  getOrganizationEvent,
  getEventCollaborators,
  getEligibleEventDocuments,
  saveOrganizationEvent,
  saveOrganizationEventDraft,
  deleteOrganizationEvent,
  submitOrganizationEvent,
  cancelOrganizationEvent,
} = require('../services/organization-events.service');

const documentConfig = loadConfig().documents;
const uploadDirectory = path.join(documentConfig.storagePath, '.uploads', 'event-posters');
fsSync.mkdirSync(uploadDirectory, { recursive: true });

const eventUpload = multer({
  limits: { fileSize: MAX_EVENT_POSTER_BYTES, files: 1 },
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, uploadDirectory),
    filename: (_req, _file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (file.fieldname === 'poster') {
      const allowed = {
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png',
        '.webp': 'image/webp',
      };
      if (allowed[extension] !== file.mimetype) {
        const error = new EventManagementError('Choose a JPG, JPEG, PNG, or WebP image.');
        error.field = file.fieldname;
        return callback(error);
      }
    } else {
      const error = new EventManagementError('Unsupported event upload field.');
      error.field = file.fieldname;
      return callback(error);
    }
    return callback(null, true);
  },
});

function baseLocals(req) {
  const permissions = new Set(req.currentUser.permissions || []);
  const membershipRole = req.currentMembership.membership_role;
  const positionTitle = req.currentMembership.position_title;
  const hasMeetingOfficerAccess = ['officer', 'president'].includes(membershipRole)
    || (typeof positionTitle === 'string' && positionTitle.trim().length > 0);
  return {
    organization: req.currentOrganization,
    membership: req.currentMembership,
    organizationId: req.currentOrganization.id,
    isPresident: req.currentMembership.membership_role === 'president',
    activeNav: resolveActiveNav(req.originalUrl),
    extraStyles: ['/css/organization.css'],
    canManageMembers: membershipRole === 'president' && permissions.has('organization.membership_manage'),
    canViewActivities: permissions.has('organization.activity_view'),
    canViewEvents: permissions.has('organization.event_view'),
    canManageRegistrations: permissions.has('organization.event_view'),
    canViewTasks: ['officer', 'president'].includes(membershipRole)
      || permissions.has('organization.task_view'),
    canManageTasks: ['officer', 'president'].includes(membershipRole) && permissions.has('organization.task_manage'),
    canViewDocuments: ['officer', 'president', 'vice_president', 'secretary', 'treasurer'].includes(membershipRole)
      || permissions.has('organization.document_view'),
    canManageDocuments: ['officer', 'president'].includes(membershipRole) && permissions.has('organization.document_manage'),
    canViewMinutes: hasMeetingOfficerAccess || permissions.has('organization.minutes_view'),
    canManageMinutes: isMinutesUploadPosition(positionTitle) || permissions.has('organization.minutes_manage'),
    canCreateEvent: isPublicRelationsOfficer(positionTitle),
    canEditEvent: isPublicRelationsOfficer(positionTitle),
    canManageEvaluationResponses: canManageEvaluationResponses(req),
    canDeleteEvent: isPublicRelationsOfficer(positionTitle)
      && permissions.has('organization.event_delete'),
    canSubmitEvent: isPublicRelationsOfficer(positionTitle),
    canCancelEvent: permissions.has('organization.event_cancel'),
  };
}

function canManageEvaluationResponses(req) {
  return isPublicRelationsOfficer(req.currentMembership?.position_title)
    && (req.currentUser?.permissions || []).includes('organization.event_edit');
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function renderEventError(req, res, next, error) {
  if (error instanceof EventManagementError && [400, 404, 409].includes(error.status)) {
    setFlash(req, 'error', error.message);
    return res.redirect(`/organizations/${req.currentOrganization.id}/events${req.params.eventId ? `/${req.params.eventId}` : ''}`);
  }
  return next(error);
}

function toLocalInput(value) {
  if (!value) return '';
  if (value instanceof Date) {
    const pad = (part) => String(part).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`;
  }
  return String(value).replace(' ', 'T').slice(0, 16);
}

function eventFormValues(event) {
  if (!event) return { category: '', waitlistEnabled: '1' };
  return {
    title: event.title,
    summary: event.summary,
    description: event.description,
    proposedLocation: event.location,
    category: event.category,
    proposedStartAt: toLocalInput(event.start_at),
    proposedEndAt: toLocalInput(event.end_at),
    registrationOpensAt: toLocalInput(event.registration_opens_at),
    registrationClosesAt: toLocalInput(event.registration_closes_at),
    capacity: event.capacity === null ? '' : event.capacity,
    waitlistEnabled: event.waitlist_enabled ? '1' : '0',
    approvedEventDocumentId: event.approved_proposal_document_id || '',
  };
}

function validationValues(input) {
  return {
    ...input,
    expectedParticipants: '',
    objectives: '',
    requirements: '',
  };
}

function validatedEvent(input) {
  const result = validateProposal(validationValues(input));
  const selectedCategory = typeof input.category === 'string' ? input.category.trim() : '';
  if (!selectedCategory) {
    result.errors.category = 'Select an event category.';
  } else if (!normalizeEventCategory(selectedCategory)) {
    result.errors.category = 'Select a valid predefined event category.';
  }
  if (!['0', '1'].includes(input.waitlistEnabled)) {
    result.errors.waitlistEnabled = 'Choose whether the event waitlist is enabled.';
    result.isValid = false;
  }
  return {
    ...result,
    values: {
      title: result.values.title,
      summary: result.values.summary,
      description: result.values.description,
      location: result.values.proposedLocation,
      category: result.values.category,
      startAt: result.values.proposedStartAt,
      endAt: result.values.proposedEndAt,
      registrationOpensAt: result.values.registrationOpensAt,
      registrationClosesAt: result.values.registrationClosesAt,
      capacity: result.values.capacity,
      waitlistEnabled: input.waitlistEnabled === '1',
    },
  };
}

function validatedDraftEvent(input) {
  const draftInput = {
    ...input,
    waitlistEnabled: input.waitlistEnabled === undefined ? '1' : input.waitlistEnabled,
  };
  const result = validatedEvent(draftInput);
  const optionalWhenDraft = [
    ['title', 'title'],
    ['summary', 'summary'],
    ['description', 'description'],
    ['proposedLocation', 'location'],
    ['proposedStartAt', 'startAt'],
    ['proposedEndAt', 'endAt'],
  ];
  for (const [errorField, valueField] of optionalWhenDraft) {
    if (!result.values[valueField]) delete result.errors[errorField];
  }
  if (!draftInput.category) {
    delete result.errors.category;
  }
  result.isValid = Object.keys(result.errors).length === 0;
  return result;
}

async function renderEventForm(req, res, status, values, errors, event) {
  const eligibleEventDocuments = await getEligibleEventDocuments(req.currentOrganization.id);
  const activeOrganizations = await listActiveOrganizations();
  const collaborators = event ? (await getEventCollaborators(event.id)) : [];
  return res.status(status).renderPage('organization/event-form', {
    ...baseLocals(req),
    event,
    values,
    errors,
    maxPosterBytes: MAX_EVENT_POSTER_BYTES,
    eligibleEventDocuments,
    eventCategories: EVENT_CATEGORIES,
    eventCategories: EVENT_CATEGORIES,
    eventCategories: EVENT_CATEGORIES,
    activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : []).filter((organization) => organization.id !== req.currentOrganization.id),
    collaboratorOrganizationIds: collaborators.map((organization) => organization.id),
    extraScripts: ['/js/event-poster-preview.js', '/js/event-document-selector.js', '/js/event-collaboration.js'],
    pageTitle: `${event ? 'Edit Event' : 'Create Event'} | ${req.currentOrganization.name}`,
  });
}

async function removeTemporaryUpload(filePath) {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('[event-uploads] Failed to remove a staged event upload.', error);
  }
}

function uploadedFiles(req) {
  return {
    poster: req.files?.poster?.[0] || null,
  };
}

function withEventUploads(handler) {
  return (req, res, next) => {
    eventUpload.fields([{ name: 'poster', maxCount: 1 }])(req, res, (uploadError) => {
      if (uploadError) {
        if (uploadError instanceof multer.MulterError) {
          uploadError.status = uploadError.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
          uploadError.message = uploadError.code === 'LIMIT_FILE_SIZE'
            ? 'The event poster exceeds its file size limit.'
            : 'Choose only one event poster.';
        }
        if (uploadError instanceof EventManagementError || uploadError instanceof multer.MulterError) {
          return renderEventUploadError(req, res, uploadError, next);
        }
        return next(uploadError);
      }
      multipartCsrfProtection(req, res, async (csrfError) => {
        if (csrfError) {
          await Promise.all(Object.values(uploadedFiles(req)).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
          return next(csrfError);
        }
        return Promise.resolve(handler(req, res, next)).catch(next);
      });
    });
  };
}

async function showEvents(req, res, next) {
  try {
    const canEditEvents = isPublicRelationsOfficer(req.currentMembership.position_title);
    const eventPage = req.query.section === 'drafts' ? 'drafts' : 'all';
    const [listedEvents, eligibleEventDocuments, activeOrganizations] = await Promise.all([
      listOrganizationEvents(
        req.currentOrganization.id,
        null,
        eventPage === 'drafts' ? 'draft' : null
      ),
      canEditEvents ? getEligibleEventDocuments(req.currentOrganization.id) : [],
      listActiveOrganizations(),
    ]);
    const locals = baseLocals(req);
    const events = listedEvents.map((event) => ({
      ...event,
      formValues: eventFormValues(event),
    }));
    return res.renderPage('organization/events', {
      ...locals,
      eventPage,
      drafts: events.filter((event) => event.status === 'draft'),
      events,
      eligibleEventDocuments,
      maxPosterBytes: MAX_EVENT_POSTER_BYTES,
      extraScripts: [
        ...(canEditEvents
          ? ['/js/calendar-event-modal.js', '/js/event-poster-preview.js', '/js/event-document-selector.js', '/js/event-collaboration.js']
          : []),
      ],
      pageTitle: `Events | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
  }
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\uFEFF]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function registrationCsv(registrations) {
  const headers = [
    'Student ID',
    'Student Name',
    'College / Department',
    'Registration Date',
    'Registration Status',
    'Waitlist Position',
  ];
  const rows = registrations.map((registration) => {
    const studentName = [registration.first_name, registration.middle_name, registration.last_name]
      .filter(Boolean)
      .join(' ');
    const registeredAt = registration.registered_at instanceof Date
      ? registration.registered_at.toISOString()
      : registration.registered_at;
    return [
      registration.student_id,
      studentName,
      registration.department_name,
      registeredAt,
      registration.status,
      registration.waitlist_position,
    ];
  });
  return [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
}

function csvFilename(eventTitle) {
  const slug = String(eventTitle || 'event')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)
    .toLowerCase() || 'event';
  return `${slug}-registrations-${new Date().toISOString().slice(0, 10)}.csv`;
}

async function showRegistrations(req, res, next) {
  try {
    const data = await getEventRegistrationPage(
      req.currentOrganization.id,
      req.params.eventId,
      req.query
    );
    return res.renderPage('organization/event-registrations', {
      ...baseLocals(req),
      ...data,
      extraStyles: ['/css/organization.css'],
      pageTitle: `Registrations | ${data.event.title || 'Event'} | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
  }
}

async function exportRegistrations(req, res, next) {
  try {
    const { event, registrations } = await getEventRegistrationsForExport(
      req.currentOrganization.id,
      req.params.eventId,
      req.query
    );
    const filename = csvFilename(event.title);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    return res.send(registrationCsv(registrations));
  } catch (error) {
    return next(error);
  }
}

async function showCalendar(req, res, next) {
  const requestedMonth = normalizeCalendarMonth(req.query.month);
  if (!requestedMonth) {
    setFlash(req, 'error', 'Choose a valid calendar month.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/calendar`);
  }
  try {
    const view = ['month', 'week', 'list'].includes(req.query.view) ? req.query.view : 'month';
    const currentDate = new Date();
    const todayDate = [
      currentDate.getFullYear(),
      String(currentDate.getMonth() + 1).padStart(2, '0'),
      String(currentDate.getDate()).padStart(2, '0'),
    ].join('-');
    const weekAnchor = normalizeCalendarDate(req.query.week) || `${requestedMonth}-01`;
    const weekStart = startOfCalendarWeek(view === 'week' ? weekAnchor : `${requestedMonth}-01`);
    const weekEnd = shiftCalendarDate(weekStart, 7);
    const weekLastDay = shiftCalendarDate(weekEnd, -1);
    const month = view === 'week' ? weekStart.slice(0, 7) : requestedMonth;
    const queryMonths = view === 'week'
      ? [...new Set([weekStart.slice(0, 7), weekLastDay.slice(0, 7)])]
      : [month];
    const rawEvents = (await Promise.all(
      queryMonths.map((queryMonth) => listOrganizationEvents(req.currentOrganization.id, queryMonth))
    )).flat();
    const events = [...new Map(rawEvents.map((event) => [String(event.id), event])).values()]
      .map((event) => ({ ...event, formValues: eventFormValues(event) }));
    const displayType = ['all', 'events', 'tasks'].includes(req.query.type) ? req.query.type : 'all';
    const taskStatus = typeof req.query.taskStatus === 'string' ? req.query.taskStatus : '';
    const taskPriority = typeof req.query.taskPriority === 'string' ? req.query.taskPriority : '';
    const taskAssignee = typeof req.query.taskAssignee === 'string' ? req.query.taskAssignee : '';
    const canViewTasks = baseLocals(req).canViewTasks;
    const membershipRole = req.currentMembership.membership_role;
    const taskData = canViewTasks
      ? (await Promise.all(queryMonths.map((queryMonth) => getTaskCalendarEntries(
        req.currentOrganization.id,
        {
          month: queryMonth,
          status: taskStatus,
          priority: taskPriority,
          assignee: taskAssignee,
          membershipRole,
          userId: req.currentUser.id,
        }
      )))).flat()
      : [];
    const taskMemberData = canViewTasks
      ? await getMembers(req.currentOrganization.id, { membershipStatus: 'active', pageSize: 100 })
      : { members: [] };
    const taskAssignees = taskMemberData.members || [];
    const eligibleEventDocuments = isPublicRelationsOfficer(req.currentMembership.position_title)
      ? await getEligibleEventDocuments(req.currentOrganization.id)
      : [];
    const monthStart = `${month}-01`;
    const undatedDrafts = events.filter((event) => event.status === 'draft' && !event.calendar_date);
    const eventDateRangeStart = view === 'week' ? weekStart : monthStart;
    const eventDateRangeEnd = view === 'week' ? weekEnd : `${shiftCalendarMonth(month, 1)}-01`;
    const calendarEvents = events.filter((event) => {
      if (!normalizeCalendarDate(event.calendar_date)) return false;
      const eventEndDate = normalizeCalendarDate(event.calendar_end_date)
        || (event.end_at instanceof Date
          ? [
            event.end_at.getFullYear(),
            String(event.end_at.getMonth() + 1).padStart(2, '0'),
            String(event.end_at.getDate()).padStart(2, '0'),
          ].join('-')
          : event.calendar_date);
      return event.calendar_date < eventDateRangeEnd && eventEndDate >= eventDateRangeStart;
    });
    for (const event of calendarEvents) {
      if (event.calendar_date < eventDateRangeStart) event.calendar_date = eventDateRangeStart;
    }
    const tasks = taskData
      .filter((task) => /^\d{4}-\d{2}-\d{2}$/.test(task.calendar_date || ''))
      .filter((task) => view !== 'week' || (task.calendar_date >= weekStart && task.calendar_date < weekEnd))
      .map((task) => ({
        ...task,
        itemType: 'task',
        isCompleted: ['completed', 'verified_complete'].includes(task.status),
      }));
    const calendarTasks = displayType === 'events' ? [] : tasks;
    const filteredEvents = displayType === 'tasks' ? [] : calendarEvents;
    const calendarItems = [
      ...filteredEvents.map((event) => ({ ...event, itemType: 'event' })),
      ...calendarTasks,
    ];
    const calendarCells = view === 'week'
      ? buildCalendarWeekCells(weekStart, calendarItems)
      : buildCalendarCells(month, calendarItems);
    const locals = baseLocals(req);
    return res.renderPage('organization/calendar', {
      ...locals,
      events,
      calendarEvents,
      tasks,
      calendarTasks,
      displayType,
      taskStatus,
      taskPriority,
      taskAssignee,
      taskAssignees,
      drafts: events.filter((event) => event.status === 'draft'),
      undatedDrafts,
      eligibleEventDocuments,
      month,
      view,
      cells: calendarCells,
      weekStart,
      weekAnchor,
      todayDate,
      todayMonth: todayDate.slice(0, 7),
      previousWeek: shiftCalendarDate(weekStart, -7),
      nextWeek: shiftCalendarDate(weekStart, 7),
      previousMonth: view === 'week'
        ? shiftCalendarDate(weekStart, -7).slice(0, 7)
        : shiftCalendarMonth(month, -1),
      nextMonth: view === 'week'
        ? shiftCalendarDate(weekStart, 7).slice(0, 7)
        : shiftCalendarMonth(month, 1),
      createEventValues: eventFormValues(null),
      createEventErrors: {},
      maxPosterBytes: MAX_EVENT_POSTER_BYTES,
      extraScripts: [
        '/js/event-poster-preview.js',
        '/js/event-document-selector.js',
        '/js/event-collaboration.js',
        '/js/organization-calendar.js',
        ...(canViewTasks ? ['/js/organization-task-details.js'] : []),
      ],
      pageTitle: `Calendar | ${req.currentOrganization.name}`,
    });
  } catch (error) {
    return next(error);
  }
}

async function showNewEvent(req, res, next) {
  try {
    return await renderEventForm(req, res, 200, eventFormValues(null), {}, null);
  } catch (error) {
    return next(error);
  }
}

async function showEditEvent(req, res, next) {
  try {
    const result = await getOrganizationEvent(req.currentOrganization.id, req.params.eventId);
    if (!result) throw new EventManagementError('Event not found.', 404);
    if (!canEditEvent(result.event.status)) {
      throw new EventManagementError('This event cannot be edited in its current status.', 409);
    }
    return res.redirect(`/organizations/${req.currentOrganization.id}/events/${result.event.id}`);
  } catch (error) {
    return next(error);
  }
}

async function showEvent(req, res, next) {
  try {
    const result = await getOrganizationEvent(req.currentOrganization.id, req.params.eventId);
    if (!result) throw new EventManagementError('Event not found.', 404);
    return await renderEventDetail(req, res, result);
  } catch (error) {
    return next(error);
  }
}

async function renderEventDetail(req, res, result, {
  status = 200,
  values = null,
  errors = {},
  openEditModal = false,
} = {}) {
  const canEditEvents = isPublicRelationsOfficer(req.currentMembership.position_title);
  const eligibleEventDocuments = canEditEvents
    ? await getEligibleEventDocuments(req.currentOrganization.id)
    : [];
  const activeOrganizations = await listActiveOrganizations();
  const locals = baseLocals(req);
  return res.status(status).renderPage('organization/event-detail', {
    ...locals,
    ...result,
    eventFormValues: eventFormValues(result.event),
    eventEditValues: values,
    eventEditErrors: errors,
    eventEditOpen: openEditModal,
    eligibleEventDocuments,
    activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : []).filter((organization) => organization.id !== req.currentOrganization.id),
    collaboratorOrganizationIds: (Array.isArray(result.collaborators) ? result.collaborators : []).map((organization) => organization.id),
    maxPosterBytes: MAX_EVENT_POSTER_BYTES,
    extraScripts: [
      ...(canEditEvents
        ? ['/js/calendar-event-modal.js', '/js/event-poster-preview.js', '/js/event-document-selector.js', '/js/event-collaboration.js']
        : []),
      ...(locals.canManageEvaluationResponses && result.event.status === 'completed'
        ? ['/js/event-evaluation-responses.js']
        : []),
    ],
    pageTitle: `${result.event.title || 'Untitled draft'} | ${req.currentOrganization.name}`,
  });
}

async function renderEventUploadError(req, res, error, next) {
  try {
    let event = null;
    let values = eventFormValues(null);
    await Promise.all(Object.values(uploadedFiles(req)).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
    if (req.params.eventId) {
      const result = await getOrganizationEvent(req.currentOrganization.id, req.params.eventId);
      if (!result) throw new EventManagementError('Event not found.', 404);
      event = result.event;
      values = eventFormValues(event);
      if (req.params.eventId) {
        return await renderEventDetail(req, res, result, {
          status: error.status || 400,
          values: { ...values, ...req.body },
          errors: { poster: error.message },
          openEditModal: true,
        });
      }
    }
    const fieldErrors = { poster: error.message };
    return await renderEventForm(req, res, error.status || 400, { ...values, ...req.body }, fieldErrors, event);
  } catch (renderError) {
    return next(renderError);
  }
}

async function persistEvent(req, res, next, eventId = null) {
  const action = req.body?.eventAction || 'publish';
  if (!['draft', 'publish'].includes(action)) {
    return renderEventError(req, res, next, new EventManagementError('Choose whether to save a draft or publish the event.'));
  }
  const saveAsDraft = action === 'draft';
  const validation = saveAsDraft
    ? validatedDraftEvent(req.body || {})
    : validatedEvent(req.body || {});
  const uploads = uploadedFiles(req);
  const approvedEventDocumentId = typeof req.body?.approvedEventDocumentId === 'string'
    ? req.body.approvedEventDocumentId.trim()
    : '';
  const collaboratorOrganizationIds = Array.isArray(req.body?.collaboratorOrganizationIds)
    ? req.body.collaboratorOrganizationIds
    : (typeof req.body?.collaboratorOrganizationIds === 'string'
      ? [req.body.collaboratorOrganizationIds]
      : []);
  if (!saveAsDraft && !eventId && !approvedEventDocumentId) {
    validation.errors.approvedEventDocument = "Select a document from this organization's repository.";
    validation.isValid = false;
  }
  if (!validation.isValid) {
    await Promise.all(Object.values(uploads).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
    let currentEvent = null;
    let currentEventResult = null;
    if (eventId) {
      currentEventResult = await getOrganizationEvent(req.currentOrganization.id, eventId);
      currentEvent = currentEventResult?.event || null;
      if (currentEventResult) {
        return await renderEventDetail(req, res, currentEventResult, {
          status: 400,
          values: { ...eventFormValues(currentEvent), ...req.body },
          errors: validation.errors,
          openEditModal: true,
        });
      }
    }
    return await renderEventForm(req, res, 400, { ...eventFormValues(currentEvent), ...req.body }, validation.errors, currentEvent);
  }

  let newPosterPath = null;
  try {
    if (uploads.poster) {
      const image = await validateEventPoster(uploads.poster);
      newPosterPath = await storeEventPoster(uploads.poster.path, image.extension);
    }
    const saveEvent = saveAsDraft ? saveOrganizationEventDraft : saveOrganizationEvent;
    const result = await saveEvent({
      organizationId: req.currentOrganization.id,
      eventId,
      actorId: req.currentUser.id,
      values: validation.values,
      posterPath: newPosterPath,
      approvedEventDocumentId,
      collaboratorOrganizationIds,
      ipAddress: req.ip,
    });
    if (newPosterPath && result.previousPosterPath && result.previousPosterPath !== newPosterPath) {
      try {
        await removeEventPoster(result.previousPosterPath);
      } catch (cleanupError) {
        console.error('[event-posters] Failed to remove a replaced event poster.', cleanupError);
      }
    }
    setFlash(
      req,
      'success',
      saveAsDraft
        ? 'Event draft saved.'
        : eventId ? 'Event changes published.' : 'Event published.'
    );
    return res.redirect(`/organizations/${req.currentOrganization.id}/events/${result.eventId}`);
  } catch (error) {
    if (newPosterPath) {
      try {
        await removeEventPoster(newPosterPath);
      } catch (cleanupError) {
        console.error('[event-posters] Failed to clean up an uncommitted event poster.', cleanupError);
      }
    }
    await Promise.all(Object.values(uploads).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
    if ([400, 413].includes(error.status)) {
      return renderEventUploadError(req, res, error, next);
    }
    return renderEventError(req, res, next, error);
  } finally {
    await Promise.all(Object.values(uploads).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
  }
}

const createEvent = withEventUploads((req, res, next) => persistEvent(req, res, next));
const updateEvent = withEventUploads((req, res, next) => persistEvent(req, res, next, Number(req.params.eventId)));

async function processDeleteEvent(req, res, next) {
  try {
    const result = await getOrganizationEvent(req.currentOrganization.id, req.params.eventId);
    if (!result) throw new EventManagementError('Event not found.', 404);
    await deleteOrganizationEvent({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    if (result.event.poster_path) {
      try {
        await removeEventPoster(result.event.poster_path);
      } catch (cleanupError) {
        console.error('[event-posters] Failed to remove a deleted draft event poster.', cleanupError);
      }
    }
    setFlash(req, 'success', 'Draft event deleted.');
    const destination = req.body?.returnTo === 'calendar'
      ? 'calendar'
      : req.body?.returnTo === 'drafts'
        ? 'events?section=drafts'
        : 'events';
    return res.redirect(`/organizations/${req.currentOrganization.id}/${destination}`);
  } catch (error) {
    return renderEventError(req, res, next, error);
  }
}

async function processSubmitEvent(req, res, next) {
  try {
    await submitOrganizationEvent({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Event published.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/events/${req.params.eventId}`);
  } catch (error) {
    return renderEventError(req, res, next, error);
  }
}

async function processCancelEvent(req, res, next) {
  try {
    await cancelOrganizationEvent({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Event cancelled. Registrants have been notified.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/events/${req.params.eventId}`);
  } catch (error) {
    return renderEventError(req, res, next, error);
  }
}

module.exports = {
  canManageEvaluationResponses,
  showEvents,
  showRegistrations,
  exportRegistrations,
  showCalendar,
  showNewEvent,
  showEditEvent,
  showEvent,
  createEvent,
  updateEvent,
  processDeleteEvent,
  processSubmitEvent,
  processCancelEvent,
};

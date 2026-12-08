const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const {
  validateEvent,
  EVENT_CATEGORIES,
  normalizeEventCategory,
} = require('../utils/organization-validation');
const { isRegistrationRequired } = require('../utils/event-registration-policy');
const {
  ATTENDANCE_FREQUENCIES,
  EventAttendanceScheduleError,
  buildEventAttendanceSessionSchedule,
} = require('../utils/event-attendance-schedule');
const { canEditEvent } = require('../utils/event-workflow');
const {
  MAX_EVENT_POSTER_BYTES,
  removeEventPoster,
  storeEventPoster,
  validateEventPoster,
} = require('../utils/event-poster');
const { resolveActiveNav } = require('../utils/navigation');
const {
  buildCalendarCells,
  buildCalendarWeekCells,
  normalizeCalendarDate,
  normalizeCalendarMonth,
  shiftCalendarDate,
  shiftCalendarMonth,
  startOfCalendarWeek,
} = require('../utils/calendar');
const { listActiveOrganizations } = require('../services/organization.service');
const {
  getCurrentOrganizationYear,
  listOrganizationDirectoryYears,
} = require('../services/organization-academic-year.service');
const { OrganizationResourceYearError } = require('../services/organization-resource-year.service');
const {
  getEventRegistrationPage,
  getEventRegistrationsForExport,
} = require('../services/event-registration-management.service');
const {
  EventManagementError,
  listOrganizationEvents,
  getOrganizationEventFilterOptions,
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
  const permissions = new Set(req.currentOrganizationPermissions || []);
  const membership = req.currentMembership || {};
  const isSystemAdmin = req.isSystemAdminForOrganization === true;
  const canViewEvents = permissions.has('organization.event_view');
  const canCreateEvent = canViewEvents
    && permissions.has('organization.event_create');
  const canEditEvent = canViewEvents
    && permissions.has('organization.event_edit');
  const canViewDocuments = permissions.has('organization.document_view');
  const canViewMinutes = permissions.has('organization.minutes_view');
  return {
    organization: req.currentOrganization,
    membership,
    organizationId: req.currentOrganization.id,
    isSystemAdmin,
    activeNav: resolveActiveNav(req.originalUrl),
    extraStyles: ['/css/organization.css', '/css/event-attendance.css'],
    canManageMembers: permissions.has('organization.membership_manage'),
    canViewEvents,
    canManageRegistrations: permissions.has('organization.event_view'),
    canManageAttendance: canViewEvents && permissions.has('organization.event_attendance_manage'),
    canViewDocuments,
    canViewMinutes,
    canManageMinutes: canViewMinutes && permissions.has('organization.minutes_manage'),
    canCreateEvent,
    canEditEvent,
    canDeleteEvent: canViewEvents && permissions.has('organization.event_delete'),
    canSubmitEvent: canViewEvents && permissions.has('organization.event_submit'),
    canCancelEvent: canViewEvents
      && permissions.has('organization.event_cancel'),
  };
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function renderEventError(req, res, next, error) {
  if (
    (error instanceof EventManagementError || error instanceof OrganizationResourceYearError)
    && [400, 403, 404, 409].includes(error.status)
  ) {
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
  if (!event) {
    return {
      category: '',
      academicYearId: '',
      attendanceEnabled: false,
      attendanceFrequency: 'once_per_event',
    };
  }
  return {
    title: event.title,
    description: event.description,
    proposedLocation: event.location,
    category: event.category,
    proposedStartAt: toLocalInput(event.start_at),
    proposedEndAt: toLocalInput(event.end_at),
    registrationOpensAt: toLocalInput(event.registration_opens_at),
    registrationClosesAt: toLocalInput(event.registration_closes_at),
    capacity: event.capacity === null ? '' : event.capacity,
    attendanceEnabled: Boolean(Number(event.attendance_enabled)),
    attendanceFrequency: event.attendance_frequency || 'once_per_event',
    academicYearId: event.academic_year_id || '',
    approvedEventDocumentId: event.approved_proposal_document_id || '',
    collaboratorOrganizationIds: (Array.isArray(event.collaborators) ? event.collaborators : [])
      .map((organization) => String(organization.id)),
  };
}

function validatedEvent(input) {
  const result = validateEvent(input);
  const attendanceFrequency = typeof input.attendanceFrequency === 'string'
    ? input.attendanceFrequency
    : 'once_per_event';
  if (!ATTENDANCE_FREQUENCIES.includes(attendanceFrequency)) {
    result.errors.attendanceFrequency = 'Select a valid attendance frequency.';
  }
  const attendanceEnabled = input.attendanceEnabled === '1'
    || input.attendanceEnabled === 'true'
    || input.attendanceEnabled === 'on';
  if (
    attendanceEnabled
    && ATTENDANCE_FREQUENCIES.includes(attendanceFrequency)
    && result.values.proposedStartAt
    && result.values.proposedEndAt
    && !result.errors.proposedStartAt
    && !result.errors.proposedEndAt
  ) {
    try {
      buildEventAttendanceSessionSchedule({
        startAt: result.values.proposedStartAt,
        endAt: result.values.proposedEndAt,
        frequency: attendanceFrequency,
      });
    } catch (error) {
      if (!(error instanceof EventAttendanceScheduleError)) throw error;
      result.errors.attendanceFrequency = error.message;
    }
  }
  const selectedCategory = typeof input.category === 'string' ? input.category.trim() : '';
  if (!selectedCategory) {
    result.errors.category = 'Select an event category.';
  } else if (!normalizeEventCategory(selectedCategory)) {
    result.errors.category = 'Select a valid predefined event category.';
  }
  return {
    ...result,
    values: {
      title: result.values.title,
      description: result.values.description,
      location: result.values.proposedLocation,
      category: result.values.category,
      startAt: result.values.proposedStartAt,
      endAt: result.values.proposedEndAt,
      registrationOpensAt: result.values.registrationOpensAt,
      registrationClosesAt: result.values.registrationClosesAt,
      capacity: result.values.capacity,
      registrationRequired: Boolean(result.values.registrationOpensAt && result.values.registrationClosesAt),
      attendanceEnabled,
      attendanceFrequency,
      academicYearId: input.academicYearId,
    },
  };
}

function validatedDraftEvent(input) {
  const result = validatedEvent(input);
  const optionalWhenDraft = [
    ['title', 'title'],
    ['description', 'description'],
    ['proposedLocation', 'location'],
    ['proposedStartAt', 'startAt'],
    ['proposedEndAt', 'endAt'],
  ];
  for (const [errorField, valueField] of optionalWhenDraft) {
    if (!result.values[valueField]) delete result.errors[errorField];
  }
  if (!input.category) {
    delete result.errors.category;
  }
  result.isValid = Object.keys(result.errors).length === 0;
  return result;
}

function hasCreateEventInput(values) {
  const hasValue = (value) => Array.isArray(value)
    ? value.some((item) => String(item).trim() !== '')
    : value !== undefined && value !== null && String(value).trim() !== '';
  const contentFields = [
    'title',
    'description',
    'proposedLocation',
    'category',
    'proposedStartAt',
    'proposedEndAt',
    'registrationOpensAt',
    'registrationClosesAt',
    'capacity',
    'approvedEventDocumentId',
    'collaboratorOrganizationIds',
  ];
  const attendanceSettingChanged = values.attendanceEnabled === true
    || values.attendanceEnabled === '1'
    || values.attendanceEnabled === 'on'
    || (values.attendanceFrequency && values.attendanceFrequency !== 'once_per_event');
  return contentFields.some((field) => hasValue(values[field])) || attendanceSettingChanged;
}

async function renderEventForm(req, res, status, values, errors, event) {
  const eligibleEventDocuments = await getEligibleEventDocuments(req.currentOrganization.id);
  const activeOrganizations = await listActiveOrganizations();
  const academicYears = req.isSystemAdminForOrganization === true
    ? (await listOrganizationDirectoryYears(req.currentOrganization.id))
      .filter((academicYear) => Number(academicYear.is_active) === 1)
    : [];
  const collaborators = event ? (await getEventCollaborators(event.id)) : [];
  return res.status(status).renderPage('organization/event-form', {
    ...baseLocals(req),
    event,
    academicYears,
    values,
    errors,
    createEventInitiallyDirty: !event && req.method === 'POST' && hasCreateEventInput(values),
    maxPosterBytes: MAX_EVENT_POSTER_BYTES,
    eligibleEventDocuments,
    eventCategories: EVENT_CATEGORIES,
    eventCategories: EVENT_CATEGORIES,
    eventCategories: EVENT_CATEGORIES,
    activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : []).filter((organization) => organization.id !== req.currentOrganization.id),
    collaboratorOrganizationIds: collaborators.map((organization) => organization.id),
    extraScripts: [
      '/js/event-poster-preview.js',
      '/js/event-document-selector.js',
      '/js/event-collaboration.js',
      ...(!event ? ['/js/create-event-unsaved-changes.js'] : []),
    ],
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
      }
      multipartCsrfProtection(req, res, async (csrfError) => {
        if (csrfError) {
          await Promise.all(Object.values(uploadedFiles(req)).filter(Boolean).map((file) => removeTemporaryUpload(file.path)));
          return next(csrfError);
        }
        res.locals.csrfToken = req.csrfToken();
        if (uploadError) {
          if (uploadError instanceof EventManagementError || uploadError instanceof multer.MulterError) {
            return renderEventUploadError(req, res, uploadError, next);
          }
          return next(uploadError);
        }
        return Promise.resolve(handler(req, res, next)).catch(next);
      });
    });
  };
}

function normalizeDraftFilters(query) {
  return {
    search: typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '',
    eventDate: ['upcoming', 'past'].includes(query.eventDate) ? query.eventDate : '',
    registration: ['required', 'not_required'].includes(query.registration) ? query.registration : '',
    sort: ['newest', 'oldest'].includes(query.sort) ? query.sort : 'newest',
  };
}

function filterOrganizationDrafts(events, filters) {
  const search = filters.search.toLocaleLowerCase();
  const now = Date.now();
  const filteredEvents = events.filter((event) => {
    if (search) {
      const searchableText = `${event.title || ''} ${event.description || ''}`.toLocaleLowerCase();
      if (!searchableText.includes(search)) return false;
    }

    if (filters.eventDate) {
      const startAt = event.start_at ? new Date(event.start_at).getTime() : Number.NaN;
      const endAt = event.end_at ? new Date(event.end_at).getTime() : Number.NaN;
      if (filters.eventDate === 'upcoming' && (!Number.isFinite(startAt) || startAt < now)) return false;
      if (filters.eventDate === 'past' && (!Number.isFinite(endAt) || endAt >= now)) return false;
    }

    if (filters.registration) {
      const registrationRequired = isRegistrationRequired(event);
      if (filters.registration === 'required' && !registrationRequired) return false;
      if (filters.registration === 'not_required' && registrationRequired) return false;
    }

    return true;
  });
  const direction = filters.sort === 'oldest' ? 1 : -1;
  return filteredEvents.sort((left, right) => {
    const leftCreatedAt = new Date(left.created_at || left.updated_at || 0).getTime();
    const rightCreatedAt = new Date(right.created_at || right.updated_at || 0).getTime();
    const dateDifference = (Number.isFinite(leftCreatedAt) ? leftCreatedAt : 0)
      - (Number.isFinite(rightCreatedAt) ? rightCreatedAt : 0);
    return direction * (dateDifference || (Number(left.id) - Number(right.id)));
  });
}

async function showEvents(req, res, next) {
  try {
    const locals = baseLocals(req);
    const canEditEvents = locals.canCreateEvent || locals.canEditEvent;
    const eventPage = req.query.section === 'drafts' ? 'drafts' : 'all';
    const isAllEventsPage = eventPage === 'all';
    const draftFilters = isAllEventsPage ? null : normalizeDraftFilters(req.query);
    const [eventListing, eligibleEventDocuments, activeOrganizations, eventFilterOptions, currentAcademicYear, academicYears] = await Promise.all([
      isAllEventsPage
        ? listOrganizationEvents(req.currentOrganization.id, null, null, {
            page: req.query.page,
            search: req.query.search,
            orgId: req.query.orgId,
            availability: req.query.availability,
            category: req.query.category,
            sort: req.query.sort,
          })
        : listOrganizationEvents(
            req.currentOrganization.id,
            null,
            'draft'
          ),
      canEditEvents ? getEligibleEventDocuments(req.currentOrganization.id) : [],
      canEditEvents ? listActiveOrganizations() : [],
      isAllEventsPage
        ? getOrganizationEventFilterOptions(req.currentOrganization.id)
        : Promise.resolve({ organizations: [], categories: [] }),
      getCurrentOrganizationYear(req.currentOrganization.id),
      req.isSystemAdminForOrganization === true
        ? listOrganizationDirectoryYears(req.currentOrganization.id)
        : Promise.resolve([]),
      req.organizationWorkspaceContextPromise || Promise.resolve(),
    ]);
    const listedEvents = isAllEventsPage
      ? eventListing.events
      : filterOrganizationDrafts(eventListing, draftFilters);
    const events = listedEvents.map((event) => ({
      ...event,
      formValues: eventFormValues(event),
    }));
    return res.renderPage('organization/events', {
      ...locals,
      eventPage,
      drafts: events.filter((event) => event.status === 'draft'),
      events,
      academicYears,
      currentAcademicYearId: currentAcademicYear ? currentAcademicYear.id : null,
      page: isAllEventsPage ? eventListing.page : 1,
      totalPages: isAllEventsPage ? eventListing.totalPages : 0,
      eventFilters: isAllEventsPage ? eventListing.filters : null,
      draftFilters,
      eventFilterOrganizations: eventFilterOptions.organizations,
      eventFilterCategories: eventFilterOptions.categories,
      eligibleEventDocuments,
      activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : [])
        .filter((organization) => Number(organization.id) !== Number(req.currentOrganization.id)),
      maxPosterBytes: MAX_EVENT_POSTER_BYTES,
      extraScripts: [
        ...(isAllEventsPage ? ['/js/organization-events-search.js'] : []),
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
      registration.status === 'waitlisted' ? 'Legacy record' : registration.status,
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
  const currentDate = new Date();
  const requestedMonth = normalizeCalendarMonth(req.query.month, currentDate);
  if (!requestedMonth) {
    setFlash(req, 'error', 'Choose a valid calendar month.');
    return res.redirect(`/organizations/${req.currentOrganization.id}/calendar`);
  }
  try {
    const view = ['month', 'week', 'list'].includes(req.query.view) ? req.query.view : 'month';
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
    const [eventGroups, currentAcademicYear] = await Promise.all([
      Promise.all(queryMonths.map((queryMonth) => listOrganizationEvents(req.currentOrganization.id, queryMonth))),
      getCurrentOrganizationYear(req.currentOrganization.id),
    ]);
    const rawEvents = eventGroups.flat();
    const events = [...new Map(rawEvents.map((event) => [String(event.id), event])).values()]
      .map((event) => ({ ...event, formValues: eventFormValues(event) }));
    const locals = baseLocals(req);
    const canEditEvents = locals.canCreateEvent || locals.canEditEvent;
    const academicYears = req.isSystemAdminForOrganization === true
      ? await listOrganizationDirectoryYears(req.currentOrganization.id)
      : [];
    const eligibleEventDocuments = canEditEvents
      ? await getEligibleEventDocuments(req.currentOrganization.id)
      : [];
    const activeOrganizations = canEditEvents ? await listActiveOrganizations() : [];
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
    const calendarItems = [
      ...calendarEvents.map((event) => ({ ...event, itemType: 'event' })),
    ];
    const calendarCells = view === 'week'
      ? buildCalendarWeekCells(weekStart, calendarItems)
      : buildCalendarCells(month, calendarItems);
    return res.renderPage('organization/calendar', {
      ...locals,
      events,
      academicYears,
      currentAcademicYearId: currentAcademicYear ? currentAcademicYear.id : null,
      calendarEvents,
      drafts: events.filter((event) => event.status === 'draft'),
      undatedDrafts,
      eligibleEventDocuments,
      activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : [])
        .filter((organization) => Number(organization.id) !== Number(req.currentOrganization.id)),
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
    return await renderEventDetail(req, res, result, { openEditModal: true });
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
  const locals = baseLocals(req);
  const canEditEvents = locals.canCreateEvent || locals.canEditEvent;
  const isCollaboratorEditor = Number(result.event.organization_id) !== Number(req.currentOrganization.id);
  const event = { ...result.event, collaborators: result.collaborators || [] };
  const [eligibleEventDocuments, activeOrganizations, academicYears, currentAcademicYear] = await Promise.all([
    canEditEvents && !isCollaboratorEditor
      ? getEligibleEventDocuments(event.organization_id)
      : Promise.resolve([]),
    canEditEvents && !isCollaboratorEditor
      ? listActiveOrganizations()
      : Promise.resolve([]),
    req.isSystemAdminForOrganization === true && !isCollaboratorEditor
      ? listOrganizationDirectoryYears(req.currentOrganization.id)
      : Promise.resolve([]),
    getCurrentOrganizationYear(req.currentOrganization.id),
  ]);
  return res.status(status).renderPage('organization/event-detail', {
    ...locals,
    ...result,
    event,
    academicYears,
    currentAcademicYearId: currentAcademicYear ? currentAcademicYear.id : null,
    eventFormValues: eventFormValues(event),
    eventEditValues: values ?? eventFormValues(event),
    eventEditErrors: errors,
    eventEditOpen: openEditModal,
    eligibleEventDocuments,
    activeOrganizations: (Array.isArray(activeOrganizations) ? activeOrganizations : [])
      .filter((organization) => Number(organization.id) !== Number(event.organization_id)),
    collaboratorOrganizationIds: (Array.isArray(result.collaborators) ? result.collaborators : []).map((organization) => organization.id),
    isCollaboratorEditor,
    maxPosterBytes: MAX_EVENT_POSTER_BYTES,
    extraScripts: [
      ...(canEditEvents
        ? ['/js/calendar-event-modal.js', '/js/event-poster-preview.js', '/js/event-document-selector.js', '/js/event-collaboration.js']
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
    if ([400, 413].includes(error.status) && uploads.poster && !newPosterPath) {
      return renderEventUploadError(req, res, error, next);
    }
    if (
      !eventId
      && (error instanceof EventManagementError || error instanceof OrganizationResourceYearError)
      && [400, 403, 404, 409].includes(error.status)
    ) {
      return await renderEventForm(
        req,
        res,
        error.status,
        { ...eventFormValues(null), ...(req.body || {}) },
        { form: error.message },
        null
      );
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
    setFlash(req, 'success', 'Event deleted.');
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
  validatedDraftEvent,
  validatedEvent,
  hasCreateEventInput,
  persistEvent,
};

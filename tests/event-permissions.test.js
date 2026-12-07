const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');
const { pool } = require('../config/database');
const {
  GLOBAL_PERMISSION_KEYS,
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DEPENDENCIES,
  findPermissionDependencyViolations,
} = require('../config/permission-keys');
const requireUserPermission = require('../middleware/require-user-permission');
const { canEditEvent, getEventTransition } = require('../utils/event-workflow');
const { buildCalendarCells } = require('../utils/calendar');

test('event action permissions are independently configurable', () => {
  for (const permission of [
    'organization.event_create',
    'organization.event_edit',
    'organization.event_delete',
    'organization.event_submit',
    'organization.event_cancel',
    'organization.event_attendance_manage',
  ]) {
    assert.ok(ORGANIZATION_PERMISSION_KEYS.includes(permission), `${permission} should be organization-scoped`);
  }
  for (const permission of [
    'organization.activity_view',
    'organization.activity_create',
    'organization.activity_edit',
    'organization.activity_delete',
    'organization.activity_submit',
    'organization.activity_cancel',
  ]) {
    assert.ok(!ORGANIZATION_PERMISSION_KEYS.includes(permission), `${permission} should no longer be supported`);
  }
  assert.ok(!ORGANIZATION_PERMISSION_KEYS.includes('organization.event_publish'));
  assert.ok(!ORGANIZATION_PERMISSION_KEYS.some((permission) => permission.startsWith('organization.proposal_')));
  assert.ok(GLOBAL_PERMISSION_KEYS.every((permission) => permission.startsWith('system.')));
});

test('action grants require explicit module-view grants in the permission catalog', () => {
  assert.ok(ORGANIZATION_PERMISSION_KEYS.includes('organization.document_upload'));
  assert.deepEqual(PERMISSION_DEPENDENCIES['organization.document_upload'], ['organization.document_view']);
  assert.deepEqual(
    findPermissionDependencyViolations(['organization.document_upload']),
    [{ permission: 'organization.document_upload', dependency: 'organization.document_view' }],
  );
  assert.deepEqual(
    findPermissionDependencyViolations(['organization.document_upload', 'organization.document_view']),
    [],
  );
  assert.deepEqual(PERMISSION_DEPENDENCIES['organization.event_attendance_manage'], ['organization.event_view']);
  assert.deepEqual(
    findPermissionDependencyViolations(['organization.event_attendance_manage']),
    [{ permission: 'organization.event_attendance_manage', dependency: 'organization.event_view' }],
  );
});

test('global permission middleware only authorizes system-level keys', async () => {
  let passed = false;
  await requireUserPermission('system.audit_view')({
    currentUser: { id: 42, accountStatus: 'active', roles: ['system_admin'], permissions: [] },
  }, {}, (error) => {
    assert.equal(error, undefined);
    passed = true;
  });
  assert.equal(passed, true);

  const originalExecute = pool.execute;
  pool.execute = async () => [{ affectedRows: 1 }];
  try {
    let denied;
    await requireUserPermission('system.user_manage')({
      currentUser: {
        id: 42,
        accountStatus: 'active',
        roles: ['student'],
        permissions: ['system.user_manage', 'system.audit_view'],
      },
      originalUrl: '/admin/users',
      ip: '127.0.0.1',
    }, {}, (error) => {
      denied = error;
    });
    assert.equal(denied.status, 403);

    let organizationPermissionDenied;
    await requireUserPermission('organization.event_edit')({
      currentUser: { id: 42, permissions: ['organization.event_edit'] },
      originalUrl: '/admin/users/1/permissions',
      ip: '127.0.0.1',
    }, {}, (error) => {
      organizationPermissionDenied = error;
    });
    assert.equal(organizationPermissionDenied.status, 403);
  } finally {
    pool.execute = originalExecute;
  }
});

test('event publication is immediate for organization publishing actions', () => {
  assert.equal(getEventTransition('draft', 'submit'), 'published');
  assert.equal(getEventTransition('published', 'cancel'), 'cancelled');
  assert.equal(getEventTransition('cancelled', 'delete'), 'deleted');
  assert.equal(getEventTransition('published', 'submit'), null);
  assert.equal(getEventTransition('published', 'delete'), null);
  assert.equal(getEventTransition('rejected', 'delete'), null);
  assert.equal(getEventTransition('completed', 'cancel'), null);
  assert.equal(canEditEvent('draft'), true);
  assert.equal(canEditEvent('published'), true);
});

test('event management controls render only for assigned actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const date = new Date('2026-11-03T08:00:00.000Z');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    isPresident: false,
    csrfToken: 'csrf',
    events: [{ id: 4, organization_id: 3, title: 'Draft Event', location: 'Hall', start_at: date, status: 'draft', poster_path: null }],
    drafts: [{ id: 4, organization_id: 3, title: 'Draft Event', location: 'Hall', start_at: date, status: 'draft', poster_path: null }],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const html = await ejs.renderFile(view, locals);
  assert.doesNotMatch(html, />Create event</);
  assert.doesNotMatch(html, />Edit</);
  assert.doesNotMatch(html, />Delete draft</);
  assert.doesNotMatch(html, />Submit for review</);
  assert.doesNotMatch(html, />Cancel event</);
});

test('All Events includes every status while Drafts shows only saved drafts', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const shared = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    events: [
      { id: 31, organization_id: 3, title: 'Genuine saved draft', status: 'draft', start_at: null },
      {
        id: 32,
        organization_id: 3,
        title: 'Already published event',
        status: 'published',
        start_at: null,
      },
    ],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const allEventsHtml = await ejs.renderFile(view, { ...shared, eventPage: 'all' });
  assert.match(allEventsHtml, /<h1>All Events<\/h1>/);
  assert.match(allEventsHtml, /Genuine saved draft/);
  assert.match(allEventsHtml, /Already published event/);
  assert.match(allEventsHtml, /<span class="pill(?: organization-event-card__status)?">Draft<\/span>/);
  assert.match(allEventsHtml, /Published/);

  const draftsHtml = await ejs.renderFile(view, {
    ...shared,
    eventPage: 'drafts',
    drafts: shared.events,
  });
  const draftSection = draftsHtml.match(/<section class="workspace-grid workspace-grid--single" aria-labelledby="organization-drafts-title">([\s\S]*?)<\/section>/)[1];
  assert.match(draftsHtml, /<h1>Drafts<\/h1>/);
  assert.match(draftSection, /Genuine saved draft/);
  assert.doesNotMatch(draftSection, /Already published event/);
  assert.doesNotMatch(draftsHtml, /Published/);
});

test('All Events cards render the requested information and preserve published actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const event = {
    id: 64,
    organization_id: 3,
    title: 'SIKLAB 2026',
    description: 'This description should not appear on the card.',
    location: 'CSC Campus',
    academic_year_id: 2026,
    start_at: new Date('2026-12-27T02:00:00.000Z'),
    end_at: new Date('2026-12-27T09:00:00.000Z'),
    status: 'published',
    poster_path: '/uploads/siklab.jpg',
    formValues: { title: 'SIKLAB 2026' },
  };
  const html = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    currentAcademicYearId: 2026,
    events: [event],
    academicYears: [{ id: 2026, name: '2026-2027' }],
    canCreateEvent: false,
    canEditEvent: true,
    canDeleteEvent: true,
    canSubmitEvent: false,
    canCancelEvent: true,
    canManageRegistrations: true,
  });
  const cardMatch = html.match(
    /<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/
  );
  assert.ok(cardMatch);
  const card = cardMatch[1];

  assert.match(card, /src="\/uploads\/siklab\.jpg"/);
  assert.match(card, /SIKLAB 2026/);
  assert.equal((card.match(/class="organization-event-card__meta-item"/g) || []).length, 3);
  assert.ok(card.includes(event.start_at.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })));
  assert.ok(card.includes(event.start_at.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })));
  assert.match(card, /CSC Campus/);
  assert.doesNotMatch(card, /Academic year|2026-2027|Unavailable|Unassigned/);
  assert.match(card, /pill pill--success organization-event-card__status">Published/);
  assert.doesNotMatch(card, /Featured Event|This description should not appear/);
  assert.doesNotMatch(card, /action="\/organizations\/3\/events\/64\/delete"/);

  let lastActionIndex = -1;
  for (const label of ['Details', 'Edit Event', 'Manage Registrations', 'Cancel Event']) {
    const actionIndex = card.indexOf(`>${label}</`);
    assert.ok(actionIndex > lastActionIndex, `${label} should retain the requested action order`);
    lastActionIndex = actionIndex;
  }
  assert.doesNotMatch(card, /<svg\b|class="nav-icon"|organization-event-card__action-icon/);
  assert.match(card, /href="\/organizations\/3\/events\/64"/);
  assert.match(card, /data-update-url="\/organizations\/3\/events\/64\/update"/);
  assert.match(card, /href="\/organizations\/3\/events\/64\/registrations"/);
  assert.match(card, /action="\/organizations\/3\/events\/64\/cancel"/);

  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');
  const cardLayout = styles.match(/\.workspace-page--with-nav \.workspace-panel\.organization-event-card\s*\{([^}]*)\}/);
  const informationRule = styles.match(/\.organization-event-card__information\s*\{([^}]*)\}/);
  const actionItemRule = styles.match(/\.organization-event-card__actions > a,[\s\S]*?\{([^}]*)\}/);
  const actionRules = [...styles.matchAll(/\.organization-event-card__actions\s*\{([^}]*)\}/g)]
    .map((match) => match[1]);
  assert.ok(cardLayout);
  assert.ok(informationRule);
  assert.ok(actionItemRule);
  assert.match(cardLayout[1], /align-items:\s*stretch/);
  assert.match(cardLayout[1], /min-height:\s*284px/);
  assert.match(styles, /\.organization-event-card__poster-wrap\s*\{[^}]*height:\s*100%[^}]*align-items:\s*stretch/);
  assert.match(styles, /\.organization-event-card__poster\s*\{[^}]*height:\s*100%[^}]*object-fit:\s*cover/);
  assert.match(informationRule[1], /height:\s*100%/);
  assert.match(informationRule[1], /justify-content:\s*center/);
  assert.match(informationRule[1], /gap:\s*12px/);
  assert.doesNotMatch(informationRule[1], /justify-content:\s*space-between/);
  assert.ok(actionRules.length >= 2);
  assert.match(actionRules[0], /justify-content:\s*center/);
  assert.match(actionRules[0], /gap:\s*10px/);
  assert.match(actionItemRule[1], /max-width:\s*none/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-event-card__actions \.button\s*\{[^}]*min-height:\s*42px/);
  assert.ok(actionRules.every((rule) => !/\bborder(?:-(?:left|top))?\s*:/.test(rule)));
});

test('Manage Attendance renders only for authorized users on published attendance-enabled events', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const event = {
    id: 64,
    organization_id: 3,
    title: 'SIKLAB 2026',
    academic_year_id: 2026,
    status: 'published',
    attendance_enabled: 1,
  };
  const render = (eventRow, canManageAttendance) => ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    currentAcademicYearId: 2026,
    events: [eventRow],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canManageRegistrations: false,
    canManageAttendance,
  });

  const enabledHtml = await render(event, true);
  assert.match(enabledHtml, /href="\/organizations\/3\/events\/64\/attendance">Manage Attendance<\/a>/);
  assert.doesNotMatch(await render({ ...event, attendance_enabled: 0 }, true), /Manage Attendance/);
  assert.doesNotMatch(await render({ ...event, status: 'draft' }, true), /Manage Attendance/);
  assert.doesNotMatch(await render(event, false), /Manage Attendance/);
});

test('attendance management route requires its permission for direct URL access', async () => {
  const router = require('../routes/organization-workspace.routes');
  const routeLayer = router.stack.find((layer) => (
    layer.route
    && layer.route.path === '/:organizationId/events/:eventId/attendance'
    && layer.route.methods.get
  ));
  assert.ok(routeLayer, 'attendance management GET route should exist');
  const permissionHandlers = routeLayer.route.stack.slice(0, 2).map((layer) => layer.handle);
  assert.equal(permissionHandlers.length, 2);

  const originalExecute = pool.execute;
  pool.execute = async () => [{ affectedRows: 1 }];
  try {
    const request = {
      currentUser: { id: 42, accountStatus: 'active', roles: ['student'] },
      currentOrganization: { id: 3 },
      currentOrganizationPermissions: ['organization.event_view'],
      params: { organizationId: '3', eventId: '64' },
      originalUrl: '/organizations/3/events/64/attendance',
      ip: '127.0.0.1',
    };
    const runPermissionHandlers = async (req) => {
      for (const handler of permissionHandlers) {
        let nextError;
        await handler(req, {}, (error) => {
          nextError = error;
        });
        if (nextError) return nextError;
      }
      return null;
    };

    const denied = await runPermissionHandlers(request);
    assert.equal(denied.status, 403);

    const presidentWithGrant = await runPermissionHandlers({
      ...request,
      isPresidentAuthority: true,
      currentOrganizationPermissions: [
        'organization.event_view',
        'organization.event_attendance_manage',
      ],
    });
    assert.equal(presidentWithGrant, null);

    const systemAdmin = await runPermissionHandlers({
      ...request,
      isSystemAdminForOrganization: true,
      currentOrganizationPermissions: ORGANIZATION_PERMISSION_KEYS,
    });
    assert.equal(systemAdmin, null);
  } finally {
    pool.execute = originalExecute;
  }
});

test('All Events marks non-current and unassigned events read-only while preserving current-year actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const events = [
    { id: 1, organization_id: 7, title: 'Previous collaborator event', academic_year_id: 2025, academic_year_name: '2025-2026', start_at: new Date('2028-04-15T09:00:00'), status: 'published' },
    { id: 2, organization_id: 3, title: 'Different-year draft', academic_year_id: 2028, academic_year_name: 'AY 2027-2028', status: 'draft' },
    { id: 3, organization_id: 3, title: 'Unassigned event', academic_year_id: null, status: 'cancelled' },
    { id: 4, organization_id: 3, title: 'Current-year event', academic_year_id: 2026, status: 'published' },
    { id: 5, organization_id: 7, title: 'Current collaborator event', academic_year_id: 2026, status: 'published' },
  ];
  const render = (isSystemAdmin) => ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    events,
    currentAcademicYearId: 2026,
    isSystemAdmin,
    canCreateEvent: false,
    canEditEvent: true,
    canDeleteEvent: true,
    canSubmitEvent: true,
    canCancelEvent: true,
    canManageRegistrations: true,
  });
  const html = await render(false);
  const cards = [...html.matchAll(
    /<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/g
  )].map((match) => match[1]);
  const cardFor = (title) => {
    const card = cards.find((item) => item.includes(title));
    assert.ok(card, `Expected card for ${title}`);
    return card;
  };
  for (const [title, label] of [
    ['Previous collaborator event', 'Read-only · AY 2025–2026'],
    ['Different-year draft', 'Read-only · AY 2027–2028'],
    ['Unassigned event', 'Read-only · Academic Year Unassigned'],
  ]) {
    const card = cardFor(title);
    assert.match(card, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const actions = card.match(/<div class="organization-event-card__actions">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(actions);
    assert.match(actions, />Details</);
    assert.doesNotMatch(actions, /Edit Event|Manage Registrations|Cancel Event|Publish event|\/delete|\/cancel/);
  }
  assert.match(cardFor('Current-year event'), /Edit Event/);
  assert.match(cardFor('Current-year event'), /Manage Registrations/);
  assert.match(cardFor('Current-year event'), /Cancel Event/);
  assert.match(cardFor('Current collaborator event'), /href="\/organizations\/3\/events\/5\/edit">Edit Event/);
  assert.doesNotMatch(cardFor('Current-year event'), /Read-only/);

  const adminHtml = await render(true);
  const adminPreviousCard = [...adminHtml.matchAll(
    /<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/g
  )].map((match) => match[1]).find((card) => card.includes('Previous collaborator event'));
  assert.ok(adminPreviousCard);
  assert.doesNotMatch(adminPreviousCard, /Read-only/);
  assert.match(adminPreviousCard, /Edit Event/);
});

test('Event Details displays the saved Academic Year or Unassigned and hides out-of-year mutations', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs');
  const render = (event) => ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    event: {
      id: 64,
      organization_id: 3,
      title: 'Event Details Test',
      description: 'Details',
      location: 'Campus',
      category: 'Academic',
      status: 'cancelled',
      start_at: null,
      end_at: null,
      registration_opens_at: null,
      registration_closes_at: null,
      capacity: null,
      ...event,
    },
    currentAcademicYearId: 2027,
    csrfToken: 'csrf',
    canViewDocuments: false,
    canEditEvent: true,
    canSubmitEvent: true,
    canCancelEvent: true,
    canDeleteEvent: true,
  });

  const previousYear = await render({
    academic_year_id: 2026,
    academic_year_name: '2026-2027',
  });
  assert.match(previousYear, /<dt>Academic Year<\/dt><dd>2026–2027<\/dd>/);
  assert.match(previousYear, /Read-only · AY 2026–2027/);
  assert.doesNotMatch(previousYear, /data-open-event-edit-modal|\/events\/64\/delete|\/events\/64\/cancel|\/events\/64\/submit/);

  const unassigned = await render({
    academic_year_id: null,
    academic_year_name: null,
  });
  assert.match(unassigned, /<dt>Academic Year<\/dt><dd>Unassigned<\/dd>/);
  assert.match(unassigned, /Read-only · Academic Year Unassigned/);
  assert.doesNotMatch(unassigned, /data-open-event-edit-modal|\/events\/64\/delete|\/events\/64\/cancel|\/events\/64\/submit/);
});

test('Organization Calendar displays exact saved Academic Year labels for read-only events', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const html = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    month: '2026-11',
    view: 'list',
    currentAcademicYearId: 2026,
    cells: [],
    events: [
      {
        id: 31,
        organization_id: 3,
        title: 'Previous Calendar Event',
        status: 'published',
        academic_year_id: 2025,
        academic_year_name: '2025-2026',
      },
      {
        id: 32,
        organization_id: 3,
        title: 'Unassigned Calendar Event',
        status: 'draft',
        academic_year_id: null,
        academic_year_name: null,
      },
    ],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    canEditEvent: true,
    canDeleteEvent: true,
    canManageRegistrations: true,
    csrfToken: 'csrf',
  });

  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((match) => match[1]);
  const previousRow = rows.find((row) => row.includes('Previous Calendar Event'));
  const unassignedRow = rows.find((row) => row.includes('Unassigned Calendar Event'));
  assert.ok(previousRow);
  assert.ok(unassignedRow);
  assert.match(previousRow, /Read-only · AY 2025–2026/);
  assert.match(unassignedRow, /Read-only · Academic Year Unassigned/);
  for (const row of [previousRow, unassignedRow]) {
    assert.match(row, />Details</);
    assert.doesNotMatch(row, /Edit event|Manage Registrations|\/delete|\/cancel|\/submit/);
  }
});

test('All Events edit modal selects saved Academic Year while null and non-admin cases stay unchanged', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const year = { id: 2026, name: '2025-2026', is_active: 0 };
  const renderPage = (academicYearId, isSystemAdmin) => ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    events: [{
      id: 64,
      organization_id: 3,
      title: 'Saved event',
      status: 'published',
      academic_year_id: academicYearId,
      formValues: {
        title: 'Saved event',
        academicYearId: academicYearId || '',
      },
    }],
    academicYears: isSystemAdmin ? [year] : [],
    isSystemAdmin,
    currentAcademicYearId: 2026,
    canCreateEvent: false,
    canEditEvent: true,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canManageRegistrations: false,
    activeOrganizations: [],
    eligibleEventDocuments: [],
  });

  const clickEdit = (html) => {
    const selectMarkup = html.match(/<select id="edit-event-academic-year"[\s\S]*?<\/select>/);
    assert.ok(selectMarkup, 'System Admin modal should render the Academic Year select');
    const yearOptions = [...selectMarkup[0].matchAll(/<option\b[^>]*value="([^"]*)"/g)]
      .map((match) => match[1]);
    const buttonMarkup = html.match(/<button(?=[^>]*data-open-event-edit-modal)[^>]*>/);
    assert.ok(buttonMarkup, 'All Events should render an Edit button');
    const decode = (value) => value
      .replace(/&amp;/g, '&')
      .replace(/&#34;/g, '"')
      .replace(/&#39;/g, '\'')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
    const dataset = Object.fromEntries(
      [...buttonMarkup[0].matchAll(/([\w-]+)="([^"]*)"/g)]
        .filter(([_, name]) => name.startsWith('data-'))
        .map(([, name, value]) => [
          name.slice(5).replace(/-([a-z])/g, (_match, letter) => letter.toUpperCase()),
          decode(value),
        ])
    );
    const fields = {
      title: { value: '' },
      academicYearId: (() => {
        let selectedValue = '';
        return {
          options: yearOptions.map((value) => ({ value })),
          get value() {
            return selectedValue;
          },
          set value(value) {
            const candidate = String(value);
            selectedValue = yearOptions.includes(candidate) ? candidate : '';
          },
        };
      })(),
    };
    const formListeners = {};
    let modalOpened = false;
    const form = {
      action: '',
      elements: { namedItem: (name) => fields[name] || null },
      reset() {
        fields.title.value = '';
        fields.academicYearId.value = '';
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
    };
    const title = { textContent: '' };
    const dialog = {
      dataset: { openOnLoad: 'false' },
      querySelector: (selector) => selector === '[data-event-edit-form]' ? form : title,
      querySelectorAll: () => [],
      addEventListener() {},
      showModal() {
        modalOpened = true;
      },
    };
    const button = {
      dataset,
      addEventListener(type, callback) {
        formListeners[type] = callback;
      },
    };
    let onReady;
    const document = {
      addEventListener(_type, callback) {
        onReady = callback;
      },
      querySelector: () => dialog,
      querySelectorAll: () => [button],
    };
    const script = fs.readFileSync(
      path.join(__dirname, '..', 'public', 'js', 'calendar-event-modal.js'),
      'utf8'
    );
    vm.runInNewContext(script, {
      document,
      Event: class Event {},
      Option: class Option {},
    });
    onReady();
    formListeners.click();
    return { fields, modalOpened };
  };

  const adminHtml = await renderPage(year.id, true);
  assert.match(adminHtml, /<option value="2026"[^>]*>2025-2026/);
  const card = adminHtml.match(
    /<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/
  )[1];
  assert.doesNotMatch(card, /Academic year|2025-2026|Unavailable|Unassigned/);
  const adminModal = clickEdit(adminHtml);
  assert.equal(adminModal.modalOpened, true);
  assert.equal(adminModal.fields.academicYearId.value, '2026');

  const nullYearHtml = await renderPage(null, true);
  const nullYearModal = clickEdit(nullYearHtml);
  assert.equal(nullYearModal.fields.academicYearId.value, '');

  const nonAdminHtml = await renderPage(year.id, false);
  assert.doesNotMatch(nonAdminHtml, /name="academicYearId"/);
});

test('All Events pagination stays below the list and disables boundary controls', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const makeEvent = (id) => ({
    id,
    organization_id: 3,
    title: `Workspace event ${id}`,
    location: 'Campus',
    start_at: new Date(`2026-12-${String(id).padStart(2, '0')}T09:00:00.000Z`),
    status: 'published',
  });
  const renderPage = (events, page, totalPages) => ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    currentAcademicYearId: 2026,
    events,
    page,
    totalPages,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  });
  const firstPage = await renderPage(Array.from({ length: 5 }, (_, i) => makeEvent(i + 1)), 1, 3);
  const lastPage = await renderPage([makeEvent(11), makeEvent(12)], 3, 3);
  const onePage = await renderPage([makeEvent(1), makeEvent(2)], 1, 1);
  const emptyPage = await renderPage([], 1, 0);
  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');

  assert.equal((firstPage.match(/class="bento-card workspace-panel organization-event-card"/g) || []).length, 5);
  const listEnd = firstPage.indexOf('</section>', firstPage.indexOf('<section class="workspace-grid workspace-grid--single">'));
  const paginationIndex = firstPage.indexOf('<nav class="workspace-pagination organization-events-pagination"');
  assert.ok(paginationIndex > listEnd);
  assert.match(firstPage, /class="button button--secondary button--small" type="button" disabled[^>]*>[\s\S]*?Previous/);
  assert.match(firstPage, /href="\/organizations\/3\/events\?page=2"[^>]*>Next/);
  assert.match(firstPage, /Page 1 of 3/);

  assert.equal((lastPage.match(/class="bento-card workspace-panel organization-event-card"/g) || []).length, 2);
  assert.match(lastPage, /href="\/organizations\/3\/events\?page=2"[^>]*>[\s\S]*?Previous/);
  assert.match(lastPage, /type="button" disabled[^>]*>Next/);
  assert.match(onePage, /type="button" disabled[^>]*>[\s\S]*?Previous/);
  assert.match(onePage, /type="button" disabled[^>]*>Next/);
  assert.doesNotMatch(emptyPage, /organization-events-pagination|Event pages/);
  assert.match(styles, /\.organization-events-pagination\s*\{[^}]*width:\s*100%;[^}]*margin-top:\s*24px;/);
});

test('All Events search controls preserve filters, sorting, and page state without changing draft listings', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const shared = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    events: [{
      id: 41,
      organization_id: 3,
      title: 'Campus Arts Festival',
      status: 'published',
      start_at: new Date('2026-12-27T09:00:00.000Z'),
    }],
    page: 2,
    totalPages: 3,
    eventFilters: {
      search: 'campus',
      orgId: '9',
      availability: 'upcoming',
      category: 'Academic',
      sort: 'soonest',
    },
    eventFilterOrganizations: [
      { id: 3, name: 'Test Organization' },
      { id: 9, name: 'Partner Organization' },
    ],
    eventFilterCategories: ['Academic', 'Community Service'],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const html = await ejs.renderFile(view, shared);
  const form = html.match(/<form[^>]*data-organization-events-search[\s\S]*?<\/form>/)?.[0];
  assert.ok(form);
  assert.match(form, /action="\/organizations\/3\/events"/);
  assert.doesNotMatch(form, /data-live-search-form/);
  assert.match(form, /placeholder="Search events\.\.\."/);
  assert.match(form, /name="search" value="campus"/);
  assert.match(form, /name="orgId" data-live-search-filter[\s\S]*?<option value="9" selected>Partner Organization/);
  assert.match(form, /name="availability" data-live-search-filter[\s\S]*?<option value="upcoming" selected>Upcoming/);
  assert.match(form, /name="category" data-live-search-filter[\s\S]*?<option value="Academic" selected>Academic/);
  assert.match(form, /name="sort" data-live-search-sort[\s\S]*?<option value="soonest" selected>Soonest/);
  assert.match(form, /Recently Published/);
  assert.match(form, /data-live-search-reset/);
  assert.match(html, /id="organization-events-results"/);

  const previousHref = html.match(/href="([^"]*page=1[^"]*)"/)?.[1];
  assert.ok(previousHref);
  const previousUrl = new URL(previousHref.replace(/&amp;|&#38;/g, '&'), 'http://localhost');
  assert.equal(previousUrl.searchParams.get('search'), 'campus');
  assert.equal(previousUrl.searchParams.get('orgId'), '9');
  assert.equal(previousUrl.searchParams.get('availability'), 'upcoming');
  assert.equal(previousUrl.searchParams.get('category'), 'Academic');
  assert.equal(previousUrl.searchParams.get('sort'), 'soonest');

  const filteredEmpty = await ejs.renderFile(view, {
    ...shared,
    events: [],
    page: 1,
    totalPages: 0,
  });
  assert.match(filteredEmpty, /No events match your search or filters/);
  assert.doesNotMatch(filteredEmpty, /No events available yet/);

  const drafts = await ejs.renderFile(view, {
    ...shared,
    eventPage: 'drafts',
    events: [{ id: 42, organization_id: 3, title: 'Draft', status: 'draft' }],
    drafts: [{ id: 42, organization_id: 3, title: 'Draft', status: 'draft' }],
  });
  assert.doesNotMatch(drafts, /data-organization-events-search/);
});

test('organization calendar remains available to authorized members without management controls', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const html = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'member', position_title: null },
    month: '2026-11',
    view: 'month',
    cells: [],
    events: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    csrfToken: 'csrf',
    createEventValues: { category: '' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });

  assert.match(html, /Organization Calendar/);
  assert.match(html, /No events available yet for this month/);
  assert.match(html, /Manage events/);
  assert.doesNotMatch(html, />Create event</);
  assert.doesNotMatch(html, /data-event-edit-dialog|data-open-event-edit-modal/);

  const proHtml = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer', position_title: 'Public Relations Officer' },
    month: '2026-11',
    view: 'week',
    cells: [{
      day: 10,
      date: '2026-11-10',
      items: [{
        id: 21,
        organization_id: 3,
        academic_year_id: 2026,
        title: 'Student Forum',
        status: 'draft',
        start_at: new Date('2026-11-10T09:00:00.000Z'),
        poster_path: null,
        formValues: {
          title: 'Student Forum',
          description: 'Saved details.',
          proposedLocation: 'Hall',
          category: 'Academic',
          proposedStartAt: '2026-11-10T09:00',
          proposedEndAt: '2026-11-10T10:00',
          registrationOpensAt: '',
          registrationClosesAt: '',
          capacity: '',
          approvedEventDocumentId: '',
        },
      }],
    }],
    events: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: true,
    canEditEvent: true,
    currentAcademicYearId: 2026,
    csrfToken: 'csrf',
    createEventValues: { category: 'General' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });
  assert.match(proHtml, /<span aria-hidden="true">\+<\/span>&nbsp;Create Event/);
  assert.match(proHtml, /href="\/organizations\/3\/events\/new"[^>]*>.*Create Event<\/a>/);
  assert.doesNotMatch(proHtml, /data-event-create-dialog|data-open-event-modal|event-create-dialog--create/);
  assert.match(proHtml, /data-event-edit-dialog/);
  assert.match(proHtml, /data-open-event-edit-modal/);
  assert.match(proHtml, /data-update-url="\/organizations\/3\/events\/21\/update"/);
  assert.match(proHtml, /data-event-values="[^"]*Student Forum/);
  assert.match(proHtml, /id="edit-event-title"/);
  assert.match(proHtml, /Approved Document/);
  assert.doesNotMatch(proHtml, /name="approvedEventDocument"|Or upload a new supporting document/);
  assert.match(proHtml, /No documents available in this organization's repository\./);
});

test('monthly event entries stay compact, link to details, and expose overflowing events', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const date = '2026-12-03';
  const events = Array.from({ length: 4 }, (_, index) => ({
    id: 101 + index,
    organization_id: 7,
    title: index === 0 ? 'UNSPACEDCAMPUSLEADERSHIPANDCOMMUNITYDEVELOPMENT' : `Event ${index + 2}`,
    location: 'CSPC',
    status: 'published',
    start_at: new Date(`2026-12-03T${String(9 + index).padStart(2, '0')}:00:00.000Z`),
    calendar_date: date,
  }));
  const renderMonth = (calendarEvents) => ejs.renderFile(view, {
    organization: { id: 7, name: 'Student Council' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    events: calendarEvents,
    month: '2026-12',
    view: 'month',
    previousMonth: '2026-11',
    nextMonth: '2027-01',
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canManageRegistrations: true,
    cells: buildCalendarCells('2026-12', calendarEvents),
  });
  const html = await renderMonth(events);
  const dayCell = html.match(new RegExp(`<section class="[^"]*" aria-label="${date}, 4 scheduled items">([\\s\\S]*?)<\\/section>`))?.[1];
  assert.ok(dayCell);
  assert.equal((dayCell.match(/organization-calendar__month-event/g) || []).length, 2);
  assert.match(dayCell, /<strong class="organization-calendar__type organization-calendar__type--event">EVENT<\/strong>/);
  assert.match(dayCell, /<time class="organization-calendar__event-time">/);
  assert.match(dayCell, /UNSPACEDCAMPUSLEADERSHIPANDCOMMUNITYDEVELOPMENT/);
  assert.match(dayCell, /href="\/organizations\/7\/events\/101"/);
  assert.doesNotMatch(dayCell, /CSPC|Published|Details/);
  assert.match(dayCell, /href="\/organizations\/7\/calendar\?month=2026-12&view=list"[^>]*>[\s\S]*?\+2 more/);

  const singleEventHtml = await renderMonth(events.slice(0, 1));
  const singleEventCell = singleEventHtml.match(new RegExp(`<section class="[^"]*" aria-label="${date}, 1 scheduled items">([\\s\\S]*?)<\\/section>`))?.[1];
  assert.ok(singleEventCell);
  assert.equal((singleEventCell.match(/organization-calendar__month-event/g) || []).length, 1);
  assert.doesNotMatch(singleEventCell, /organization-calendar__more-events/);
  assert.match(singleEventCell, /aria-label="Open event details for UNSPACEDCAMPUSLEADERSHIPANDCOMMUNITYDEVELOPMENT"/);

  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.organization-calendar \.organization-calendar__month-event \.organization-calendar__type--event,[\s\S]*?white-space:\s*nowrap;/);
  assert.match(styles, /\.organization-calendar \.organization-calendar__month-event \.organization-calendar__card-title\s*\{[^}]*display:\s*-webkit-box;[^}]*overflow-wrap:\s*anywhere/);
  assert.match(styles, /\.organization-calendar \.governance-calendar__day--outside-month\s*\{[^}]*background:\s*var\(--color-surface-secondary\);/);
});

test('undated drafts remain accessible from the organization workspace', async () => {
  const eventView = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const calendarView = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const draft = { id: 91, organization_id: 3, title: null, location: null, start_at: null, status: 'draft' };
  const shared = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer', position_title: 'Public Relations Officer' },
    csrfToken: 'csrf',
    events: [draft],
    drafts: [draft],
    eventPage: 'drafts',
    canCreateEvent: true,
    canEditEvent: true,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const eventsHtml = await ejs.renderFile(eventView, shared);
  assert.match(eventsHtml, /Untitled draft/);
  assert.match(eventsHtml, /No scheduled date/);
  assert.match(eventsHtml, /Draft/);
  assert.doesNotMatch(eventsHtml, /No events available yet/);

  const calendarHtml = await ejs.renderFile(calendarView, {
    ...shared,
    month: '2026-11',
    view: 'month',
    cells: [],
    events: [],
    undatedDrafts: [draft],
    calendarEvents: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    createEventValues: { category: 'General' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });
  assert.match(calendarHtml, /Drafts without a scheduled date/);
  assert.match(calendarHtml, /Untitled draft/);
});

test('only the assigned Public Relations Officer sees event management controls', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    currentAcademicYearId: 2026,
    events: [{
      id: 4,
      organization_id: 3,
      academic_year_id: 2026,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
      approved_proposal_document_id: 52,
    }],
    drafts: [{
      id: 4,
      organization_id: 3,
      academic_year_id: 2026,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
      approved_proposal_document_id: 52,
    }],
    canCreateEvent: true,
    canEditEvent: true,
    canDeleteEvent: false,
    canCancelEvent: false,
  };
  const officerHtml = await ejs.renderFile(view, {
    ...locals,
    canCreateEvent: false,
    canEditEvent: false,
    canSubmitEvent: false,
  });
  assert.doesNotMatch(officerHtml, />Publish event</);
  assert.doesNotMatch(officerHtml, />Create event</);
  assert.doesNotMatch(officerHtml, />Edit</);

  const proHtml = await ejs.renderFile(view, { ...locals, canSubmitEvent: true });
  assert.match(proHtml, />Publish event</);
  assert.match(proHtml, /action="\/organizations\/3\/events\/4\/submit"/);
  assert.match(proHtml, /class="bento-card workspace-panel organization-event-card"/);
  assert.match(proHtml, /class="organization-event-card__actions"/);
});

test('authorized organization officers see draft deletion while members do not', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'drafts',
    currentAcademicYearId: 2026,
    events: [{
      id: 4,
      organization_id: 3,
      academic_year_id: 2026,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
    }],
    drafts: [{
      id: 4,
      organization_id: 3,
      academic_year_id: 2026,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
    }],
    canCreateEvent: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const officerHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: true });
  assert.match(officerHtml, /Delete Draft/);
  assert.match(officerHtml, /data-event-title="Draft Event"/);
  assert.match(officerHtml, /name="returnTo" value="drafts"/);
  assert.doesNotMatch(officerHtml, /onsubmit=/);

  const memberHtml = await ejs.renderFile(view, {
    ...locals,
    membership: { membership_role: 'member' },
    canDeleteEvent: false,
  });
  assert.doesNotMatch(memberHtml, /Delete Draft/);
});

test('draft event details render a confirmed delete action only for authorized officers', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    event: {
      id: 4,
      organization_id: 3,
      title: 'Draft Event',
      description: '',
      location: '',
      category: 'General',
      status: 'draft',
      start_at: null,
      end_at: null,
      registration_opens_at: null,
      registration_closes_at: null,
      capacity: null,
      waitlist_enabled: false,
      poster_path: null,
      academic_year_id: 2026,
    },
    currentAcademicYearId: 2026,
    history: [],
    canViewDocuments: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canDeleteEvent: true,
  };
  const officerHtml = await ejs.renderFile(view, locals);
  assert.match(officerHtml, /action="\/organizations\/3\/events\/4\/delete"/);
  assert.match(officerHtml, /data-event-title="Draft Event"/);
  assert.doesNotMatch(officerHtml, /onsubmit=/);

  const unauthorizedHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: false });
  assert.doesNotMatch(unauthorizedHtml, /\/events\/4\/delete/);
});

test('cancelled events can be deleted from every management view only with delete authorization', async () => {
  const event = {
    id: 64,
    organization_id: 3,
    title: 'Cancelled Forum',
    description: '',
    location: 'Academic Hall',
    category: 'General',
    status: 'cancelled',
    academic_year_id: 2026,
    start_at: new Date('2026-11-10T09:00:00'),
    end_at: new Date('2026-11-10T10:00:00'),
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: null,
    waitlist_enabled: false,
    poster_path: null,
  };
  const organization = { id: 3, name: 'Test Organization' };
  const csrfToken = 'csrf';
  const canDeleteEvent = true;
  const eventList = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'events.ejs'),
    {
      organization,
      membership: { membership_role: 'officer' },
      csrfToken,
      eventPage: 'all',
      currentAcademicYearId: 2026,
      events: [event],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent,
      canSubmitEvent: false,
      canCancelEvent: false,
    }
  );
  const calendarView = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const calendarLocals = {
    organization,
    membership: { membership_role: 'officer' },
    month: '2026-11',
    cells: [{ date: '2026-11-10', day: 10, items: [event] }],
    events: [event],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    currentAcademicYearId: 2026,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent,
    csrfToken,
  };
  const calendarViews = [];
  for (const view of ['month', 'week', 'list']) {
    calendarViews.push([
      `calendar ${view}`,
      await ejs.renderFile(calendarView, { ...calendarLocals, view }),
    ]);
  }
  const eventDetail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs'),
    {
      organization,
      membership: { membership_role: 'officer' },
      csrfToken,
      event,
      currentAcademicYearId: 2026,
      canViewDocuments: false,
      canEditEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
      canDeleteEvent,
    }
  );
  const monthCalendar = calendarViews.find(([viewName]) => viewName === 'calendar month')[1];
  assert.match(monthCalendar, /href="\/organizations\/3\/events\/64"/);
  assert.doesNotMatch(monthCalendar, /action="\/organizations\/3\/events\/64\/delete"/);
  const authorizedViews = [
    ['All Events', eventList],
    ...calendarViews.filter(([viewName]) => viewName !== 'calendar month'),
    ['Event Details', eventDetail],
  ];
  for (const [viewName, html] of authorizedViews) {
    assert.match(html, /action="\/organizations\/3\/events\/64\/delete"/, `${viewName} should expose deletion`);
    assert.match(html, /data-confirm-title="Delete this event\?"/, `${viewName} should use the event confirmation`);
    assert.match(html, /data-confirm-label="Delete Event"/, `${viewName} should use the event action label`);
  }

  const unauthorizedCalendarViews = [];
  for (const view of ['month', 'week', 'list']) {
    unauthorizedCalendarViews.push(
      await ejs.renderFile(calendarView, { ...calendarLocals, view, canDeleteEvent: false })
    );
  }
  const unauthorizedEventList = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'events.ejs'),
    {
      organization,
      membership: { membership_role: 'member' },
      csrfToken,
      eventPage: 'all',
      currentAcademicYearId: 2026,
      events: [event],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
    }
  );
  const unauthorizedDetail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs'),
    {
      organization,
      membership: { membership_role: 'member' },
      csrfToken,
      event,
      currentAcademicYearId: 2026,
      canViewDocuments: false,
      canEditEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
      canDeleteEvent: false,
    }
  );
  for (const html of unauthorizedCalendarViews) {
    assert.doesNotMatch(html, /\/events\/64\/delete/);
  }
  assert.doesNotMatch(unauthorizedEventList, /\/events\/64\/delete/);
  assert.doesNotMatch(unauthorizedDetail, /\/events\/64\/delete/);
});

test('monthly calendar renders saved drafts as compact links while other views retain draft actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    month: '2026-11',
    view: 'month',
    currentAcademicYearId: 2026,
    cells: [{
      date: '2026-11-10',
      day: 10,
      items: [{
        id: 22,
        organization_id: 3,
        title: 'Saved Draft',
        status: 'draft',
        start_at: new Date('2026-11-10T09:00:00'),
        poster_path: null,
      }],
    }],
    events: [{
      id: 22,
      organization_id: 3,
      title: 'Saved Draft',
      status: 'draft',
      start_at: new Date('2026-11-10T09:00:00'),
      end_at: new Date('2026-11-10T10:00:00'),
      location: 'Hall',
    }],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: true,
    csrfToken: 'csrf',
  };
  const html = await ejs.renderFile(view, locals);
  assert.match(html, /Saved Draft/);
  assert.match(html, /href="\/organizations\/3\/events\/22" aria-label="Open event details for Saved Draft"/);
  assert.doesNotMatch(html, /<span>Draft<\/span>|card-meta|organization-calendar__card-actions|\/events\/22\/delete/);

  const undatedHtml = await ejs.renderFile(view, {
    ...locals,
    undatedDrafts: [{
      id: 23,
      organization_id: 3,
      academic_year_id: 2026,
      title: 'Undated Draft',
      status: 'draft',
    }],
    cells: [],
    events: [],
  });
  assert.match(undatedHtml, /action="\/organizations\/3\/events\/23\/delete"/);
  assert.match(undatedHtml, /name="returnTo" value="calendar"/);
  assert.doesNotMatch(undatedHtml, /onsubmit=/);

  const listHtml = await ejs.renderFile(view, {
    ...locals,
    view: 'list',
    events: [
      {
        id: 24,
        organization_id: 3,
        academic_year_id: 2026,
        title: 'Listed Draft',
        status: 'draft',
        location: null,
        start_at: null,
        end_at: null,
      },
      {
        id: 25,
        organization_id: 3,
        academic_year_id: 2026,
        title: 'Published Event',
        status: 'published',
        location: null,
        start_at: null,
        end_at: null,
      },
    ],
  });
  assert.match(listHtml, /action="\/organizations\/3\/events\/24\/delete"/);
  assert.doesNotMatch(listHtml, /action="\/organizations\/3\/events\/25\/delete"/);

  const unauthorizedHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: false });
  assert.doesNotMatch(unauthorizedHtml, /\/events\/22\/delete/);
});

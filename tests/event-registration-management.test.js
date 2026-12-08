const assert = require('node:assert/strict');
const test = require('node:test');
const ejs = require('ejs');
const express = require('express');
const path = require('path');
const request = require('supertest');
const { pool } = require('../config/database');
const eventController = require('../controllers/organization-events.controller');
const organizationWorkspaceRoutes = require('../routes/organization-workspace.routes');
const renderPage = require('../middleware/render-page');
const {
  getEventRegistrationPage,
  getEventRegistrationsForExport,
  RegistrationManagementError,
} = require('../services/event-registration-management.service');

test('registration management scopes event and attendee queries to the organization and applies filters', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM events e')) {
      return [[{
        id: 19,
        organization_id: 7,
        title: 'Student Forum',
        capacity: 50,
        status: 'published',
      }]];
    }
    if (sql.includes('COUNT(IF(status =')) {
      return [[{ registered_count: 34, waitlisted_count: 3, total_count: 41 }]];
    }
    if (sql.includes('SELECT COUNT(*) AS count')) return [[{ count: 30 }]];
    if (sql.includes('SELECT u.student_id')) return [[{ student_id: 'S-1', status: 'registered' }]];
    return [[]];
  });

  const data = await getEventRegistrationPage(7, 19, {
    page: '2',
    search: '  Lee_  ',
    status: 'registered',
  });

  assert.equal(data.page, 2);
  assert.equal(data.pageSize, 25);
  assert.equal(data.totalRows, 30);
  assert.equal(data.summary.registeredCount, 34);
  assert.equal(data.summary.availableSlots, 16);
  const eventQuery = queries.find(({ sql }) => sql.includes('FROM events e'));
  assert.deepEqual(eventQuery.params, [19, 7]);
  assert.match(eventQuery.sql, /e\.organization_id = \?/);
  const attendeeQuery = queries.find(({ sql }) => sql.includes('SELECT u.student_id'));
  assert.deepEqual(attendeeQuery.params, [19, 'registered', '%Lee!_%', '%Lee!_%', 25, 25]);
  assert.match(attendeeQuery.sql, /department\.name AS department_name/);
  assert.doesNotMatch(attendeeQuery.sql, /u\.email/);
});

test('registration page size follows the adaptive request while remaining bounded', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM events e')) return [[{ id: 19, organization_id: 7, title: 'Forum', capacity: null }]];
    if (sql.includes('COUNT(IF(status =')) return [[{ registered_count: 0, waitlisted_count: 0, total_count: 0 }]];
    if (sql.includes('SELECT COUNT(*) AS count')) return [[{ count: 250 }]];
    if (sql.includes('SELECT u.student_id')) return [[]];
    return [[]];
  });

  const data = await getEventRegistrationPage(7, 19, { page: '2', pageSize: '40' });
  const attendeeQuery = queries.find(({ sql }) => sql.includes('SELECT u.student_id'));
  assert.equal(data.pageSize, 40);
  assert.equal(data.totalPages, 7);
  assert.deepEqual(attendeeQuery.params, [19, 40, 40]);

  const boundedData = await getEventRegistrationPage(7, 19, { pageSize: '9999' });
  assert.equal(boundedData.pageSize, 200);
});

test('registration management rejects retired and unsupported status filters', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM events e')) {
      return [[{ id: 19, organization_id: 7, title: 'Event', capacity: null }]];
    }
    return [[{ registered_count: 0, waitlisted_count: 0, total_count: 0 }]];
  });

  for (const status of ['unknown', 'waitlisted']) {
    await assert.rejects(
      getEventRegistrationPage(7, 19, { status }),
      (error) => error instanceof RegistrationManagementError
        && error.message === 'Choose a valid registration status.'
    );
  }
});

test('event IDs owned by another organization are not exposed', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    return [[]];
  });

  await assert.rejects(
    getEventRegistrationPage(3, 19),
    (error) => error instanceof RegistrationManagementError && error.status === 404
  );
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, [19, 3]);
});

test('registration export fetches all matching rows for the scoped event and escapes formulas', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM events e')) {
      return [[{ id: 22, organization_id: 9, title: 'Arts "Night"' }]];
    }
    if (sql.includes('SELECT u.student_id')) {
      return [[{
        student_id: '=HYPERLINK("x")',
        first_name: 'Ava',
        middle_name: null,
        last_name: 'Student',
        department_name: '+Formula Dept',
        status: 'registered',
        registered_at: new Date('2026-10-24T10:00:00.000Z'),
        waitlist_position: null,
      }]];
    }
    return [[]];
  });

  const { registrations } = await getEventRegistrationsForExport(9, 22, {
    search: 'Ava',
    status: 'registered',
  });

  assert.equal(registrations.length, 1);
  const eventQuery = queries.find(({ sql }) => sql.includes('FROM events e'));
  assert.deepEqual(eventQuery.params, [22, 9]);
  const registrationQuery = queries.find(({ sql }) => sql.includes('SELECT u.student_id'));
  assert.deepEqual(registrationQuery.params, [22, 'registered', '%Ava%', '%Ava%']);
  assert.doesNotMatch(registrationQuery.sql, /LIMIT/);

  let headers;
  let csv;
  await eventController.exportRegistrations({
    currentOrganization: { id: 9 },
    params: { eventId: '22' },
    query: { search: 'Ava', status: 'registered' },
  }, {
    set(value) {
      headers = value;
    },
    send(value) {
      csv = value;
      return value;
    },
  }, (error) => {
    throw error;
  });

  assert.match(headers['Content-Disposition'], /arts-night-registrations-\d{4}-\d{2}-\d{2}\.csv/);
  assert.match(csv, /"Student ID","Student Name","College \/ Department"/);
  assert.doesNotMatch(csv, /Waitlist Position|waitlisted/);
  assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv, /"'\+Formula Dept"/);
  assert.match(csv, /"registered"/);
});

test('registration page renders a clear empty state and supported details', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'event-registrations.ejs');
  const html = await ejs.renderFile(viewPath, {
    organization: { id: 9, name: 'Student Council' },
    membership: { membership_role: 'officer', position_title: 'Public Relations Officer' },
    canViewEvents: true,
    currentUser: { id: 5 },
    event: { id: 22, title: 'Arts Night', location: 'Main Hall', capacity: 100 },
    summary: { registeredCount: 0, totalCount: 0, availableSlots: 100 },
    registrations: [],
    search: '',
    status: '',
    totalRows: 0,
    page: 1,
    totalPages: 1,
  });

  assert.match(html, /Total successful registrations/);
  assert.match(html, /Available slots/);
  assert.match(html, /No students have registered yet/);
  assert.match(html, /Export CSV/);
  assert.doesNotMatch(html, /Waitlist|waitlisted/);
});

test('registration table exposes its server-adaptive page size', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'event-registrations.ejs');
  const html = await ejs.renderFile(viewPath, {
    organization: { id: 9, name: 'Student Council' },
    event: { id: 22, title: 'Arts Night', location: 'Main Hall', capacity: null },
    summary: { registeredCount: 1, totalCount: 1, availableSlots: null },
    registrations: [{
      student_id: 'S-100',
      first_name: 'Alex',
      middle_name: null,
      last_name: 'Student',
      department_name: 'Engineering',
      registered_at: new Date('2026-10-24T10:00:00Z'),
      status: 'registered',
    }],
    search: '',
    status: '',
    totalRows: 1,
    page: 1,
    pageSize: 12,
    totalPages: 1,
  });

  assert.match(html, /data-adaptive-pagination="server" data-page-size="12"/);
  assert.match(html, /Alex Student/);
});

test('legacy waitlisted registration rows remain visible as non-actionable records', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'event-registrations.ejs');
  const html = await ejs.renderFile(viewPath, {
    organization: { id: 9, name: 'Student Council' },
    event: { id: 22, title: 'Arts Night', location: 'Main Hall', capacity: null },
    summary: { registeredCount: 0, totalCount: 1, availableSlots: null },
    registrations: [{
      student_id: 'S-100',
      first_name: 'Alex',
      middle_name: null,
      last_name: 'Student',
      department_name: 'Engineering',
      registered_at: new Date('2026-10-24T10:00:00Z'),
      status: 'waitlisted',
    }],
    search: '',
    status: '',
    totalRows: 1,
    page: 1,
    pageSize: 25,
    totalPages: 1,
  });

  assert.match(html, /Legacy record/);
  assert.doesNotMatch(html, /Waitlist|waitlisted/);
});

test('event list only exposes registration management for users with event-view permission', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const locals = {
    organization: { id: 9, name: 'Student Council' },
    membership: { membership_role: 'officer', position_title: 'Officer' },
    events: [{
      id: 22,
      organization_id: 9,
      title: 'Arts Night',
      location: 'Main Hall',
      academic_year_id: 2026,
      start_at: new Date('2026-10-24T10:00:00Z'),
      status: 'published',
      poster_path: null,
    }],
    drafts: [],
    csrfToken: 'token',
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    currentAcademicYearId: 2026,
  };

  const authorizedHtml = await ejs.renderFile(viewPath, {
    ...locals,
    canManageRegistrations: true,
  });
  const unauthorizedHtml = await ejs.renderFile(viewPath, {
    ...locals,
    canManageRegistrations: false,
  });

  assert.match(authorizedHtml, /href="\/organizations\/9\/events\/22\/registrations"[^>]*>[\s\S]*?Manage Registrations[\s\S]*?<\/a>/);
  assert.doesNotMatch(unauthorizedHtml, /Manage Registrations/);
});

test('Organization Workspace calendar links to details while All Events retains authorized registration links', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const event = {
    id: 22,
    organization_id: 9,
    title: 'Arts Night',
    location: 'Main Hall',
    academic_year_id: 2026,
    start_at: new Date('2026-10-24T10:00:00Z'),
    end_at: new Date('2026-10-24T11:00:00Z'),
    calendar_date: '2026-10-24',
    poster_path: null,
    status: 'published',
  };
  const locals = {
    organization: { id: 9, name: 'Student Council' },
    membership: { membership_role: 'officer', position_title: 'Officer' },
    month: '2026-10',
    view: 'month',
    events: [event],
    cells: [{
      day: 24,
      date: '2026-10-24',
      items: [event],
    }],
    previousMonth: '2026-09',
    nextMonth: '2026-11',
    canViewEvents: true,
    currentAcademicYearId: 2026,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canManageRegistrations: true,
    csrfToken: 'token',
    createEventValues: { category: '' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  };

  const monthHtml = await ejs.renderFile(viewPath, locals);
  assert.match(monthHtml, /href="\/organizations\/9\/events\/22" aria-label="Open event details for Arts Night"/);
  assert.doesNotMatch(monthHtml, /href="\/organizations\/9\/events\/22\/registrations"/);

  const tableHtml = await ejs.renderFile(viewPath, {
    ...locals,
    view: 'list',
    canManageRegistrations: false,
  });
  assert.doesNotMatch(tableHtml, /href="\/organizations\/9\/events\/22\/registrations"/);
  assert.match(tableHtml, /href="\/organizations\/9\/events\/22">Details/);

  const authorizedTableHtml = await ejs.renderFile(viewPath, {
    ...locals,
    view: 'list',
    canManageRegistrations: true,
  });
  assert.match(authorizedTableHtml, /href="\/organizations\/9\/events\/22\/registrations">Manage Registrations/);
});

test('the mounted Organization Workspace renders the calendar action and serves the authorized event page', async (t) => {
  const statements = [];
  let permissions = ['organization.event_view'];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: 3,
        position_title: 'Officer',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [permissions
        .filter((permissionKey) => !params[1] || permissionKey === params[1])
        .map((permission_key) => ({ permission_key, effect: 'allow', expires_at: null }))];
    }
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{
        id: Number(params[0]),
        name: 'Student Council',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('SELECT om.*, o.name AS organization_name')) {
      return [[{
        id: 17,
        organization_id: Number(params[0]),
        user_id: Number(params[1]),
        membership_role: 'officer',
        position_title: 'Officer',
        membership_status: 'active',
      }]];
    }
    if (sql.includes('LEFT JOIN event_approved_proposal_documents')) {
      return [[{
        id: 22,
        organization_id: 9,
        title: 'Arts Night',
        summary: 'An event.',
        description: 'Event details.',
        location: 'Main Hall',
        category: 'Arts',
        start_at: new Date('2026-10-24T10:00:00Z'),
        end_at: new Date('2026-10-24T11:00:00Z'),
        calendar_date: '2026-10-24',
        status: 'published',
      }]];
    }
    if (sql.includes('SELECT COUNT(*) AS draft_count')) {
      return [[{ draft_count: 0 }]];
    }
    if (sql.includes('SELECT COUNT(*) AS total FROM organization_members')) return [[{ total: 0 }]];
    if (sql.includes('SELECT om.id AS membership_id')) return [[]];
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    if (sql.includes('FROM events e') && sql.includes('e.deleted_at IS NULL')) {
      return params[1] === 9
        ? [[{
          id: 22,
          organization_id: 9,
          title: 'Arts Night',
          summary: 'An event.',
          description: 'Event details.',
          location: 'Main Hall',
          category: 'Arts',
          start_at: new Date('2026-10-24T10:00:00Z'),
          end_at: new Date('2026-10-24T11:00:00Z'),
          capacity: 100,
          waitlist_enabled: 1,
          status: 'published',
        }]]
        : [[]];
    }
    if (sql.includes('COUNT(IF(status =')) {
      return [[{ registered_count: 1, waitlisted_count: 0, total_count: 1 }]];
    }
    if (sql.includes('SELECT COUNT(*) AS count')) return [[{ count: 1 }]];
    if (sql.includes('SELECT u.student_id')) {
      return [[{
        student_id: 'S-100',
        first_name: 'Alex',
        middle_name: null,
        last_name: 'Student',
        department_name: 'Engineering',
        status: 'registered',
        registered_at: new Date('2026-10-20T08:00:00Z'),
        waitlist_position: null,
      }]];
    }
    return [{ affectedRows: 1 }];
  });

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(renderPage);
  app.use((req, _res, next) => {
    req.session = {};
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: [],
      permissions,
    };
    next();
  });
  app.use('/organizations', organizationWorkspaceRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ message: error.message });
  });

  const client = request(app);
  const calendar = await client.get('/organizations/9/calendar?month=2026-10&view=list');
  assert.equal(calendar.status, 200, JSON.stringify(calendar.body));
  assert.match(calendar.text, /Manage Registrations/);
  assert.match(calendar.text, /href="\/organizations\/9\/events\/22\/registrations"/);

  const allEventsPage = await client.get('/organizations/9/events');
  assert.equal(allEventsPage.status, 200);
  assert.match(allEventsPage.text, /<h1>All Events<\/h1>/);
  assert.match(allEventsPage.text, /Arts Night/);
  assert.match(allEventsPage.text, /href="\/organizations\/9\/events\/22\/registrations">Manage Registrations<\/a>/);

  const registrationsChooser = await client.get('/organizations/9/events?section=registrations');
  assert.equal(registrationsChooser.status, 200);
  assert.match(registrationsChooser.text, /<h1>All Events<\/h1>/);
  assert.match(
    registrationsChooser.text,
    /href="\/organizations\/9\/events\/22\/registrations">Manage Registrations<\/a>/
  );
  assert.doesNotMatch(registrationsChooser.text, /href="\/organizations\/9\/events\?section=registrations"/);

  const draftsChooser = await client.get('/organizations/9/events?section=drafts');
  assert.equal(draftsChooser.status, 200);
  assert.match(draftsChooser.text, /<h1>Drafts<\/h1>/);
  assert.doesNotMatch(draftsChooser.text, /Arts Night/);
  assert.ok(statements.some(({ sql }) => sql.includes("e.deleted_at IS NULL AND e.status = 'draft'")));
  assert.match(
    draftsChooser.text,
    /href="\/organizations\/9\/events\?section=drafts" aria-current="page"[\s\S]*?<span>Drafts<\/span>/
  );

  const registrationPage = await client.get('/organizations/9/events/22/registrations');
  assert.equal(registrationPage.status, 200);
  assert.match(registrationPage.text, /Event registrations/);
  assert.match(registrationPage.text, /Arts Night/);
  assert.match(registrationPage.text, /Alex Student/);

  permissions = [];
  const deniedPage = await client
    .get('/organizations/9/events/22/registrations')
    .set('Accept', 'application/json');
  assert.equal(deniedPage.status, 403);
  assert.doesNotMatch(deniedPage.text, /Alex Student|S-100/);

  permissions = ['organization.event_view'];
  const crossOrganizationPage = await client
    .get('/organizations/10/events/22/registrations')
    .set('Accept', 'application/json');
  assert.equal(crossOrganizationPage.status, 404);
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('FROM events e') && sql.includes('e.deleted_at IS NULL')
      && params[0] === 22 && params[1] === 10
  ));
});

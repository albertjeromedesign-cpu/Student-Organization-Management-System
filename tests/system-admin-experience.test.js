const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const auditService = require('../services/audit.service');
const session = require('express-session');
const { closePool, pool } = require('../config/database');
const publicController = require('../controllers/public.controller');
const studentRoutes = require('../routes/student.routes');
const notificationRoutes = require('../routes/notifications.routes');
const organizationWorkspaceRoutes = require('../routes/organization-workspace.routes');

test.after(async () => {
  await closePool();
});

test('system administrators can view the unified public landing page', async () => {
  let destination;
  let renderedView;
  await publicController.home({
    currentUser: { roles: ['system_admin'] },
  }, {
    redirect: (url) => { destination = url; },
    renderPage: (view) => { renderedView = view; },
  }, (error) => { throw error; });
  assert.equal(destination, undefined);
  assert.equal(renderedView, 'pages/home');
});

test('system administrators can view public activities but remain redirected from student actions and notifications', async (t) => {
  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const publishedEvent = {
    id: 12,
    organization_id: 9,
    title: 'Public Campus Forum',
    slug: 'public-campus-forum',
    description: 'A published event visible to the public.',
    poster_path: null,
    location: 'Main Hall',
    category: 'Academic',
    start_at: '2099-03-10 09:00:00',
    end_at: '2099-03-10 10:00:00',
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: null,
    registration_required: 0,
    status: 'published',
    published_at: '2099-03-01 09:00:00',
    organization_name: 'Student Council',
    organization_logo_path: null,
    organization_description: 'Organization description',
    registered_count: 0,
    user_registration_status: null,
    user_registered_at: null,
    user_is_interested: 0,
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    if (sql.includes('WHERE e.id = ?')) return [[publishedEvent]];
    if (sql.includes('SELECT DISTINCT e.category')) return [[]];
    if (sql.includes('SELECT o.id, o.name')) return [[]];
    return [[]];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 42, roles: ['system_admin'], accountStatus: 'active' };
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/student', studentRoutes);
  app.use('/notifications', notificationRoutes);

  const activities = await request(app)
    .get('/student/activities')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(activities.body.view, 'student/activities');
  assert.equal(activities.body.locals.pageTitle, 'Campus Activities & Events');

  const activityDetail = await request(app)
    .get('/student/activities/12')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(activityDetail.body.view, 'student/event-detail');
  assert.equal(activityDetail.body.locals.event.title, publishedEvent.title);
  assert.equal(activityDetail.body.locals.readOnly, true);

  await request(app).post('/student/activities/12/register').expect(302).expect('Location', '/admin');
  await request(app).get('/student/dashboard').expect(302).expect('Location', '/admin');
  await request(app).get('/notifications').expect(302).expect('Location', '/admin');
});

test('System Admin enters an organization workspace and opens a historical event without membership or year assignment', async (t) => {
  const queries = [];
  const organization = {
    id: 9,
    name: 'Student Council',
    description: 'Organization workspace',
    logo_path: null,
    cover_path: null,
    membership_applications_open: 1,
    organization_status: 'active',
  };
  const historicalEvent = {
    id: 72,
    organization_id: 9,
    created_by: 18,
    title: 'Archived Academic Forum',
    slug: 'archived-academic-forum',
    description: 'A historical organization event.',
    poster_path: null,
    location: 'Main Hall',
    category: 'Academic',
    start_at: '2024-03-10 09:00:00',
    end_at: '2024-03-10 10:00:00',
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: null,
    waitlist_enabled: 1,
    registration_required: 0,
    status: 'published',
    published_at: '2024-03-01 09:00:00',
    created_at: '2024-03-01 09:00:00',
    updated_at: '2024-03-10 10:00:00',
    creator_name: 'Council Admin',
    event_organization_name: 'Student Council',
    event_organization_logo_path: null,
    approved_proposal_document_id: null,
    approved_proposal_document_name: null,
    approved_proposal_document_mime_type: null,
    approved_proposal_document_visibility: null,
    publication_document_available: 1,
  };
  const historicalLeadershipDocument = {
    id: 11,
    category: 'secretary_files',
    original_filename: 'historical-minutes.pdf',
    mime_type: 'application/pdf',
    file_size: 128,
    visibility: 'leadership',
    description: 'Historical leadership record',
    created_at: '2024-03-10 09:00:00',
    updated_at: '2024-03-10 09:00:00',
    uploader_name: 'Council Admin',
  };
  const historicalMinutes = {
    id: 31,
    title: 'Archived council meeting',
    meeting_date: new Date('2023-02-15T00:00:00Z'),
    document_path: null,
    original_filename: null,
    created_at: new Date('2023-02-16T00:00:00Z'),
    updated_at: new Date('2023-02-16T00:00:00Z'),
    creator_name: 'Council Admin',
  };
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }]];
    if (sql.includes('FROM organizations WHERE id = ? LIMIT 1')) return [[organization]];
    if (sql.includes('FROM organization_members om') && sql.includes('WHERE om.organization_id = ? AND om.user_id = ?')) return [[]];
    if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) return [[organization]];
    if (sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.created_by')) {
      return [[historicalEvent]];
    }
    if (sql.includes('FROM event_review_history')) return [[]];
    if (sql.includes('SELECT o.id, o.name, o.logo_path')) return [[]];
    if (sql.includes('FROM organization_documents d LEFT JOIN users u')) return [[historicalLeadershipDocument]];
    if (sql.includes('FROM organization_meeting_minutes m')) return [[historicalMinutes]];
    if (sql.includes('SELECT id, name, description, logo_path, cover_path, organization_status FROM organizations')) return [[organization]];
    if (sql.includes('COUNT(*) AS count FROM organization_members')) return [[{ count: 4 }]];
    if (sql.includes('COUNT(*) AS count FROM membership_applications')) return [[{ count: 0 }]];
    if (sql.includes('COUNT(*) AS count FROM events e')) return [[{ count: 0 }]];
    if (sql.includes('COUNT(*) AS count FROM organization_documents')) return [[{ count: 0 }]];
    if (sql.includes('SELECT COUNT(*) AS total FROM membership_applications')) return [[{ total: 0 }]];
    if (sql.includes('SELECT ma.id, ma.user_id, ma.message')) return [[]];
    if (sql.includes('SELECT e.id, e.title, e.poster_path')) return [[]];
    if (sql.includes('SELECT id, original_filename, visibility, updated_at')) return [[]];
    if (sql.includes('SELECT DATE_FORMAT')) return [[]];
    if (sql.includes('SELECT e.id, e.title, e.start_at')) return [[]];
    if (sql.includes('COUNT(*) AS draft_count')) return [[{ draft_count: 0 }]];
    return [[]];
  });
  t.mock.method(auditService, 'logAuditEvent', async () => {});

  const app = express();
  app.use(session({
    secret: 'test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 42, roles: ['system_admin'], accountStatus: 'active' };
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/organizations', organizationWorkspaceRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ message: error.message });
  });

  const workspaceResponse = await request(app)
    .get('/organizations/9/workspace')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(workspaceResponse.body.view, 'organization/workspace');
  assert.deepEqual(workspaceResponse.body.locals.membership, {});
  assert.equal(workspaceResponse.body.locals.isSystemAdmin, true);
  assert.equal(workspaceResponse.body.locals.canManageMembers, false);
  assert.equal(workspaceResponse.body.locals.canManageMembershipApplications, true);
  const applicationsResponse = await request(app)
    .get('/organizations/9/applications')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(applicationsResponse.body.view, 'organization/applications');
  assert.equal(
    queries.some(({ sql }) => sql.includes('WHERE om.organization_id = ? AND om.user_id = ?')),
    false
  );
  assert.equal(queries.some(({ sql }) => sql.includes('organization_year_catalog')), false);
  assert.equal(queries.some(({ sql }) => sql.includes('organization_year_members')), false);

  const documentsResponse = await request(app)
    .get('/organizations/9/documents')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(documentsResponse.body.view, 'organization/documents');
  assert.equal(documentsResponse.body.locals.documents[0].visibility, 'leadership');
  const documentQuery = queries.find(({ sql }) => sql.includes('FROM organization_documents d LEFT JOIN users u'));
  assert.deepEqual(documentQuery.params, [9, 1]);

  const minutesResponse = await request(app)
    .get('/organizations/9/minutes')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(minutesResponse.body.view, 'organization/minutes');
  assert.equal(minutesResponse.body.locals.minutes[0].title, historicalMinutes.title);
  assert.equal(minutesResponse.body.locals.minutes[0].meeting_date, historicalMinutes.meeting_date.toISOString());

  const eventResponse = await request(app)
    .get('/organizations/9/events/72')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(eventResponse.body.view, 'organization/event-detail');
  assert.equal(eventResponse.body.locals.event.title, historicalEvent.title);
  assert.equal(eventResponse.body.locals.event.start_at, historicalEvent.start_at);
  assert.equal(eventResponse.body.locals.isSystemAdmin, true);
  assert.equal(eventResponse.body.locals.canEditEvent, true);
  assert.equal(
    queries.some(({ sql }) => sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.created_by')),
    true
  );

  const eventStatements = [];
  const eventConnection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      eventStatements.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }]];
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) return [[organization]];
      if (sql.includes('FROM organization_members om')) return [[]];
      if (sql.includes('SELECT id, title, status FROM events')) {
        return [[{ id: 72, title: historicalEvent.title, status: 'published' }]];
      }
      if (sql.includes('SELECT DISTINCT user_id FROM event_registrations')) return [[]];
      return [{ affectedRows: 1 }];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  };
  t.mock.method(pool, 'getConnection', async () => eventConnection);
  const cancelResponse = await request(app)
    .post('/organizations/9/events/72/cancel')
    .set('Accept', 'application/json')
    .expect(302)
    .expect('Location', '/organizations/9/events/72');
  assert.equal(cancelResponse.status, 302);
  assert.equal(eventStatements.some(({ sql }) => sql.includes("UPDATE events SET status = 'cancelled'")), false);
  assert.equal(eventStatements.some(({ sql }) => sql.includes('INSERT INTO event_review_history')), false);
  assert.equal(eventStatements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')), false);
  assert.equal(eventStatements.some(({ sql }) => /DELETE FROM events\b/.test(sql)), false);
});

test('current-year officers retain organization workspace route access', async (t) => {
  const organization = { id: 9, name: 'Student Council', organization_status: 'active' };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organizations WHERE id = ? LIMIT 1')) return [[organization]];
    if (sql.includes('FROM organization_members om') && sql.includes('WHERE om.organization_id = ? AND om.user_id = ?')) {
      return [[{
        organization_id: 9,
        user_id: 21,
        membership_role: 'officer',
        membership_status: 'active',
        position_title: 'Old Title',
      }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 99,
        position_id: 5,
        position_title: 'Secretary',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) return [[]];
    if (sql.includes('COUNT(*) AS count FROM organization_members')) return [[{ count: 3 }]];
    return [[]];
  });
  const app = express();
  app.use(session({
    secret: 'test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 21, roles: ['student', 'college_council'], accountStatus: 'active' };
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/organizations', organizationWorkspaceRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ message: error.message });
  });

  const response = await request(app)
    .get('/organizations/9/workspace')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(response.body.view, 'organization/workspace');
  assert.equal(response.body.locals.membership.position_title, 'Secretary');
  assert.equal(response.body.locals.isSystemAdmin, false);
});

test('former officers are denied historical event URLs before resource lookup', async (t) => {
  const queries = [];
  const organization = {
    id: 9,
    name: 'Student Council',
    organization_status: 'active',
  };
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes('FROM organizations WHERE id = ? LIMIT 1')) return [[organization]];
    if (sql.includes('FROM organization_members om') && sql.includes('WHERE om.organization_id = ? AND om.user_id = ?')) {
      return [[{
        organization_id: 9,
        user_id: 14,
        membership_role: 'officer',
        membership_status: 'active',
        position_title: 'Public Relations Officer',
      }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) return [[]];
    return [[]];
  });
  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const app = express();
  app.use(session({
    secret: 'test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 14, roles: ['student', 'college_council'], accountStatus: 'active' };
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/organizations', organizationWorkspaceRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.status || 500).json({ message: error.message });
  });

  const response = await request(app)
    .get('/organizations/9/events/72')
    .set('Accept', 'application/json')
    .expect(403);
  assert.match(response.body.message, /current academic year/i);
  assert.equal(queries.some((sql) => sql.includes('SELECT e.id, e.organization_id, e.created_by')), false);
});

test('non-administrator routes continue through the system-admin restriction', async (t) => {
  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 9, roles: ['student'] };
    next();
  });
  app.use('/student', studentRoutes);
  app.use((req, res) => res.sendStatus(204));

  await request(app).get('/student/__restriction-check').expect(204);
});

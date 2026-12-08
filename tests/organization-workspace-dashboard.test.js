const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { getDashboard } = require('../services/organization-workspace.service');
const {
  loadWorkspaceContext,
  showWorkspace,
} = require('../controllers/organization-workspace.controller');
const root = path.join(__dirname, '..');

test('workspace overview overlaps calendar-context and dashboard database reads', async (t) => {
  const pendingQueries = [];
  t.mock.method(pool, 'execute', (sql) => new Promise((resolve) => {
    pendingQueries.push({
      sql,
      resolve: () => {
        if (sql.includes('SELECT DATE_FORMAT(e.start_at')) {
          resolve([[{ calendar_date: '2026-03-16', event_count: '2' }]]);
        } else if (sql.includes('SELECT e.id, e.title, e.start_at, e.location')) {
          resolve([[{
            id: 21,
            title: 'Organization assembly',
            start_at: new Date('2026-03-16T09:00:00Z'),
            location: 'Main hall',
          }]]);
        } else if (sql.includes('SELECT COUNT(*) AS draft_count')) {
          resolve([[{ draft_count: '3' }]]);
        } else if (sql.includes('COUNT(*) AS count')) {
          resolve([[{ count: '4' }]]);
        } else {
          resolve([[]]);
        }
      },
    });
  }));

  const req = {
    method: 'GET',
    path: '/7/workspace',
    originalUrl: '/organizations/7/workspace?workspaceMonth=2026-03&workspaceDate=2026-03-16',
    query: { workspaceMonth: '2026-03', workspaceDate: '2026-03-16' },
    currentOrganization: { id: 7, name: 'Council', organization_status: 'active' },
    currentMembership: { position_title: 'Secretary' },
    currentOrganizationPermissions: [
      'organization.membership_manage',
      'organization.event_view',
      'organization.document_view',
    ],
    currentUser: { id: 42, roles: ['student'], permissions: [] },
    isSystemAdminForOrganization: false,
    isPresidentAuthority: false,
  };
  let renderedPage;
  const res = {
    locals: {},
    renderPage(view, locals) {
      renderedPage = { view, locals };
    },
  };
  let controllerPromise;

  const middlewarePromise = loadWorkspaceContext(req, res, (error) => {
    assert.ifError(error);
    controllerPromise = showWorkspace(req, res, (controllerError) => {
      assert.ifError(controllerError);
    });
  });

  assert.equal(pendingQueries.length, 9);
  assert.equal(
    pendingQueries.filter(({ sql }) => sql.includes('SELECT DATE_FORMAT(e.start_at')).length,
    1
  );
  assert.equal(
    pendingQueries.filter(({ sql }) => sql.includes('COUNT(*) AS draft_count')).length,
    1
  );
  assert.equal(
    pendingQueries.filter(({ sql }) => sql.includes('COUNT(*) AS count')).length,
    4
  );

  pendingQueries.forEach(({ resolve }) => resolve());
  await Promise.all([middlewarePromise, controllerPromise]);

  assert.equal(renderedPage.view, 'organization/workspace');
  assert.equal(renderedPage.locals.counts.activeMembers, 4);
  assert.equal(res.locals.organizationWorkspaceContext.draftCount, 3);
  assert.equal(res.locals.organizationWorkspaceContext.selectedDateEvents[0].id, 21);
});

test('SSC and College Council dashboards run the same queries within their own organization IDs', async (t) => {
  const queriedOrganizationIds = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queriedOrganizationIds.push(params[0]);
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 1 }]];
    return [[]];
  });

  for (const organizationId of [4, 7]) {
    await getDashboard(organizationId, [
      'organization.membership_manage',
      'organization.document_view',
      'organization.event_view',
    ]);
  }

  assert.equal(queriedOrganizationIds.length, 12);
  assert.deepEqual(queriedOrganizationIds.slice(0, 6), Array(6).fill(4));
  assert.deepEqual(queriedOrganizationIds.slice(6), Array(6).fill(7));
});

test('workspace upcoming activities query returns the three nearest future published events', async (t) => {
  const queries = [];
  const scheduleEvents = [
    { id: 12, title: 'Soonest activity', start_at: new Date('2026-12-10T09:00:00.000Z') },
    { id: 18, title: 'Second activity', start_at: new Date('2026-12-12T09:00:00.000Z') },
    { id: 23, title: 'Third activity', start_at: new Date('2026-12-15T09:00:00.000Z') },
  ];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 0 }]];
    if (sql.includes('SELECT e.id, e.title')) return [scheduleEvents];
    return [[]];
  });

  const dashboard = await getDashboard(4, ['organization.event_view']);

  const activitiesQuery = queries.find((sql) => sql.includes('SELECT e.id, e.title'));
  assert.ok(activitiesQuery);
  assert.deepEqual(dashboard.upcomingActivities, scheduleEvents);
  assert.match(activitiesQuery, /COALESCE\(NULLIF\(e\.description,\s*''\),\s*e\.summary\)\s+AS description,\s*e\.location,\s*e\.start_at/);
  assert.match(activitiesQuery, /e\.status = 'published'/);
  assert.match(activitiesQuery, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  const eventCountQuery = queries.find((sql) => sql.includes('COUNT(*) AS count') && sql.includes('FROM events e'));
  assert.ok(eventCountQuery);
  assert.match(eventCountQuery, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  assert.match(activitiesQuery, /e\.start_at >= CURRENT_TIMESTAMP/);
  assert.match(activitiesQuery, /ORDER BY e\.start_at ASC,\s*e\.id ASC LIMIT 3/);
});

test('President Authority enables the membership-application dashboard without adding a permission grant', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 0 }]];
    return [[]];
  });

  await getDashboard(7, [], false, true);

  assert.equal(queries.length, 2);
  assert.ok(queries.some(({ sql }) => sql.includes('FROM membership_applications')));
});

test('workspace published schedule card uses responsive horizontal rows', () => {
  const template = fs.readFileSync(path.join(root, 'views', 'organization', 'workspace.ejs'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');

  assert.match(template, /workspace-panel--published-schedule[\s\S]*?Published schedule[\s\S]*?Upcoming activities[\s\S]*?workspace-schedule-list/);
  assert.match(styles, /\.workspace-page--with-nav \.workspace-schedule-row\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*84px\s+minmax\(0,\s*1fr\);[^}]*width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(styles, /\.workspace-page--with-nav \.workspace-schedule-row__content\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);[^}]*width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(styles, /@media \(max-width: 1100px\)[\s\S]*?\.workspace-page--with-nav \.workspace-schedule-row\s*\{[^}]*grid-template-columns:\s*72px\s+minmax\(0,\s*1fr\);/);
  assert.match(styles, /@media \(max-width: 540px\)[\s\S]*?\.workspace-page--with-nav \.workspace-schedule-row__thumbnail\s*\{[^}]*width:\s*64px;[^}]*height:\s*48px;/);
  assert.doesNotMatch(template, /workspace-schedule-row__summary|activity\.description/);
  assert.match(template, /workspace-schedule-row__title"><%= activity\.title %>/);
  assert.match(template, /workspace-schedule-row__meta[\s\S]*?activity\.start_at\.toLocaleString\(\)[\s\S]*?activity\.location/);
});

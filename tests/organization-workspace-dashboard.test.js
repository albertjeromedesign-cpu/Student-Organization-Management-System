const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { getDashboard } = require('../services/organization-workspace.service');
const root = path.join(__dirname, '..');

test('organization dashboard lists open tasks assigned specifically to the current user', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT t.id, t.title, t.status, t.priority, t.due_at') &&
        sql.includes('AND t.assigned_to = ?')) {
      return [[{
        id: 14,
        title: 'Prepare council report',
        status: 'in_progress',
        priority: 'high',
        due_at: new Date('2026-10-22T09:00:00Z'),
      }]];
    }
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 2 }]];
    return [[]];
  });

  const dashboard = await getDashboard(7, 'officer', 55, ['organization.task_view']);
  const assignedTaskQuery = queries.find(({ sql }) =>
    sql.includes('SELECT t.id, t.title, t.status, t.priority, t.due_at') &&
    sql.includes('AND t.assigned_to = ?')
  );

  assert.deepEqual(assignedTaskQuery.params, [7, 55]);
  assert.match(assignedTaskQuery.sql, /t\.organization_id = \?/);
  assert.match(assignedTaskQuery.sql, /t\.assigned_to = \?/);
  assert.deepEqual(dashboard.myOpenTasks.map((task) => task.id), [14]);
});

test('SSC and College Council dashboards run the same queries within their own organization IDs', async (t) => {
  const queriedOrganizationIds = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queriedOrganizationIds.push(params[0]);
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 1 }]];
    return [[]];
  });

  for (const organizationId of [4, 7]) {
    await getDashboard(organizationId, 'president', 55, [
      'organization.membership_manage',
      'organization.task_view',
      'organization.document_view',
    ]);
  }

  assert.equal(queriedOrganizationIds.length, 18);
  assert.deepEqual(queriedOrganizationIds.slice(0, 9), Array(9).fill(4));
  assert.deepEqual(queriedOrganizationIds.slice(9), Array(9).fill(7));
});

test('organization workspace overview surfaces the user-specific task list', async () => {
  const locals = {
    organization: { id: 7, name: 'College Council', organization_code: 'CSC', organization_status: 'active', description: '' },
    membership: { membership_role: 'officer' },
    currentUser: { id: 55, roles: ['college_council'], permissions: ['organization.task_view'] },
    canManageBranding: false,
    canManageMembers: false,
    canManageMembershipApplications: false,
    membershipApplicationsOpen: true,
    canViewActivities: false,
    canViewEvents: false,
    canViewTasks: true,
    canViewDocuments: false,
    counts: { activeMembers: 1, pendingApplications: 0, upcomingActivities: 0, openTasks: 1, documents: 0 },
    myOpenTasks: [{ id: 14, title: 'Prepare council report', status: 'in_progress', priority: 'high', due_at: null }],
    upcomingActivities: [],
    recentTasks: [],
    recentDocuments: [],
    csrfToken: 'test-token',
  };
  const html = await ejs.renderFile(path.join(root, 'views', 'organization', 'workspace.ejs'), locals);

  assert.match(html, /Tasks assigned to me/);
  assert.match(html, /Prepare council report/);
  assert.match(html, /href="\/organizations\/7\/my-tasks"/);
  assert.doesNotMatch(html, /\/organizations\/7\/branding\/(?:logo|cover)/);

  const proHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'workspace.ejs'), {
    ...locals,
    organization: {
      ...locals.organization,
      logo_path: '/uploads/organizations/pro-logo.png',
      cover_path: '/uploads/organizations/pro-cover.png',
    },
    canManageBranding: true,
  });
  assert.match(proHtml, /\/organizations\/7\/branding\/logo/);
  assert.match(proHtml, /\/organizations\/7\/branding\/cover/);
  assert.match(proHtml, /src="\/uploads\/organizations\/pro-logo\.png"/);
  assert.match(proHtml, /src="\/uploads\/organizations\/pro-cover\.png"/);
});

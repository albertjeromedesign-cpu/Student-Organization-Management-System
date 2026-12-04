const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const {
  DEPARTMENT_COUNTS_SQL,
  getAdminDashboardAnalytics,
} = require('../services/admin-dashboard.service');

test('dashboard analytics use unique non-deleted event rows and college-department classification', async () => {
  const statements = [];
  const executor = {
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('COUNT(DISTINCT id)')) return [[{ count: '3' }]];
      if (sql.includes('FROM organizations d')) {
        return [[
          {
            department_id: 7,
            department_name: 'College of Computer Studies – Student Council',
            user_count: '2',
          },
          {
            department_id: null,
            department_name: 'Unassigned',
            user_count: '2',
          },
        ]];
      }
      if (sql.includes('FROM organizations')) return [[{ count: '5' }]];
      return [[{ count: '4' }]];
    },
  };

  const result = await getAdminDashboardAnalytics(executor);
  const eventQuery = statements.find((sql) => sql.includes('COUNT(DISTINCT id)'));
  assert.match(eventQuery, /FROM events WHERE deleted_at IS NULL/);
  assert.doesNotMatch(eventQuery, /event_collaborators/);
  assert.match(DEPARTMENT_COUNTS_SQL, /d\.is_college_department = 1/);
  assert.match(DEPARTMENT_COUNTS_SQL, /WHERE d\.id IS NULL/);
  assert.match(DEPARTMENT_COUNTS_SQL, /HAVING COUNT\(u\.id\) > 0/);
  assert.doesNotMatch(DEPARTMENT_COUNTS_SQL, /SSC|Student Council/);
  assert.deepEqual(result, {
    stats: { userCount: 4, orgCount: 5, eventCount: 3 },
    departments: [
      { id: 7, name: 'College of Computer Studies', userCount: 2, percentage: 50 },
      { id: null, name: 'Unassigned', userCount: 2, percentage: 50 },
    ],
  });
});

test('dashboard department percentages are zero when there are no registered users', async () => {
  const executor = {
    execute: async (sql) => {
      if (sql.includes('COUNT(DISTINCT id)')) return [[{ count: 0 }]];
      if (sql.includes('FROM organizations d')) {
        return [[{ department_id: 7, department_name: 'College of Computer Studies', user_count: 0 }]];
      }
      if (sql.includes('FROM organizations')) return [[{ count: 0 }]];
      return [[{ count: 0 }]];
    },
  };

  const result = await getAdminDashboardAnalytics(executor);
  assert.equal(result.departments[0].percentage, 0);
  assert.equal(result.departments[0].userCount, 0);
});

test('admin dashboard template renders its analytics and recent audit preview', async () => {
  const root = path.join(__dirname, '..');
  const html = await ejs.renderFile(path.join(root, 'views', 'admin', 'dashboard.ejs'), {
    stats: { userCount: 2, orgCount: 1, eventCount: 3 },
    departments: [
      { id: 5, name: 'College of Computer Studies', userCount: 2, percentage: 100 },
    ],
    recentAuditLogs: [{
      action: 'event.created',
      actor_name: 'Test Admin',
      organization_name: 'Student Council',
      created_at: new Date('2025-01-01T10:00:00Z'),
    }],
    canViewUserAdministration: true,
    canManageOrganizations: true,
    canViewAuditLogs: true,
  });

  assert.match(html, /Total events/);
  assert.match(html, /data-department-chart=/);
  assert.match(html, /College of Computer Studies/);
  assert.match(html, /Recent Audit Logs/);
  assert.match(html, /event\.created/);
  assert.match(html, /href="\/admin\/audit-logs"/);
});

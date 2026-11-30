const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { getDashboard } = require('../services/organization-workspace.service');
const root = path.join(__dirname, '..');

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
      'organization.document_view',
      'organization.event_view',
    ]);
  }

  assert.equal(queriedOrganizationIds.length, 12);
  assert.deepEqual(queriedOrganizationIds.slice(0, 6), Array(6).fill(4));
  assert.deepEqual(queriedOrganizationIds.slice(6), Array(6).fill(7));
});

test('workspace upcoming activities query includes row details without changing its published limit', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes('COUNT(*) AS count')) return [[{ count: 0 }]];
    return [[]];
  });

  await getDashboard(4, 'president', 55, ['organization.event_view']);

  const activitiesQuery = queries.find((sql) => sql.includes('SELECT e.id, e.title'));
  assert.ok(activitiesQuery);
  assert.match(activitiesQuery, /COALESCE\(NULLIF\(e\.description,\s*''\),\s*e\.summary\)\s+AS description,\s*e\.location,\s*e\.start_at/);
  assert.match(activitiesQuery, /e\.status = 'published'/);
  assert.match(activitiesQuery, /e\.end_at >= CURRENT_TIMESTAMP/);
  assert.match(activitiesQuery, /ORDER BY e\.start_at ASC LIMIT 5/);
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

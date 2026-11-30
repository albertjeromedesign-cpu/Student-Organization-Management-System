const assert = require('node:assert/strict');
const test = require('node:test');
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

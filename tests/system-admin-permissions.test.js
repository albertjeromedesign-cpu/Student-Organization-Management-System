const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { GLOBAL_PERMISSION_KEYS } = require('../config/permission-keys');
const userService = require('../services/user.service');

function mockUserQueries(t, roleNames, assignedPermissions = []) {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql) => {
    statements.push(sql);
    if (sql.startsWith('SELECT * FROM users WHERE id')) {
      return [[{
        id: 17,
        first_name: 'System',
        last_name: 'Administrator',
        account_status: 'active',
      }]];
    }
    if (sql.includes('INNER JOIN user_roles')) {
      return [roleNames.map((name) => ({ name, description: name }))];
    }
    if (sql.includes('FROM organization_members om')) return [[]];
    if (sql.includes('FROM user_permissions')) {
      return [assignedPermissions.map((permission_key) => ({ permission_key }))];
    }
    throw new Error(`Unexpected user context query: ${sql}`);
  });
  return statements;
}

test('system administrators receive all supported permissions without manual assignments', async (t) => {
  const statements = mockUserQueries(t, ['system_admin'], ['system.permission_manage']);

  const user = await userService.getUserAuthContext(17);

  assert.deepEqual(user.permissions, [...GLOBAL_PERMISSION_KEYS]);
  assert.equal(statements.some((sql) => sql.includes('FROM user_permissions')), false);
});

test('other roles continue to receive only explicitly assigned permissions', async (t) => {
  const statements = mockUserQueries(t, ['student'], ['organization.event_view']);

  const user = await userService.getUserAuthContext(17);

  assert.deepEqual(user.permissions, ['organization.event_view']);
  assert.equal(statements.some((sql) => sql.includes('FROM user_permissions')), true);
});

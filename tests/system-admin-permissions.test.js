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

test('active System Admins receive all supported permissions without manual assignments', async (t) => {
  const statements = mockUserQueries(t, ['system_admin'], []);
  const obsoleteActivityPermissions = [
    'organization.activity_view',
    'organization.activity_create',
    'organization.activity_edit',
    'organization.activity_delete',
    'organization.activity_submit',
    'organization.activity_cancel',
  ];

  const user = await userService.getUserAuthContext(17);

  assert.deepEqual(user.permissions, [...GLOBAL_PERMISSION_KEYS]);
  assert.ok(obsoleteActivityPermissions.every((permission) => !user.permissions.includes(permission)));
  assert.equal(statements.some((sql) => sql.includes('FROM user_permissions')), false);
});

test('other roles cannot receive system permissions from legacy direct assignments', async (t) => {
  const statements = mockUserQueries(t, ['student'], [
    'system.user_manage',
    'system.organization_manage',
    'system.audit_view',
    'system.permission_manage',
    'organization.event_view',
  ]);

  const user = await userService.getUserAuthContext(17);

  assert.deepEqual(user.permissions, []);
  assert.equal(statements.some((sql) => sql.includes('FROM user_permissions')), false);
});

test('organization permissions are not read or returned as global permissions', async (t) => {
  const assignedPermissions = ['organization.document_view'];
  let permissionReads = 0;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.startsWith('SELECT * FROM users WHERE id')) {
      return [[{
        id: 17,
        first_name: 'Taylor',
        last_name: 'Student',
        account_status: 'active',
      }]];
    }
    if (sql.includes('INNER JOIN user_roles')) return [[]];
    if (sql.includes('FROM organization_members om')) return [[]];
    if (sql.includes('FROM user_permissions')) {
      permissionReads += 1;
      return [assignedPermissions.map((permission_key) => ({ permission_key }))];
    }
    throw new Error(`Unexpected user context query: ${sql}`);
  });

  const context = await userService.getUserAuthContext(17);
  assert.deepEqual(context.permissions, []);
  assert.equal(permissionReads, 0);
});

test('user auth roles and memberships are fetched concurrently after the user lookup', async (t) => {
  const started = new Set();
  let resolveRoles;
  let resolveMemberships;
  t.mock.method(pool, 'execute', (sql) => {
    if (sql.startsWith('SELECT * FROM users WHERE id')) {
      return Promise.resolve([[
        { id: 17, account_status: 'active' },
      ]]);
    }
    if (sql.includes('INNER JOIN user_roles')) {
      started.add('roles');
      return new Promise((resolve) => { resolveRoles = () => resolve([[]]); });
    }
    if (sql.includes('FROM organization_members om')) {
      started.add('memberships');
      return new Promise((resolve) => { resolveMemberships = () => resolve([[]]); });
    }
    throw new Error(`Unexpected user context query: ${sql}`);
  });

  const contextPromise = userService.getUserAuthContext(17);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(started, new Set(['roles', 'memberships']));
  resolveRoles();
  resolveMemberships();
  const context = await contextPromise;
  assert.deepEqual(context.roles, []);
  assert.deepEqual(context.memberships, []);
});

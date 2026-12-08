const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { GLOBAL_PERMISSION_KEYS } = require('../config/permission-keys');
const userService = require('../services/user.service');

function mockUserQueries(t, roleNames, assignedPermissions = []) {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql) => {
    statements.push(sql);
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_roles')) {
      const user = {
        id: 17,
        first_name: 'System',
        last_name: 'Administrator',
        account_status: 'active',
      };
      return [roleNames.length
        ? roleNames.map((name) => ({
          ...user,
          role_name: name,
          role_description: name,
        }))
        : [{ ...user, role_name: null, role_description: null }]];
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

test('combined auth lookup retains every assigned supported role', async (t) => {
  mockUserQueries(t, ['student', 'system_admin']);

  const user = await userService.getUserAuthContext(17);

  assert.deepEqual(user.roles, ['student', 'system_admin']);
  assert.deepEqual(user.roleDetails, [
    { name: 'student', description: 'student' },
    { name: 'system_admin', description: 'system_admin' },
  ]);
});

test('organization permissions are not read or returned as global permissions', async (t) => {
  const assignedPermissions = ['organization.document_view'];
  let permissionReads = 0;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_roles')) {
      return [[{
        id: 17,
        first_name: 'Taylor',
        last_name: 'Student',
        account_status: 'active',
        role_name: null,
        role_description: null,
      }]];
    }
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

test('user auth record and memberships are fetched concurrently without selecting password data', async (t) => {
  const started = new Set();
  let resolveAuthRecord;
  let resolveMemberships;
  let authRecordSql;
  t.mock.method(pool, 'execute', (sql) => {
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_roles')) {
      authRecordSql = sql;
      started.add('authRecord');
      return new Promise((resolve) => {
        resolveAuthRecord = () => resolve([[
          { id: 17, account_status: 'active', role_name: null, role_description: null },
        ]]);
      });
    }
    if (sql.includes('FROM organization_members om')) {
      started.add('memberships');
      return new Promise((resolve) => { resolveMemberships = () => resolve([[]]); });
    }
    throw new Error(`Unexpected user context query: ${sql}`);
  });

  const contextPromise = userService.getUserAuthContext(17);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(started, new Set(['authRecord', 'memberships']));
  assert.doesNotMatch(authRecordSql, /password_hash|\bu\.\*/i);
  assert.match(authRecordSql, /r\.name <> 'organization_member'/);
  resolveAuthRecord();
  resolveMemberships();
  const context = await contextPromise;
  assert.deepEqual(context.roles, []);
  assert.deepEqual(context.memberships, []);
});

test('missing auth record remains an unauthenticated result when membership loading fails', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('LEFT JOIN user_roles')) return [[]];
    if (sql.includes('FROM organization_members om')) {
      throw new Error('Membership lookup failed');
    }
    throw new Error(`Unexpected user context query: ${sql}`);
  });

  assert.equal(await userService.getUserAuthContext(999), null);
});

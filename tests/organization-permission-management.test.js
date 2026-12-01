const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const test = require('node:test');
const ejs = require('ejs');
const path = require('node:path');
const { pool } = require('../config/database');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');
const {
  createOrganizationPermissionGrant,
  listOrganizationPermissionGrants,
  revokeOrganizationPermissionGrant,
  updateOrganizationPermissionGrant,
} = require('../services/organization-permission-grant.service');
const {
  evaluateOrganizationPermission,
  getEffectiveOrganizationPermissions,
  hasOrganizationPermission,
} = require('../services/organization-authorization-policy');

function grantConnection({ organizationId = 7, grantId = 31 } = {}) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations') && sql.includes('WHERE id = ?')) {
        return [[{ id: Number(params[0]), name: `Organization ${params[0]}` }]];
      }
      if (sql.startsWith('SELECT') && sql.includes('FROM organization_permission_grants') && sql.includes('WHERE id = ? AND organization_id = ?')) {
        return params[1] === organizationId
          ? [[{
            id: grantId,
            organization_id: organizationId,
            permission_key: 'organization.event_view',
            effect: 'allow',
            expires_at: null,
          }]]
          : [[]];
      }
      if (sql.startsWith('INSERT INTO organization_permission_grants')) return [{ insertId: 99, affectedRows: 1 }];
      if (sql.startsWith('UPDATE organization_permission_grants')) return [{ affectedRows: 1 }];
      if (sql.startsWith('DELETE FROM organization_permission_grants')) {
        return params[1] === organizationId ? [{ affectedRows: 1 }] : [{ affectedRows: 0 }];
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 2, affectedRows: 1 }];
      return [[]];
    },
    async commit() { committed = true; },
    async rollback() { rolledBack = true; },
    release() {},
  };
  return {
    connection,
    statements,
    committed: () => committed,
    rolledBack: () => rolledBack,
  };
}

test('System Permissions and Organization Permissions use separate catalogs', async () => {
  const { SYSTEM_PERMISSION_KEYS } = require('../config/permission-keys');
  assert.ok(SYSTEM_PERMISSION_KEYS.every((key) => key.startsWith('system.')));
  assert.ok(ORGANIZATION_PERMISSION_KEYS.every((key) => key.startsWith('organization.')));
  assert.ok(!SYSTEM_PERMISSION_KEYS.includes('organization.event_view'));
  assert.ok(!ORGANIZATION_PERMISSION_KEYS.includes('system.permission_manage'));

  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'organization-permissions.ejs'),
    {
      organizations: [{ id: 7, name: 'Organization A', organization_status: 'active' }],
      selectedOrganization: null,
      grants: [],
      organizationPermissionKeys: ORGANIZATION_PERMISSION_KEYS,
      permissionDetails: require('../config/permission-keys').PERMISSION_DETAILS,
      csrfToken: 'csrf-token',
    }
  );
  assert.match(html, /Select an organization/);
  assert.match(html, /Organization Permission Management/);
  assert.match(html, /name="organizationId"/);
  assert.match(html, /value="7"/);
});

test('organization grant administration displays only grants for the selected organization', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations ORDER BY name')) {
      return [[
        { id: 7, name: 'Organization A', organization_status: 'active' },
        { id: 8, name: 'Organization B', organization_status: 'active' },
      ]];
    }
    if (sql.includes('FROM organizations') && sql.includes('WHERE id = ?')) {
      return [[{ id: Number(params[0]), name: `Organization ${params[0]}`, organization_status: 'active' }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      assert.deepEqual(params, [7]);
      return [[{
        id: 12,
        organization_id: 7,
        permission_key: 'organization.event_view',
        effect: 'allow',
        expires_at: null,
        expires_at_input: null,
      }]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 1, accountStatus: 'active', roles: ['system_admin'], permissions: ['system.permission_manage'] };
    req.session = {};
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/admin', require('../routes/admin.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const response = await request(app)
    .get('/admin/organization-permissions?organizationId=7')
    .expect(200);
  assert.equal(response.body.view, 'admin/organization-permissions');
  assert.equal(response.body.locals.selectedOrganization.id, 7);
  assert.deepEqual(response.body.locals.grants.map((grant) => grant.organization_id), [7]);
});

test('grant creation records organization, actor, effect and audit in one transaction', async (t) => {
  const state = grantConnection();
  t.mock.method(pool, 'getConnection', async () => state.connection);

  const grantId = await createOrganizationPermissionGrant({
    organizationId: '7',
    actorId: 3,
    input: {
      permissionKey: 'organization.event_view',
      effect: 'allow',
      expiresAt: '2027-01-15T13:45',
    },
    ipAddress: '127.0.0.1',
  });

  const insert = state.statements.find(({ sql }) => sql.startsWith('INSERT INTO organization_permission_grants'));
  const audit = state.statements.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  assert.equal(grantId, 99);
  assert.deepEqual(insert.params, [7, 'organization.event_view', 'allow', '2027-01-15 13:45:00', 3, 3]);
  assert.equal(audit.params[0], 3);
  assert.equal(audit.params[1], 'admin.organization_permission_grant_created');
  assert.match(audit.params[4], /"organizationId":7/);
  assert.equal(state.committed(), true);
  assert.equal(state.rolledBack(), false);
});

test('grant update and revoke are constrained to the selected organization', async (t) => {
  const state = grantConnection({ organizationId: 8, grantId: 41 });
  const deleteState = grantConnection({ organizationId: 8, grantId: 41 });
  const updatedState = grantConnection({ organizationId: 8, grantId: 42 });
  const revokedState = grantConnection({ organizationId: 8, grantId: 43 });
  const states = [state, deleteState, updatedState, revokedState];
  t.mock.method(pool, 'getConnection', async () => states.shift().connection);

  await assert.rejects(
    updateOrganizationPermissionGrant({
      organizationId: 7,
      grantId: 41,
      actorId: 3,
      input: { permissionKey: 'organization.event_edit', effect: 'deny' },
    }),
    /Permission grant not found for this organization/
  );
  assert.equal(state.statements.some(({ sql }) => sql.startsWith('UPDATE organization_permission_grants')), false);
  assert.equal(state.committed(), false);
  assert.equal(state.rolledBack(), true);

  await assert.rejects(
    revokeOrganizationPermissionGrant({
      organizationId: 7,
      grantId: 41,
      actorId: 3,
    }),
    /Permission grant not found for this organization/
  );
  assert.equal(deleteState.statements.some(({ sql }) => sql.startsWith('DELETE FROM organization_permission_grants')), false);

  await updateOrganizationPermissionGrant({
    organizationId: 8,
    grantId: 42,
    actorId: 3,
    input: { permissionKey: 'organization.event_edit', effect: 'deny' },
  });
  const updateAudit = updatedState.statements.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  const updateDetails = JSON.parse(updateAudit.params[4]);
  assert.deepEqual(updateDetails.oldValue, {
    permissionKey: 'organization.event_view',
    effect: 'allow',
    expiresAt: null,
  });
  assert.deepEqual(updateDetails.newValue, {
    permissionKey: 'organization.event_edit',
    effect: 'deny',
    expiresAt: null,
  });
  assert.equal(updatedState.committed(), true);

  await revokeOrganizationPermissionGrant({
    organizationId: 8,
    grantId: 43,
    actorId: 3,
  });
  const revokeAudit = revokedState.statements.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  assert.equal(JSON.parse(revokeAudit.params[4]).organizationId, 8);
  assert.deepEqual(JSON.parse(revokeAudit.params[4]).oldValue, {
    permissionKey: 'organization.event_view',
    effect: 'allow',
    expiresAt: null,
  });
  assert.equal(revokedState.committed(), true);
});

test('organization permissions are isolated and an active deny overrides an allow', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organization_permission_grants')) {
      const organizationId = Number(params[0]);
      if (organizationId === 7) {
        return [[
          { permission_key: 'organization.event_view', effect: 'allow', expires_at: null },
          { permission_key: 'organization.event_view', effect: 'deny', expires_at: null },
        ]];
      }
      if (organizationId === 8) {
        return [[{ permission_key: 'organization.event_view', effect: 'allow', expires_at: null }]];
      }
      return [[]];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  assert.equal(await hasOrganizationPermission(pool, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), false);
  assert.equal(await hasOrganizationPermission(pool, {
    userId: 22,
    organizationId: 8,
    permissionKey: 'organization.event_view',
  }), true);
  assert.deepEqual(await getEffectiveOrganizationPermissions(pool, 22, 8), ['organization.event_view']);
  assert.equal(evaluateOrganizationPermission([
    { permission_key: 'organization.event_view', effect: 'allow', expires_at: null },
    { permission_key: 'organization.event_view', effect: 'deny', expires_at: null },
  ], 'organization.event_view'), false);
  assert.ok(calls.filter(({ sql }) => sql.includes('FROM organization_permission_grants'))
    .every(({ params }) => [7, 8].includes(Number(params[0]))));
});

test('active System Admin override remains effective despite an organization Deny grant', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }]];
    throw new Error(`System Admin override should not need grant lookup: ${sql}`);
  });
  assert.equal(await hasOrganizationPermission(pool, {
    userId: 1,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), true);
});

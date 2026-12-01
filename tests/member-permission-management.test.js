const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const {
  getEffectiveOrganizationPermissions,
} = require('../services/organization-authorization-policy');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');
const {
  saveMemberPermissions,
  MemberPermissionError,
} = require('../services/member-permission.service');

test('member permission effective resolution is isolated by organization membership', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organization_permission_grants')) {
      return [[
        { permission_key: 'organization.event_view', effect: 'allow', expires_at: null },
      ]];
    }
    if (sql.includes('FROM organization_members') && sql.includes('membership_status')) {
      return [[{ id: Number(params[0]) === 7 ? 71 : 81, membership_role: 'officer' }]];
    }
    if (sql.includes('FROM organization_year_catalog')) {
      return [[{ id: 2026, name: '2026-2027', is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: 3,
        position_title: 'Secretary',
        membership_role: 'officer',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_member_permission_overrides')) {
      if (Number(params[0]) === 71) {
        return [[{ permission_key: 'organization.event_edit', effect: 'allow', expires_at: null }]];
      }
      return [[{ permission_key: 'organization.event_edit', effect: 'deny', expires_at: null }]];
    }
    return [[]];
  });

  const alpha = await getEffectiveOrganizationPermissions(pool, 22, 7);
  const beta = await getEffectiveOrganizationPermissions(pool, 22, 8);
  assert.ok(alpha.includes('organization.event_edit'));
  assert.ok(!beta.includes('organization.event_edit'));
});

test('permission catalog contains explicit leadership document visibility without title-derived grants', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organization_permission_grants')) return [[]];
    if (sql.includes('FROM organization_members') && sql.includes('membership_status')) return [[{ id: 71 }]];
    if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
    return [[]];
  });

  const permissions = await getEffectiveOrganizationPermissions(pool, 22, 7);
  assert.ok(ORGANIZATION_PERMISSION_KEYS.includes('organization.document_leadership_view'));
  assert.deepEqual(permissions, []);
});

test('explicit denies override organization and membership allows', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organization_permission_grants')) {
      return [[
        { permission_key: 'organization.event_view', effect: 'allow', expires_at: null },
        { permission_key: 'organization.document_view', effect: 'deny', expires_at: null },
      ]];
    }
    if (sql.includes('FROM organization_members') && sql.includes('membership_status')) return [[{ id: 71 }]];
    if (sql.includes('FROM organization_member_permission_overrides')) {
      return [[
        { permission_key: 'organization.event_view', effect: 'deny', expires_at: null },
        { permission_key: 'organization.document_view', effect: 'allow', expires_at: null },
        { permission_key: 'organization.event_edit', effect: 'allow', expires_at: null },
      ]];
    }
    return [[]];
  });

  const permissions = await getEffectiveOrganizationPermissions(pool, 22, 7);
  assert.equal(permissions.includes('organization.event_view'), false);
  assert.equal(permissions.includes('organization.document_view'), false);
  assert.equal(permissions.includes('organization.event_edit'), true);
});

test('saving member permissions updates only the selected membership', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('SELECT om.id, om.organization_id, om.user_id')) {
        return [[{ id: 71, organization_id: 7, user_id: 22 }]];
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      return [{ affectedRows: 1 }];
    },
    async commit() {},
    async rollback() {},
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await saveMemberPermissions({
    organizationId: 7,
    membershipId: 71,
    actorId: 1,
    enabledPermissionKeys: ['organization.event_view', 'organization.event_edit'],
  });

  const deletes = statements.find(({ sql }) => sql.startsWith('DELETE FROM organization_member_permission_overrides'));
  assert.deepEqual(deletes.params, [71]);
  const inserts = statements.filter(({ sql }) => sql.includes('INSERT INTO organization_member_permission_overrides'));
  assert.equal(inserts.every(({ params }) => params[0] === 71), true);
  assert.ok(inserts.some(({ params }) => params[1] === 'organization.event_edit' && params[2] === 'allow'));
  assert.ok(inserts.some(({ params }) => params[1] === 'organization.event_delete' && params[2] === 'deny'));
});

test('leadership document permission requires the organization document-view permission', async () => {
  await assert.rejects(
    saveMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 1,
      enabledPermissionKeys: ['organization.document_leadership_view'],
    }),
    (error) => error instanceof MemberPermissionError && /requires organization\.document_view/.test(error.message),
  );
});

test('unauthorized users cannot open member permission routes', async (t) => {
  t.mock.method(pool, 'execute', async () => [[]]);
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 22, accountStatus: 'active', roles: ['student'], permissions: [] };
    req.session = {};
    res.renderPage = (view, locals) => res.status(200).json({ view, locals });
    next();
  });
  app.use('/admin', require('../routes/admin.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const response = await request(app)
    .get('/admin/organizations/7/members/71/permissions')
    .set('Accept', 'application/json');
  assert.equal(response.status, 403);
});

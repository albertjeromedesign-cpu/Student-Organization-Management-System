const assert = require('node:assert/strict');
const test = require('node:test');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');
const {
  getEffectiveOrganizationPermissions,
  hasActivePresidentAuthority,
  hasOrganizationPermission,
} = require('../services/organization-authorization-policy');

function createExecutor({
  isSystemAdmin = false,
  membership = true,
  grants = [],
  overrides = [],
  presidentAuthorities = [],
} = {}) {
  const statements = [];
  return {
    statements,
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) {
        return [isSystemAdmin ? [{ 1: 1 }] : []];
      }
      if (sql.includes('FROM organization_members om')) {
        assert.match(sql, /membership_status = 'active'/);
        assert.match(sql, /account_status = 'active'/);
        assert.match(sql, /organization_status = 'active'/);
        return [membership
          ? [typeof membership === 'object' ? membership : { id: 71 }]
          : []];
      }
      if (sql.includes('FROM organization_permission_grants')) {
        return [grants.filter((grant) => (
          Number(grant.organization_id) === Number(params[0])
          && (!params[1] || grant.permission_key === params[1])
        ))];
      }
      if (sql.includes('FROM organization_member_permission_overrides')) {
        const [membershipId, permissionKey] = params;
        return [overrides.filter((override) => (
          Number(override.membership_id) === Number(membershipId)
          && (!permissionKey || override.permission_key === permissionKey)
        ))];
      }
      if (sql.includes('FROM organization_president_authorities')) {
        const [organizationId, academicYearId, userId] = params.map(Number);
        return [presidentAuthorities.filter((authority) => (
          Number(authority.organization_id) === organizationId
          && Number(authority.academic_year_id) === academicYearId
          && Number(authority.user_id) === userId
          && authority.ended_at == null
          && authority.revoked_at == null
        ))];
      }
      return [[]];
    },
  };
}

test('legacy membership roles and position titles do not grant organization permissions', async () => {
  const executor = createExecutor({
    membership: {
      id: 71,
      membership_role: 'president',
      position_title: 'President',
    },
  });

  assert.equal(await hasOrganizationPermission(executor, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.membership_manage',
  }), false);
  assert.deepEqual(await getEffectiveOrganizationPermissions(executor, 22, 7), []);
  assert.ok(executor.statements.every(({ sql }) => !/membership_role|position_title/.test(sql)));
});

test('organization grants and overrides cannot authorize users without active membership', async () => {
  const executor = createExecutor({
    membership: false,
    grants: [{
      organization_id: 7,
      permission_key: 'organization.event_view',
      effect: 'allow',
    }],
    overrides: [{
      membership_id: 71,
      permission_key: 'organization.event_edit',
      effect: 'allow',
    }],
  });

  assert.equal(await hasOrganizationPermission(executor, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), false);
  assert.deepEqual(await getEffectiveOrganizationPermissions(executor, 22, 7), []);
  assert.equal(executor.statements.some(({ sql }) => (
    sql.includes('FROM organization_permission_grants')
    || sql.includes('FROM organization_member_permission_overrides')
  )), false);
});

test('active members receive organization-scoped grants and their membership overrides', async () => {
  const executor = createExecutor({
    grants: [
      { organization_id: 7, permission_key: 'organization.event_view', effect: 'allow' },
      { organization_id: 8, permission_key: 'organization.event_delete', effect: 'allow' },
    ],
    overrides: [{
      membership_id: 71,
      permission_key: 'organization.event_edit',
      effect: 'allow',
    }],
  });

  assert.equal(await hasOrganizationPermission(executor, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), true);
  const permissions = await getEffectiveOrganizationPermissions(executor, 22, 7);
  assert.ok(permissions.includes('organization.event_view'));
  assert.ok(permissions.includes('organization.event_edit'));
  assert.equal(permissions.includes('organization.event_delete'), false);
});

test('organization and member denies retain precedence over allows', async () => {
  const executor = createExecutor({
    grants: [
      { organization_id: 7, permission_key: 'organization.event_view', effect: 'allow' },
      { organization_id: 7, permission_key: 'organization.event_edit', effect: 'deny' },
    ],
    overrides: [
      { membership_id: 71, permission_key: 'organization.event_view', effect: 'deny' },
      { membership_id: 71, permission_key: 'organization.event_edit', effect: 'allow' },
    ],
  });

  assert.equal(await hasOrganizationPermission(executor, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), false);
  assert.equal(await hasOrganizationPermission(executor, {
    userId: 22,
    organizationId: 7,
    permissionKey: 'organization.event_edit',
  }), false);
  const permissions = await getEffectiveOrganizationPermissions(executor, 22, 7);
  assert.equal(permissions.includes('organization.event_view'), false);
  assert.equal(permissions.includes('organization.event_edit'), false);
});

test('active System Administrators retain the existing permission override', async () => {
  const executor = createExecutor({ isSystemAdmin: true, membership: false });

  assert.equal(await hasOrganizationPermission(executor, {
    userId: 1,
    organizationId: 7,
    permissionKey: 'organization.event_view',
  }), true);
  assert.deepEqual(
    await getEffectiveOrganizationPermissions(executor, 1, 7),
    [...ORGANIZATION_PERMISSION_KEYS]
  );
  assert.equal(executor.statements.some(({ sql }) => sql.includes('FROM organization_members om')), false);
});

test('President Authority lookup is explicit and scoped to organization and academic year', async () => {
  const executor = createExecutor({
    presidentAuthorities: [
      { id: 1, organization_id: 7, academic_year_id: 2026, user_id: 22 },
      { id: 2, organization_id: 8, academic_year_id: 2026, user_id: 22 },
      { id: 4, organization_id: 7, academic_year_id: 2026, user_id: 23 },
      {
        id: 5,
        organization_id: 7,
        academic_year_id: 2026,
        user_id: 22,
        ended_at: '2027-01-01 00:00:00',
      },
      {
        id: 6,
        organization_id: 7,
        academic_year_id: 2026,
        user_id: 22,
        revoked_at: '2026-10-01 00:00:00',
      },
    ],
  });

  assert.equal(await hasActivePresidentAuthority(executor, {
    userId: 22,
    organizationId: 7,
    academicYearId: 2026,
  }), true);
  assert.equal(await hasActivePresidentAuthority(executor, {
    userId: 22,
    organizationId: 7,
    academicYearId: 2025,
  }), false);
  assert.equal(await hasActivePresidentAuthority(executor, {
    userId: 22,
    organizationId: 8,
    academicYearId: 2026,
  }), true);
  assert.equal(await hasActivePresidentAuthority(executor, {
    userId: 22,
    organizationId: 9,
    academicYearId: 2026,
  }), false);
});

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const {
  getEffectiveOrganizationPermissions,
} = require('../services/organization-authorization-policy');
const {
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DETAILS,
} = require('../config/permission-keys');
const {
  saveMemberPermissions,
  getWorkspaceMemberPermissionPage,
  saveWorkspaceMemberPermissions,
  MemberPermissionError,
} = require('../services/member-permission.service');

function workspacePermissionQuery(sql, params, options, statements) {
  statements.push({ sql, params });
  if (sql.includes("r.name = 'system_admin'")) {
    return [options.systemAdminUserIds.includes(Number(params[0])) ? [{ 1: 1 }] : []];
  }
  if (sql.includes('SELECT academic_year_id')
    && sql.includes('FROM organization_year_catalog')
    && sql.includes('is_active = 1')) {
    return [options.activeYear
      ? [{ academic_year_id: options.activeAcademicYearId }]
      : []];
  }
  if (sql.includes('FROM organization_members om') && sql.includes('INNER JOIN organizations o')) {
    const [organizationId, userId] = params.map(Number);
    if (organizationId !== 7) return [[]];
    if (userId === options.actorId && options.actorActive) {
      return [[{ id: options.actorMembershipId }]];
    }
    if (userId === options.targetUserId && options.targetOrganizationId === organizationId) {
      return [[{ id: 71 }]];
    }
    return [[]];
  }
  if (sql.includes('FROM organization_year_catalog oy')) {
    return [options.activeYear
      ? [{ id: options.activeAcademicYearId, name: '2026-2027', is_active: 1 }]
      : []];
  }
  if (sql.includes('FROM organization_president_authorities')) {
    const [organizationId, academicYearId, userId] = params.map(Number);
    return [options.presidentAuthorities.filter((designation) => (
      Number(designation.organization_id) === organizationId
      && Number(designation.academic_year_id) === academicYearId
      && Number(designation.user_id) === userId
      && designation.ended_at == null
      && designation.revoked_at == null
    ))];
  }
  if (sql.includes('FROM organization_year_members target_assignment')) {
    return [options.targetAssigned ? [{ id: 71 }] : []];
  }
  if (sql.includes('FROM organization_year_members m')) {
    return [options.actorAssigned
      ? [{ id: 5, position_id: 3, position_title: 'Secretary', position_is_active: 1 }]
      : []];
  }
  if (sql.includes('FROM organization_permission_grants')) {
    return [options.actorHasPermission && options.permissionSource === 'grant'
      ? [{ permission_key: 'organization.membership_manage', effect: 'allow', expires_at: null }]
      : []];
  }
  if (sql.includes('FROM organization_member_permission_overrides')) {
    const membershipId = Number(params[0]);
    if (
      membershipId === options.actorMembershipId
      && options.actorHasPermission
      && options.permissionSource === 'override'
    ) {
      return [[{ permission_key: 'organization.membership_manage', effect: 'allow', expires_at: null }]];
    }
    if (sql.includes('SELECT effect') && membershipId === 71) {
      return [options.targetPermissions
        .filter((permission) => permission.permission_key === params[1])
        .map(({ effect }) => ({ effect }))];
    }
    if (membershipId === 71) return [options.targetPermissions];
    return [[]];
  }
  if (sql.includes('FROM organization_members')
    && sql.includes('WHERE organization_id = ? AND user_id = ?')) {
    const [organizationId, userId] = params.map(Number);
    if (organizationId !== 7) return [[]];
    if (userId === options.actorId && options.actorActive) return [[{ id: options.actorMembershipId }]];
    if (userId === options.targetUserId && options.targetOrganizationId === organizationId) {
      return [[{ id: 71 }]];
    }
    return [[]];
  }
  if (sql.includes('SELECT id, name, organization_status FROM organizations')) {
    return [[{ id: 7, name: 'CSPC Organization', organization_status: 'active' }]];
  }
  if (sql.includes('SELECT om.id AS membership_id, om.organization_id')) {
    const [membershipId, organizationId] = params.map(Number);
    return membershipId === 71 && organizationId === options.targetOrganizationId
      ? [[{
        membership_id: 71,
        organization_id: options.targetOrganizationId,
        membership_status: 'active',
        membership_role: options.targetMembershipRole,
        position_title: options.targetPositionTitle,
        user_id: options.targetUserId,
        email: 'officer@example.test',
        student_id: 'ORBIT-22',
        full_name: 'Selected Officer',
      }]]
      : [[]];
  }
  return [[]];
}

function workspacePermissionOptions(overrides = {}) {
  return {
    actorId: 5,
    actorMembershipId: 50,
    actorActive: true,
    actorAssigned: true,
    actorHasPermission: true,
    permissionSource: 'override',
    activeYear: true,
    activeAcademicYearId: 2026,
    targetOrganizationId: 7,
    targetUserId: 22,
    targetMembershipRole: 'officer',
    targetPositionTitle: 'Treasurer',
    targetAssigned: true,
    presidentAuthorities: [],
    targetPermissions: [
      { permission_key: 'organization.event_view', effect: 'allow', expires_at: null },
    ],
    systemAdminUserIds: [],
    ...overrides,
  };
}

function createWorkspacePermissionConnection(
  options = workspacePermissionOptions(),
  faults = {},
) {
  const statements = [];
  let transactionStatements = [];
  let committedStatements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    async beginTransaction() {
      transactionStatements = [];
    },
    async execute(sql, params = []) {
      if (sql.startsWith('DELETE FROM organization_member_permission_overrides')) {
        const statement = { sql, params };
        statements.push(statement);
        transactionStatements.push(statement);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO organization_member_permission_overrides')) {
        const statement = { sql, params };
        statements.push(statement);
        if (faults.failPermissionInsertKey === params[1]) {
          const error = new Error('Simulated permission override insert failure.');
          error.code = 'ER_TEST_PERMISSION_INSERT';
          throw error;
        }
        transactionStatements.push(statement);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        const statement = { sql, params };
        statements.push(statement);
        if (faults.failAuditInsert) {
          const error = new Error('Simulated audit insert failure.');
          error.code = 'ER_TEST_AUDIT_INSERT';
          throw error;
        }
        transactionStatements.push(statement);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('SELECT om.id, om.organization_id, om.user_id')) {
        statements.push({ sql, params });
        return options.targetOrganizationId === Number(params[1])
          ? [[{
            id: 71,
            organization_id: options.targetOrganizationId,
            user_id: options.targetUserId,
            membership_role: options.targetMembershipRole,
            position_title: options.targetPositionTitle,
          }]]
          : [[]];
      }
      return workspacePermissionQuery(sql, params, options, statements);
    },
    async commit() {
      committed = true;
      committedStatements = [...transactionStatements];
      const committedOverrides = committedStatements
        .filter(({ sql }) => sql.includes('INSERT INTO organization_member_permission_overrides'))
        .map(({ params }) => ({
          membership_id: Number(params[0]),
          permission_key: params[1],
          effect: params[2],
          expires_at: params[3],
        }));
      options.targetPermissions = committedOverrides
        .filter((override) => override.membership_id === 71);
      if (options.targetUserId === options.actorId) {
        const membershipManageOverride = committedOverrides.find((override) =>
          override.membership_id === options.actorMembershipId
          && override.permission_key === 'organization.membership_manage'
        );
        if (membershipManageOverride) {
          options.actorHasPermission = membershipManageOverride.effect === 'allow';
          options.permissionSource = 'override';
        }
      }
    },
    async rollback() {
      rolledBack = true;
      transactionStatements = [];
    },
    release() {},
  };
  return {
    connection,
    statements,
    wasCommitted: () => committed,
    wasRolledBack: () => rolledBack,
    committedOverrides: () => committedStatements
      .filter(({ sql }) => sql.includes('INSERT INTO organization_member_permission_overrides'))
      .map(({ params }) => ({
        membership_id: Number(params[0]),
        permission_key: params[1],
        effect: params[2],
        expires_at: params[3],
      })),
  };
}

test('member permissions page renders every permission once in a labeled category', async () => {
  const ejs = require('ejs');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'member-permissions.ejs'),
    {
      organization: { id: 7, name: 'CSPC Organization' },
      member: {
        membership_id: 71,
        full_name: 'Taylor Student',
        email: 'taylor@example.test',
        position_title: 'Secretary',
      },
      csrfToken: 'test-token',
      permissionKeys: ORGANIZATION_PERMISSION_KEYS,
      permissionDetails: PERMISSION_DETAILS,
      effectivePermissions: ['organization.membership_manage', 'organization.event_view'],
    },
  );
  const groups = [...html.matchAll(
    /<section\s+class="admin-member-permission-category"\s+data-permission-category="([^"]+)"\s+aria-labelledby="[^"]+">([\s\S]*?)<\/section>/g,
  )];
  const expectedGroups = {
    membership: ['organization.membership_manage'],
    branding: ['organization.branding_manage'],
    minutes: ['organization.minutes_view', 'organization.minutes_manage'],
    documents: [
      'organization.document_view',
      'organization.document_leadership_view',
      'organization.document_upload',
      'organization.document_manage',
    ],
    events: [
      'organization.event_view',
      'organization.event_create',
      'organization.event_edit',
      'organization.event_delete',
      'organization.event_submit',
      'organization.event_cancel',
      'organization.event_attendance_manage',
    ],
  };
  const displayedKeys = [];
  for (const [, category, contents] of groups) {
    const keys = [...contents.matchAll(/name="permissions" value="([^"]+)"/g)]
      .map((match) => match[1]);
    assert.deepEqual(keys, expectedGroups[category]);
    displayedKeys.push(...keys);
    assert.match(contents, /<h2 class="admin-member-permission-category__title"/);
  }
  assert.deepEqual([...displayedKeys].sort(), [...ORGANIZATION_PERMISSION_KEYS].sort());
  assert.equal(new Set(displayedKeys).size, ORGANIZATION_PERMISSION_KEYS.length);

  const rows = [...html.matchAll(
    /<label class="admin-member-permission-option">([\s\S]*?)<\/label>/g,
  )].map((match) => match[1]);
  assert.equal(rows.length, ORGANIZATION_PERMISSION_KEYS.length);
  for (const row of rows) {
    const permissionKey = row.match(/name="permissions" value="([^"]+)"/)[1];
    assert.ok(row.includes(`<strong>${PERMISSION_DETAILS[permissionKey].label}</strong>`));
    assert.ok(row.includes(`<small>${PERMISSION_DETAILS[permissionKey].description}</small>`));
    assert.doesNotMatch(row, /<code>/);
  }
  const visibleMarkup = html.replace(/<input\b[^>]*>/g, '');
  for (const permissionKey of ORGANIZATION_PERMISSION_KEYS) {
    assert.ok(!visibleMarkup.includes(permissionKey), `${permissionKey} should only be submitted, not displayed`);
  }
  assert.match(html, /method="POST"\s+action="\/admin\/organizations\/7\/members\/71\/permissions"/);
  assert.match(html, /name="permissions" value="organization\.membership_manage" checked/);
  assert.match(html, /name="permissions" value="organization\.event_view" checked/);

  const workspaceHtml = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'member-permissions.ejs'),
    {
      organization: { id: 7, name: 'CSPC Organization' },
      member: {
        membership_id: 71,
        full_name: 'Taylor Student',
        email: 'taylor@example.test',
        position_title: 'Secretary',
      },
      csrfToken: 'test-token',
      permissionKeys: ORGANIZATION_PERMISSION_KEYS,
      permissionDetails: PERMISSION_DETAILS,
      effectivePermissions: [],
      membersReturnHref: '/organizations/7/members',
      permissionFormAction: '/organizations/7/members/71/permissions',
    },
  );
  assert.match(workspaceHtml, /href="\/organizations\/7\/members">Back to members/);
  assert.match(workspaceHtml, /method="POST"\s+action="\/organizations\/7\/members\/71\/permissions"/);
});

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

test('legacy President roles and titles do not block workspace permission management', async (t) => {
  const options = workspacePermissionOptions({
    targetMembershipRole: 'president',
    targetPositionTitle: 'SSC President',
  });
  const reads = [];
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, reads));

  const page = await getWorkspaceMemberPermissionPage(7, 71, 5, 2026);
  assert.equal(page.member.membership_id, 71);
  assert.equal(page.member.user_id, 22);
  assert.equal(page.isSelfTarget, false);
  assert.equal(page.isPresident, false);
  assert.ok(page.effectivePermissions.includes('organization.event_view'));

  const fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await saveWorkspaceMemberPermissions({
    organizationId: 7,
    membershipId: 71,
    actorId: 5,
    academicYearId: 2026,
    enabledPermissionKeys: ['organization.event_view'],
  });

  const deletes = fixture.statements.filter(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides'));
  const inserts = fixture.statements.filter(({ sql }) =>
    sql.includes('INSERT INTO organization_member_permission_overrides'));
  assert.deepEqual(deletes.map(({ params }) => params[0]), [71]);
  assert.equal(inserts.length, ORGANIZATION_PERMISSION_KEYS.length);
  assert.ok(inserts.every(({ params }) => params[0] === 71));
  assert.ok(inserts.some(({ params }) => (
    params[1] === 'organization.event_view' && params[2] === 'allow'
  )));
  assert.ok(inserts.some(({ params }) => (
    params[1] === 'organization.event_edit' && params[2] === 'deny'
  )));
  assert.ok(fixture.statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
  assert.equal(fixture.statements.some(({ sql }) => /user_permissions|system_permission/i.test(sql)), false);
  assert.equal(fixture.wasCommitted(), true);
});

test('ordinary workspace members can save their own permissions and lose access after revoking membership management', async (t) => {
  const options = workspacePermissionOptions({
    targetUserId: 5,
    actorMembershipId: 71,
  });
  const fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  const result = await saveWorkspaceMemberPermissions({
    organizationId: 7,
    membershipId: 71,
    actorId: 5,
    academicYearId: 2026,
    enabledPermissionKeys: ['organization.event_view', 'organization.event_edit'],
  });

  assert.deepEqual(result, { isSelfTarget: true });
  assert.equal(fixture.wasCommitted(), true);
  assert.deepEqual(
    fixture.committedOverrides()
      .filter(({ permission_key }) => [
        'organization.membership_manage',
        'organization.event_view',
        'organization.event_edit',
        'organization.event_delete',
      ].includes(permission_key))
      .map(({ permission_key, effect }) => [permission_key, effect]),
    [
      ['organization.membership_manage', 'deny'],
      ['organization.event_view', 'allow'],
      ['organization.event_edit', 'allow'],
      ['organization.event_delete', 'deny'],
    ],
  );
  assert.equal(options.actorHasPermission, false);
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, []));
  await assert.rejects(
    getWorkspaceMemberPermissionPage(7, 71, 5, 2026),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
});

test('permission override insert failure rolls back without committing partial changes', async (t) => {
  const options = workspacePermissionOptions({
    targetUserId: 5,
    actorMembershipId: 71,
  });
  const fixture = createWorkspacePermissionConnection(options, {
    failPermissionInsertKey: 'organization.event_view',
  });
  const diagnostics = [];
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  t.mock.method(console, 'error', (...args) => diagnostics.push(args));

  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error.code === 'ER_TEST_PERMISSION_INSERT',
  );

  assert.equal(fixture.wasRolledBack(), true);
  assert.equal(fixture.wasCommitted(), false);
  assert.deepEqual(fixture.committedOverrides(), []);
  assert.equal(fixture.statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')), false);
  assert.ok(diagnostics.some(([message, details]) => (
    message === '[member-permissions] Permission save transaction failed.'
    && details.stage === 'insert_overrides'
    && details.errorCode === 'ER_TEST_PERMISSION_INSERT'
  )));
});

test('audit insert failure rolls back permission overrides before commit', async (t) => {
  const options = workspacePermissionOptions({
    targetUserId: 5,
    actorMembershipId: 71,
  });
  const fixture = createWorkspacePermissionConnection(options, {
    failAuditInsert: true,
  });
  const diagnostics = [];
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  t.mock.method(console, 'error', (...args) => diagnostics.push(args));

  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error.code === 'ER_TEST_AUDIT_INSERT',
  );

  assert.equal(fixture.wasRolledBack(), true);
  assert.equal(fixture.wasCommitted(), false);
  assert.deepEqual(fixture.committedOverrides(), []);
  assert.ok(diagnostics.some(([message, details]) => (
    message === '[member-permissions] Permission save transaction failed.'
    && details.stage === 'write_audit'
    && details.errorCode === 'ER_TEST_AUDIT_INSERT'
  )));
});

test('workspace permission access requires an active member, current-year assignment, and membership permission', async (t) => {
  for (const options of [
    workspacePermissionOptions({ actorActive: false }),
    workspacePermissionOptions({ actorAssigned: false }),
    workspacePermissionOptions({ activeYear: false }),
    workspacePermissionOptions({ actorHasPermission: false }),
  ]) {
    const statements = [];
    t.mock.method(pool, 'execute', async (sql, params = []) =>
      workspacePermissionQuery(sql, params, options, statements));
    await assert.rejects(
      getWorkspaceMemberPermissionPage(7, 71, options.actorId, 2026),
      (error) => error instanceof MemberPermissionError && error.status === 403,
    );
    assert.equal(statements.some(({ sql }) => sql.includes('SELECT om.id AS membership_id')), false);
    t.mock.restoreAll();
  }
});

test('workspace permission GET and POST reject a historical Academic Year context', async (t) => {
  const options = workspacePermissionOptions();
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, []));
  await assert.rejects(
    getWorkspaceMemberPermissionPage(7, 71, 5, 2025),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  t.mock.restoreAll();

  const fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2025,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
});

test('workspace permission GET and POST require a target assignment in the active Academic Year', async (t) => {
  const options = workspacePermissionOptions({ targetAssigned: false });
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, []));
  await assert.rejects(
    getWorkspaceMemberPermissionPage(7, 71, 5, 2026),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  t.mock.restoreAll();

  const fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
});

test('workspace permission access protects only explicitly designated Presidents and System Administrators', async (t) => {
  for (const { options, status } of [
    { options: workspacePermissionOptions({ targetOrganizationId: 8 }), status: 404 },
    {
      options: workspacePermissionOptions({
        presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 22 }],
      }),
      status: 403,
    },
    {
      options: workspacePermissionOptions({ systemAdminUserIds: [22] }),
      status: 403,
    },
  ]) {
    const statements = [];
    t.mock.method(pool, 'execute', async (sql, params = []) =>
      workspacePermissionQuery(sql, params, options, statements));
    await assert.rejects(
      getWorkspaceMemberPermissionPage(7, 71, options.actorId, 2026),
      (error) => error instanceof MemberPermissionError && error.status === status,
    );
    t.mock.restoreAll();
  }

  const legacyOnlyCases = [
    workspacePermissionOptions({
      targetPositionTitle: 'SSC President',
      targetMembershipRole: 'officer',
    }),
    workspacePermissionOptions({
      targetPositionTitle: 'Treasurer',
      targetMembershipRole: 'president',
    }),
    workspacePermissionOptions({
      presidentAuthorities: [{ organization_id: 8, academic_year_id: 2026, user_id: 22 }],
    }),
    workspacePermissionOptions({
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2025, user_id: 22 }],
    }),
    workspacePermissionOptions({
      presidentAuthorities: [{
        organization_id: 7, academic_year_id: 2026, user_id: 22, ended_at: '2027-01-01 00:00:00',
      }],
    }),
    workspacePermissionOptions({
      presidentAuthorities: [{
        organization_id: 7, academic_year_id: 2026, user_id: 22, revoked_at: '2026-10-01 00:00:00',
      }],
    }),
    workspacePermissionOptions({
      activeAcademicYearId: 2027,
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 22 }],
    }),
  ];
  for (const options of legacyOnlyCases) {
    t.mock.method(pool, 'execute', async (sql, params = []) =>
      workspacePermissionQuery(sql, params, options, []));
    const page = await getWorkspaceMemberPermissionPage(
      7,
      71,
      5,
      options.activeAcademicYearId,
    );
    assert.equal(page.isPresident, false);
    t.mock.restoreAll();
  }
});

test('workspace permission managers can edit their own permission page', async (t) => {
  const options = workspacePermissionOptions({ targetUserId: 5, actorMembershipId: 71 });
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, statements));
  const controller = require('../controllers/admin-member-permissions.controller');
  let pageLocals;
  await controller.showWorkspaceMemberPermissions(
    {
      currentOrganization: { id: 7 },
      currentUser: { id: 5 },
      params: { membershipId: '71' },
      query: {
        academicYearId: '2026',
        returnTo: '/organizations/7/members?academicYearId=2026&keyword=Current',
      },
    },
    {
      renderPage(view, locals) {
        assert.equal(view, 'admin/member-permissions');
        pageLocals = locals;
      },
    },
    (error) => { throw error; },
  );

  assert.equal(pageLocals.member.user_id, 5);
  assert.equal(pageLocals.isSelfTarget, true);
  assert.equal(pageLocals.readOnly, false);
  assert.equal(
    pageLocals.membersReturnHref,
    '/organizations/7/members?academicYearId=2026&keyword=Current',
  );
  assert.match(pageLocals.permissionFormAction, /academicYearId=2026/);
  assert.match(pageLocals.permissionFormAction, /returnTo=%2Forganizations%2F7%2Fmembers%3FacademicYearId%3D2026%26keyword%3DCurrent(?:&|$)/);
  assert.ok(pageLocals.extraScripts.includes('/js/admin-member-permissions.js'));

  const ejs = require('ejs');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'member-permissions.ejs'),
    {
      ...pageLocals,
      csrfToken: 'test-token',
    },
  );
  assert.equal(
    [...html.matchAll(/<input type="checkbox" name="permissions" value="[^"]+"[^>]*disabled>/g)].length,
    0,
  );
  assert.match(html, /data-self-permission-form="true"/);
  assert.match(html, /data-self-permission-warning/);
  assert.match(html, /If you confirm, saving will immediately remove your ability to manage organization membership and permissions/);
  assert.match(html, /data-member-permission-submit|>Save Changes</);
});

test('a President can only view their workspace permission page read-only', async (t) => {
  const options = workspacePermissionOptions({
    targetUserId: 5,
    actorMembershipId: 71,
    targetMembershipRole: 'officer',
    targetPositionTitle: 'SSC President',
    actorHasPermission: false,
    presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 5 }],
  });
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, []));
  const controller = require('../controllers/admin-member-permissions.controller');
  let pageLocals;
  await controller.showWorkspaceMemberPermissions(
    {
      currentOrganization: { id: 7 },
      currentUser: { id: 5 },
      params: { membershipId: '71' },
      query: { academicYearId: '2026' },
    },
    {
      renderPage(view, locals) { pageLocals = locals; },
    },
    (error) => { throw error; },
  );

  assert.equal(pageLocals.isPresident, true);
  assert.equal(pageLocals.readOnly, true);
  assert.deepEqual(pageLocals.extraScripts, []);
  const ejs = require('ejs');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'member-permissions.ejs'),
    { ...pageLocals, csrfToken: 'test-token' },
  );
  assert.equal(
    [...html.matchAll(/<input type="checkbox" name="permissions" value="[^"]+"[^>]*disabled>/g)].length,
    ORGANIZATION_PERMISSION_KEYS.length,
  );
  assert.match(html, /Only a System Administrator may change the organization President’s permissions/);
  assert.doesNotMatch(html, /data-member-permission-submit|data-unsaved-permission-dialog|data-self-permission-warning/);
});

test('President Authority permits peer permission delegation but rejects self permission changes', async (t) => {
  const presidentAuthority = {
    organization_id: 7,
    academic_year_id: 2026,
    user_id: 5,
  };
  let options = workspacePermissionOptions({
    actorHasPermission: false,
    presidentAuthorities: [presidentAuthority],
  });
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, []));
  const page = await getWorkspaceMemberPermissionPage(7, 71, 5, 2026);
  assert.equal(page.isPresident, false);
  assert.equal(page.isSelfTarget, false);
  const presidentPermissions = await getEffectiveOrganizationPermissions(pool, 5, 7);
  assert.deepEqual(presidentPermissions, [...ORGANIZATION_PERMISSION_KEYS]);
  t.mock.restoreAll();

  let fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await saveWorkspaceMemberPermissions({
    organizationId: 7,
    membershipId: 71,
    actorId: 5,
    academicYearId: 2026,
    enabledPermissionKeys: ['organization.event_view'],
  });
  assert.equal(fixture.wasCommitted(), true);
  t.mock.restoreAll();

  options = workspacePermissionOptions({
    actorHasPermission: false,
    targetUserId: 5,
    actorMembershipId: 71,
    presidentAuthorities: [presidentAuthority],
  });
  fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError
      && error.status === 403
      && /cannot change your own delegated permissions/i.test(error.message),
  );
  assert.equal(fixture.wasRolledBack(), true);
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
});

test('President Authority from another academic year cannot authorize current-year delegation', async (t) => {
  const options = workspacePermissionOptions({
    actorHasPermission: false,
    presidentAuthorities: [{
      organization_id: 7,
      academic_year_id: 2025,
      user_id: 5,
    }],
  });
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) =>
    workspacePermissionQuery(sql, params, options, statements));

  await assert.rejects(
    getWorkspaceMemberPermissionPage(7, 71, 5, 2026),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.ok(statements.some(({ sql, params }) => (
    sql.includes('FROM organization_president_authorities')
    && params[0] === 7
    && params[1] === 2026
    && params[2] === 5
  )));
  assert.equal(statements.some(({ sql }) => sql.includes('SELECT om.id AS membership_id')), false);
});

test('workspace permission saves reject President, System Administrator, and system-wide permission changes', async (t) => {
  let options = workspacePermissionOptions({ actorHasPermission: false });
  let fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
  t.mock.restoreAll();

  options = workspacePermissionOptions({ actorAssigned: false });
  fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
  t.mock.restoreAll();

  for (const targetUserId of [5, 22]) {
    options = workspacePermissionOptions({
      targetUserId,
      targetMembershipRole: 'officer',
      targetPositionTitle: 'SSC President',
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: targetUserId }],
    });
    fixture = createWorkspacePermissionConnection(options);
    t.mock.method(pool, 'getConnection', async () => fixture.connection);
    await assert.rejects(
      saveWorkspaceMemberPermissions({
        organizationId: 7,
        membershipId: 71,
        actorId: 5,
        academicYearId: 2026,
        enabledPermissionKeys: ['organization.event_view'],
      }),
      (error) => error instanceof MemberPermissionError && error.status === 403,
    );
    assert.equal(fixture.statements.some(({ sql }) =>
      sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
    t.mock.restoreAll();
  }

  options = workspacePermissionOptions({ systemAdminUserIds: [22] });
  fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
  t.mock.restoreAll();

  options = workspacePermissionOptions({ targetOrganizationId: 8 });
  fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['organization.event_view'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 404,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    sql.startsWith('DELETE FROM organization_member_permission_overrides')), false);
  t.mock.restoreAll();

  await assert.rejects(
    saveWorkspaceMemberPermissions({
      organizationId: 7,
      membershipId: 71,
      actorId: 5,
      academicYearId: 2026,
      enabledPermissionKeys: ['system.permission_manage'],
    }),
    (error) => error instanceof MemberPermissionError && error.status === 400,
  );
  assert.equal(fixture.statements.some(({ sql }) =>
    /user_permissions|system_permission/i.test(sql)), false);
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
    req.currentUser = {
      id: 22,
      accountStatus: 'active',
      roles: ['student'],
      permissions: ['organization.membership_manage'],
    };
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
  const deniedAdminSave = await request(app)
    .post('/admin/organizations/7/members/71/permissions')
    .set('Accept', 'application/json')
    .type('form')
    .send({ permissions: 'organization.event_view' });
  assert.equal(deniedAdminSave.status, 403);

  const workspaceRoutes = require('../routes/organization-workspace.routes');
  const routes = workspaceRoutes.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route);
  const workspacePermissionRoutes = routes.filter((route) => (
    route.path === '/:organizationId/members/:membershipId/permissions'
  ));
  assert.equal(workspacePermissionRoutes.length, 2);
  let workspacePermissions = [];
  const workspaceApp = express();
  workspaceApp.use((req, res, next) => {
    req.currentUser = { id: 22, accountStatus: 'active', roles: ['student'], permissions: [] };
    req.currentOrganization = { id: 7 };
    req.currentOrganizationPermissions = workspacePermissions;
    next();
  });
  const getPermissionCheck = workspacePermissionRoutes
    .find((route) => route.methods.get).stack[0].handle;
  const postPermissionCheck = workspacePermissionRoutes
    .find((route) => route.methods.post).stack[0].handle;
  workspaceApp.get(
    '/organizations/:organizationId/members/:membershipId/permissions',
    getPermissionCheck,
    (req, res) => res.send('allowed'),
  );
  workspaceApp.post(
    '/organizations/:organizationId/members/:membershipId/permissions',
    postPermissionCheck,
    (req, res) => res.send('allowed'),
  );
  workspaceApp.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));
  const deniedWorkspaceGet = await request(workspaceApp)
    .get('/organizations/7/members/71/permissions');
  const deniedWorkspacePost = await request(workspaceApp)
    .post('/organizations/7/members/71/permissions');
  assert.equal(deniedWorkspaceGet.status, 403);
  assert.equal(deniedWorkspacePost.status, 403);

  workspacePermissions = ['organization.membership_manage'];
  const allowedWorkspaceGet = await request(workspaceApp)
    .get('/organizations/7/members/71/permissions');
  const allowedWorkspacePost = await request(workspaceApp)
    .post('/organizations/7/members/71/permissions');
  assert.equal(allowedWorkspaceGet.status, 200);
  assert.equal(allowedWorkspacePost.status, 200);
});

test('System Administrator can still manage a President through the existing Admin workflow', async (t) => {
  const options = workspacePermissionOptions({
    targetUserId: 22,
    targetMembershipRole: 'officer',
    targetPositionTitle: 'SSC President',
    presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 22 }],
  });
  const fixture = createWorkspacePermissionConnection(options);
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = {
      id: 1,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
    };
    req.session = {};
    next();
  });
  app.use('/admin', require('../routes/admin.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const response = await request(app)
    .post('/admin/organizations/7/members/71/permissions')
    .type('form')
    .send({ permissions: 'organization.event_view' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/admin/organizations/7/members/71/permissions');
  assert.equal(fixture.wasCommitted(), true);
  assert.ok(fixture.statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
});

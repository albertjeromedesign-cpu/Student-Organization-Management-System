const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const directoryService = require('../services/organization-academic-year.service');
const adminController = require('../controllers/admin.controller');

const root = path.join(__dirname, '..');

function createActivationHarness(initialState) {
  const state = {
    ...initialState,
    memberships: initialState.memberships.map((membership) => ({ ...membership })),
    assignments: initialState.assignments.map((assignment) => ({ ...assignment })),
    otherActiveMemberships: initialState.otherActiveMemberships.map((membership) => ({ ...membership })),
    roles: Object.fromEntries(
      Object.entries(initialState.roles).map(([userId, roleNames]) => [userId, [...roleNames]]),
    ),
  };
  let transactionSnapshot;
  const statements = [];
  const connection = {
    async beginTransaction() {
      transactionSnapshot = JSON.parse(JSON.stringify(state));
      statements.push({ sql: 'BEGIN', params: [] });
    },
    async commit() {
      statements.push({ sql: 'COMMIT', params: [] });
      transactionSnapshot = null;
    },
    async rollback() {
      statements.push({ sql: 'ROLLBACK', params: [] });
      Object.assign(state, transactionSnapshot);
      transactionSnapshot = null;
    },
    release() {},
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (state.failRoleSync && sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) {
        throw new Error('Role synchronization failed.');
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 99 }, []];
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('FROM organization_year_catalog oy') && sql.includes('academic_year_id = ?')) {
        const academicYearId = Number(params[1]);
        return [[{
          organization_year_id: academicYearId + 100,
          academic_year_id: academicYearId,
          is_active: state.activeYearId === academicYearId ? 1 : 0,
          name: `${academicYearId}-${academicYearId + 1}`,
        }], []];
      }
      if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
        return [[{
          academic_year_id: state.activeYearId,
          name: `${state.activeYearId}-${state.activeYearId + 1}`,
        }], []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 0')) {
        state.activeYearId = null;
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 1')) {
        state.activeYearId = Number(params[2]);
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT academic_year_id') && sql.includes('FROM organization_year_catalog')) {
        return [[{ academic_year_id: state.activeYearId }], []];
      }
      if (sql.includes('FROM organization_year_members m')) {
        const yearIds = params.slice(1).map(Number);
        const rows = state.assignments
          .filter((assignment) => yearIds.includes(assignment.academicYearId))
          .filter((assignment) => assignment.positionActive)
          .map((assignment) => ({
            user_id: assignment.userId,
            academic_year_id: assignment.academicYearId,
          }))
          .sort((a, b) => a.user_id - b.user_id || b.academic_year_id - a.academic_year_id);
        return [rows, []];
      }
      if (sql.includes('SELECT id FROM users')) {
        return [params.map((id) => ({ id })), []];
      }
      if (sql.includes('FROM organization_members') && sql.includes('academic_year_deactivated_id')) {
        const [organizationId, ...userIds] = params.map(Number);
        return [
          state.memberships
            .filter((membership) => (
              membership.organizationId === organizationId && userIds.includes(membership.userId)
            ))
            .map((membership) => ({
              id: membership.id,
              user_id: membership.userId,
              membership_status: membership.status,
              academic_year_deactivated_id: membership.academicYearDeactivatedId,
            })),
          [],
        ];
      }
      if (sql.includes('SELECT id FROM roles WHERE name =')) return [[{ id: 9 }], []];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) {
        const userId = Number(params[0]);
        const hasActiveMembership = state.memberships.some((membership) => (
          membership.userId === userId && membership.status === 'active'
        )) || state.otherActiveMemberships.some((membership) => membership.userId === userId);
        return [hasActiveMembership ? [{ 1: 1 }] : [], []];
      }
      if (sql.startsWith('INSERT IGNORE INTO user_roles')) {
        const [userId] = params.map(Number);
        const roleNames = state.roles[userId] || (state.roles[userId] = []);
        if (!roleNames.includes('organization_member')) roleNames.push('organization_member');
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('DELETE ur FROM user_roles')) {
        const userId = Number(params[0]);
        state.roles[userId] = (state.roles[userId] || []).filter((roleName) => roleName !== 'organization_member');
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('UPDATE organization_members')) {
        let membershipId;
        if (sql.includes("SET membership_status = 'inactive'")) {
          membershipId = Number(params[1]);
        } else if (sql.includes("SET membership_status = 'active'")) {
          membershipId = Number(params[0]);
        } else if (sql.includes('membership_status = ?')) {
          membershipId = Number(params[params.length - 2]);
        } else {
          membershipId = Number(params[0]);
        }
        const membership = state.memberships.find((row) => row.id === membershipId);
        if (!membership) throw new Error('Membership not found in test harness.');
        if (sql.includes("SET membership_status = 'inactive'")) {
          membership.status = 'inactive';
          membership.academicYearDeactivatedId = Number(params[0]);
        } else if (sql.includes("SET membership_status = 'active'")) {
          membership.status = 'active';
          membership.academicYearDeactivatedId = null;
        } else if (sql.includes('academic_year_deactivated_id = NULL')) {
          membership.academicYearDeactivatedId = null;
          if (sql.includes('membership_status = ?')) membership.status = params[0];
        }
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT user_id FROM organization_members')) {
        const membershipId = Number(params[0]);
        const membership = state.memberships.find((row) => row.id === membershipId);
        return [membership ? [{ user_id: membership.userId }] : [], []];
      }
      throw new Error(`Unexpected activation query: ${sql}`);
    },
  };
  return { connection, state, statements };
}

test('ambiguous active-year data fails closed for current-year authorization', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    assert.match(sql, /WHERE oy\.organization_id = \? AND oy\.is_active = 1/);
    assert.match(sql, /LIMIT 2/);
    return [[
      { id: 12, name: '2026-2027', is_active: 1 },
      { id: 13, name: '2027-2028', is_active: 1 },
    ], []];
  });

  assert.equal(await directoryService.getCurrentOrganizationYear(7), null);
});

test('activating a year serializes by organization, replaces all active flags, and audits the transition', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {
      statements.push({ sql: 'BEGIN', params: [] });
    },
    async commit() {
      statements.push({ sql: 'COMMIT', params: [] });
    },
    async rollback() {
      statements.push({ sql: 'ROLLBACK', params: [] });
    },
    release() {},
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 99 }, []];
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('academic_year_id = ?') && sql.includes('FROM organization_year_catalog oy')) {
        return [[{
          organization_year_id: 31,
          academic_year_id: 12,
          is_active: 1,
          name: '2026-2027',
        }], []];
      }
      if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
        return [[
          { academic_year_id: 13, name: '2027-2028' },
          { academic_year_id: 12, name: '2026-2027' },
        ], []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 0')) {
        return [{ affectedRows: 2 }, []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 1')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT academic_year_id') && sql.includes('FROM organization_year_catalog')) {
        return [[{ academic_year_id: 12 }], []];
      }
      if (sql.includes('FROM organization_year_members m')) return [[], []];
      throw new Error(`Unexpected activation query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await directoryService.activateOrganizationAcademicYear({
    organizationId: 7,
    academicYearId: 12,
    actorId: 5,
    ipAddress: '127.0.0.1',
  });

  assert.equal(result.changed, true);
  assert.equal(result.organizationId, 7);
  assert.equal(result.academicYearId, 12);
  assert.deepEqual(result.previousActiveAcademicYears, [
    { id: 13, name: '2027-2028' },
    { id: 12, name: '2026-2027' },
  ]);
  assert.match(statements[1].sql, /FROM organizations WHERE id = \? LIMIT 1 FOR UPDATE/);
  const deactivateIndex = statements.findIndex(({ sql }) => sql.includes('SET is_active = 0'));
  const activateIndex = statements.findIndex(({ sql }) => sql.includes('SET is_active = 1'));
  const auditIndex = statements.findIndex(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  const commitIndex = statements.findIndex(({ sql }) => sql === 'COMMIT');
  assert.ok(deactivateIndex > 0 && activateIndex > deactivateIndex);
  assert.ok(auditIndex > activateIndex && commitIndex > auditIndex);
  assert.deepEqual(statements[deactivateIndex].params, [5, 7]);
  assert.deepEqual(statements[activateIndex].params, [5, 7, 12]);
  assert.equal(statements[auditIndex].params[0], 5);
  assert.equal(statements[auditIndex].params[1], 'organization.academic_year_activated');
  assert.deepEqual(JSON.parse(statements[auditIndex].params[4]), {
    organizationId: 7,
    previousActiveAcademicYears: [
      { id: 13, name: '2027-2028' },
      { id: 12, name: '2026-2027' },
    ],
    academicYearId: 12,
    academicYearName: '2026-2027',
    membershipChanges: { deactivatedUserIds: [], restoredUserIds: [] },
  });
});

test('academic-year changes deactivate and restore memberships without undoing manual revocation', async (t) => {
  const harness = createActivationHarness({
    activeYearId: 12,
    assignments: [
      { userId: 1, academicYearId: 12, positionActive: true },
      { userId: 2, academicYearId: 12, positionActive: true },
      { userId: 3, academicYearId: 12, positionActive: true },
      { userId: 3, academicYearId: 13, positionActive: true },
      { userId: 4, academicYearId: 13, positionActive: true },
      { userId: 5, academicYearId: 13, positionActive: true },
      { userId: 6, academicYearId: 13, positionActive: true },
    ],
    memberships: [
      { id: 101, organizationId: 7, userId: 1, status: 'active', academicYearDeactivatedId: null },
      { id: 102, organizationId: 7, userId: 2, status: 'active', academicYearDeactivatedId: null },
      { id: 103, organizationId: 7, userId: 3, status: 'active', academicYearDeactivatedId: null },
      { id: 104, organizationId: 7, userId: 4, status: 'inactive', academicYearDeactivatedId: 13 },
      { id: 105, organizationId: 7, userId: 5, status: 'inactive', academicYearDeactivatedId: null },
      { id: 106, organizationId: 7, userId: 6, status: 'inactive', academicYearDeactivatedId: 13 },
    ],
    otherActiveMemberships: [{ organizationId: 8, userId: 2 }],
    roles: {
      1: ['organization_member', 'system_admin', 'event_manager'],
      2: ['organization_member'],
      3: ['organization_member'],
      5: ['organization_member'],
      6: ['organization_member'],
    },
  });
  t.mock.method(pool, 'getConnection', async () => harness.connection);

  const response = { redirectUrl: null, redirect(url) { this.redirectUrl = url; } };
  let nextError;
  await adminController.updateMembership({
    params: { orgId: '7', membershipId: '106' },
    body: { status: 'inactive' },
    currentUser: { id: 90 },
    session: {},
  }, response, (error) => { nextError = error; });
  assert.equal(nextError, undefined);
  assert.equal(harness.state.memberships.find((row) => row.id === 106).academicYearDeactivatedId, null);
  assert.equal(response.redirectUrl, '/admin/organizations/7');

  const originalAssignmentCount = harness.state.assignments.length;
  const originalMembershipIds = harness.state.memberships.map((membership) => membership.id);
  await directoryService.activateOrganizationAcademicYear({
    organizationId: 7, academicYearId: 13, actorId: 90,
  });

  assert.equal(harness.state.activeYearId, 13);
  assert.deepEqual(harness.state.memberships.find((row) => row.id === 101), {
    id: 101, organizationId: 7, userId: 1, status: 'inactive', academicYearDeactivatedId: 12,
  });
  assert.deepEqual(harness.state.memberships.find((row) => row.id === 102), {
    id: 102, organizationId: 7, userId: 2, status: 'inactive', academicYearDeactivatedId: 12,
  });
  assert.equal(harness.state.memberships.find((row) => row.id === 103).status, 'active');
  assert.equal(harness.state.memberships.find((row) => row.id === 104).status, 'active');
  assert.equal(harness.state.memberships.find((row) => row.id === 105).status, 'inactive');
  assert.deepEqual(harness.state.memberships.find((row) => row.id === 106), {
    id: 106, organizationId: 7, userId: 6, status: 'inactive', academicYearDeactivatedId: null,
  });
  assert.equal(harness.state.roles[1].includes('organization_member'), false);
  assert.equal(harness.state.roles[1].includes('system_admin'), true);
  assert.equal(harness.state.roles[1].includes('event_manager'), true);
  assert.equal(harness.state.roles[2].includes('organization_member'), true);
  assert.equal(harness.state.roles[3].includes('organization_member'), true);
  assert.equal(harness.state.roles[4].includes('organization_member'), true);
  assert.equal(harness.state.roles[5].includes('organization_member'), false);
  assert.equal(harness.state.roles[6].includes('organization_member'), false);

  await directoryService.activateOrganizationAcademicYear({
    organizationId: 7, academicYearId: 12, actorId: 90,
  });
  assert.equal(harness.state.activeYearId, 12);
  assert.equal(harness.state.memberships.find((row) => row.id === 101).status, 'active');
  assert.equal(harness.state.memberships.find((row) => row.id === 102).status, 'active');
  assert.equal(harness.state.memberships.find((row) => row.id === 104).status, 'inactive');
  assert.equal(harness.state.memberships.find((row) => row.id === 106).status, 'inactive');
  assert.equal(harness.state.roles[1].includes('organization_member'), true);

  await directoryService.activateOrganizationAcademicYear({
    organizationId: 7, academicYearId: 13, actorId: 90,
  });
  assert.equal(harness.state.activeYearId, 13);
  assert.equal(harness.state.memberships.find((row) => row.id === 104).status, 'active');
  assert.equal(harness.state.memberships.find((row) => row.id === 106).status, 'inactive');
  assert.equal(harness.state.assignments.length, originalAssignmentCount);
  assert.deepEqual(harness.state.memberships.map((membership) => membership.id), originalMembershipIds);
});

test('academic-year activation rolls back membership changes if role synchronization fails', async (t) => {
  const harness = createActivationHarness({
    activeYearId: 12,
    failRoleSync: true,
    assignments: [{ userId: 1, academicYearId: 12, positionActive: true }],
    memberships: [
      { id: 101, organizationId: 7, userId: 1, status: 'active', academicYearDeactivatedId: null },
    ],
    otherActiveMemberships: [],
    roles: { 1: ['organization_member'] },
  });
  t.mock.method(pool, 'getConnection', async () => harness.connection);

  await assert.rejects(directoryService.activateOrganizationAcademicYear({
    organizationId: 7, academicYearId: 13, actorId: 90,
  }), /Role synchronization failed/);
  assert.equal(harness.state.activeYearId, 12);
  assert.deepEqual(harness.state.memberships[0], {
    id: 101, organizationId: 7, userId: 1, status: 'active', academicYearDeactivatedId: null,
  });
  assert.deepEqual(harness.state.roles[1], ['organization_member']);
  assert.equal(harness.statements.some(({ sql }) => sql === 'ROLLBACK'), true);
});

test('active-year schema permits only one active AY per organization and defaults new scopes inactive', async () => {
  const [migration, schema, hostingerSchema, membershipMigration] = await Promise.all([
    fs.readFile(path.join(root, 'database/migrations/059_organization_active_academic_year.sql'), 'utf8'),
    fs.readFile(path.join(root, 'database/schema.sql'), 'utf8'),
    fs.readFile(path.join(root, 'database/hostinger-schema.sql'), 'utf8'),
    fs.readFile(path.join(root, 'database/migrations/061_organization_member_academic_year_status.sql'), 'utf8'),
  ]);

  assert.match(migration, /MODIFY `is_active` TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(migration, /active_organization_id` INT GENERATED ALWAYS AS/);
  assert.match(migration, /UNIQUE KEY `uq_organization_year_catalog_one_active`/);
  assert.match(migration, /HAVING COUNT\(\*\) > 1/);
  assert.doesNotMatch(migration, /^\s*UPDATE\s+`?organization_year_catalog/im);
  for (const freshSchema of [schema, hostingerSchema]) {
    assert.match(freshSchema, /`is_active` TINYINT\(1\) NOT NULL DEFAULT 0/);
    assert.match(freshSchema, /`active_organization_id` INT GENERATED ALWAYS AS/);
    assert.match(freshSchema, /UNIQUE KEY `uq_organization_year_catalog_one_active`/);
    assert.match(freshSchema, /VALUES \('059_organization_active_academic_year'\)/);
    assert.match(freshSchema, /`academic_year_deactivated_id` BIGINT NULL/);
    assert.match(freshSchema, /VALUES \('061_organization_member_academic_year_status'\)/);
  }
  assert.match(membershipMigration, /information_schema\.COLUMNS/);
  assert.match(membershipMigration, /COLUMN_NAME = 'academic_year_deactivated_id'/);
  assert.match(membershipMigration, /IF\(@has_academic_year_deactivated_id = 0/);
});

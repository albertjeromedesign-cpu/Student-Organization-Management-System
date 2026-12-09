const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const adminController = require('../controllers/admin.controller');
const memberService = require('../services/admin-organization-members.service');
const directoryService = require('../services/organization-academic-year.service');
const presidentAuthorityService = require('../services/organization-president-authority.service');
const adminRoutes = require('../routes/admin.routes');

const root = path.join(__dirname, '..');

function createConnection(options = {}) {
  const statements = [];
  const connection = {
    committed: false,
    rolledBack: false,
    released: false,
    async beginTransaction() {
      statements.push({ sql: 'BEGIN', params: [] });
    },
    async commit() {
      this.committed = true;
      statements.push({ sql: 'COMMIT', params: [] });
    },
    async rollback() {
      this.rolledBack = true;
      statements.push({ sql: 'ROLLBACK', params: [] });
    },
    release() {
      this.released = true;
    },
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('SELECT u.id FROM users u')) {
        return [options.userExists === false ? [] : [{ id: 17 }], []];
      }
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [options.yearExists === false ? [] : [{
          id: 12,
          name: '2025-2026',
          start_year: 2025,
          end_year: 2026,
        }], []];
      }
      if (sql.includes('FROM organization_president_authorities a')) return [[], []];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [options.membershipExists
          ? [{ id: 31, membership_status: options.membershipStatus || 'active' }]
          : [], []];
      }
      if (sql.includes('FROM organization_year_catalog') && sql.includes('is_active = 1')) {
        return [options.activeYearExists === false ? [] : [{ id: 1 }], []];
      }
      if (sql.includes('SELECT COALESCE(MAX(display_order)')) {
        return [[{ max_order: options.maxDisplayOrder === undefined ? -1 : options.maxDisplayOrder }], []];
      }
      if (sql.includes('FROM organization_year_members') && sql.includes('user_id = ?')) {
        return [options.userAssignmentExists ? [{ id: 33, position_id: 8 }] : [], []];
      }
      if (sql.includes('FROM organization_year_positions')) {
        return [options.positionExists === false ? [] : [{ id: 5, title: 'President' }], []];
      }
      if (sql.includes('FROM organization_year_members') && sql.includes('position_id = ?')) {
        return [options.positionOccupied ? [{ id: 34 }] : [], []];
      }
      if (sql.includes('INSERT INTO organization_members')) return [{ insertId: 31 }, []];
      if (sql.includes('INSERT INTO organization_year_members')) {
        if (options.failAssignmentInsert) {
          const error = new Error('assignment insert failed');
          error.code = 'ER_NO_REFERENCED_ROW_2';
          throw error;
        }
        return [{ insertId: 44 }, []];
      }
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }], []];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }], []];
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 51 }, []];
      return [{ affectedRows: 1 }, []];
    },
  };
  return { connection, statements };
}

function createMemberOrderConnection({ memberships, yearMembers, validYears, failUpdate = false, failAudit = false }) {
  const state = {
    memberships: memberships.map((member) => ({ ...member })),
    yearMembers: yearMembers.map((member) => ({ ...member })),
  };
  const statements = [];
  let snapshot = null;
  const connection = {
    committed: false,
    rolledBack: false,
    released: false,
    async beginTransaction() {
      snapshot = {
        memberships: state.memberships.map((member) => ({ ...member })),
        yearMembers: state.yearMembers.map((member) => ({ ...member })),
      };
    },
    async commit() {
      this.committed = true;
    },
    async rollback() {
      this.rolledBack = true;
      state.memberships = snapshot.memberships;
      state.yearMembers = snapshot.yearMembers;
    },
    release() {
      this.released = true;
    },
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('FROM organization_year_catalog')) {
        return [validYears.some((year) => year.organizationId === Number(params[0])
          && year.academicYearId === Number(params[1]))
          ? [{ id: Number(params[1]) }]
          : [], []];
      }
      if (sql.includes('SELECT om.user_id')) {
        const [academicYearId, organizationId] = params.map(Number);
        const rows = state.memberships
          .filter((member) => member.organizationId === organizationId && member.status === 'active')
          .map((member) => {
            const yearMember = state.yearMembers.find((item) =>
              item.organizationId === organizationId
              && item.academicYearId === academicYearId
              && item.userId === member.userId
            );
            return {
              user_id: member.userId,
              year_member_id: yearMember ? yearMember.id : null,
              position_id: yearMember ? yearMember.positionId : null,
            };
          });
        return [rows, []];
      }
      if (sql.startsWith('UPDATE organization_year_members')) {
        if (failUpdate) throw new Error('member order update failed');
        const [displayOrder, actorId, id, organizationId, academicYearId, userId] = params;
        const row = state.yearMembers.find((member) =>
          member.id === Number(id)
          && member.organizationId === Number(organizationId)
          && member.academicYearId === Number(academicYearId)
          && member.userId === Number(userId)
        );
        if (row) {
          row.displayOrder = Number(displayOrder);
          row.updatedBy = Number(actorId);
        }
        return [{ affectedRows: row ? 1 : 0 }, []];
      }
      if (sql.startsWith('INSERT INTO organization_year_members')) {
        const [organizationId, academicYearId, userId, displayOrder, createdBy, updatedBy] = params;
        const row = {
          id: Math.max(0, ...state.yearMembers.map((member) => member.id)) + 1,
          organizationId: Number(organizationId),
          academicYearId: Number(academicYearId),
          userId: Number(userId),
          positionId: null,
          displayOrder: Number(displayOrder),
          createdBy: Number(createdBy),
          updatedBy: Number(updatedBy),
        };
        state.yearMembers.push(row);
        return [{ insertId: row.id }, []];
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        if (failAudit) throw new Error('member order audit failed');
        return [{ insertId: 99 }, []];
      }
      throw new Error(`Unexpected member order query: ${sql}`);
    },
  };
  return { connection, state, statements };
}

function makeSearchApp(user) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = { accountStatus: 'active', ...user };
    req.session = {};
    res.renderPage = (view, data) => res.status(res.statusCode || 200).json({ view, data });
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function createRemovalDatabase({
  membershipStatus = 'active',
  assignments = [],
  otherActiveMembership = false,
} = {}) {
  const state = {
    membershipStatus,
    assignments: assignments.map((assignment) => ({ ...assignment })),
    assignmentHistory: [],
    audits: [],
    userAccountExists: true,
    otherActiveMembership,
  };
  const queries = [];
  let connectionCount = 0;

  async function getConnection() {
    connectionCount += 1;
    return {
      committed: false,
      rolledBack: false,
      released: false,
      async beginTransaction() {},
      async commit() {
        this.committed = true;
      },
      async rollback() {
        this.rolledBack = true;
      },
      release() {
        this.released = true;
      },
      async execute(sql, params = []) {
        queries.push({ sql, params: [...params] });
        if (sql.includes('FROM organizations WHERE id = ?')) return [[{ id: params[0] }], []];
        if (sql.includes('FROM organization_members om') && sql.includes('INNER JOIN users u')) {
          return state.membershipStatus === null ? [[], []] : [[{
            user_id: 44,
            membership_status: state.membershipStatus,
            member_name: 'Taylor Officer',
          }], []];
        }
        if (sql.includes('FROM organization_year_members ym')) {
          return [state.assignments.filter((assignment) => assignment.position_id !== null), []];
        }
        if (sql.includes('INSERT INTO organization_year_member_assignment_history')) {
          state.assignmentHistory.push({ params: [...params] });
          return [{ insertId: state.assignmentHistory.length }, []];
        }
        if (sql.includes('UPDATE organization_year_members')) {
          const assignment = state.assignments.find((item) => Number(item.id) === Number(params[1]));
          if (!assignment || assignment.position_id === null) return [{ affectedRows: 0 }, []];
          assignment.position_id = null;
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('UPDATE organization_members')) {
          if (state.membershipStatus !== 'active') return [{ affectedRows: 0 }, []];
          state.membershipStatus = 'inactive';
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) {
          return [[{ id: 3 }], []];
        }
        if (sql.includes('FROM organization_members om') && sql.includes('o.organization_status = \'active\'')) {
          return [state.otherActiveMembership ? [{ 1: 1 }] : [], []];
        }
        if (sql.includes('INSERT IGNORE INTO user_roles')) return [{ affectedRows: 1 }, []];
        if (sql.includes('DELETE ur FROM user_roles')) return [{ affectedRows: 1 }, []];
        if (sql.includes('INSERT INTO audit_logs')) {
          state.audits.push({
            actorUserId: params[0],
            action: params[1],
            targetType: params[2],
            targetId: params[3],
            details: params[4],
          });
          return [{ insertId: state.audits.length }, []];
        }
        throw new Error(`Unexpected removal query: ${sql}`);
      },
    };
  }

  return {
    state,
    queries,
    getConnection,
    get connectionCount() {
      return connectionCount;
    },
  };
}

test('Manage Members selects only the requested organization academic year and its officers', async (t) => {
  const organization = {
    id: 7,
    name: 'CSPC Council',
    logo_path: null,
    organization_status: 'active',
  };
  const years = [
    { id: 12, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 },
    { id: 10, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 0 },
  ];
  const selectedIds = [];
  const authorityScopes = [];
  const membershipListQueries = [];
  t.mock.method(presidentAuthorityService, 'getActivePresidentAuthority', async (input) => {
    authorityScopes.push(input);
    return Number(input.academicYearId) === 12
      ? {
        id: 91,
        organization_id: 7,
        academic_year_id: 12,
        membership_id: 501,
        assignment_id: 62,
        user_id: 102,
      }
      : null;
  });
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations ORDER BY name')) return [[organization], []];
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
      return [[years[0]], []];
    }
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.academic_year_id = ?')) {
      selectedIds.push(Number(params[1]));
      return [[years.find((year) => Number(year.id) === Number(params[1]))], []];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [years, []];
    if (sql.includes('FROM organizations WHERE id = ?')) return [[organization], []];
    if (sql.includes('FROM organization_year_positions p')) {
      return [[{
        id: 45,
        title: `Officer for ${params[1]}`,
        membership_role: 'president',
        sort_order: 1,
        is_active: 1,
        assignment_id: 50 + Number(params[1]),
        assigned_user_id: 90 + Number(params[1]),
        assigned_first_name: `Member${params[1]}`,
        assigned_last_name: 'Officer',
      }], []];
    }
    if (sql.includes('FROM organization_members om')) {
      membershipListQueries.push(sql);
      return [[], []];
    }
    if (sql.includes('FROM organization_president_authorities a')) return [[], []];
    if (sql.startsWith('SELECT u.id, u.first_name')) return [[], []];
    throw new Error(`Unexpected Manage Members query: ${sql}`);
  });

  const app = makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
    accountStatus: 'active',
  });

  const defaultPage = await request(app).get('/admin/organizations/7/members').expect(200);
  assert.equal(defaultPage.body.view, 'admin/organization-members');
  assert.equal(defaultPage.body.data.academicYear.id, 12);
  assert.equal(defaultPage.body.data.positions[0].assigned_user_id, 102);
  assert.equal(defaultPage.body.data.activePresidentAuthority.id, 91);
  assert.deepEqual(authorityScopes[0], { organizationId: '7', academicYearId: 12 });

  const historicalPage = await request(app)
    .get('/admin/organizations/7/members?academicYearId=10')
    .expect(200);
  assert.equal(historicalPage.body.data.academicYear.id, 10);
  assert.equal(historicalPage.body.data.positions[0].assigned_user_id, 100);
  assert.equal(historicalPage.body.data.activePresidentAuthority, null);
  assert.deepEqual(authorityScopes[1], { organizationId: '7', academicYearId: 10 });
  const memberDirectoryQueries = membershipListQueries.filter((sql) =>
    sql.includes('ORDER BY CASE WHEN ym.position_id IS NULL')
  );
  assert.equal(memberDirectoryQueries.length, 2);
  assert.ok(memberDirectoryQueries.every((sql) => sql.includes("om.membership_status = 'active'")));
  assert.deepEqual(defaultPage.body.data.extraScripts, [
    '/js/organization-year-admin.js',
    '/js/organization-member-sort.js',
    '/js/president-authority-controls.js',
  ]);
  assert.deepEqual(selectedIds, [12, 10]);
});

test('removing a regular member deactivates only that membership and preserves other organization access', async (t) => {
  const database = createRemovalDatabase({
    assignments: [{
      id: 82,
      academic_year_id: 12,
      position_id: 45,
      position_title: 'Secretary',
      member_name: 'Taylor Officer',
    }],
    otherActiveMembership: true,
  });
  const authorityCalls = [];
  t.mock.method(pool, 'getConnection', database.getConnection);
  t.mock.method(presidentAuthorityService, 'revokeActiveAuthoritiesForMembership', async (input) => {
    authorityCalls.push(input);
    return [];
  });

  const app = makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
    accountStatus: 'active',
  });
  const response = await request(app)
    .post('/admin/organizations/7/members/501/remove')
    .expect(302);

  assert.equal(response.headers.location, '/admin/organizations/7/members');
  assert.equal(database.state.membershipStatus, 'inactive');
  assert.equal(database.state.userAccountExists, true);
  assert.equal(database.state.assignments[0].position_id, null);
  assert.equal(database.state.assignmentHistory.length, 1);
  assert.equal(database.state.otherActiveMembership, true);
  assert.equal(authorityCalls.length, 1);
  assert.equal(authorityCalls[0].membershipId, 501);
  assert.equal(authorityCalls[0].userId, 44);
  assert.ok(database.queries.some(({ sql }) => sql.includes('INSERT IGNORE INTO user_roles')));
  assert.ok(database.queries.some(({ sql }) => sql.includes('UPDATE organization_members')
    && sql.includes("membership_status = 'inactive'")));
  assert.ok(database.queries.every(({ sql }) => !/DELETE\s+(?:FROM\s+)?(?:organization_members|users)/i.test(sql)));
  const membershipAudit = database.state.audits.find(({ action }) => action === 'admin.membership.removed');
  assert.equal(membershipAudit.actorUserId, 1);
  assert.equal(membershipAudit.targetId, '501');
  assert.deepEqual(JSON.parse(membershipAudit.details), {
    organizationId: 7,
    membershipId: 501,
    userId: 44,
    unassignedAssignmentIds: [82],
    revokedAuthorityIds: [],
  });

  const previousHistoryCount = database.state.assignmentHistory.length;
  const previousAuditCount = database.state.audits.length;
  await request(app).post('/admin/organizations/7/members/501/remove').expect(302);
  assert.equal(database.state.assignmentHistory.length, previousHistoryCount);
  assert.equal(database.state.audits.length, previousAuditCount);
  assert.equal(authorityCalls.length, 1);
});

test('removing a member with active President Authority revokes it in the removal transaction', async (t) => {
  const database = createRemovalDatabase({
    assignments: [
      { id: 82, academic_year_id: 12, position_id: 45, position_title: 'President' },
      { id: 83, academic_year_id: 10, position_id: 46, position_title: 'President' },
    ],
  });
  const authorityCalls = [];
  t.mock.method(pool, 'getConnection', database.getConnection);
  t.mock.method(presidentAuthorityService, 'revokeActiveAuthoritiesForMembership', async (input) => {
    authorityCalls.push(input);
    return [91];
  });

  const app = makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
    accountStatus: 'active',
  });
  await request(app).post('/admin/organizations/7/members/501/remove').expect(302);

  assert.ok(authorityCalls[0].connection);
  assert.equal(database.state.assignmentHistory.length, 2);
  assert.ok(database.queries.some(({ sql }) => sql.includes('DELETE ur FROM user_roles')));
  const membershipAudit = database.state.audits.find(({ action }) => action === 'admin.membership.removed');
  assert.deepEqual(JSON.parse(membershipAudit.details).revokedAuthorityIds, [91]);
});

test('organization membership removal requires organization-management permission', async (t) => {
  let connectionRequested = false;
  t.mock.method(pool, 'getConnection', async () => {
    connectionRequested = true;
    throw new Error('Unauthorized removal attempted a database transaction.');
  });
  t.mock.method(pool, 'execute', async () => [{ insertId: 1 }, []]);

  const app = makeSearchApp({
    id: 8,
    roles: ['system_admin'],
    permissions: [],
    accountStatus: 'suspended',
  });
  await request(app).post('/admin/organizations/7/members/501/remove').expect(403);
  assert.equal(connectionRequested, false);
});

test('President Authority crowns require an active assignment and active membership, not a position title', async () => {
  const render = (canManagePresidentAuthority, activePresidentAuthority = null) => ejs.renderFile(
    path.join(root, 'views', 'admin', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'CSPC Council' },
      academicYears: [{ id: 12, name: '2026-2027', is_active: 1 }],
      academicYear: { id: 12, name: '2026-2027', is_active: 1 },
      activeAcademicYearCount: 1,
      positions: [
        {
          id: 45,
          title: 'Governor',
          is_active: 1,
          assignment_id: 82,
          assigned_user_id: 44,
          assigned_membership_id: 501,
          assigned_first_name: 'Taylor',
          assigned_last_name: 'Officer',
        },
        {
          id: 48,
          title: 'Secretary',
          is_active: 1,
          assignment_id: 85,
          assigned_user_id: 47,
          assigned_membership_id: 503,
          assigned_first_name: 'Riley',
          assigned_last_name: 'Officer',
        },
        {
          id: 46,
          title: 'President',
          is_active: 1,
          assignment_id: 83,
          assigned_user_id: 45,
          assigned_membership_id: null,
          assigned_first_name: 'Jordan',
          assigned_last_name: 'Member',
        },
        {
          id: 47,
          title: 'Chairperson',
          is_active: 0,
          assignment_id: 84,
          assigned_user_id: 46,
          assigned_membership_id: 502,
          assigned_first_name: 'Casey',
          assigned_last_name: 'Member',
        },
      ],
      candidates: [],
      directoryPath: '/admin/organizations/7/academic-years/12',
      csrfToken: 'test-token',
      canManagePresidentAuthority,
      activePresidentAuthority,
    }
  );

  const activeAuthority = {
    id: 91,
    membership_id: 501,
    assignment_id: 82,
    user_id: 44,
    first_name: 'Taylor',
    last_name: 'Officer',
  };
  const adminHtml = await render(true, activeAuthority);
  const controlHtml = Array.from(
    adminHtml.matchAll(/<button\b[^>]*data-president-authority-control[^>]*>[\s\S]*?<\/button>/g),
    (match) => match[0]
  );
  assert.equal(controlHtml.length, 2);
  const designatedControl = controlHtml.find((control) => control.includes('data-user-id="44"'));
  const outlineControl = controlHtml.find((control) => control.includes('data-user-id="47"'));
  assert.match(designatedControl, /aria-pressed="true"[\s\S]*?Revoke President Authority/);
  assert.doesNotMatch(designatedControl, /disabled/);
  assert.match(outlineControl, /aria-pressed="false"[\s\S]*?Replace President Authority/);
  assert.match(designatedControl, /data-authority-action="revoke"/);
  assert.match(outlineControl, /data-authority-action="replace"/);
  assert.doesNotMatch(adminHtml, /data-user-id="45"[\s\S]*?data-president-authority-control/);
  assert.doesNotMatch(adminHtml, /data-user-id="46"[\s\S]*?data-president-authority-control/);
  const adminIndicators = Array.from(
    adminHtml.matchAll(/<span\b[^>]*data-president-authority-indicator[^>]*>/g),
    (match) => match[0]
  );
  assert.equal(adminIndicators.length, 2);
  assert.equal(adminIndicators.filter((indicator) => !/\shidden\b/.test(indicator)).length, 1);
  const inactiveMemberRow = adminHtml.match(
    /<tr data-position-row data-position-id="46"[\s\S]*?<\/tr>/
  )?.[0];
  assert.ok(inactiveMemberRow);
  assert.doesNotMatch(inactiveMemberRow, /data-member-order-row|data-member-order-handle/);

  const undesignatedHtml = await render(true);
  const undesignatedControls = Array.from(
    undesignatedHtml.matchAll(/<button\b[^>]*data-president-authority-control[^>]*>[\s\S]*?<\/button>/g),
    (match) => match[0]
  );
  assert.equal(undesignatedControls.length, 2);
  assert.equal(undesignatedControls.filter((control) => /data-authority-action="designate"/.test(control)).length, 2);
  assert.doesNotMatch(undesignatedHtml, /Replace President Authority|Revoke President Authority/);

  const nonAdminHtml = await render(false);
  assert.doesNotMatch(nonAdminHtml, /<button[^>]*data-president-authority-control/);
  const nonAdminIndicators = Array.from(
    nonAdminHtml.matchAll(/<span\b[^>]*data-president-authority-indicator[^>]*>/g),
    (match) => match[0]
  );
  assert.equal(nonAdminIndicators.length, 2);
  assert.equal(nonAdminIndicators.filter((indicator) => !/\shidden\b/.test(indicator)).length, 0);
});

test('Manage Members does not choose an academic year automatically when multiple are marked active', async (t) => {
  const years = [
    { id: 22, name: '2027-2028', start_year: 2027, end_year: 2028, is_active: 1 },
    { id: 12, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 },
  ];
  let membershipListRequested = false;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organizations ORDER BY name')) {
      return [[{ id: 7, name: 'CSPC Council', organization_status: 'active' }], []];
    }
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
      return [years, []];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [years, []];
    if (sql.includes('FROM organization_year_positions p')) return [[], []];
    if (sql.includes('FROM organization_members om')) {
      membershipListRequested = true;
      return [[], []];
    }
    throw new Error(`Unexpected multiple-active-years query: ${sql}`);
  });

  const app = makeSearchApp({
    id: 5,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
  });
  const response = await request(app).get('/admin/organizations/7/members').expect(200);
  assert.equal(response.body.data.academicYear, null);
  assert.equal(response.body.data.activeAcademicYearCount, 2);
  assert.deepEqual(response.body.data.members, []);
  assert.equal(membershipListRequested, false);
});

test('Manage Members view uses the unified responsive positions card and row action menus', async () => {
  const [html, organizationCss, responsiveCss, pagesCss, yearAdminScript, presidentAuthorityScript] = await Promise.all([
    ejs.renderFile(path.join(root, 'views', 'admin', 'organization-members.ejs'), {
      organization: { id: 7, name: 'CSPC Council' },
      academicYears: [
        { id: 12, name: '2026-2027', is_active: 0 },
        { id: 10, name: '2025-2026', is_active: 1 },
      ],
      academicYear: { id: 12, name: '2026-2027', is_active: 0 },
      activeAcademicYearCount: 1,
      positions: [{
        id: 45,
        title: 'President',
        sort_order: 1,
        is_active: 1,
        assignment_id: null,
      }, {
        id: 46,
        title: 'Secretary',
        sort_order: 2,
        is_active: 1,
        assignment_id: 82,
        assigned_user_id: 44,
        assigned_first_name: 'Demo',
        assigned_middle_name: 'Chief Ethical Standards',
        assigned_last_name: 'Officer',
        assigned_membership_id: 501,
      }],
      candidates: [{
        id: 44,
        first_name: 'Demo',
        middle_name: 'Chief Ethical Standards',
        last_name: 'Officer',
      }],
      members: [{
        membership_id: 501,
        user_id: 44,
        first_name: 'Demo',
        middle_name: 'Chief Ethical Standards',
        last_name: 'Officer',
        email: 'demo@example.test',
        membership_status: 'active',
        position_title: 'Secretary',
        assignment_id: 82,
        position_id: 46,
      }, {
        membership_id: 502,
        user_id: 47,
        first_name: 'Riley',
        last_name: 'Member',
        email: 'riley@example.test',
        membership_status: 'active',
        position_title: null,
        assignment_id: null,
        position_id: null,
      }],
      membershipAcademicYear: { id: 10, name: '2025-2026', is_active: 1 },
      availableOrganizationPositions: [{ id: 80, title: 'Member' }],
      directoryPath: '/admin/organizations/7/academic-years/12',
      csrfToken: 'test-token',
      canManagePresidentAuthority: true,
      activePresidentAuthority: {
        id: 91,
        membership_id: 501,
        assignment_id: 82,
        user_id: 44,
        first_name: 'Demo',
        middle_name: 'Chief Ethical Standards',
        last_name: 'Officer',
      },
    }),
    fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'css', 'responsive.css'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'css', 'pages.css'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'js', 'organization-year-admin.js'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'js', 'president-authority-controls.js'), 'utf8'),
  ]);

  assert.match(html, /<h1 class="page-title">Positions<\/h1>[\s\S]*?CSPC Council/);
  assert.doesNotMatch(html, /Back to Organization Overview/);
  assert.match(html, /role="tab"[\s\S]*?2026-2027[\s\S]*?data-open-add-position-dialog="add-position-dialog"[\s\S]*?Add Position[\s\S]*?AY Actions[\s\S]*?Create Academic Year[\s\S]*?Delete Academic Year/);
  assert.match(html, /data-lucide="settings-2"[\s\S]*?AY Actions[\s\S]*?data-lucide="chevron-down"/);
  assert.match(html, /data-academic-year-delete[\s\S]*?data-academic-year-name="2026-2027"[\s\S]*?Delete Academic Year/);
  assert.match(html, /<dialog id="create-academic-year-dialog"[\s\S]*?action="\/admin\/organizations\/7\/members\/academic-years"[\s\S]*?name="startYear"[\s\S]*?name="endYear"/);
  assert.match(html, /data-academic-year-delete-status/);
  assert.match(html, /aria-label="Active Academic Year">ACTIVE/);
  assert.doesNotMatch(html, /Selected Academic Year:/);
  assert.match(html, /data-confirm-title="Set 2026-2027 as active\?"/);
  assert.match(html, /Set as Active/);
  assert.doesNotMatch(html, /organization-year-admin__active-year-controls/);
  assert.doesNotMatch(html, /organization-year-admin__add-position-trigger/);
  assert.equal((html.match(/data-open-add-position-dialog="add-position-dialog"/g) || []).length, 1);
  assert.match(html, /data-position-management[\s\S]*?role="search" aria-label="Search positions"[\s\S]*?placeholder="Search member or position\.\.\."[^>]*data-position-search[\s\S]*?<table/);
  assert.match(html, /<h2 class="card-title">Existing Positions<\/h2>/);
  assert.match(html, /<th scope="col">MEMBER<\/th><th scope="col">POSITION<\/th><th scope="col">ACTIONS<\/th>/);
  assert.match(html, /data-adaptive-pagination-label="records"[\s\S]*?aria-label="Existing Positions"/);
  assert.doesNotMatch(html, /Organization Members|organization-members-heading|data-member-search-form|Add member/);
  const memberRows = Array.from(html.matchAll(/<tr data-unassigned-member-row[^>]*>([\s\S]*?)<\/tr>/g), (match) => match[1]);
  assert.equal(memberRows.length, 1);
  assert.match(memberRows[0], /Riley Member[\s\S]*?<td><span class="muted-text">&mdash;<\/span><\/td>/);
  assert.match(memberRows[0], /disabled[\s\S]*?Assign an active position before managing permissions\./);
  assert.ok(html.indexOf('data-unassigned-member-row') > html.lastIndexOf('data-position-row'));
  assert.equal((html.match(/<table\b/g) || []).length, 1);
  assert.doesNotMatch(html, /Assignment|All Assignments|data-position-assignment-filter|data-assignment-state/);
  assert.doesNotMatch(html, /data-position-role-filter|data-position-status-filter|data-position-role=|data-position-status=/);
  assert.doesNotMatch(html, /organization-year-admin__role-badge|Executive Head|Executive Officer/);
  assert.match(html, /<span class="muted-text">&mdash;<\/span>/);
  assert.match(html, /class="system-search-input organization-year-admin__position-search"/);
  assert.match(html, /<th scope="col">MEMBER<\/th><th scope="col">POSITION<\/th><th scope="col">ACTIONS<\/th>/);
  assert.equal((html.match(/data-position-menu-toggle/g) || []).length, 3);
  assert.equal((html.match(/data-position-menu-action/g) || []).length >= 6, true);
  assert.match(html, /data-lucide="more-horizontal"/);
  assert.doesNotMatch(html, /organization-year-admin__member-row-actions/);
  assert.match(html, /data-position-delete[\s\S]*?data-position-name="President"[\s\S]*?>Remove Position/);
  assert.match(html, /data-position-menu-action data-president-authority-control[\s\S]*?data-authority-action="revoke"[\s\S]*?Revoke President Authority/);
  assert.match(html, /data-authority-action="revoke"/);
  assert.doesNotMatch(html, />Designate as President Authority</);
  assert.equal((html.match(/data-president-authority-indicator/g) || []).length, 1);
  assert.equal((html.match(/data-lucide="crown"/g) || []).length, 1);
  const positionTable = html.match(/<tbody data-position-list[\s\S]*?<\/tbody>/)[0];
  assert.equal((positionTable.match(/<td\b/g) || []).length, 6);
  assert.match(html, /data-open-position-dialog="position-edit-45"[^>]*>[\s\S]*?Edit Position/);
  const positionEditDialog = html.match(/<dialog id="position-edit-45"[^>]*>[\s\S]*?<\/dialog>/)[0];
  assert.match(positionEditDialog, /organization-year-admin__dialog-heading[\s\S]*?Edit Position/);
  assert.match(positionEditDialog, /<label class="field">\s*<span>Position name<\/span>\s*<input[^>]*name="title"/);
  assert.match(positionEditDialog, /position-dialog-actions[\s\S]*?>Save<\/button>[\s\S]*?>Cancel<\/button>/);
  assert.doesNotMatch(positionEditDialog, /button--small/);
  assert.doesNotMatch(html, /name="membershipRole"|Membership role/);
  assert.doesNotMatch(html, /<details class="organization-year-admin__position-edit">/);
  assert.match(html, /data-open-officer-dialog="officer-assignment-45"[^>]*>[\s\S]*?Assign Officer/);
  assert.match(html, /data-open-officer-dialog="officer-assignment-46"[^>]*>[\s\S]*?Change Officer/);
  const officerDialog = html.match(/<dialog id="officer-assignment-46"[^>]*>[\s\S]*?<\/dialog>/)[0];
  const officerAssignmentForm = officerDialog.match(/<form class="organization-year-admin__assignment-form"[\s\S]*?<\/form>/)[0];
  assert.match(officerAssignmentForm, /organization-year-admin__dialog-heading[\s\S]*?<h2[^>]*>Change Officer<\/h2>[\s\S]*?<p class="muted-text">/);
  assert.match(officerAssignmentForm, /<label for="position-assignee-46">Officer<\/label>\s*<input[^>]*type="text"/);
  assert.match(officerAssignmentForm, /officer-dialog-actions[\s\S]*?>Save Officer<\/button>[\s\S]*?>Cancel<\/button>/);
  assert.ok(officerDialog.indexOf('class="organization-year-admin__unassign-form"') > officerDialog.indexOf('</form>'));
  assert.match(officerDialog, /organization-year-admin__unassign-form[\s\S]*?>Unassign Officer<\/button>/);
  assert.match(html, /Demo Chief Ethical Standards Officer/);
  assert.match(html, /aria-label="President Authority" title="President Authority"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /data-president-authority-url="\/admin\/organizations\/7\/academic-years\/12\/president-authority"/);
  assert.doesNotMatch(html, /<dialog id="officer-assignment-45"[^>]* open/);
  assert.match(html, /<dialog id="add-position-dialog"[^>]*aria-labelledby="add-position-dialog-title">[\s\S]*?data-add-position-form[\s\S]*?id="add-position-dialog-title"[^>]*>Add New Position[\s\S]*?Position Name[\s\S]*?data-cancel-add-position[^>]*>Cancel[\s\S]*?data-save-add-position[^>]*>Save Position/);
  assert.match(html, /aria-label="Close Add New Position dialog"[^>]*data-close-add-position-dialog>[\s\S]*?data-lucide="x"[\s\S]*?<\/button>/);
  assert.equal((html.match(/<table\b/g) || []).length, 1);
  assert.doesNotMatch(html, /Member name|Account information|Current position/);
  assert.match(html, /disabled[\s\S]*?Manage Permissions is available only in the active academic year\.[\s\S]*?Manage Permissions/);
  assert.match(html, /disabled\s+title="Manage Permissions is available only in the active academic year."[\s\S]*?Manage Permissions/);
  assert.match(organizationCss, /\.organization-year-admin__member-positions\s+\.organization-year-admin__positions-table\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;[^}]*table-layout:\s*fixed/);
  assert.match(organizationCss, /\.page-admin-organization-members \.organization-year-admin__positions-card\s*\{[^}]*overflow:\s*visible;[^}]*border-radius:\s*var\(--radius-card\);[^}]*background:\s*var\(--color-surface\)/);
  assert.match(organizationCss, /\.organization-year-admin__positions-toolbar\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(organizationCss, /\.organization-year-admin__actions-menu\s*\{[^}]*position:\s*fixed;[^}]*z-index:\s*100/);
  assert.match(pagesCss, /\.page-admin-organization-members \.organization-year-admin__member-positions \+ \.adaptive-table-pagination\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) max-content max-content;[^}]*gap:\s*16px;[^}]*margin:\s*0;[^}]*padding:\s*12px 18px;[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.match(pagesCss, /\.page-admin-organization-members \.organization-year-admin__member-positions \+ \.adaptive-table-pagination > \.adaptive-table-pagination__status\s*\{\s*justify-self:\s*start;\s*text-align:\s*left;/);
  assert.match(pagesCss, /@media \(max-width: 640px\)[\s\S]*?\.page-admin-organization-members \.organization-year-admin__member-positions \+ \.adaptive-table-pagination\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);\s*justify-items:\s*stretch;\s*gap:\s*10px;/);
  assert.match(organizationCss, /\.organization-year-admin__position-dialog\s*\{[^}]*max-height:\s*min\(90vh, 760px\)/);
  assert.match(organizationCss, /\.organization-year-admin__add-position-dialog\s*\{[^}]*max-height:\s*min\(90vh, 760px\)/);
  assert.match(organizationCss, /\.organization-year-admin__add-position-dialog::backdrop\s*\{/);
  assert.match(organizationCss, /\.organization-year-admin__dialog-heading\s*\{[^}]*display:\s*grid;[^}]*gap:\s*4px/);
  assert.match(organizationCss, /\.organization-year-admin__officer-dialog[\s\S]*?\.organization-year-admin__unassign-form\s*\{[^}]*border-top:\s*1px solid var\(--color-border\)/);
  assert.match(organizationCss, /\.organization-year-admin__position-dialog-actions\s*\{[^}]*justify-content:\s*flex-end/);
  assert.match(organizationCss, /\.organization-year-admin__add-position-form\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(organizationCss, /\.organization-year-admin__add-position-form \.field input,[\s\S]*?min-height:\s*44px/);
  assert.match(organizationCss, /\.organization-year-admin__add-position-actions\s*\{[^}]*justify-content:\s*flex-end/);
  assert.match(organizationCss, /@media \(max-width: 760px\)[\s\S]*?\.organization-year-admin__add-position-dialog\s*\{[^}]*width:\s*calc\(100vw - 24px\)/);
  assert.match(organizationCss, /\.organization-year-admin__officer-dialog[\s\S]*?\.organization-year-admin__member-picker\s+>\s+input\[type="text"\]\s*\{[^}]*width:\s*100%/);
  assert.match(yearAdminScript, /event\.target === dialog\) dialog\.close\(\)/);
  assert.match(yearAdminScript, /form\.dataset\.submitting === 'true'/);
  assert.match(yearAdminScript, /data-position-menu-toggle/);
  assert.doesNotMatch(yearAdminScript, /data-position-assignment-filter|positionAssignmentFilter|selectedAssignment/);
  assert.doesNotMatch(yearAdminScript, /data-position-role-filter|data-position-status-filter/);
  assert.match(presidentAuthorityScript, /data-president-authority-indicator/);
  assert.match(responsiveCss, /@media \(max-width: 1024px\) \{[\s\S]*?\.is-enhanced \.nav-toggle/);
  assert.doesNotMatch(responsiveCss, /@media \(max-width: 1280px\) \{[\s\S]*?\.is-enhanced \.nav-toggle/);
});

test('Manage Members exposes confirmed removal actions for assigned and unassigned active members', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'CSPC Council' },
      academicYears: [{ id: 12, name: '2026-2027', is_active: 1 }],
      academicYear: { id: 12, name: '2026-2027', is_active: 1 },
      activeAcademicYearCount: 1,
      positions: [{
        id: 45,
        title: 'President',
        is_active: 1,
        assignment_id: 82,
        assigned_user_id: 44,
        assigned_membership_id: null,
        assigned_first_name: 'Taylor',
        assigned_last_name: 'Officer',
      }],
      members: [{
        membership_id: 501,
        user_id: 44,
        membership_status: 'active',
        first_name: 'Taylor',
        last_name: 'Officer',
        position_id: 82,
      }, {
        membership_id: 502,
        user_id: 47,
        membership_status: 'active',
        first_name: 'Riley',
        last_name: 'Member',
        position_id: null,
      }],
      candidates: [],
      activePresidentAuthority: null,
      canManagePresidentAuthority: true,
      directoryPath: '/admin/organizations/7/academic-years/12',
      csrfToken: 'test-token',
    }
  );
  const removalForms = Array.from(html.matchAll(
    /<form method="POST" action="([^"]+\/members\/\d+\/remove)"([\s\S]*?)<\/form>/g
  ));

  assert.equal(removalForms.length, 2);
  assert.deepEqual(removalForms.map((match) => match[1]).sort(), [
    '/admin/organizations/7/members/501/remove',
    '/admin/organizations/7/members/502/remove',
  ]);
  assert.ok(removalForms.every(([, , form]) =>
    form.includes('data-confirm-title="Remove Member from Organization?"')
    && form.includes('data-confirm-label="Remove Member"')
    && form.includes('data-confirm-variant="danger"')
    && form.includes('data-lucide="user-round-x"')
  ));
  assert.match(removalForms[0][2] + removalForms[1][2], /Taylor Officer/);
  assert.match(removalForms[0][2] + removalForms[1][2], /Riley Member/);
});

test('Manage Permission requires an assigned active member, active position, and active academic year', async () => {
  const renderRow = (academicYear, position) => ejs.renderFile(
    path.join(root, 'views', 'admin', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'CSPC Council' },
      academicYears: [academicYear],
      academicYear,
      activeAcademicYearCount: Number(academicYear.is_active) === 1 ? 1 : 0,
      positions: [{ id: 45, title: 'President', sort_order: 1, is_active: 1, ...position }],
      candidates: [],
      directoryPath: `/admin/organizations/7/academic-years/${academicYear.id}`,
      csrfToken: 'test-token',
    }
  );
  const activeYear = { id: 12, name: '2026-2027', is_active: 1 };
  const assignedPosition = {
    assignment_id: 61,
    assigned_user_id: 77,
    assigned_membership_id: 501,
  };

  const unassignedHtml = await renderRow(activeYear, {});
  assert.match(unassignedHtml, /disabled\s+title="Assign an active organization member before managing permissions."[\s\S]*?Manage Permissions/);

  const assignedHtml = await renderRow(activeYear, assignedPosition);
  assert.match(assignedHtml, /href="\/admin\/organizations\/7\/members\/501\/permissions"[\s\S]*?Manage Permissions/);

  const historicalHtml = await renderRow({ ...activeYear, is_active: 0 }, assignedPosition);
  assert.match(historicalHtml, /disabled\s+title="Manage Permissions is available only in the active academic year."[\s\S]*?Manage Permissions/);
  assert.doesNotMatch(historicalHtml, /href="\/admin\/organizations\/7\/members\/501\/permissions"/);

  const archivedHtml = await renderRow(activeYear, { ...assignedPosition, is_active: 0 });
  assert.match(archivedHtml, /disabled\s+title="Archived positions cannot manage permissions."[\s\S]*?Manage Permissions/);
  assert.doesNotMatch(archivedHtml, /href="\/admin\/organizations\/7\/members\/501\/permissions"/);
});

test('Add Position modal opens, closes without saving, and blocks repeated submissions', async () => {
  const script = await fs.readFile(
    path.join(root, 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const handlers = {};
  let resetCount = 0;
  let focusCount = 0;
  let inputFocusCount = 0;
  let preventedCount = 0;
  let showCount = 0;
  let closeCount = 0;
  const titleInput = { focus() { inputFocusCount += 1; } };
  const openButton = {
    dataset: { openAddPositionDialog: 'add-position-dialog' },
    focus() { focusCount += 1; },
    addEventListener(name, handler) { handlers[`opener:${name}`] = handler; },
  };
  const cancelButton = {
    disabled: false,
    addEventListener(name, handler) { handlers[`cancel:${name}`] = handler; },
  };
  const closeButton = {
    disabled: false,
    addEventListener(name, handler) { handlers[`close:${name}`] = handler; },
  };
  const submitButton = {
    disabled: false,
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  };
  const form = {
    dataset: {},
    reset() { resetCount += 1; },
    addEventListener(name, handler) { handlers[`form:${name}`] = handler; },
    querySelector(selector) {
      return {
        '[data-cancel-add-position]': cancelButton,
        '[data-save-add-position]': submitButton,
      }[selector] || null;
    },
  };
  const dialog = {
    open: false,
    showModal() { this.open = true; showCount += 1; },
    close() {
      this.open = false;
      closeCount += 1;
      handlers['dialog:close']();
    },
    addEventListener(name, handler) { handlers[`dialog:${name}`] = handler; },
    querySelector(selector) {
      return {
        '[data-add-position-form]': form,
        'input[name="title"]': titleInput,
      }[selector] || null;
    },
    querySelectorAll(selector) {
      return selector === '[data-close-add-position-dialog]' ? [closeButton] : [];
    },
  };
  const document = {
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll(selector) {
      return selector === '[data-open-add-position-dialog]' ? [openButton] : [];
    },
    getElementById(id) { return id === 'add-position-dialog' ? dialog : null; },
  };

  vm.runInNewContext(script, { document, window: { addEventListener() {} }, console });

  handlers['opener:click']();
  assert.equal(dialog.open, true);
  assert.equal(showCount, 1);
  assert.equal(inputFocusCount, 1);
  handlers['cancel:click']();
  assert.equal(dialog.open, false);
  assert.equal(closeCount, 1);
  assert.equal(resetCount, 1);
  assert.equal(focusCount, 1);

  handlers['opener:click']();
  const escapeEvent = { preventDefault() { preventedCount += 1; } };
  handlers['dialog:cancel'](escapeEvent);
  assert.equal(preventedCount, 0);
  dialog.close();
  assert.equal(resetCount, 2);

  handlers['opener:click']();
  handlers['close:click']();
  assert.equal(dialog.open, false);
  assert.equal(resetCount, 3);

  handlers['opener:click']();
  const repeatedSubmit = { preventDefault() { preventedCount += 1; } };
  handlers['form:submit']({ preventDefault() { preventedCount += 1; } });
  handlers['form:submit'](repeatedSubmit);
  handlers['dialog:cancel'](escapeEvent);
  assert.equal(form.dataset.submitting, 'true');
  assert.equal(submitButton.disabled, true);
  assert.equal(cancelButton.disabled, true);
  assert.equal(closeButton.disabled, true);
  assert.equal(submitButton.attributes['aria-busy'], 'true');
  assert.equal(preventedCount, 2);
});

test('officer account dropdown opens only on interaction and resets between dialog sessions', async () => {
  const script = await fs.readFile(
    path.join(root, 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const documentHandlers = {};
  const dialogHandlers = {};
  const buttonHandlers = {};
  let explicitFocusCount = 0;

  function createElement() {
    const handlers = {};
    return {
      attributes: {},
      classList: {
        remove() {},
        toggle() {},
      },
      style: {},
      addEventListener(name, handler) {
        (handlers[name] ||= []).push(handler);
      },
      dispatch(name, event = {}) {
        event.target ||= this;
        (handlers[name] || []).forEach((handler) => handler(event));
      },
      setAttribute(name, value) { this.attributes[name] = value; },
      getAttribute(name) { return this.attributes[name] || null; },
      removeAttribute(name) { delete this.attributes[name]; },
      contains(target) { return target === this; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    };
  }

  const input = createElement();
  input.value = 'Current Officer';
  input.setAttribute('aria-controls', 'officer-options');
  input.getBoundingClientRect = () => ({ width: 300, left: 20, bottom: 120, top: 80 });
  input.focus = () => {
    explicitFocusCount += 1;
    input.dispatch('focus');
  };
  input.setCustomValidity = () => {};
  input.reportValidity = () => {};
  const selectedId = createElement();
  selectedId.value = '17';
  const feedback = createElement();
  feedback.textContent = '';
  const options = [
    Object.assign(createElement(), {
      id: 'officer-option-18',
      dataset: { userName: 'Avery Taylor', userId: '18' },
      hidden: false,
    }),
    Object.assign(createElement(), {
      id: 'officer-option-19',
      dataset: { userName: 'Jordan Avery', userId: '19' },
      hidden: false,
    }),
  ];
  const noResults = createElement();
  noResults.hidden = true;
  const popup = createElement();
  popup.id = 'officer-options';
  popup.hidden = true;
  popup.offsetHeight = 120;
  popup.querySelector = (selector) => selector === '[data-member-no-results]' ? noResults : null;
  popup.querySelectorAll = (selector) => selector === '[data-member-option]' ? options : [];
  popup.contains = (target) => target === popup || options.includes(target);

  const form = createElement();
  form.dataset = {};
  form.reset = () => {
    input.value = 'Current Officer';
    selectedId.value = '17';
  };
  const picker = createElement();
  picker.closest = (selector) => selector === 'form' ? form : (selector === 'dialog' ? dialog : null);
  picker.querySelector = (selector) => ({
    '[data-assignee-search]': input,
    '[data-assignee-id]': selectedId,
    '[data-assignee-feedback]': feedback,
    '[role="listbox"]': popup,
  }[selector] || null);
  picker.contains = (target) => [picker, input, selectedId, feedback].includes(target);

  const dialog = createElement();
  dialog.open = false;
  dialog.showModal = () => {
    dialog.open = true;
    input.dispatch('focus');
  };
  dialog.close = () => {
    dialog.open = false;
    (dialogHandlers.close || []).forEach((handler) => handler());
  };
  dialog.addEventListener = (name, handler) => {
    (dialogHandlers[name] ||= []).push(handler);
  };
  dialog.querySelector = (selector) => ({
    '[data-position-assignment]': form,
    '[data-assignee-search]': input,
  }[selector] || null);
  dialog.querySelectorAll = () => [];
  dialog.appendChild = () => {};

  const button = createElement();
  button.dataset = { openOfficerDialog: 'officer-dialog' };
  button.addEventListener = (name, handler) => {
    (buttonHandlers[name] ||= []).push(handler);
  };
  const document = {
    body: { appendChild() {} },
    addEventListener(name, handler) {
      (documentHandlers[name] ||= []).push(handler);
    },
    querySelector() { return null; },
    querySelectorAll(selector) {
      if (selector === '[data-open-officer-dialog]') return [button];
      if (selector === '[data-member-picker]') return [picker];
      return [];
    },
    getElementById(id) { return id === 'officer-dialog' ? dialog : popup; },
  };
  const window = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener() {},
  };

  vm.runInNewContext(script, { document, window, console });

  assert.equal(popup.hidden, true);
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(input.value, 'Current Officer');

  buttonHandlers.click[0]();
  assert.equal(dialog.open, true);
  assert.equal(explicitFocusCount, 0);
  assert.equal(popup.hidden, true);

  documentHandlers.pointerdown[1]({ target: input });
  input.dispatch('click');
  assert.equal(popup.hidden, false);
  input.value = 'Taylor';
  input.dispatch('input');
  assert.equal(options[0].hidden, false);
  assert.equal(options[1].hidden, true);
  assert.equal(popup.hidden, false);

  popup.dispatch('click', { target: { closest: () => options[0] } });
  assert.equal(popup.hidden, true);
  assert.equal(input.value, 'Avery Taylor');
  assert.equal(selectedId.value, '18');

  input.dispatch('click');
  documentHandlers.pointerdown[1]({ target: createElement() });
  assert.equal(popup.hidden, true);
  input.dispatch('click');
  const escapeEvent = { key: 'Escape', preventDefault() { this.defaultPrevented = true; } };
  input.dispatch('keydown', escapeEvent);
  assert.equal(escapeEvent.defaultPrevented, true);
  assert.equal(popup.hidden, true);

  dialog.close();
  assert.equal(input.value, 'Current Officer');
  assert.equal(selectedId.value, '17');
  buttonHandlers.click[0]();
  assert.equal(popup.hidden, true);
  assert.equal(input.getAttribute('aria-expanded'), 'false');
});

test('Create Academic Year opens its form dialog from the AY Actions menu', async () => {
  const script = await fs.readFile(
    path.join(root, 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const handlers = {};
  let showCount = 0;
  let inputFocusCount = 0;
  let resetCount = 0;
  const input = { focus() { inputFocusCount += 1; } };
  const button = {
    dataset: { openCreateYearDialog: 'create-academic-year-dialog' },
    focus() {},
    addEventListener(name, handler) { handlers[`button:${name}`] = handler; },
  };
  const cancel = {
    disabled: false,
    addEventListener(name, handler) { handlers[`cancel:${name}`] = handler; },
  };
  const close = {
    disabled: false,
    addEventListener(name, handler) { handlers[`close:${name}`] = handler; },
  };
  const submit = {
    disabled: false,
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
  };
  const form = {
    dataset: {},
    reset() { resetCount += 1; },
    addEventListener(name, handler) { handlers[`form:${name}`] = handler; },
    querySelector(selector) {
      return {
        '[data-submit-create-year]': submit,
        '[data-cancel-create-year-dialog]': cancel,
      }[selector] || null;
    },
  };
  const dialog = {
    open: false,
    showModal() { this.open = true; showCount += 1; },
    close() {
      this.open = false;
      handlers['dialog:close']();
    },
    addEventListener(name, handler) { handlers[`dialog:${name}`] = handler; },
    querySelector(selector) {
      return {
        '[data-create-academic-year-form]': form,
        'input[name="startYear"]': input,
      }[selector] || null;
    },
    querySelectorAll(selector) {
      return selector === '[data-close-create-year-dialog]' ? [close] : [];
    },
  };
  const document = {
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll(selector) {
      return selector === '[data-open-create-year-dialog]' ? [button] : [];
    },
    getElementById(id) { return id === 'create-academic-year-dialog' ? dialog : null; },
  };

  vm.runInNewContext(script, { document, window: { addEventListener() {} }, console });

  handlers['button:click']();
  assert.equal(showCount, 1);
  assert.equal(inputFocusCount, 1);
  handlers['cancel:click']();
  assert.equal(dialog.open, false);
  assert.equal(resetCount, 1);
  handlers['button:click']();
  handlers['form:submit']({ preventDefault() {} });
  assert.equal(form.dataset.submitting, 'true');
  assert.equal(submit.disabled, true);
  assert.equal(cancel.disabled, true);
  assert.equal(close.disabled, true);
});

test('Positions search filters assigned rows and unassigned members without changing their order', async () => {
  const script = await fs.readFile(
    path.join(root, 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  let inputHandler;
  const search = {
    value: '',
    addEventListener(name, handler) {
      if (name === 'input') inputHandler = handler;
    },
  };
  const rows = [
    { dataset: { positionTitle: 'Governor', officerName: 'Alex' }, hidden: false },
    { dataset: { positionTitle: 'Vice Governor', officerName: 'Jordan' }, hidden: false },
  ];
  const memberRows = [
    { dataset: { memberName: 'Riley Young', memberEmail: 'riley@example.test' }, hidden: false },
  ];
  const emptyRow = { hidden: true };
  const management = {
    querySelector(selector) {
      return {
        '[data-position-search]': search,
        '[data-position-search-empty]': emptyRow,
      }[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-position-row]') return rows;
      if (selector === '[data-unassigned-member-row]') return memberRows;
      return [];
    },
  };
  const document = {
    addEventListener() {},
    querySelector(selector) {
      return selector === '[data-position-management]' ? management : null;
    },
    querySelectorAll() { return []; },
  };

  vm.runInNewContext(script, {
    document,
    window: { addEventListener() {} },
    console,
    Array,
    Map,
    Math,
    Promise,
  });

  search.value = 'vice';
  inputHandler();
  assert.equal(rows[0].hidden, true);
  assert.equal(rows[1].hidden, false);
  assert.equal(memberRows[0].hidden, true);
  assert.equal(emptyRow.hidden, true);

  search.value = 'riley';
  inputHandler();
  assert.equal(rows.every((row) => row.hidden), true);
  assert.equal(memberRows[0].hidden, false);
  assert.equal(emptyRow.hidden, true);

  search.value = 'no match';
  inputHandler();
  assert.equal(rows.every((row) => row.hidden), true);
  assert.equal(memberRows[0].hidden, true);
  assert.equal(emptyRow.hidden, false);
});

test('Create AY saves without copying officers and opens the new year tab', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('SELECT id FROM organization_academic_years')) return [[], []];
      if (sql.includes('INSERT INTO organization_academic_years')) return [{ insertId: 22 }, []];
      if (sql.includes('INSERT INTO organization_year_catalog')) return [{ insertId: 31 }, []];
      if (sql.includes('FROM organization_position_templates')) return [{ affectedRows: 2 }, []];
      return [[], []];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[], []]);

  const app = makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
  });
  const response = await request(app)
    .post('/admin/organizations/7/members/academic-years')
    .type('form')
    .send({ startYear: '2027', endYear: '2028' })
    .expect(302);

  assert.equal(response.headers.location, '/admin/organizations/7/members?academicYearId=22');
  const positionCopy = statements.find((entry) => entry.sql.includes('FROM organization_position_templates'));
  assert.deepEqual(positionCopy.params, [22, 7]);
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_year_members')), false);
  const catalogInsert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_catalog'));
  assert.match(catalogInsert.sql, /academic_year_id, is_active, created_by, updated_by/);
  assert.match(catalogInsert.sql, /VALUES \(\?, \?, 0, \?, \?\)/);
});

test('active AY activation requires organization-management permission and records the selected scope', async (t) => {
  const activationCalls = [];
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 99 }, []];
    return [[], []];
  });
  t.mock.method(directoryService, 'activateOrganizationAcademicYear', async (options) => {
    activationCalls.push(options);
    return { changed: true, academicYearName: '2027-2028' };
  });

  const unauthorizedApp = makeSearchApp({
    id: 8,
    roles: ['student'],
    permissions: [],
  });
  await request(unauthorizedApp)
    .post('/admin/organizations/7/members/academic-years/22/activate')
    .expect(403);
  assert.equal(activationCalls.length, 0);

  const authorizedApp = makeSearchApp({
    id: 5,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
  });
  await request(authorizedApp)
    .post('/admin/organizations/7/members/academic-years/22/activate')
    .expect(302)
    .expect('Location', '/admin/organizations/7/members?academicYearId=22');
  const { ipAddress, ...activationRequest } = activationCalls[0];
  assert.deepEqual(activationRequest, {
    organizationId: '7',
    academicYearId: '22',
    actorId: 5,
  });
  assert.equal(typeof ipAddress, 'string');
});

test('Create AY remains restricted to authorized System Administrators', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql) => {
    statements.push(sql);
    return [[], []];
  });
  const app = makeSearchApp({
    id: 2,
    roles: ['student'],
    permissions: [],
  });

  await request(app)
    .post('/admin/organizations/7/members/academic-years')
    .type('form')
    .send({ startYear: '2027', endYear: '2028' })
    .expect(403);
  assert.equal(statements.some((sql) => sql.includes('INSERT INTO organization_academic_years')), false);
  assert.equal(statements.some((sql) => sql.includes('SELECT id FROM organization_academic_years')), false);
});

function createAutocompleteHarness(fetchImpl) {
  class Element {
    constructor() {
      this.children = [];
      this.listeners = {};
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
      this.value = '';
      this.textContent = '';
      this.parent = null;
    }

    addEventListener(name, handler) {
      (this.listeners[name] ||= []).push(handler);
    }

    dispatch(name, event = {}) {
      event.target ||= this;
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const handler of this.listeners[name] || []) handler(event);
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }

    getAttribute(name) {
      return this.attributes[name];
    }

    removeAttribute(name) {
      delete this.attributes[name];
    }

    append(...items) {
      items.forEach((item) => {
        item.parent = this;
        this.children.push(item);
      });
    }

    replaceChildren(...items) {
      this.children.forEach((child) => { child.parent = null; });
      this.children = [];
      this.append(...items);
    }

    querySelectorAll(selector) {
      const matches = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (selector === '[role="option"]' && child.getAttribute('role') === 'option') {
            matches.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return matches;
    }

    contains(target) {
      if (target === this) return true;
      return this.children.some((child) => child.contains(target));
    }

    scrollIntoView() {}
    focus() {}
    setCustomValidity(message) { this.validationMessage = message; }
    reportValidity() { this.validityReported = true; }
  }

  const form = new Element();
  const search = new Element();
  search.dataset.searchUrl = '/admin/organizations/7/member-account-search';
  const input = new Element();
  const selectedUserId = new Element();
  const clearButton = new Element();
  clearButton.hidden = true;
  const results = new Element();
  results.hidden = true;
  const status = new Element();
  const elements = {
    '[data-member-search]': search,
    '[data-member-search-input]': input,
    '[data-selected-user-id]': selectedUserId,
    '[data-clear-account]': clearButton,
    '[data-search-results]': results,
    '[data-search-status]': status,
  };
  form.querySelector = (selector) => elements[selector] || null;
  search.contains = (target) => target === search || target === input || target === selectedUserId
    || target === clearButton || results.contains(target);
  const documentListeners = {};
  const document = {
    querySelectorAll: () => [form],
    createElement: () => new Element(),
    addEventListener(name, handler) {
      (documentListeners[name] ||= []).push(handler);
    },
  };
  const timers = [];
  const fetchCalls = [];
  const window = {
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    clearTimeout() {},
  };
  const source = require('node:fs').readFileSync(
    path.join(root, 'public', 'js', 'admin-organization-member-search.js'),
    'utf8'
  );
  require('node:vm').runInNewContext(source, {
    document,
    window,
    fetch: async (...args) => {
      fetchCalls.push(args);
      return fetchImpl(...args);
    },
    AbortController,
  });
  documentListeners.DOMContentLoaded[0]();
  return { form, search, input, selectedUserId, clearButton, results, status, timers, fetchCalls };
}

test('account search supports partial names and email, excludes current members, and limits results', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    return [[
      { id: 17, full_name: 'Avery Taylor', email: 'avery@example.test' },
      { id: 18, full_name: 'Avery Tadeo', email: 'avery.t@example.test' },
    ], []];
  });

  const byName = await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'Avery' });
  const byEmail = await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'example.test' });

  assert.deepEqual(byName, [
    { id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' },
    { id: '18', fullName: 'Avery Tadeo', email: 'avery.t@example.test' },
  ]);
  assert.deepEqual(byEmail, byName);
  const searchQueries = queries.filter(({ sql }) => sql.includes('CONCAT_WS'));
  assert.equal(searchQueries.length, 2);
  assert.match(searchQueries[0].sql, /CONCAT_WS\(' ', u\.first_name, u\.middle_name, u\.last_name\) LIKE \?/);
  assert.match(searchQueries[0].sql, /u\.email LIKE \?/);
  assert.match(searchQueries[0].sql, /u\.student_id LIKE \?/);
  assert.match(searchQueries[0].sql, /NOT EXISTS[\s\S]*organization_members/);
  assert.match(searchQueries[0].sql, /LIMIT 10/);
  assert.deepEqual(searchQueries[0].params, ['%Avery%', '%Avery%', '%Avery%', 7]);
  assert.deepEqual(searchQueries[1].params, ['%example.test%', '%example.test%', '%example.test%', 7]);
});

test('account search returns no results for short or unmatched queries', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    return [[], []];
  });

  assert.deepEqual(
    await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'A' }),
    []
  );
  assert.deepEqual(
    await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'No match' }),
    []
  );
});

test('account search is protected by the organization-management permission', async (t) => {
  t.mock.method(pool, 'execute', async () => [{ insertId: 1 }, []]);
  const response = await request(makeSearchApp({
    id: 1,
    roles: ['student'],
    permissions: [],
  })).get('/admin/organizations/7/member-account-search?q=Avery').set('Accept', 'application/json');

  assert.equal(response.status, 403);
  assert.match(
    response.body.message,
    /(?:permission|required role)/i
  );
});

test('authorized account-search route returns only selector data without caching', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    if (sql.includes('CONCAT_WS')) {
      return [[{ id: 17, full_name: 'Avery Taylor', email: 'avery@example.test' }], []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const response = await request(makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
  })).get('/admin/organizations/7/member-account-search?q=Avery');

  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.body, {
    accounts: [{ id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' }],
  });
});

test('current position list is scoped to the latest active organization school year', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2025-2026', start_year: 2025, end_year: 2026 }], []];
    }
    return [[{ id: 5, title: 'President', sort_order: 1 }], []];
  });

  const result = await directoryService.listCurrentOrganizationYearPositions(7);

  assert.equal(result.academicYear.name, '2025-2026');
  assert.deepEqual(result.positions, [{ id: 5, title: 'President', sort_order: 1 }]);
  assert.match(queries[0].sql, /oy\.is_active = 1[\s\S]*ORDER BY y\.start_year DESC, y\.id DESC[\s\S]*LIMIT 2/);
  assert.match(queries[1].sql, /p\.organization_id = \? AND p\.academic_year_id = \? AND p\.is_active = 1/);
  assert.match(
    queries[1].sql,
    /NOT EXISTS[\s\S]*assignedMember\.organization_id = p\.organization_id[\s\S]*assignedMember\.academic_year_id = p\.academic_year_id[\s\S]*assignedMember\.position_id = p\.id/
  );
  assert.deepEqual(queries[1].params, [7, 12]);
});

test('existing member editing updates status without changing legacy membership roles', async (t) => {
  const statements = [];
  const connection = {
    committed: false,
    rolledBack: false,
    released: false,
    async beginTransaction() {},
    async commit() { this.committed = true; },
    async rollback() { this.rolledBack = true; },
    release() { this.released = true; },
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('SELECT user_id FROM organization_members')) return [[{ user_id: 17 }], []];
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }], []];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }], []];
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 51 }, []];
      return [{ affectedRows: 1 }, []];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const req = {
    params: { orgId: '7', membershipId: '31' },
    body: { role: 'secretary', status: 'active' },
    session: {},
    currentUser: { id: 1 },
  };
  const res = {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };

  await adminController.updateMembership(req, res, (error) => { throw error; });

  const update = statements.find(({ sql }) => sql.includes('UPDATE organization_members SET'));
  assert.deepEqual(update.params, ['active', 31, 7]);
  assert.doesNotMatch(update.sql, /membership_role/);
  assert.equal(statements.some(({ sql }) => sql.includes('organization_year_members')), false);
  assert.equal(connection.committed, true);
  assert.equal(connection.rolledBack, false);
  assert.equal(connection.released, true);
  assert.equal(res.redirectUrl, '/admin/organizations/7/members');
});

test('adding a member creates an active membership and current-year position assignment atomically', async (t) => {
  const fake = createConnection();
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  const result = await memberService.createOrganizationMembership({
    organizationId: '7',
    userId: '17',
    positionId: '5',
    actorId: 1,
  });

  const membershipInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_members'));
  const assignmentInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_year_members'));
  const auditInserts = fake.statements.filter(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  assert.equal(result.positionTitle, 'President');
  assert.match(membershipInsert.sql, /membership_status, joined_at/);
  assert.doesNotMatch(membershipInsert.sql, /membership_role|'member'/);
  assert.deepEqual(membershipInsert.params, [7, '17']);
  assert.deepEqual(assignmentInsert.params, [7, 12, '17', '5', 0, '1', '1']);
  assert.equal(fake.statements.some(({ sql }) => /ON DUPLICATE KEY UPDATE/.test(sql)), false);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT IGNORE INTO user_roles')), true);
  assert.equal(auditInserts.length, 2);
  assert.equal(fake.connection.committed, true);
  assert.equal(fake.connection.rolledBack, false);
  assert.equal(fake.connection.released, true);
  assert.ok(fake.statements.findIndex(({ sql }) => sql === 'COMMIT') > fake.statements.findIndex(({ sql }) => sql.includes('INSERT INTO audit_logs')));
});

test('adding a member without a position appends it to the saved order deterministically', async (t) => {
  const fake = createConnection({ maxDisplayOrder: 4 });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  const result = await memberService.createOrganizationMembership({
    organizationId: '7',
    userId: '17',
    positionId: null,
    actorId: 1,
  });

  assert.equal(result.positionTitle, null);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), true);
  const yearMemberInsert = fake.statements.find(({ sql }) =>
    sql.includes('INSERT INTO organization_year_members')
  );
  assert.ok(yearMemberInsert);
  assert.match(yearMemberInsert.sql, /position_id,\s*display_order/);
  assert.deepEqual(yearMemberInsert.params, [7, 12, '17', null, 5, '1', '1']);
  assert.equal(fake.connection.committed, true);
  assert.equal(fake.connection.rolledBack, false);
});

test('an inactive membership is reactivated without creating or changing another organization membership', async (t) => {
  const fake = createConnection({ membershipExists: true, membershipStatus: 'inactive' });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await memberService.createOrganizationMembership({
    organizationId: '7',
    userId: '17',
    positionId: null,
    actorId: 1,
  });

  const reactivation = fake.statements.find(({ sql }) =>
    sql.includes("SET membership_status = 'active'")
  );
  assert.ok(reactivation);
  assert.doesNotMatch(reactivation.sql, /INSERT INTO organization_members/);
  assert.equal(fake.connection.committed, true);
});

test('Add Member controller ignores submitted role and status and redirects with success', async (t) => {
  const fake = createConnection();
  t.mock.method(pool, 'getConnection', async () => fake.connection);
  const req = {
    params: { orgId: '7' },
    body: { userId: '17', positionId: '5', role: 'president', status: 'pending' },
    session: {},
    currentUser: { id: 1 },
  };
  const res = {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };

  await adminController.addMembership(req, res, (error) => { throw error; });

  const membershipInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_members'));
  assert.match(membershipInsert.sql, /membership_status, joined_at/);
  assert.doesNotMatch(membershipInsert.sql, /membership_role|'member'/);
  assert.equal(res.redirectUrl, '/admin/organizations/7/members');
  assert.deepEqual(req.session.flash, {
    type: 'success',
    message: 'Member added and position assigned.',
  });
});

test('duplicate membership is rejected without overwriting existing member data', async (t) => {
  const fake = createConnection({ membershipExists: true });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /already has a membership/ }
  );
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
  assert.equal(fake.connection.rolledBack, true);
});

test('invalid accounts and foreign or unavailable positions are rejected', async (t) => {
  const badAccount = createConnection({ userExists: false });
  t.mock.method(pool, 'getConnection', async () => badAccount.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 404, message: /active account/ }
  );
  assert.equal(badAccount.connection.rolledBack, true);

  const badPosition = createConnection({ positionExists: false });
  t.mock.method(pool, 'getConnection', async () => badPosition.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '999',
      actorId: 1,
    }),
    { status: 409, message: /available position/ }
  );
  const scopedPositionQuery = badPosition.statements.find(({ sql }) => sql.includes('FROM organization_year_positions'));
  assert.match(scopedPositionQuery.sql, /id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.deepEqual(scopedPositionQuery.params, [999, 7, 12]);
  assert.equal(badPosition.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
  assert.equal(badPosition.connection.rolledBack, true);
});

test('existing year assignments and occupied positions are rejected', async (t) => {
  const existingAssignment = createConnection({ userAssignmentExists: true });
  t.mock.method(pool, 'getConnection', async () => existingAssignment.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /already has a position assignment/ }
  );
  assert.equal(existingAssignment.connection.rolledBack, true);

  const occupiedPosition = createConnection({ positionOccupied: true });
  t.mock.method(pool, 'getConnection', async () => occupiedPosition.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /position is no longer available/ }
  );
  assert.equal(occupiedPosition.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
});

test('assignment failure rolls back the membership and does not commit', async (t) => {
  const fake = createConnection({ failAssignmentInsert: true });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    /assignment insert failed/
  );
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), true);
  assert.equal(fake.connection.committed, false);
  assert.equal(fake.connection.rolledBack, true);
});

test('a direct forged account name cannot substitute for a selected account ID', async () => {
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: 'Avery Taylor',
      positionId: '5',
      actorId: 1,
    }),
    /Choose an account/
  );
});

test('autocomplete debounces, supports keyboard selection, and submits only the selected account ID', async () => {
  const harness = createAutocompleteHarness(async () => ({
    ok: true,
    async json() {
      return {
        accounts: [
          { id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' },
          { id: '18', fullName: 'Avery Tadeo', email: 'avery.t@example.test' },
        ],
      };
    },
  }));
  harness.input.value = 'Avery';
  harness.input.dispatch('input');
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.timers[0].delay, 250);
  harness.timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(harness.fetchCalls[0][0], /member-account-search\?q=Avery/);
  assert.equal(harness.results.hidden, false);
  assert.equal(harness.results.children.length, 2);
  assert.equal(harness.results.children[0].children[0].textContent, 'Avery Taylor');
  assert.equal(harness.results.children[0].children[1].textContent, 'avery@example.test');

  const keydown = { key: 'ArrowDown', preventDefault() { this.defaultPrevented = true; } };
  harness.input.dispatch('keydown', keydown);
  assert.equal(keydown.defaultPrevented, true);
  assert.equal(harness.input.getAttribute('aria-activedescendant'), 'organization-member-account-option-0');
  harness.input.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  assert.equal(harness.selectedUserId.value, '17');
  assert.equal(harness.input.value, 'Avery Taylor — avery@example.test');
  assert.equal(harness.results.hidden, true);
  assert.equal(harness.clearButton.hidden, false);

  harness.clearButton.dispatch('click');
  assert.equal(harness.selectedUserId.value, '');
  assert.equal(harness.input.value, '');
  assert.equal(harness.clearButton.hidden, true);
  harness.input.value = 'unselected text';
  harness.input.dispatch('input');
  assert.equal(harness.selectedUserId.value, '');
  const submit = { preventDefault() { this.defaultPrevented = true; } };
  harness.form.dispatch('submit', submit);
  assert.equal(submit.defaultPrevented, true);
  assert.equal(harness.input.validationMessage, 'Choose an account from the search results.');
});

test('autocomplete displays loading, empty, and server error states in the overlay', async () => {
  const empty = createAutocompleteHarness(async () => ({
    ok: true,
    async json() { return { accounts: [] }; },
  }));
  empty.input.value = 'Nobody';
  empty.input.dispatch('input');
  empty.timers[0].callback();
  assert.equal(empty.results.children[0].textContent, 'Searching accounts…');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(empty.results.children[0].textContent, 'No matching accounts found.');

  const failed = createAutocompleteHarness(async () => ({
    ok: false,
    async json() { return { message: 'Account service unavailable.' }; },
  }));
  failed.input.value = 'Taylor';
  failed.input.dispatch('input');
  failed.timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failed.results.children[0].textContent, 'Account service unavailable.');
});

test('Organization Overview retires roster and member-management UI but links to Manage Members', async () => {
  const viewPath = path.join(root, 'views', 'admin', 'organization-detail.ejs');
  const locals = {
    csrfToken: 'test-token',
    organization: {
      id: 7,
      name: 'Campus Organization',
      organization_status: 'active',
      join_eligibility: 'all_students',
      description: '',
      created_at: new Date('2024-01-01T00:00:00Z'),
    },
    collegeDepartments: [],
    canManageBranding: false,
    brandingAction: '',
  };
  const html = await ejs.renderFile(viewPath, locals);
  assert.match(html, /href="\/admin\/organizations\/7\/members">Manage Members<\/a>/);
  assert.match(html, /Organization overview/);
  assert.match(html, /Edit organization/);
  assert.doesNotMatch(html, /Current roster|Membership updates|data-member-search-form|membership-card|Manage Permission/);
});

test('Positions page renders one Existing Positions table instead of separate member sections', async () => {
  const viewPath = path.join(root, 'views', 'admin', 'organization-members.ejs');
  const html = await ejs.renderFile(viewPath, {
    organization: { id: 7, name: 'Campus Organization' },
    academicYears: [],
    academicYear: null,
    activeAcademicYearCount: 1,
    positions: [],
    candidates: [],
    members: [],
    directoryPath: null,
    csrfToken: 'test-token',
  });
  assert.match(html, /<h1 class="page-title">Positions<\/h1>/);
  assert.match(html, /<h2 class="card-title">Existing Positions<\/h2>/);
  assert.match(html, /aria-label="Existing Positions"/);
  assert.equal((html.match(/<table\b/g) || []).length, 1);
  assert.doesNotMatch(html, /Organization Members|Current roster|data-member-search-form|Membership updates|Add member/);
});

test('Positions member query includes unassigned memberships and sorts assigned members first', async (t) => {
  const rows = [{
    membership_id: 31,
    user_id: 17,
    first_name: 'Avery',
    last_name: 'Taylor',
    email: 'avery@example.test',
    membership_status: 'active',
    position_title: 'President',
    assignment_id: 41,
    position_id: 9,
  }, {
    membership_id: 32,
    user_id: 18,
    first_name: 'Riley',
    last_name: 'Young',
    email: 'riley@example.test',
    membership_status: 'active',
    position_title: null,
    assignment_id: null,
    position_id: null,
  }];
  let rosterQuery;
  t.mock.method(pool, 'execute', async (sql, params) => {
    rosterQuery = { sql, params };
    return [rows, []];
  });

  const members = await directoryService.listOrganizationMembersForAdmin('7', '12');
  assert.deepEqual(rosterQuery.params, [12, 7]);
  assert.match(rosterQuery.sql, /FROM organization_members om[\s\S]*LEFT JOIN organization_year_members ym/);
  assert.doesNotMatch(rosterQuery.sql, /INNER JOIN organization_year_members/);
  assert.match(rosterQuery.sql, /ORDER BY CASE WHEN ym\.position_id IS NULL THEN 1 ELSE 0 END,[\s\S]*ym\.display_order,[\s\S]*LOWER\(u\.last_name\), LOWER\(u\.first_name\), u\.id/);
  assert.deepEqual(members.map((member) => member.membership_id), [31, 32]);
  assert.equal(members[1].position_title, null);
  assert.equal((members.filter((member) => member.membership_id === 32)).length, 1);
});

test('member ordering persists independently within assigned and unassigned groups and stays scope-isolated', async (t) => {
  const fake = createMemberOrderConnection({
    validYears: [{ organizationId: 7, academicYearId: 12 }, { organizationId: 7, academicYearId: 13 }],
    memberships: [
      { organizationId: 7, userId: 11, status: 'active' },
      { organizationId: 7, userId: 12, status: 'active' },
      { organizationId: 7, userId: 13, status: 'active' },
      { organizationId: 7, userId: 14, status: 'active' },
      { organizationId: 8, userId: 81, status: 'active' },
      { organizationId: 7, userId: 91, status: 'active' },
    ],
    yearMembers: [
      { id: 101, organizationId: 7, academicYearId: 12, userId: 11, positionId: 201, displayOrder: 0 },
      { id: 102, organizationId: 7, academicYearId: 12, userId: 12, positionId: 202, displayOrder: 1 },
      { id: 103, organizationId: 7, academicYearId: 12, userId: 13, positionId: null, displayOrder: 0 },
      { id: 801, organizationId: 8, academicYearId: 12, userId: 81, positionId: null, displayOrder: 7 },
      { id: 901, organizationId: 7, academicYearId: 13, userId: 91, positionId: null, displayOrder: 4 },
    ],
  });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await directoryService.reorderOrganizationYearMembers({
    organizationId: 7,
    academicYearId: 12,
    assignedUserIds: ['12', '11'],
    unassignedUserIds: ['14', '13', '91'],
    actorId: 1,
  });

  assert.equal(fake.connection.committed, true);
  assert.equal(fake.connection.rolledBack, false);
  const reorderedYearMembers = fake.state.yearMembers.filter((member) =>
    member.organizationId === 7 && member.academicYearId === 12
  );
  assert.deepEqual(
    reorderedYearMembers.filter((member) => member.positionId !== null)
      .sort((left, right) => left.displayOrder - right.displayOrder)
      .map((member) => [member.userId, member.positionId, member.displayOrder]),
    [[12, 202, 0], [11, 201, 1]]
  );
  assert.deepEqual(
    reorderedYearMembers.filter((member) => member.positionId === null)
      .sort((left, right) => left.displayOrder - right.displayOrder)
      .map((member) => [member.userId, member.displayOrder]),
    [[14, 0], [13, 1], [91, 2]]
  );
  assert.deepEqual(
    fake.state.yearMembers.filter((member) => member.organizationId !== 7 || member.academicYearId !== 12)
      .map((member) => [member.organizationId, member.academicYearId, member.userId, member.displayOrder]),
    [[8, 12, 81, 7], [7, 13, 91, 4]]
  );
  assert.ok(fake.state.yearMembers.some((member) =>
    member.organizationId === 7 && member.academicYearId === 12 && member.userId === 14
      && member.positionId === null
  ));

  const listQuery = { rows: null, sql: null };
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    listQuery.sql = sql;
    const [academicYearId, organizationId] = params.map(Number);
    listQuery.rows = fake.state.memberships
      .filter((member) => member.organizationId === organizationId && member.status === 'active')
      .map((member) => {
        const yearMember = fake.state.yearMembers.find((item) =>
          item.organizationId === organizationId
          && item.academicYearId === academicYearId
          && item.userId === member.userId
        );
        return {
          user_id: member.userId,
          position_id: yearMember ? yearMember.positionId : null,
          display_order: yearMember ? yearMember.displayOrder : null,
        };
      })
      .sort((left, right) => {
        const groupOrder = Number(left.position_id === null) - Number(right.position_id === null);
        return groupOrder || (left.display_order ?? 0) - (right.display_order ?? 0);
      });
    return [listQuery.rows, []];
  });
  const listed = await directoryService.listOrganizationMembersForAdmin(7, 12);
  assert.deepEqual(listed.map((member) => Number(member.user_id)), [12, 11, 14, 13, 91]);
  assert.match(listQuery.sql, /ym\.display_order/);
  assert.match(listQuery.sql, /ORDER BY CASE WHEN ym\.position_id IS NULL THEN 1 ELSE 0 END,[\s\S]*ym\.display_order/);
});

test('member order rejects duplicate, missing, and foreign-scope users and rolls back database failures', async (t) => {
  const base = {
    validYears: [{ organizationId: 7, academicYearId: 12 }],
    memberships: [
      { organizationId: 7, userId: 11, status: 'active' },
      { organizationId: 7, userId: 12, status: 'active' },
    ],
    yearMembers: [
      { id: 101, organizationId: 7, academicYearId: 12, userId: 11, positionId: 201, displayOrder: 0 },
      { id: 102, organizationId: 7, academicYearId: 12, userId: 12, positionId: null, displayOrder: 0 },
    ],
  };
  for (const invalidOrder of [
    { assignedUserIds: [11, 11], unassignedUserIds: [12], status: 400 },
    { assignedUserIds: [11], unassignedUserIds: [], status: 409 },
    { assignedUserIds: [11, 99], unassignedUserIds: [12], status: 409 },
    { assignedUserIds: [11, 12], unassignedUserIds: [], status: 409 },
  ]) {
    const fake = createMemberOrderConnection(base);
    t.mock.method(pool, 'getConnection', async () => fake.connection);
    const { status, ...submittedOrder } = invalidOrder;
    await assert.rejects(
      directoryService.reorderOrganizationYearMembers({
        organizationId: 7,
        academicYearId: 12,
        ...submittedOrder,
        actorId: 1,
      }),
      { status }
    );
    if (status === 409) assert.equal(fake.connection.rolledBack, true);
    assert.deepEqual(fake.state.yearMembers.map((member) => member.displayOrder), [0, 0]);
  }

  const failing = createMemberOrderConnection({ ...base, failUpdate: true });
  t.mock.method(pool, 'getConnection', async () => failing.connection);
  await assert.rejects(
    directoryService.reorderOrganizationYearMembers({
      organizationId: 7,
      academicYearId: 12,
      assignedUserIds: [11],
      unassignedUserIds: [12],
      actorId: 1,
    }),
    /member order update failed/
  );
  assert.equal(failing.connection.rolledBack, true);
  assert.deepEqual(failing.state.yearMembers.map((member) => member.displayOrder), [0, 0]);
});

test('member ordering route requires organization-management permission', async () => {
  const response = await request(makeSearchApp({
    id: 1,
    roles: ['student'],
    permissions: [],
  })).post('/admin/organizations/7/academic-years/12/members/reorder')
    .send({ assignedUserIds: [], unassignedUserIds: [] });

  assert.equal(response.status, 403);
});

test('member drag uses a detached, opaque full-row overlay and preserves a placeholder', async () => {
  const [sorter, styles] = await Promise.all([
    fs.readFile(path.join(root, 'client', 'organization-member-sort.js'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8'),
  ]);

  assert.match(sorter, /fallbackOnBody:\s*true/);
  assert.match(sorter, /fallbackClass:\s*'organization-member-drag-overlay'/);
  assert.match(sorter, /styleDetachedPreview\(event\.item,\s*preview\)/);
  assert.match(sorter, /preview\.inert\s*=\s*true/);
  assert.match(styles, /\.organization-member-drag-overlay\s*\{[^}]*z-index:\s*2147483647 !important;[^}]*background-color:\s*var\(--color-surface,\s*#fff\) !important;[^}]*opacity:\s*1 !important;[^}]*scale:\s*1\.03;/);
  assert.match(styles, /\.organization-member-drag-overlay > td\s*\{[^}]*display:\s*block !important/);
  assert.match(styles, /\.page-admin-organization-members \[data-member-order-row\]\.sortable-ghost\s*\{[^}]*outline:\s*1px dashed/);
});

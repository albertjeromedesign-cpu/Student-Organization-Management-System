const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const { getPublicOrganizationYearMembers } = require('../services/organization-academic-year.service');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');

function installDatabaseMock(t, {
  userId = 44,
  membershipRole = 'officer',
  oldPositionTitle = 'Public Relations Officer',
  membershipRows = null,
  organizationStatus = 'active',
  currentYearId = 2026,
  assignments = [],
  systemAdmin = false,
  organizationGrants = [],
  historicalMembers = [],
  presidentAuthorities = [],
} = {}) {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: 7, organization_status: organizationStatus }]];
    }
    if (sql.includes('FROM organization_members om')
      && sql.includes("u.account_status = 'active'")) {
      return [[{ id: 71 }]];
    }
    if (sql.includes('FROM organization_members om')) {
      return [membershipRows || [{
        organization_id: 7,
        user_id: userId,
        membership_status: 'active',
        position_title: oldPositionTitle,
      }]];
    }
    if (sql.includes('SELECT academic_year_id')
      && sql.includes('FROM organization_year_catalog')
      && sql.includes('is_active = 1')) {
      return currentYearId === null
        ? [[]]
        : [[{ academic_year_id: currentYearId }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return currentYearId === null
        ? [[]]
        : [[{ id: currentYearId, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('u.profile_photo_path')) return [historicalMembers];
    if (sql.includes('FROM organization_year_members m')) {
      return [assignments.filter((assignment) =>
        Number(assignment.organization_id) === Number(params[0])
        && Number(assignment.academic_year_id) === Number(params[1])
        && Number(assignment.user_id) === Number(params[2])
      ).map((assignment) => ({
        id: assignment.id,
        academic_year_id: assignment.academic_year_id,
        position_id: assignment.position_id,
        position_title: assignment.position_title,
        membership_role: assignment.membership_role,
        position_is_active: assignment.position_is_active,
      }))];
    }
    if (sql.includes('FROM organization_president_authorities')) {
      const [organizationId, academicYearId, designatedUserId] = params.map(Number);
      return [presidentAuthorities.filter((designation) => (
        Number(designation.organization_id) === organizationId
        && Number(designation.academic_year_id) === academicYearId
        && Number(designation.user_id) === designatedUserId
        && designation.ended_at == null
        && designation.revoked_at == null
      ))];
    }
    if (sql.includes("r.name = 'system_admin'")) {
      return [systemAdmin ? [{ 1: 1 }] : []];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [organizationGrants];
    }
    return [[]];
  });
  return queries;
}

async function checkWorkspaceAccess(userId = 44, {
  roles = ['student', 'college_council'],
  allowSystemAdmin = false,
  email = null,
} = {}) {
  const req = {
    currentUser: {
      id: userId,
      email,
      roles,
      accountStatus: 'active',
    },
    params: { orgId: '7' },
    session: {},
    originalUrl: '/organizations/7/workspace',
    ip: '127.0.0.1',
    accepts: () => 'json',
  };
  let statusCode = 200;
  let responseBody;
  let nextCalled = false;
  const res = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };

  await requireOrganizationMembership({ allowSystemAdmin })(req, res, () => {
    nextCalled = true;
  });
  return { req, statusCode, responseBody, nextCalled };
}

test('workspace access requires a current-year officer assignment and uses its position title', async (t) => {
  installDatabaseMock(t, {
    assignments: [{
      id: 10,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 3,
      position_title: 'Secretary',
      membership_role: 'officer',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentOrganization.id, 7);
  assert.equal(result.req.currentMembership.position_title, 'Secretary');
});

test('active current-year assignment grants workspace entry independent of legacy membership role', async (t) => {
  const queries = installDatabaseMock(t, {
    membershipRole: 'officer',
    assignments: [{
      id: 20,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 8,
      position_title: 'SSC President',
      membership_role: 'president',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentMembership.position_title, 'SSC President');
  assert.equal(Object.hasOwn(result.req.currentMembership, 'membership_role'), false);
  assert.ok(queries.every(({ sql }) => !/membership_role/.test(sql)));
});

test('active assignment does not depend on a president or officer title', async (t) => {
  installDatabaseMock(t, {
    membershipRole: 'president',
    assignments: [{
      id: 21,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 9,
      position_title: 'Vice President for Internal Affairs',
      membership_role: 'officer',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentMembership.position_title, 'Vice President for Internal Affairs');
  assert.equal(result.req.isPresidentAuthority, false);
});

test('President Authority is attached only for the active organization and academic year', async (t) => {
  const assignment = {
    id: 21,
    organization_id: 7,
    academic_year_id: 2026,
    user_id: 44,
    position_id: 9,
    position_title: 'Treasurer',
    membership_role: 'officer',
    position_is_active: 1,
  };
  for (const { presidentAuthorities, expected } of [
    {
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 44 }],
      expected: true,
    },
    {
      presidentAuthorities: [{ organization_id: 8, academic_year_id: 2026, user_id: 44 }],
      expected: false,
    },
    {
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2025, user_id: 44 }],
      expected: false,
    },
    {
      presidentAuthorities: [{
        organization_id: 7, academic_year_id: 2026, user_id: 44, ended_at: '2027-01-01 00:00:00',
      }],
      expected: false,
    },
    {
      presidentAuthorities: [{
        organization_id: 7, academic_year_id: 2026, user_id: 44, revoked_at: '2026-10-01 00:00:00',
      }],
      expected: false,
    },
  ]) {
    installDatabaseMock(t, { assignments: [assignment], presidentAuthorities });
    const result = await checkWorkspaceAccess();
    assert.equal(result.nextCalled, true);
    assert.equal(result.req.isPresidentAuthority, expected);
    if (expected) {
      assert.deepEqual(result.req.currentOrganizationPermissions, [...ORGANIZATION_PERMISSION_KEYS]);
    } else {
      assert.deepEqual(result.req.currentOrganizationPermissions, []);
    }
    t.mock.restoreAll();
  }
});

test('inactive membership blocks workspace access even when a current-year position assignment remains', async (t) => {
  installDatabaseMock(t, {
    membershipRows: [{
      organization_id: 7,
      user_id: 44,
      membership_role: 'officer',
      membership_status: 'inactive',
      position_title: 'Secretary',
    }],
    assignments: [{
      id: 20,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 8,
      position_title: 'Secretary',
      membership_role: 'officer',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /not an active member/i);
});

test('president-like position names do not add authorization context', async (t) => {
  const queries = installDatabaseMock(t, {
    membershipRole: 'president',
    assignments: [{
      id: 23,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 11,
      position_title: 'Organization President',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentMembership.position_title, 'Organization President');
  assert.equal(Object.hasOwn(result.req.currentMembership, 'membership_role'), false);
  assert.ok(queries.every(({ sql }) => !/membership_role/.test(sql)));
});

test('a former President without a current-year assignment cannot access the workspace', async (t) => {
  installDatabaseMock(t, { membershipRole: 'president', assignments: [] });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /current academic year/i);
});

test('an inactive current-year position cannot authorize workspace access', async (t) => {
  installDatabaseMock(t, {
    membershipRole: 'president',
    assignments: [{
      id: 22,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 10,
      position_title: 'Governor',
      membership_role: 'president',
      position_is_active: 0,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
});

test('Engineering ethics officer null active-year position does not authorize workspace access', async (t) => {
  const accountEmail = 'council.engineering.and.chief.ethical.standards.officer@my.cspc.edu.ph';
  const historicalAssignment = [{
    id: 40,
    organization_id: 7,
    organization_name: 'College of Engineering and Architecture – College Student Council',
    academic_year_id: 2026,
    academic_year_name: '2026-2027',
    user_id: 43,
    position_id: 40,
    position_title: 'Chief Ethical Standards Officer',
    position_is_active: 1,
  }];
  const assignmentHistory = [{
    prior_assignment_id: 81,
    organization_id: 7,
    academic_year_id: 2027,
    user_id: 43,
    position_id: null,
    position_title: null,
    change_type: 'unassigned',
  }];

  installDatabaseMock(t, {
    userId: 43,
    oldPositionTitle: 'Chief Ethical Standards Officer',
    membershipRows: [{
      organization_id: 7,
      user_id: 43,
      membership_role: 'member',
      membership_status: 'active',
      position_title: 'Chief Ethical Standards Officer',
    }],
    currentYearId: 2027,
    assignments: [
      ...historicalAssignment,
      {
        id: 81,
        organization_id: 7,
        academic_year_id: 2027,
        user_id: 43,
        position_id: null,
        position_title: null,
        position_is_active: null,
      },
    ],
    historicalMembers: assignmentHistory,
  });

  const result = await checkWorkspaceAccess(43, {
    email: accountEmail,
  });

  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /current academic year/i);
  assert.equal(result.req.currentUser.email, accountEmail);
  assert.deepEqual(historicalAssignment[0], {
    id: 40,
    organization_id: 7,
    organization_name: 'College of Engineering and Architecture – College Student Council',
    academic_year_id: 2026,
    academic_year_name: '2026-2027',
    user_id: 43,
    position_id: 40,
    position_title: 'Chief Ethical Standards Officer',
    position_is_active: 1,
  });
  assert.deepEqual(assignmentHistory, [{
    prior_assignment_id: 81,
    organization_id: 7,
    academic_year_id: 2027,
    user_id: 43,
    position_id: null,
    position_title: null,
    change_type: 'unassigned',
  }]);
});

test('a former-year officer is denied while their historical assignment remains available', async (t) => {
  const history = [{
    user_id: 44,
    google_subject: null,
    google_profile_photo_url: null,
    first_name: 'Former',
    last_name: 'Officer',
    position_title: 'Public Relations Officer',
  }];
  const queries = installDatabaseMock(t, {
    assignments: [{
      id: 9,
      organization_id: 7,
      academic_year_id: 2025,
      user_id: 44,
      position_id: 3,
      position_title: 'Public Relations Officer',
      membership_role: 'officer',
      position_is_active: 1,
    }],
    historicalMembers: history,
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.equal(result.responseBody.message.includes('current academic year'), true);

  const historic = await getPublicOrganizationYearMembers(7, 2025);
  assert.deepEqual(historic, history);
  assert.equal(queries.some(({ sql }) => /^\s*(DELETE|UPDATE)\s/i.test(sql)), false);
});

test('switching the active year immediately denies officers assigned only to the previous year', async (t) => {
  installDatabaseMock(t, {
    currentYearId: 2027,
    assignments: [{
      id: 9,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 3,
      position_title: 'President',
      membership_role: 'president',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /current academic year/i);
});

test('a newly assigned officer can access the same organization workspace', async (t) => {
  installDatabaseMock(t, {
    userId: 55,
    assignments: [{
      id: 11,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 55,
      position_id: 5,
      position_title: 'Treasurer',
      membership_role: 'officer',
      position_is_active: 1,
    }],
  });

  const result = await checkWorkspaceAccess(55);
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentOrganization.id, 7);
  assert.equal(result.req.session.lastOrganizationWorkspaceId, 7);
});

test('an organization permission grant cannot replace a current-year assignment', async (t) => {
  const queries = installDatabaseMock(t, {
    assignments: [],
    organizationGrants: [{
      permission_key: 'organization.event_manage',
      effect: 'allow',
      expires_at: null,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_permission_grants')), false);
});

test('an assignment to an inactive current-year position does not authorize workspace access', async (t) => {
  installDatabaseMock(t, {
    assignments: [{
      id: 12,
      organization_id: 7,
      academic_year_id: 2026,
      user_id: 44,
      position_id: 3,
      position_title: 'Public Relations Officer',
      position_is_active: 0,
    }],
  });

  const result = await checkWorkspaceAccess();
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
});

test('workspace opt-in lets an active System Admin bypass membership and academic-year assignment checks', async (t) => {
  const queries = installDatabaseMock(t, {
    assignments: [],
    systemAdmin: true,
    membershipRows: [],
  });
  const result = await checkWorkspaceAccess(44, {
    roles: ['system_admin'],
    allowSystemAdmin: true,
  });
  assert.equal(result.nextCalled, true);
  assert.equal(result.req.currentMembership, null);
  assert.equal(result.req.currentOrganization.id, 7);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_members om')), false);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_year_catalog oy')), false);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_year_members m')), false);
});

test('System Admin membership actions remain blocked unless a route opts into admin access', async (t) => {
  installDatabaseMock(t, {
    assignments: [],
    systemAdmin: true,
  });
  const result = await checkWorkspaceAccess(44, { roles: ['system_admin'] });
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /member-only actions/i);
});

test('a stale System Admin session role does not bypass organization membership checks', async (t) => {
  installDatabaseMock(t, {
    assignments: [],
    systemAdmin: false,
    membershipRows: [],
  });
  const result = await checkWorkspaceAccess(44, {
    roles: ['system_admin'],
    allowSystemAdmin: true,
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /active member/i);
});

test('System Admin workspace opt-in still rejects an inactive organization', async (t) => {
  const queries = installDatabaseMock(t, {
    systemAdmin: true,
    organizationStatus: 'inactive',
  });
  const result = await checkWorkspaceAccess(44, {
    roles: ['system_admin'],
    allowSystemAdmin: true,
  });
  assert.equal(result.nextCalled, false);
  assert.equal(result.statusCode, 403);
  assert.match(result.responseBody.message, /not active/i);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_members om')), false);
});

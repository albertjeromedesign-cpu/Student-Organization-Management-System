const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { pool } = require('../config/database');
const {
  changeMembershipStatus,
  getMembers,
  WorkspaceError,
} = require('../services/organization-workspace.service');

const root = path.join(__dirname, '..');

test('organization member directory returns every matching member and ignores stale pagination parameters', async (t) => {
  let memberQuery;
  const members = Array.from({ length: 25 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    membership_role: 'member',
    membership_status: 'active',
    first_name: `Member${index + 1}`,
    last_name: 'Organization',
  }));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    memberQuery = { sql, params };
    return [members];
  });

  const result = await getMembers(7, { page: '2', pageSize: '12' });

  assert.equal(result.members.length, 25);
  assert.equal(result.totalCount, 25);
  assert.equal(result.members[24].first_name, 'Member25');
  assert.deepEqual(memberQuery.params, [7]);
  assert.match(memberQuery.sql, /WHERE om\.organization_id = \?/);
  assert.doesNotMatch(memberQuery.sql, /LIMIT\s+\?|OFFSET\s+\?/);
});

function directoryLocals({ members, keyword = '', totalCount = members.length }) {
  return {
    organization: { id: 7, name: 'College Student Council' },
    membership: { membership_role: 'president', position_title: 'President' },
    activeNav: 'workspace-members',
    currentUser: { id: 5 },
    canManageMembers: true,
    canManageMemberPermissions: false,
    canViewEvents: false,
    canViewDocuments: false,
    canViewMinutes: false,
    canManageMinutes: false,
    csrfToken: 'test-token',
    members,
    keyword,
    filters: { membershipStatus: '' },
    totalCount,
  };
}

test('organization member directory renders search, statuses, permitted actions, and all-match count without pagination', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members: [
        {
          membership_id: 13,
          user_id: 21,
          first_name: 'Alex',
          middle_name: 'J',
          last_name: 'Adams',
          position_title: 'Treasurer',
          membership_role: 'officer',
          membership_status: 'active',
          joined_at: new Date('2026-06-15T00:00:00Z'),
        },
        {
          membership_id: 14,
          user_id: 22,
          first_name: 'Bailey',
          middle_name: null,
          last_name: 'Baker',
          position_title: null,
          membership_role: 'member',
          membership_status: 'inactive',
          joined_at: null,
        },
      ],
      keyword: 'Alex',
      totalCount: 2,
    })
  );

  assert.match(html, /class="workspace-page workspace-page--with-nav"/);
  assert.match(html, /action="\/organizations\/7\/members" method="GET"/);
  assert.match(html, /id="member-search" type="search" name="keyword" value="Alex"/);
  assert.match(html, /2 matching members/);
  assert.match(html, /Showing all matching members/);
  assert.match(html, /data-label="Position">Treasurer<\/td>/);
  assert.match(html, /data-label="Position">Officer<\/td>/);
  assert.match(html, /status-badge--active">active/);
  assert.match(html, /status-badge--inactive">inactive/);
  assert.match(html, /\/members\/13\/status/);
  assert.match(html, /data-confirm-title="Remove from Organization\?"/);
  assert.match(html, /data-confirm-message="Are you sure you want to remove this officer from the organization\? They will lose access to the organization workspace\. Their historical records and position assignments will be preserved\."/);
  assert.match(html, /data-confirm-label="Remove"/);
  assert.match(html, /<button class="button button--danger" type="submit">Remove<\/button>/);
  assert.equal((html.match(/>Remove<\/button>/g) || []).length, 1);
  assert.doesNotMatch(html, />Deactivate</);
  assert.doesNotMatch(html, /membershipRole|member-role-filter|\/members\/\d+\/role|name="role"/);
  assert.doesNotMatch(html, /<option[^>]*>Member<\/option>/);
  assert.doesNotMatch(html, /No permitted action/);
  assert.doesNotMatch(html, /data-adaptive-pagination|data-page-size|data-live-search-page|workspace-pagination|organization-members__pagination|Page \d+ of/);
});

test('organization member directory displays more than ten matching members in one result set', async () => {
  const members = Array.from({ length: 25 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    first_name: `Member${index + 1}`,
    middle_name: null,
    last_name: 'Organization',
    position_title: 'Member',
    membership_role: 'member',
    membership_status: 'active',
    joined_at: null,
  }));
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({ members })
  );

  assert.equal((html.match(/<tr>/g) || []).length, 26);
  assert.match(html, /Member25/);
  assert.match(html, /25 matching members/);
  assert.doesNotMatch(html, /data-adaptive-pagination|data-page-size|data-live-search-page|workspace-pagination|organization-members__pagination|Page \d+ of/);
});

test('organization member directory shows a clear empty search state without management controls', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({ members: [], keyword: 'Nobody', totalCount: 0 }),
      canManageMembers: false,
    }
  );

  assert.match(html, /No members matched your search or filters\./);
  assert.match(html, /href="\/organizations\/7\/members">Clear search and filters/);
  assert.doesNotMatch(html, /\/members\/\d+\/role|\/members\/\d+\/status/);
  assert.doesNotMatch(html, /<table class="workspace-table organization-members__table">/);
});

test('users without membership management permission do not see Remove', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({
        members: [{
          membership_id: 13,
          user_id: 21,
          first_name: 'Alex',
          middle_name: null,
          last_name: 'Adams',
          position_title: 'Treasurer',
          membership_role: 'officer',
          membership_status: 'active',
          joined_at: null,
        }],
      }),
      canManageMembers: false,
    }
  );

  assert.doesNotMatch(html, />Remove</);
  assert.doesNotMatch(html, /\/members\/13\/status/);
});

test('authorized users cannot see Remove for themselves or the President', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members: [
        {
          membership_id: 13,
          user_id: 5,
          first_name: 'Current',
          middle_name: null,
          last_name: 'User',
          position_title: 'Secretary',
          membership_role: 'officer',
          membership_status: 'active',
          joined_at: null,
        },
        {
          membership_id: 14,
          user_id: 22,
          first_name: 'Organization',
          middle_name: null,
          last_name: 'President',
          position_title: 'President',
          membership_role: 'president',
          membership_status: 'active',
          joined_at: null,
        },
      ],
    }),
  );

  assert.doesNotMatch(html, />Remove</);
  assert.doesNotMatch(html, /\/members\/13\/status|\/members\/14\/status/);
});

test('authorized permission managers can open their own and other active members’ permission workflows', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({
        members: [
          {
            membership_id: 31,
            user_id: 21,
            first_name: 'Selected',
            middle_name: null,
            last_name: 'Officer',
            position_title: 'Treasurer',
            membership_role: 'officer',
            membership_status: 'active',
            joined_at: null,
          },
          {
            membership_id: 32,
            user_id: 5,
            first_name: 'Current',
            middle_name: null,
            last_name: 'User',
            position_title: 'Secretary',
            membership_role: 'officer',
            membership_status: 'active',
            joined_at: null,
          },
          {
            membership_id: 33,
            user_id: 23,
            first_name: 'Inactive',
            middle_name: null,
            last_name: 'Officer',
            position_title: 'Member',
            membership_role: 'officer',
            membership_status: 'inactive',
            joined_at: null,
          },
        ],
      }),
      canManageMembers: false,
      canManageMemberPermissions: true,
    },
  );

  assert.match(html, /href="\/organizations\/7\/members\/31\/permissions">Manage Permission<\/a>/);
  assert.match(html, /href="\/organizations\/7\/members\/32\/permissions">Manage Permission<\/a>/);
  assert.doesNotMatch(html, /\/members\/33\/permissions/);
  assert.doesNotMatch(html, /\/members\/31\/status|>Remove</);
});

test('workspace permission action follows the current organization membership permission', async (t) => {
  const workspaceController = require('../controllers/organization-workspace.controller');
  t.mock.method(pool, 'execute', async () => [[{
    membership_id: 31,
    user_id: 21,
    membership_role: 'officer',
    membership_status: 'active',
    first_name: 'Selected',
    middle_name: null,
    last_name: 'Officer',
  }]]);
  const renderMembers = async (currentUser, currentOrganizationPermissions) => {
    let locals;
    await workspaceController.showMembers(
      {
        currentOrganization: { id: 7, name: 'CSPC Organization' },
        currentOrganizationPermissions,
        currentMembership: {},
        currentUser,
        isSystemAdminForOrganization: currentUser.roles.includes('system_admin'),
        originalUrl: '/organizations/7/members',
        query: {},
      },
      {
        renderPage(view, pageLocals) {
          assert.equal(view, 'organization/members');
          locals = pageLocals;
        },
      },
      (error) => { throw error; },
    );
    return locals;
  };

  const membershipManager = await renderMembers(
    {
      id: 5,
      accountStatus: 'active',
      roles: ['student'],
      permissions: ['organization.membership_manage'],
    },
    ['organization.membership_manage'],
  );
  assert.equal(membershipManager.canManageMembers, true);
  assert.equal(membershipManager.canManageMemberPermissions, true);

  const userWithoutPermission = await renderMembers(
    {
      id: 5,
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
    },
    [],
  );
  assert.equal(userWithoutPermission.canManageMemberPermissions, false);
});

test('member directory responsive rules stack rows and action controls below tablet width', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const responsiveDirectory = css.match(
    /@media \(max-width: 1024px\) \{[\s\S]*?\.organization-members__table tbody tr \{[\s\S]*?\n\}/
  )?.[0];

  assert.ok(responsiveDirectory);
  assert.match(responsiveDirectory, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveDirectory, /overflow:\s*visible/);
  assert.match(css, /\.organization-members__table tbody \.organization-members__actions-cell\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/);
  assert.match(css, /\.organization-members__actions,\s*\.organization-members__remove-form\s*\{[^}]*align-items:\s*center;/);
  assert.doesNotMatch(css, /\.organization-members__role-form/);
});

test('workspace keeps membership status management permission-gated', async (t) => {
  const router = require('../routes/organization-workspace.routes');
  const routes = router.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route);
  const statusRoute = routes.find((route) => route.path === '/:organizationId/members/:membershipId/status');

  assert.ok(statusRoute);
  assert.equal(statusRoute.methods.post, true);
  assert.equal(statusRoute.stack.length, 2);

  t.mock.method(pool, 'execute', async () => [[]]);
  const permissionCheck = statusRoute.stack[0].handle;
  const makeRequest = (permissions) => ({
    currentUser: { id: 5 },
    params: { organizationId: '7' },
    currentOrganization: { id: 7 },
    currentOrganizationPermissions: permissions,
    originalUrl: '/organizations/7/members/13/status',
    ip: '127.0.0.1',
  });
  const runPermissionCheck = async (request) => new Promise((resolve) => {
    permissionCheck(request, {}, (error) => resolve(error || null));
  });

  const denied = await runPermissionCheck(makeRequest([]));
  assert.equal(denied.status, 403);
  assert.equal(await runPermissionCheck(makeRequest(['organization.membership_manage'])), null);
});

function createMemberStatusConnection({
  canManageMemberships,
  targetUserId = 21,
  targetRole = 'member',
  otherActiveMembership = false,
}) {
  const statements = [];
  const memberships = [{
    id: 13,
    organizationId: 7,
    userId: targetUserId,
    role: targetRole,
    status: 'active',
  }];
  if (targetUserId !== 5) {
    memberships.push({
      id: 10,
      organizationId: 7,
      userId: 5,
      role: 'officer',
      status: 'active',
    });
  }
  if (otherActiveMembership) {
    memberships.push({
      id: 22,
      organizationId: 8,
      userId: targetUserId,
      role: 'officer',
      status: 'active',
    });
  }
  const positionAssignments = [
    { id: 1, organizationId: 7, academicYearId: 2026, userId: 5, positionId: 2 },
    { id: 2, organizationId: 7, academicYearId: 2026, userId: targetUserId, positionId: 3 },
  ];
  let committed = false;
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_members om') && sql.includes('u.account_status')) {
        return [memberships
          .filter((member) => (
            member.organizationId === Number(params[0])
            && member.userId === Number(params[1])
            && member.status === 'active'
          ))
          .map((member) => ({ id: member.id, user_id: member.userId, membership_status: member.status }))];
      }
      if (sql.includes('FROM organization_year_catalog')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 }]];
      }
      if (sql.includes('FROM organization_year_members m')) {
        const assignment = positionAssignments.find((row) => (
          row.organizationId === Number(params[0])
          && row.academicYearId === Number(params[1])
          && row.userId === Number(params[2])
        ));
        return [assignment
          ? [{ id: assignment.id, position_id: assignment.positionId, position_is_active: 1 }]
          : []];
      }
      if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) return [[]];
      if (sql.includes('FROM organization_permission_grants')) {
        return [canManageMemberships
          ? [{ permission_key: 'organization.membership_manage', effect: 'allow', expires_at: null }]
          : []];
      }
      if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
      if (sql.includes('SELECT id, user_id, membership_role, membership_status')) {
        const [membershipId, organizationId] = params.map(Number);
        const target = memberships.find((member) => (
          member.id === membershipId
          && member.organizationId === organizationId
        ));
        return [target
          ? [{
            id: target.id,
            user_id: target.userId,
            membership_role: target.role,
            membership_status: target.status,
          }]
          : []];
      }
      if (sql.includes('SELECT id') && sql.includes('FROM organization_members')
        && sql.includes('WHERE organization_id = ? AND user_id = ?')) {
        const [organizationId, userId] = params.map(Number);
        const member = memberships.find((row) => (
          row.organizationId === organizationId && row.userId === userId && row.status === 'active'
        ));
        return [member ? [{ id: member.id }] : []];
      }
      if (sql.includes('FROM organization_members om') && sql.includes('INNER JOIN organizations o')) {
        const userId = Number(params[0]);
        const activeMembership = memberships.find((row) => (
          row.userId === userId && row.status === 'active'
        ));
        return [activeMembership ? [{ 1: 1 }] : []];
      }
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 4 }]];
      if (sql.includes("UPDATE organization_members SET membership_status = 'inactive'")) {
        const target = memberships.find((member) => member.id === Number(params[0]));
        if (target) target.status = 'inactive';
        return [{ affectedRows: target ? 1 : 0 }];
      }
      return [{ affectedRows: 1 }];
    },
    async commit() {
      committed = true;
    },
    async rollback() {
      rolledBack = true;
    },
    release() {},
  };
  return {
    connection,
    statements,
    memberships,
    positionAssignments,
    wasCommitted: () => committed,
    wasRolledBack: () => rolledBack,
  };
}

test('authorized membership managers can still deactivate a participant', async (t) => {
  const fixture = createMemberStatusConnection({ canManageMemberships: true });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await changeMembershipStatus({
    organizationId: 7,
    membershipId: 13,
    actorId: 5,
    status: 'inactive',
  });

  assert.ok(fixture.statements.some(({ sql }) => sql.includes(
    "UPDATE organization_members SET membership_status = 'inactive'",
  )));
  assert.ok(fixture.statements.some(({ sql, params }) => (
    sql.includes('INSERT INTO audit_logs') && params[1] === 'organization.member.deactivated'
  )));
  assert.ok(fixture.statements.some(({ sql, params }) => (
    sql.includes('INSERT INTO notifications')
      && params[1] === 'organization_membership'
      && params[6] === '/student/profile'
  )));
  assert.ok(fixture.statements.some(({ sql }) => sql.startsWith('DELETE ur FROM user_roles')));
  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'inactive');
  assert.deepEqual(fixture.positionAssignments, [
    { id: 1, organizationId: 7, academicYearId: 2026, userId: 5, positionId: 2 },
    { id: 2, organizationId: 7, academicYearId: 2026, userId: 21, positionId: 3 },
  ]);
  assert.equal(fixture.wasCommitted(), true);
  assert.equal(fixture.wasRolledBack(), false);
});

test('participants without membership management permission cannot deactivate another participant', async (t) => {
  const fixture = createMemberStatusConnection({ canManageMemberships: false });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await assert.rejects(
    changeMembershipStatus({
      organizationId: 7,
      membershipId: 13,
      actorId: 5,
      status: 'inactive',
    }),
    (error) => error instanceof WorkspaceError && error.status === 403,
  );

  assert.equal(fixture.statements.some(({ sql }) => sql.includes(
    "UPDATE organization_members SET membership_status = 'inactive'",
  )), false);
  assert.equal(fixture.wasCommitted(), false);
  assert.equal(fixture.wasRolledBack(), true);
});

test('membership managers cannot remove their own membership or the President server-side', async (t) => {
  let fixture;
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  for (const { targetUserId, targetRole, expectedMessage } of [
    {
      targetUserId: 5,
      targetRole: 'officer',
      expectedMessage: /own organization membership/,
    },
    {
      targetUserId: 21,
      targetRole: 'president',
      expectedMessage: /organization President/,
    },
  ]) {
    fixture = createMemberStatusConnection({
      canManageMemberships: true,
      targetUserId,
      targetRole,
    });

    await assert.rejects(
      changeMembershipStatus({
        organizationId: 7,
        membershipId: 13,
        actorId: 5,
        status: 'inactive',
      }),
      (error) => error instanceof WorkspaceError
        && error.status === 403
        && expectedMessage.test(error.message),
    );
    assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'active');
    assert.equal(fixture.wasRolledBack(), true);
  }
});

test('removing a member leaves their active memberships in other organizations intact', async (t) => {
  const fixture = createMemberStatusConnection({
    canManageMemberships: true,
    otherActiveMembership: true,
  });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await changeMembershipStatus({
    organizationId: 7,
    membershipId: 13,
    actorId: 5,
    status: 'inactive',
  });

  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'inactive');
  assert.equal(fixture.memberships.find((member) => member.id === 22).status, 'active');
  assert.equal(fixture.statements.some(({ sql }) => sql.startsWith('DELETE ur FROM user_roles')), false);
  assert.ok(fixture.statements.some(({ sql }) => sql.startsWith('INSERT IGNORE INTO user_roles')));
});

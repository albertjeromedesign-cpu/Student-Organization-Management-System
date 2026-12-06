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

test('organization member directory returns every officer for the actual active year, not the newest year', async (t) => {
  let countQuery;
  let memberQuery;
  const academicYears = [
    { id: 2027, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 0 },
    { id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 },
  ];
  const members = Array.from({ length: 42 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    membership_role: 'officer',
    membership_status: 'active',
    position_title: 'Officer',
    first_name: `Member${index + 1}`,
    last_name: 'Organization',
  }));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[academicYears.find((year) => year.is_active === 1)]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [academicYears];
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) {
      countQuery = { sql, params };
      return [[{ total: 42 }]];
    }
    if (sql.includes('SELECT om.id AS membership_id')) {
      memberQuery = { sql, params };
      const limit = params[params.length - 2];
      const offset = params[params.length - 1];
      return [members.slice(offset, offset + limit)];
    }
    return [[]];
  });

  const result = await getMembers(7);

  assert.equal(result.members.length, 15);
  assert.equal(result.totalCount, 42);
  assert.equal(result.members[0].first_name, 'Member1');
  assert.equal(result.members[14].first_name, 'Member15');
  assert.equal(result.academicYear.id, 2026);
  assert.equal(result.isCurrentAcademicYear, true);
  assert.equal(result.page, 1);
  assert.equal(result.totalPages, 3);
  assert.equal(result.rangeStart, 1);
  assert.equal(result.rangeEnd, 15);
  assert.deepEqual(countQuery.params, [7, 2026, 1]);
  assert.deepEqual(memberQuery.params, [7, 2026, 1, 15, 0]);
  assert.match(countQuery.sql, /om\.membership_status = 'active'/);
  assert.match(memberQuery.sql, /om\.membership_status = 'active'/);
  assert.match(memberQuery.sql, /LIMIT \? OFFSET \?$/);
  assert.match(memberQuery.sql, /year_member\.academic_year_id = \?/);
  assert.match(memberQuery.sql, /\? = 0 OR year_position\.is_active = 1/);
  assert.match(memberQuery.sql, /year_member\.position_id/);
  assert.match(memberQuery.sql, /organization_president_authorities/);
  assert.doesNotMatch(memberQuery.sql, /membership_role|position_title.*president/i);
});

test('42 filtered officers paginate by 15 without skips or duplicates', async (t) => {
  const academicYears = [
    { id: 2027, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 0 },
    { id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 },
  ];
  const fixture = Array.from({ length: 42 }, (_, index) => ({
    id: index + 1,
    membership_id: index + 1,
    user_id: index + 1001,
    membership_role: 'officer',
    membership_status: 'active',
    position_title: 'Treasurer',
    position_priority: 1,
    first_name: 'CSPC',
    last_name: `Officer ${String(index + 1).padStart(2, '0')}`,
  }));
  fixture.push(
    {
      id: 43, membership_id: 43, user_id: 1043, membership_role: 'officer',
      membership_status: 'active', position_title: 'Treasurer', first_name: 'Other',
      last_name: 'Search', position_priority: 1,
    },
    {
      id: 44, membership_id: 44, user_id: 1044, membership_role: 'officer',
      membership_status: 'active', position_title: 'Secretary', first_name: 'CSPC',
      last_name: 'Wrong Position', position_priority: 2,
    },
    {
      id: 45, membership_id: 45, user_id: 1045, membership_role: 'officer',
      membership_status: 'inactive', position_title: 'Treasurer', first_name: 'CSPC',
      last_name: 'Inactive', position_priority: 1,
    },
  );
  const countQueries = [];
  const memberQueries = [];
  const filteredFixture = (params) => {
    const searchTerm = params[3].slice(1, -1).toLowerCase();
    const position = params[6].toLowerCase();
    return fixture.filter((member) => (
      [member.first_name, member.middle_name, member.last_name]
        .some((value) => String(value || '').toLowerCase().includes(searchTerm))
      && member.position_title.toLowerCase() === position
      && (params[2] !== 1 || member.membership_status === 'active')
    ));
  };
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[academicYears.find((year) => year.is_active === 1)]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [academicYears];
    if (sql.includes('FROM organization_year_members position_member')) {
      return [[{ title: 'Treasurer', sort_order: 1 }, { title: 'Secretary', sort_order: 2 }]];
    }
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) {
      countQueries.push({ sql, params });
      return [[{ total: filteredFixture(params).length }]];
    }
    if (sql.includes('SELECT om.id AS membership_id')) {
      const limit = params[params.length - 2];
      const offset = params[params.length - 1];
      memberQueries.push({ sql, params, limit, offset });
      return [filteredFixture(params.slice(0, -2)).slice(offset, offset + limit)];
    }
    return [[]];
  });

  const pages = [];
  for (const page of [undefined, '2', '3']) {
    pages.push(await getMembers(7, {
      keyword: 'CSPC',
      position: 'Treasurer',
      page,
    }));
  }
  assert.deepEqual(pages.map((result) => result.members.map((member) => member.membership_id)), [
    Array.from({ length: 15 }, (_, index) => index + 1),
    Array.from({ length: 15 }, (_, index) => index + 16),
    Array.from({ length: 12 }, (_, index) => index + 31),
  ]);
  assert.ok(pages.every((result) => result.totalCount === 42 && result.totalPages === 3));
  assert.deepEqual(pages.map(({ page, rangeStart, rangeEnd }) => [page, rangeStart, rangeEnd]), [
    [1, 1, 15],
    [2, 16, 30],
    [3, 31, 42],
  ]);
  assert.deepEqual(memberQueries.map(({ limit, offset }) => [limit, offset]), [
    [15, 0],
    [15, 15],
    [15, 30],
  ]);
  const allMembershipIds = pages.flatMap((result) =>
    result.members.map((member) => member.membership_id));
  assert.equal(new Set(allMembershipIds).size, 42);
  assert.deepEqual(allMembershipIds, Array.from({ length: 42 }, (_, index) => index + 1));
  assert.equal(countQueries.length, 3);
  assert.ok(memberQueries.every(({ params }, index) => (
    JSON.stringify(params.slice(0, -2)) === JSON.stringify(countQueries[index].params)
  )));
  assert.ok(countQueries.every(({ params }) => (
    JSON.stringify(params) === JSON.stringify([7, 2026, 1, '%CSPC%', '%CSPC%', '%CSPC%', 'Treasurer'])
  )));
  assert.ok(countQueries.every(({ sql }) => (
    sql.includes('year_member.academic_year_id = ?')
    && sql.includes('LOWER(TRIM(year_position.title)) = LOWER(TRIM(?))')
    && sql.includes("om.membership_status = 'active'")
    && sql.includes('u.first_name LIKE ?')
    && sql.includes('COUNT(DISTINCT year_member.id)')
  )));
  assert.ok(memberQueries.every(({ sql }) => /LIMIT \? OFFSET \?$/.test(sql)));
});

test('selecting a historical year returns only its assigned officers', async (t) => {
  const academicYears = [
    { id: 2027, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 0 },
    { id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 },
    { id: 2025, name: '2024-2025', start_year: 2024, end_year: 2025, is_active: 0 },
  ];
  const assignedByYear = {
    2025: [{
      membership_id: 15,
      user_id: 15,
      first_name: 'Former',
      position_title: 'Secretary',
      position_is_active: 0,
      membership_status: 'inactive',
      academic_year_deactivated_id: 2025,
    }],
    2026: [{
      membership_id: 16,
      user_id: 16,
      first_name: 'Current',
      position_title: 'Treasurer',
      position_is_active: 1,
    }],
  };
  const selectedQueries = [];
  const memberQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[academicYears.find((year) => year.is_active === 1)]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [academicYears];
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) return [[{ total: params[1] === 2025 ? 1 : 1 }]];
    if (sql.includes('SELECT om.id AS membership_id')) {
      selectedQueries.push(params[1]);
      memberQueries.push({ sql, academicYearId: params[1] });
      return [assignedByYear[params[1]] || []];
    }
    return [[]];
  });

  const historical = await getMembers(7, { academicYearId: '2025' });
  const active = await getMembers(7);

  assert.equal(historical.isHistoricalAcademicYear, true);
  assert.equal(historical.isCurrentAcademicYear, false);
  assert.deepEqual(historical.members.map((member) => member.first_name), ['Former']);
  assert.equal(historical.members[0].membership_status, 'inactive');
  assert.deepEqual(active.members.map((member) => member.first_name), ['Current']);
  assert.deepEqual(selectedQueries, [2025, 2026]);
  assert.doesNotMatch(memberQueries[0].sql, /om\.membership_status = 'active'/);
  assert.match(memberQueries[1].sql, /om\.membership_status = 'active'/);
});

test('active members are included automatically with search and position filters before pagination', async (t) => {
  let memberQuery;
  const members = Array.from({ length: 18 }, (_, index) => ({
    membership_id: index + 16,
    user_id: index + 116,
    first_name: `Lee${index + 1}`,
    last_name: 'Officer',
    position_title: 'Treasurer',
    membership_status: 'active',
  }));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) {
      return [[{ title: 'Secretary', sort_order: 1 }, { title: 'Treasurer', sort_order: 2 }]];
    }
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) return [[{ total: 18 }]];
    if (sql.includes('SELECT om.id AS membership_id')) {
      memberQuery = { sql, params };
      return [members.slice(params[params.length - 1], params[params.length - 1] + params[params.length - 2])];
    }
    return [[]];
  });

  const result = await getMembers(7, {
    keyword: 'Lee',
    position: 'treasurer',
    page: '2',
  });

  assert.equal(result.members.length, 3);
  assert.equal(result.totalCount, 18);
  assert.equal(result.filters.position, 'Treasurer');
  assert.deepEqual(result.filters, { position: 'Treasurer' });
  assert.deepEqual(result.positionOptions, ['Secretary', 'Treasurer']);
  assert.deepEqual(memberQuery.params, [7, 2026, 1, '%Lee%', '%Lee%', '%Lee%', 'Treasurer', 15, 15]);
  assert.match(memberQuery.sql, /LIMIT \? OFFSET \?$/);
  assert.match(memberQuery.sql, /LOWER\(TRIM\(year_position\.title\)\) = LOWER\(TRIM\(\?\)\)/);
  assert.match(memberQuery.sql, /om\.membership_status = 'active'/);
  assert.doesNotMatch(memberQuery.sql, /om\.membership_status = \?/);
});

test('manually deactivated members are excluded from the current directory automatically', async (t) => {
  const members = [
    { membership_id: 1, user_id: 101, first_name: 'Active', membership_status: 'active' },
    {
      membership_id: 2,
      user_id: 102,
      first_name: 'Removed',
      membership_status: 'inactive',
      academic_year_deactivated_id: null,
    },
  ];
  const directoryQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) {
      directoryQueries.push({ sql, params });
      return [[{ total: members.filter((member) => member.membership_status === 'active').length }]];
    }
    if (sql.includes('SELECT om.id AS membership_id')) {
      directoryQueries.push({ sql, params });
      return [members.filter((member) => member.membership_status === 'active')];
    }
    return [[]];
  });

  const result = await getMembers(7);

  assert.equal(result.totalCount, 1);
  assert.deepEqual(result.members.map((member) => member.first_name), ['Active']);
  assert.ok(directoryQueries.every(({ sql }) => /om\.membership_status = 'active'/.test(sql)));
  assert.deepEqual(directoryQueries.map(({ params }) => params), [
    [7, 2026, 1],
    [7, 2026, 1, 15, 0],
  ]);
});

test('member directory clamps invalid pages and handles empty filtered results', async (t) => {
  const members = Array.from({ length: 18 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 100,
    first_name: `Member${index + 1}`,
    position_title: 'Treasurer',
    membership_status: 'active',
  }));
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) {
      return [[{ total: params.includes('%No match%') ? 0 : 18 }]];
    }
    if (sql.includes('SELECT om.id AS membership_id')) {
      queries.push(sql);
      if (params.includes('%No match%')) return [[]];
      const limit = params[params.length - 2];
      const offset = params[params.length - 1];
      return [members.slice(offset, offset + limit)];
    }
    return [[]];
  });

  const invalid = await getMembers(7, { page: '-2' });
  const outOfRange = await getMembers(7, { page: '999' });
  const empty = await getMembers(7, { page: '999', keyword: 'No match' });

  assert.equal(invalid.page, 1);
  assert.equal(invalid.members.length, 15);
  assert.equal(invalid.rangeStart, 1);
  assert.equal(invalid.rangeEnd, 15);
  assert.equal(outOfRange.page, 2);
  assert.equal(outOfRange.members.length, 3);
  assert.equal(outOfRange.rangeStart, 16);
  assert.equal(outOfRange.rangeEnd, 18);
  assert.equal(empty.totalCount, 0);
  assert.deepEqual(empty.members, []);
  assert.equal(queries.length, 2);
  assert.ok(queries.every((sql) => /LIMIT \? OFFSET \?$/.test(sql)));
});

function directoryLocals({
  members,
  keyword = '',
  totalCount = members.length,
  page = 1,
  pageSize = 15,
  totalPages = Math.ceil(totalCount / pageSize),
  rangeStart = totalCount ? (page - 1) * pageSize + 1 : 0,
  rangeEnd = totalCount ? Math.min(page * pageSize, totalCount) : 0,
  positionFilter = '',
  positionOptions = [],
  academicYears = [{ id: 2026, name: '2025-2026', is_active: 1 }],
  academicYear = { id: 2026, name: '2025-2026', is_active: 1 },
  isCurrentAcademicYear = true,
  directoryReturnHref = '/organizations/7/members?academicYearId=2026',
  directoryClearHref = '/organizations/7/members?academicYearId=2026',
} = {}) {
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
    isCurrentAcademicYear,
    activeAcademicYearCount: academicYears.filter((year) => Number(year.is_active) === 1).length,
    academicYears,
    academicYear,
    academicYearTabHrefs: {
      '2026': '/organizations/7/members?academicYearId=2026',
      '2025': '/organizations/7/members?academicYearId=2025',
    },
    directoryReturnHref,
    directoryClearHref,
    csrfToken: 'test-token',
    members,
    keyword,
    filters: { position: positionFilter },
    totalCount,
    page,
    pageSize,
    totalPages,
    rangeStart,
    rangeEnd,
    positionOptions,
  };
}

test('organization member directory renders filters, actions, and pagination', async () => {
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
          membership_role: 'president',
          membership_status: 'active',
          position_title: 'President',
          joined_at: null,
        },
      ],
      keyword: 'Alex',
      totalCount: 2,
      positionFilter: 'Treasurer',
      positionOptions: ['Treasurer', 'Secretary'],
      page: 1,
      totalPages: 1,
      rangeStart: 1,
      rangeEnd: 2,
    })
  );

  assert.match(html, /class="workspace-page workspace-page--with-nav"/);
  assert.match(html, /action="\/organizations\/7\/members" method="GET"/);
  assert.match(html, /name="academicYearId" value="2026"/);
  assert.match(html, /id="member-search" type="search" name="keyword" value="Alex"/);
  assert.match(html, /name="position" data-live-search-filter/);
  assert.match(html, /<option value="Treasurer" selected>Treasurer<\/option>/);
  assert.match(html, /role="tab"[^>]+aria-selected="true"/);
  assert.match(html, /2025-2026/);
  assert.match(html, /ACTIVE/);
  assert.match(html, /2 matching officers/);
  assert.match(html, /Showing officers assigned in 2025-2026/);
  assert.match(html, /data-label="Position">Treasurer<\/td>/);
  assert.match(html, /data-label="Position">President<\/td>/);
  assert.equal((html.match(/<th scope="col">/g) || []).length, 4);
  assert.doesNotMatch(html, /<th scope="col">Status<\/th>|data-label="Status"|member-status-filter|name="membershipStatus"/);
  assert.match(html, /\/members\/13\/status/);
  assert.match(html, /name="returnTo" value="\/organizations\/7\/members\?academicYearId=2026"/);
  assert.match(html, /data-confirm-title="Remove from Organization\?"/);
  assert.match(html, /data-confirm-message="Are you sure you want to remove this officer from the organization\? They will lose access to the organization workspace\. Their historical records and position assignments will be preserved\."/);
  assert.match(html, /data-confirm-label="Remove"/);
  assert.match(html, /<button class="button button--danger" type="submit">Remove<\/button>/);
  assert.equal((html.match(/>Remove<\/button>/g) || []).length, 2);
  assert.doesNotMatch(html, />Deactivate</);
  assert.doesNotMatch(html, /membershipRole|member-role-filter|\/members\/\d+\/role|name="role"/);
  assert.doesNotMatch(html, /<option[^>]*>Member<\/option>/);
  assert.doesNotMatch(html, /No permitted action/);
  assert.doesNotMatch(html, /Add Academic Year|Create AY|\/members\/academic-years/);
  assert.match(html, /Showing 1-2 of 2/);
  assert.match(html, /aria-label="Member directory pages"/);
  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.doesNotMatch(organizationCss, /\.organization-members__table-wrap\s*\{[^}]*max-height:/);
  assert.doesNotMatch(organizationCss, /\.organization-members__table-wrap\s*\{[^}]*overflow-y:/);
});

test('historical Academic Year directories are read-only and preserve the selected year in tab links', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({
        members: [{
          membership_id: 18,
          user_id: 28,
          first_name: 'Former',
          middle_name: null,
          last_name: 'Officer',
          position_title: 'Secretary',
          membership_role: 'officer',
          membership_status: 'inactive',
          joined_at: null,
        }],
        academicYears: [
          { id: 2026, name: '2025-2026', is_active: 1 },
          { id: 2025, name: '2024-2025', is_active: 0 },
        ],
        academicYear: { id: 2025, name: '2024-2025', is_active: 0 },
        isCurrentAcademicYear: false,
        keyword: 'Former',
        positionFilter: 'Secretary',
        positionOptions: ['Secretary'],
        totalCount: 16,
      }),
      canManageMembers: true,
      canManageMemberPermissions: true,
      academicYearTabHrefs: {
        '2026': '/organizations/7/members?academicYearId=2026&keyword=Former&position=Secretary',
        '2025': '/organizations/7/members?academicYearId=2025&keyword=Former&position=Secretary',
      },
    }
  );

  assert.match(html, /This Academic Year is read-only/);
  assert.match(html, /href="\/organizations\/7\/members\?academicYearId=2026&amp;keyword=Former&amp;position=Secretary"/);
  assert.match(html, /href="\/organizations\/7\/members\?academicYearId=2025&amp;keyword=Former&amp;position=Secretary"/);
  assert.match(html, /Former/);
  assert.doesNotMatch(html, /<th scope="col">Status<\/th>|data-label="Status"|member-status-filter|name="membershipStatus"/);
  assert.doesNotMatch(html, /members\?academicYearId=2025&amp;page=/);
  assert.doesNotMatch(html, /<th scope="col">Actions<\/th>|>Manage Permission<\/a>|>Remove<\/button>/);
  assert.doesNotMatch(html, /Add Academic Year|Create AY|\/members\/academic-years/);
});

test('Organization Workspace does not expose an Academic Year creation endpoint', () => {
  const workspaceRoutes = fs.readFileSync(
    path.join(root, 'routes', 'organization-workspace.routes.js'),
    'utf8',
  );
  assert.doesNotMatch(workspaceRoutes, /\/academic-years(?:\/|['"`])/);
  assert.doesNotMatch(workspaceRoutes, /createOrganizationAcademicYear/);
});

test('organization member directory renders 15 officers and complete pagination controls', async () => {
  const members = Array.from({ length: 15 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    first_name: `Member${index + 1}`,
    middle_name: null,
    last_name: 'Organization',
    position_title: 'Treasurer',
    membership_role: 'officer',
    membership_status: 'active',
    joined_at: null,
  }));
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members,
      keyword: 'Member',
      positionFilter: 'Treasurer',
      totalCount: 42,
      page: 1,
      totalPages: 3,
      rangeStart: 1,
      rangeEnd: 15,
    })
  );

  assert.equal((html.match(/<tr>/g) || []).length, 16);
  assert.match(html, /Member1/);
  assert.match(html, /Member15/);
  assert.doesNotMatch(html, /Member16/);
  assert.match(html, /Showing 1-15 of 42/);
  assert.match(html, /class="workspace-table-wrap organization-members__table-wrap"/);
  assert.match(html, /<table class="workspace-table organization-members__table" data-adaptive-pagination="off">/);
  assert.match(html, /aria-current="page">1<\/a>/);
  assert.match(html, /aria-label="Page 2"/);
  assert.match(html, /aria-label="Page 3"/);
  assert.match(html, /<button class="table-pagination__arrow" type="button" aria-label="Previous page" disabled>/);
  assert.match(html, /href="\/organizations\/7\/members\?academicYearId=2026&amp;keyword=Member&amp;position=Treasurer&amp;page=2"/);
  assert.match(html, /href="\/organizations\/7\/members\?academicYearId=2026&amp;keyword=Member&amp;position=Treasurer&amp;page=3"/);
});

test('one-page member results retain only the server-rendered pagination controls', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members: [{
        membership_id: 1,
        user_id: 101,
        first_name: 'Member',
        middle_name: null,
        last_name: 'One',
        position_title: 'Treasurer',
        membership_role: 'officer',
        membership_status: 'active',
        joined_at: null,
      }],
      totalCount: 1,
      page: 1,
      totalPages: 1,
      rangeStart: 1,
      rangeEnd: 1,
    })
  );

  assert.equal((html.match(/aria-label="Member directory pages"/g) || []).length, 1);
  assert.equal((html.match(/table-pagination__arrow/g) || []).length, 2);
  assert.match(html, /data-adaptive-pagination="off"/);
});

test('organization member directory shows a clear empty search state without management controls', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({ members: [], keyword: 'Nobody', totalCount: 0 }),
      canManageMembers: false,
    }
  );

  assert.match(html, /No officers matched your search or filters\./);
  assert.match(html, /href="\/organizations\/7\/members\?academicYearId=2026">Clear search and filters/);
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

test('membership role and position title do not protect a member from management actions', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({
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
      canManageMemberPermissions: true,
    },
  );

  assert.doesNotMatch(html, /\/members\/13\/status/);
  assert.match(html, /\/members\/14\/status/);
  assert.match(html, /\/members\/14\/permissions\?/);
});

test('President Authority, rather than a legacy role or title, protects the designated member', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members: [{
        membership_id: 14,
        user_id: 22,
        first_name: 'Organization',
        middle_name: null,
        last_name: 'President',
        position_title: 'Treasurer',
        membership_role: 'officer',
        is_president_authority: 1,
        membership_status: 'active',
        joined_at: null,
      }],
    }),
  );

  assert.doesNotMatch(html, /\/members\/14\/status|\/members\/14\/permissions\?/);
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
          {
            membership_id: 34,
            user_id: 24,
            first_name: 'Organization',
            middle_name: null,
            last_name: 'President',
            position_title: 'President',
            membership_role: 'officer',
            membership_status: 'active',
            joined_at: null,
          },
        ],
        directoryReturnHref: '/organizations/7/members?academicYearId=2026&keyword=Current&position=Treasurer&page=2',
      }),
      canManageMembers: false,
      canManageMemberPermissions: true,
    },
  );

  assert.match(html, /href="\/organizations\/7\/members\/31\/permissions\?academicYearId=2026&amp;returnTo=%2Forganizations%2F7%2Fmembers%3FacademicYearId%3D2026%26keyword%3DCurrent%26position%3DTreasurer%26page%3D2">Manage Permission<\/a>/);
  assert.match(html, /href="\/organizations\/7\/members\/32\/permissions\?academicYearId=2026&amp;returnTo=%2Forganizations%2F7%2Fmembers%3FacademicYearId%3D2026%26keyword%3DCurrent%26position%3DTreasurer%26page%3D2">Manage Permission<\/a>/);
  assert.doesNotMatch(html, /\/members\/33\/permissions/);
  assert.match(html, /\/members\/34\/permissions/);
  assert.doesNotMatch(html, /\/members\/31\/status|>Remove</);
});

test('workspace permission action follows the current organization membership permission', async (t) => {
  const workspaceController = require('../controllers/organization-workspace.controller');
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) {
      return [[{ title: 'Treasurer', sort_order: 2 }]];
    }
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) {
      return [[{ total: 42 }]];
    }
    if (sql.includes('SELECT om.id AS membership_id')) {
      return [[{
        membership_id: 31,
        user_id: 21,
        membership_role: 'officer',
        membership_status: 'active',
        first_name: 'Selected',
        middle_name: null,
        last_name: 'Officer',
      }]];
    }
    return [[]];
  });
  const renderMembers = async (currentUser, currentOrganizationPermissions, query = {}) => {
    let locals;
    await workspaceController.showMembers(
      {
        currentOrganization: { id: 7, name: 'CSPC Organization' },
        currentOrganizationPermissions,
        currentMembership: {},
        currentUser,
        isSystemAdminForOrganization: currentUser.roles.includes('system_admin'),
        originalUrl: '/organizations/7/members',
        query,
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
    { keyword: 'Current', position: 'Treasurer', membershipStatus: 'inactive', page: '2' },
  );
  assert.equal(membershipManager.canManageMembers, true);
  assert.equal(membershipManager.canManageMemberPermissions, true);
  assert.equal(
    membershipManager.academicYearTabHrefs['2026'],
    '/organizations/7/members?academicYearId=2026&keyword=Current&position=Treasurer',
  );
  assert.equal(
    membershipManager.directoryReturnHref,
    '/organizations/7/members?academicYearId=2026&keyword=Current&position=Treasurer&page=2',
  );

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
    /@media \(max-width: 760px\) \{[\s\S]*?\.organization-members__table tbody tr \{[\s\S]*?\n\}/
  )?.[0];
  const responsiveDirectoryWrap = css.match(
    /@media \(max-width: 760px\) \{[\s\S]*?\.organization-members__table-wrap\s*\{[^}]*\}/
  )?.[0];

  assert.ok(responsiveDirectory);
  assert.ok(responsiveDirectoryWrap);
  assert.match(responsiveDirectory, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.doesNotMatch(css, /\.organization-members__table-wrap\s*\{[^}]*max-height:/);
  assert.doesNotMatch(css, /\.organization-members__table-wrap\s*\{[^}]*overflow-y:/);
  assert.match(css, /\.organization-members__table thead th\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/);
  assert.match(css, /\.workspace-page--with-nav\s+\.workspace-table-wrap:not\(\.organization-members__table-wrap\)/);
  assert.match(css, /\.organization-members__table tbody \.organization-members__actions-cell\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/);
  assert.match(css, /\.organization-members__actions,\s*\.organization-members__remove-form\s*\{[^}]*align-items:\s*center;/);
  assert.doesNotMatch(css, /\.organization-members__role-form/);
});

test('workspace keeps membership status management permission-gated', async (t) => {
  const router = require('../routes/organization-workspace.routes');
  const routes = router.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route);
  assert.equal(routes.some((route) => route.path.includes('academic-years')), false);
  const statusRoute = routes.find((route) => route.path === '/:organizationId/members/:membershipId/status');

  assert.ok(statusRoute);
  assert.equal(statusRoute.methods.post, true);
  assert.equal(statusRoute.stack.length, 2);

  t.mock.method(pool, 'execute', async () => [[]]);
  const permissionCheck = statusRoute.stack[0].handle;
  const makeRequest = (permissions, isPresidentAuthority = false) => ({
    currentUser: { id: 5 },
    params: { organizationId: '7' },
    currentOrganization: { id: 7 },
    currentOrganizationPermissions: permissions,
    isPresidentAuthority,
    originalUrl: '/organizations/7/members/13/status',
    ip: '127.0.0.1',
  });
  const runPermissionCheck = async (request) => new Promise((resolve) => {
    permissionCheck(request, {}, (error) => resolve(error || null));
  });

  const denied = await runPermissionCheck(makeRequest([]));
  assert.equal(denied.status, 403);
  assert.equal(await runPermissionCheck(makeRequest(['organization.membership_manage'])), null);
  assert.equal(await runPermissionCheck(makeRequest([], true)), null);

  const eventPermissionCheck = require('../middleware/require-user-permission')('organization.event_view');
  const presidentWithoutEventPermission = makeRequest([], true);
  const eventPermissionError = await new Promise((resolve) => {
    eventPermissionCheck(presidentWithoutEventPermission, {}, (error) => resolve(error || null));
  });
  assert.equal(eventPermissionError.status, 403);
});

function createMemberStatusConnection({
  canManageMemberships,
  targetUserId = 21,
  targetRole = 'member',
  targetAssigned = true,
  otherActiveMembership = false,
  presidentAuthorities = [],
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
  ];
  if (targetAssigned) {
    positionAssignments.push({
      id: 2,
      organizationId: 7,
      academicYearId: 2026,
      userId: targetUserId,
      positionId: 3,
    });
  }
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
          ? [{
            id: assignment.id,
            academic_year_id: assignment.academicYearId,
            position_id: assignment.positionId,
            position_is_active: 1,
          }]
          : []];
      }
      if (sql.includes('FROM organization_year_members target_assignment')) {
        const [organizationId, academicYearId, userId] = params.map(Number);
        const assignment = positionAssignments.find((row) => (
          row.organizationId === organizationId
          && row.academicYearId === academicYearId
          && row.userId === userId
        ));
        return [assignment ? [{ id: assignment.id }] : []];
      }
      if (sql.includes('FROM organization_president_authorities')) {
        const [organizationId, academicYearId, userId] = params.map(Number);
        return [presidentAuthorities.filter((designation) => (
          Number(designation.organization_id) === organizationId
          && Number(designation.academic_year_id) === academicYearId
          && Number(designation.user_id) === userId
          && designation.ended_at == null
          && designation.revoked_at == null
        ))];
      }
      if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) return [[]];
      if (sql.includes('FROM organization_permission_grants')) {
        return [canManageMemberships
          ? [{ permission_key: 'organization.membership_manage', effect: 'allow', expires_at: null }]
          : []];
      }
      if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
      if (sql.includes('SELECT id, user_id, membership_status')) {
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
    academicYearId: 2026,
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
      academicYearId: 2026,
    }),
    (error) => error instanceof WorkspaceError && error.status === 403,
  );

  assert.equal(fixture.statements.some(({ sql }) => sql.includes(
    "UPDATE organization_members SET membership_status = 'inactive'",
  )), false);
  assert.equal(fixture.wasCommitted(), false);
  assert.equal(fixture.wasRolledBack(), true);
});

test('direct membership changes are rejected for a historical Academic Year', async (t) => {
  const fixture = createMemberStatusConnection({ canManageMemberships: true });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await assert.rejects(
    changeMembershipStatus({
      organizationId: 7,
      membershipId: 13,
      actorId: 5,
      status: 'inactive',
      academicYearId: 2025,
    }),
    (error) => error instanceof WorkspaceError && error.status === 403,
  );
  assert.equal(fixture.statements.some(({ sql }) => sql.includes(
    "UPDATE organization_members SET membership_status = 'inactive'",
  )), false);
  assert.equal(fixture.wasCommitted(), false);
});

test('direct membership changes reject members without an active-year position assignment', async (t) => {
  const fixture = createMemberStatusConnection({
    canManageMemberships: true,
    targetAssigned: false,
  });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await assert.rejects(
    changeMembershipStatus({
      organizationId: 7,
      membershipId: 13,
      actorId: 5,
      status: 'inactive',
      academicYearId: 2026,
    }),
    (error) => error instanceof WorkspaceError && error.status === 403,
  );
  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'active');
  assert.equal(fixture.statements.some(({ sql }) => sql.includes(
    "UPDATE organization_members SET membership_status = 'inactive'",
  )), false);
});

test('membership managers cannot remove their own membership or an explicitly designated President', async (t) => {
  let fixture;
  t.mock.method(pool, 'getConnection', async () => fixture.connection);
  for (const {
    targetUserId,
    targetRole,
    presidentAuthorities,
    expectedMessage,
  } of [
    {
      targetUserId: 5,
      targetRole: 'officer',
      expectedMessage: /own organization membership/,
    },
    {
      targetUserId: 21,
      targetRole: 'officer',
      presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 21 }],
      expectedMessage: /organization President/,
    },
  ]) {
    fixture = createMemberStatusConnection({
      canManageMemberships: true,
      targetUserId,
      targetRole,
      presidentAuthorities,
    });

    await assert.rejects(
      changeMembershipStatus({
        organizationId: 7,
        membershipId: 13,
        actorId: 5,
        status: 'inactive',
        academicYearId: 2026,
      }),
      (error) => error instanceof WorkspaceError
        && error.status === 403
        && expectedMessage.test(error.message),
    );
    assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'active');
    assert.equal(fixture.wasRolledBack(), true);
  }
});

test('legacy President membership roles do not block workspace removal', async (t) => {
  const fixture = createMemberStatusConnection({
    canManageMemberships: true,
    targetRole: 'president',
  });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await changeMembershipStatus({
    organizationId: 7,
    membershipId: 13,
    actorId: 5,
    status: 'inactive',
    academicYearId: 2026,
  });

  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'inactive');
  assert.equal(fixture.wasCommitted(), true);
});

test('active President Authority can remove another assigned member without a membership permission grant', async (t) => {
  const fixture = createMemberStatusConnection({
    canManageMemberships: false,
    presidentAuthorities: [{ organization_id: 7, academic_year_id: 2026, user_id: 5 }],
  });
  t.mock.method(pool, 'getConnection', async () => fixture.connection);

  await changeMembershipStatus({
    organizationId: 7,
    membershipId: 13,
    actorId: 5,
    status: 'inactive',
    academicYearId: 2026,
  });

  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'inactive');
  assert.equal(fixture.wasCommitted(), true);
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
    academicYearId: 2026,
  });

  assert.equal(fixture.memberships.find((member) => member.id === 13).status, 'inactive');
  assert.equal(fixture.memberships.find((member) => member.id === 22).status, 'active');
  assert.equal(fixture.statements.some(({ sql }) => sql.startsWith('DELETE ur FROM user_roles')), false);
  assert.ok(fixture.statements.some(({ sql }) => sql.startsWith('INSERT IGNORE INTO user_roles')));
});

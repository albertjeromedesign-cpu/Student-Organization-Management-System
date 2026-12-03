const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { getMembers, getPublicOrganizationMembers } = require('../services/organization-workspace.service');

test('member directory sorts positions using each organization’s configured templates', async (t) => {
  let memberQuery;
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) return [[{ total: 2 }]];
    memberQuery = { sql, params };
    return [[
      {
        membership_id: 1,
        user_id: 11,
        position_title: 'Governor',
        first_name: 'Alex',
        last_name: 'Adams',
        position_priority: 1,
      },
      {
        membership_id: 2,
        user_id: 12,
        position_title: 'Member',
        first_name: 'Bailey',
        last_name: 'Baker',
        position_priority: 100,
      },
    ]];
  });

  const result = await getMembers(7, { keyword: 'Lee' });

  assert.equal(result.keyword, 'Lee');
  assert.deepEqual(result.members.map(({ position_title }) => position_title), ['Governor', 'Member']);
  assert.equal(result.totalCount, 2);
  assert.deepEqual(memberQuery.params, [7, 2026, 1, '%Lee%', '%Lee%', '%Lee%', 15, 0]);
  assert.match(memberQuery.sql, /FROM organization_year_members year_member/);
  assert.match(memberQuery.sql, /year_member\.academic_year_id = \?/);
  assert.match(memberQuery.sql, /year_position\.academic_year_id = year_member\.academic_year_id/);
  assert.match(memberQuery.sql, /year_position\.sort_order AS position_priority/);
  assert.doesNotMatch(memberQuery.sql, /organization_position_templates|organization_code|SSC President|Governor/);
  assert.match(
    memberQuery.sql,
    /ORDER BY year_position\.sort_order, LOWER\(u\.last_name\), LOWER\(u\.first_name\),\s*year_member\.user_id, year_member\.id\s+LIMIT \? OFFSET \?$/
  );
  assert.match(memberQuery.sql, /WHERE year_member\.organization_id = \?/);
  assert.match(memberQuery.sql, /LIMIT \? OFFSET \?$/);
});

test('member directory preserves exact stored titles and uses name tie-breakers', async (t) => {
  let memberQuery;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) return [[]];
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) return [[{ total: 1 }]];
    memberQuery = sql;
    return [[{
      membership_id: 5,
      user_id: 15,
      membership_role: 'officer',
      position_title: 'Vice President for Internal Affairs',
      membership_status: 'active',
      first_name: 'Jordan',
      last_name: 'Jones',
      position_priority: 2,
    }]];
  });

  const { members } = await getMembers(4);
  assert.equal(members[0].position_title, 'Vice President for Internal Affairs');
  assert.match(memberQuery, /FROM organization_year_members year_member/);
  assert.match(memberQuery, /year_position\.title AS position_title/);
  assert.match(memberQuery, /LOWER\(u\.last_name\), LOWER\(u\.first_name\)/);
  assert.match(memberQuery, /year_member\.user_id, year_member\.id/);
});

test('member directory ignores obsolete role and status filters while requiring active membership', async (t) => {
  const queries = [];
  const matchingMembers = Array.from({ length: 12 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 18,
    membership_role: 'officer',
    position_title: 'Treasurer',
    membership_status: 'active',
    first_name: 'Sam',
    last_name: `Student${index + 1}`,
    position_priority: 5,
  }));
  t.mock.method(pool, 'execute', async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.is_active = 1')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members position_member')) {
      return [[{ title: 'Treasurer', sort_order: 5 }]];
    }
    if (sql.includes('COUNT(DISTINCT year_member.id) AS total')) return [[{ total: 12 }]];
    if (sql.includes('SELECT om.id AS membership_id')) return [matchingMembers];
    return [matchingMembers];
  });

  const result = await getMembers(7, {
    keyword: 'Sam',
    membershipRole: 'member',
    membershipStatus: 'inactive',
  });
  const expectedParams = [7, 2026, 1, '%Sam%', '%Sam%', '%Sam%', 15, 0];
  assert.equal(result.members.length, 12);
  assert.equal(result.totalCount, 12);
  assert.deepEqual(result.filters, { position: '' });
  const memberQuery = queries.find(({ sql }) => sql.includes('SELECT om.id AS membership_id'));
  assert.ok(memberQuery);
  assert.deepEqual(memberQuery.params, expectedParams);
  assert.match(memberQuery.sql, /om\.membership_status = 'active'/);
  assert.doesNotMatch(memberQuery.sql, /om\.membership_role = \?/);
  assert.match(memberQuery.sql, /LIMIT \? OFFSET \?$/);
});

test('public members directory filters inactive records and sorts positions before members', async (t) => {
  let memberQuery;
  t.mock.method(pool, 'execute', async (sql, params) => {
    memberQuery = sql;
    assert.deepEqual(params, [7]);
    return [[
      { user_id: 1, first_name: 'Alex', last_name: 'Adams', position_title: 'Governor', membership_role: 'officer' },
      { user_id: 2, first_name: 'Casey', last_name: 'Cruz', position_title: null, membership_role: 'member' },
    ]];
  });

  const members = await getPublicOrganizationMembers(7);
  assert.deepEqual(members.map(({ position_title }) => position_title), ['Governor', null]);
  assert.match(memberQuery, /INNER JOIN organizations o ON o\.id = om\.organization_id/);
  assert.match(memberQuery, /om\.organization_id = \? AND om\.membership_status = 'active'/);
  assert.match(memberQuery, /u\.account_status = 'active' AND o\.organization_status = 'active'/);
  assert.match(memberQuery, /FROM organization_year_positions current_position/);
  assert.match(memberQuery, /FROM organization_position_templates opt/);
  assert.doesNotMatch(memberQuery, /organization_code/);
  assert.match(memberQuery, /WHEN 'president' THEN 1[\s\S]*WHEN 'officer' THEN 3[\s\S]*ELSE 100/);
  assert.match(
    memberQuery,
    /ORDER BY position_priority,[\s\S]*LOWER\(u\.last_name\), LOWER\(u\.first_name\), om\.user_id, om\.id/
  );
  assert.match(memberQuery, /SELECT om\.membership_role, om\.position_title/);
  assert.doesNotMatch(memberQuery, /u\.email|password_hash|student_id/);
  assert.doesNotMatch(memberQuery, /SELECT om\.id AS membership_id/);
});

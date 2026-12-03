const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { getMembers, getPublicOrganizationMembers } = require('../services/organization-workspace.service');

test('member directory sorts positions using each organization’s configured templates', async (t) => {
  let memberQuery;
  t.mock.method(pool, 'execute', async (sql, params) => {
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
  assert.deepEqual(memberQuery.params, [7, '%Lee%', '%Lee%', '%Lee%']);
  assert.match(memberQuery.sql, /INNER JOIN organizations o ON o\.id = om\.organization_id/);
  assert.match(memberQuery.sql, /FROM organization_year_positions current_position/);
  assert.match(memberQuery.sql, /current_year\.is_active = 1/);
  assert.match(memberQuery.sql, /current_position\.organization_id = o\.id/);
  assert.match(memberQuery.sql, /FROM organization_position_templates opt/);
  assert.match(memberQuery.sql, /opt\.organization_id = o\.id/);
  assert.match(memberQuery.sql, /opt\.is_active = 1/);
  assert.match(memberQuery.sql, /LOWER\(TRIM\(opt\.title\)\) = LOWER\(TRIM\(COALESCE\(om\.position_title, ''\)\)\)/);
  assert.doesNotMatch(memberQuery.sql, /organization_code|SSC President|Governor/);
  assert.match(
    memberQuery.sql,
    /ORDER BY position_priority,\s*CASE WHEN position_priority = 100 THEN LOWER\(TRIM\(COALESCE\(om\.position_title, ''\)\)\) ELSE '' END,\s*LOWER\(u\.last_name\), LOWER\(u\.first_name\), om\.user_id, om\.id\s*$/
  );
  assert.match(memberQuery.sql, /WHERE om\.organization_id = \?/);
  assert.doesNotMatch(memberQuery.sql, /LIMIT\s+\?|OFFSET\s+\?/);
});

test('member directory preserves exact stored titles and uses name tie-breakers', async (t) => {
  let memberQuery;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 1 }]];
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
  assert.match(memberQuery, /FROM organization_year_positions current_position/);
  assert.match(memberQuery, /FROM organization_position_templates opt/);
  assert.match(memberQuery, /LOWER\(u\.last_name\), LOWER\(u\.first_name\)/);
  assert.match(memberQuery, /om\.user_id, om\.id/);
});

test('member directory ignores obsolete role filters but still combines status and search filters', async (t) => {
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
    return [matchingMembers];
  });

  const result = await getMembers(7, {
    keyword: 'Sam',
    membershipRole: 'member',
    membershipStatus: 'active',
  });
  const expectedParams = [7, '%Sam%', '%Sam%', '%Sam%', 'active'];
  assert.equal(result.members.length, 12);
  assert.equal(result.totalCount, 12);
  assert.deepEqual(result.filters, { membershipStatus: 'active' });
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, expectedParams);
  assert.match(queries[0].sql, /om\.membership_status = \?/);
  assert.doesNotMatch(queries[0].sql, /om\.membership_role = \?/);
  assert.doesNotMatch(queries[0].sql, /LIMIT\s+\?|OFFSET\s+\?/);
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

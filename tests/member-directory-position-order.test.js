const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { getMembers, getPublicOrganizationMembers } = require('../services/organization-workspace.service');

test('member directory applies SSC and college position hierarchies before pagination', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 2 }]];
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

  const result = await getMembers(7, { page: '2', keyword: 'Lee' });
  const countQuery = queries[0];
  const memberQuery = queries[1];

  assert.equal(result.page, 2);
  assert.equal(result.keyword, 'Lee');
  assert.deepEqual(result.members.map(({ position_title }) => position_title), ['Governor', 'Member']);
  assert.deepEqual(countQuery.params, [7, '%Lee%', '%Lee%', '%Lee%']);
  assert.deepEqual(memberQuery.params, [7, '%Lee%', '%Lee%', '%Lee%', 20, 20]);
  assert.match(memberQuery.sql, /INNER JOIN organizations o ON o\.id = om\.organization_id/);
  assert.match(memberQuery.sql, /CASE o\.organization_code WHEN 'SSC' THEN CASE LOWER/);
  for (const [title, priority] of [
    ['ssc president', 1],
    ['vice president for internal affairs', 2],
    ['governor', 1],
    ['vice governor', 2],
    ['audit commissioner', 7],
    ['auditor', 7],
    ['public relations officer', 9],
    ['chief ethical standards officer', 10],
    ['council adviser', 11],
  ]) {
    assert.match(memberQuery.sql, new RegExp(`WHEN '${title}' THEN ${priority}`));
  }
  for (const code of ['CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CTDE-CSC', 'CTHBM-CSC', 'CHS-SC']) {
    assert.ok(memberQuery.sql.includes(`WHEN '${code}' THEN CASE LOWER`), `${code} should use the college-council hierarchy`);
  }
  assert.match(
    memberQuery.sql,
    /ORDER BY position_priority,\s*CASE WHEN position_priority = 100 THEN LOWER\(TRIM\(COALESCE\(om\.position_title, ''\)\)\) ELSE '' END,\s*LOWER\(u\.last_name\), LOWER\(u\.first_name\), om\.user_id, om\.id\s*LIMIT \? OFFSET \?/
  );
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
  assert.match(memberQuery, /LOWER\(u\.last_name\), LOWER\(u\.first_name\)/);
  assert.match(memberQuery, /om\.user_id, om\.id/);
});

test('member directory combines validated role and status filters with its search query', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 1 }]];
    return [[{
      membership_id: 8,
      user_id: 18,
      membership_role: 'officer',
      position_title: 'Treasurer',
      membership_status: 'active',
      first_name: 'Sam',
      last_name: 'Student',
      position_priority: 5,
    }]];
  });

  const result = await getMembers(7, {
    keyword: 'Sam',
    membershipRole: 'officer',
    membershipStatus: 'active',
  });
  const expectedParams = [7, '%Sam%', '%Sam%', '%Sam%', 'officer', 'active'];
  assert.equal(result.totalCount, 1);
  assert.deepEqual(result.filters, { membershipRole: 'officer', membershipStatus: 'active' });
  assert.deepEqual(queries[0].params, expectedParams);
  assert.match(queries[0].sql, /om\.membership_role = \? AND om\.membership_status = \?/);
  assert.deepEqual(queries[1].params, [...expectedParams, 20, 0]);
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
  assert.match(memberQuery, /CASE o\.organization_code WHEN 'SSC' THEN CASE LOWER/);
  assert.match(memberQuery, /WHEN 'president' THEN 1[\s\S]*WHEN 'officer' THEN 3[\s\S]*ELSE 100/);
  assert.match(
    memberQuery,
    /ORDER BY position_priority,[\s\S]*LOWER\(u\.last_name\), LOWER\(u\.first_name\), om\.user_id, om\.id/
  );
  assert.match(memberQuery, /SELECT om\.membership_role, om\.position_title/);
  assert.doesNotMatch(memberQuery, /u\.email|password_hash|student_id/);
  assert.doesNotMatch(memberQuery, /SELECT om\.id AS membership_id/);
});

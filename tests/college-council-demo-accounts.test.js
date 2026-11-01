const assert = require('node:assert/strict');
const test = require('node:test');
const {
  COLLEGE_COUNCIL_DEMO_ORGANIZATIONS,
  COLLEGE_COUNCIL_DEMO_PASSWORD,
  COLLEGE_COUNCIL_POSITION_PERMISSIONS,
  COLLEGE_COUNCIL_POSITIONS,
  seedCollegeCouncilPositionAccounts,
} = require('../database/seed');
const { pool } = require('../config/database');
const { findUserByEmail } = require('../services/user.service');

test('college council demo accounts cover all six organizations and ten least-privilege positions', () => {
  assert.equal(COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.length, 6);
  assert.equal(COLLEGE_COUNCIL_POSITIONS.length, 10);
  assert.equal(new Set(COLLEGE_COUNCIL_POSITIONS.map((position) => position.title)).size, 10);
  assert.equal(new Set(COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map((organization) => organization.code)).size, 6);
  assert.match(COLLEGE_COUNCIL_DEMO_PASSWORD, /^(?=.*[A-Za-z])(?=.*\d).{12,128}$/);

  const identities = COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.flatMap((organization) =>
    COLLEGE_COUNCIL_POSITIONS.map((position) => {
      const username = `${organization.usernameCode}_${position.key}`;
      return { username, email: `${username}@cspc-orbit.test` };
    })
  );
  assert.equal(identities.length, 60);
  assert.equal(new Set(identities.map((identity) => identity.username)).size, 60);
  assert.equal(new Set(identities.map((identity) => identity.email)).size, 60);
  assert.deepEqual(
    COLLEGE_COUNCIL_POSITIONS.map((position) => position.membershipRole),
    ['president', 'officer', 'officer', 'officer', 'officer', 'officer', 'member', 'officer', 'officer', 'member']
  );

  for (const [position, permissions] of Object.entries(COLLEGE_COUNCIL_POSITION_PERMISSIONS)) {
    assert.ok(Array.isArray(permissions), `${position} has an explicit permission set`);
    assert.ok(!permissions.some((permission) => permission.startsWith('system.') || permission.startsWith('ssc.')));
    assert.ok(!permissions.some((permission) => permission.startsWith('organization.proposal_')));
    assert.ok(!permissions.includes('organization.event_publish'));
  }
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.includes('organization.event_submit'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.includes('organization.event_create'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.includes('organization.event_edit'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.includes('organization.event_publish'));
  assert.ok(COLLEGE_COUNCIL_POSITION_PERMISSIONS.executive_secretary.includes('organization.minutes_manage'));
  assert.ok(COLLEGE_COUNCIL_POSITION_PERMISSIONS.executive_secretary.includes('organization.document_manage'));
  assert.ok(COLLEGE_COUNCIL_POSITION_PERMISSIONS.public_relations_officer.includes('organization.event_edit'));
  assert.ok(COLLEGE_COUNCIL_POSITION_PERMISSIONS.public_relations_officer.includes('organization.event_create'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.public_relations_officer.includes('organization.event_submit'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.public_relations_officer.includes('organization.event_publish'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.auditor.includes('system.audit_view'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.chief_finance_officer.includes('organization.proposal_approve'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.chief_ethical_standards_officer.length);
});

test('college council demo accounts are never seeded in production', async () => {
  const originalExecute = pool.execute;
  let queries = 0;
  pool.execute = async () => {
    queries += 1;
    throw new Error('Production seeding must not query the database.');
  };
  try {
    const result = await seedCollegeCouncilPositionAccounts(true);
    assert.deepEqual(result, { created: 0, alreadyPresent: 0, conflicts: 0, byOrganization: {} });
    assert.equal(queries, 0);
  } finally {
    pool.execute = originalExecute;
  }
});

test('rerunning the college council seed verifies existing accounts without changing them', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const originalLog = console.log;
  const originalWarn = console.warn;
  const organizationIds = new Map(COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map((organization, index) => [organization.code, index + 10]));
  const usernames = new Map(COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.flatMap((organization) =>
    COLLEGE_COUNCIL_POSITIONS.map((position, index) => {
      const username = `${organization.usernameCode}_${position.key}`;
      return [username, {
        id: organizationIds.get(organization.code) * 100 + index,
        organization,
        position,
      }];
    })
  ));
  const writes = [];
  let rollbacks = 0;
  let releases = 0;
  const connection = {
    beginTransaction: async () => {},
    rollback: async () => { rollbacks += 1; },
    release: () => { releases += 1; },
    execute: async (sql, params = []) => {
      if (/SELECT id, username, email, first_name/.test(sql)) {
        const account = usernames.get(params[0]);
        return [[{
          id: account.id,
          username: params[0],
          email: params[1],
          first_name: 'Demo',
          last_name: `${account.organization.code} ${account.position.title}`,
          account_status: 'active',
        }]];
      }
      if (/SELECT organization_id, membership_role/.test(sql)) {
        const account = usernames.get([...usernames.entries()].find(([, value]) => value.id === params[0])[0]);
        return [[{
          organization_id: organizationIds.get(account.organization.code),
          membership_role: account.position.membershipRole,
          position_title: account.position.title,
          membership_status: 'active',
        }]];
      }
      if (/SELECT r\.name FROM user_roles/.test(sql)) return [[{ name: 'college_council' }]];
      if (/SELECT permission_key FROM user_permissions/.test(sql)) {
        const account = usernames.get([...usernames.entries()].find(([, value]) => value.id === params[0])[0]);
        return [COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.position.key].map((permission_key) => ({ permission_key }))];
      }
      if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) writes.push(sql);
      assert.fail(`Unexpected connection query: ${sql}`);
    },
  };
  pool.execute = async (sql, params = []) => {
    if (/information_schema\.COLUMNS/.test(sql)) {
      return [[
        { TABLE_NAME: 'users', COLUMN_NAME: 'username' },
        { TABLE_NAME: 'organization_members', COLUMN_NAME: 'position_title' },
      ]];
    }
    if (/FROM organizations WHERE organization_code IN/.test(sql)) {
      return [params.map((organization_code) => ({
        id: organizationIds.get(organization_code),
        organization_code,
        organization_type: 'college_council',
        organization_status: 'active',
      }))];
    }
    if (/FROM roles WHERE name = 'college_council'/.test(sql)) return [[{ id: 2 }]];
    assert.fail(`Unexpected pool query: ${sql}`);
  };
  pool.getConnection = async () => connection;
  console.log = () => {};
  console.warn = () => {};
  try {
    const result = await seedCollegeCouncilPositionAccounts(false);
    assert.equal(result.created, 0);
    assert.equal(result.alreadyPresent, 60);
    assert.equal(result.conflicts, 0);
    for (const organization of COLLEGE_COUNCIL_DEMO_ORGANIZATIONS) {
      assert.deepEqual(result.byOrganization[organization.code], { created: 0, alreadyPresent: 10, conflicts: 0 });
    }
    assert.deepEqual(writes, []);
    assert.equal(rollbacks, 60);
    assert.equal(releases, 60);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

test('login lookup accepts a username after checking email first', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params) => {
    queries.push({ sql, params });
    if (/WHERE email =/.test(sql)) return [[]];
    if (/WHERE username =/.test(sql)) return [[{ id: 9, username: 'cas_csc_governor' }]];
    assert.fail(`Unexpected user lookup: ${sql}`);
  };
  try {
    const user = await findUserByEmail('cas_csc_governor');
    assert.equal(user.id, 9);
    assert.equal(queries.length, 2);
    assert.deepEqual(queries.map((query) => query.params), [['cas_csc_governor'], ['cas_csc_governor']]);
  } finally {
    pool.execute = originalExecute;
  }
});

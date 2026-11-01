const assert = require('node:assert/strict');
const test = require('node:test');
const {
  COLLEGE_COUNCIL_POSITION_PERMISSIONS,
  SSC_DEMO_ACCOUNTS,
  SSC_DEMO_PASSWORD,
  seedSscDemoAccounts,
} = require('../database/seed');
const { pool } = require('../config/database');

test('SSC demo seed defines ten unique accounts without proposal-review grants', () => {
  assert.equal(SSC_DEMO_ACCOUNTS.length, 10);
  assert.equal(SSC_DEMO_PASSWORD, 'SSCdemo123!');
  assert.equal(new Set(SSC_DEMO_ACCOUNTS.map((account) => account.email)).size, 10);
  assert.ok(SSC_DEMO_ACCOUNTS.every((account) => account.email.endsWith('@cspc-orbit.test')));
  assert.ok(SSC_DEMO_ACCOUNTS.every((account) => account.globalRole !== 'system_admin'));
  assert.equal(SSC_DEMO_ACCOUNTS.filter((account) => account.governanceScope === 'councils').length, 5);

  const president = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.president@cspc-orbit.test');
  assert.equal(president.membershipRole, 'president');
  assert.equal(president.globalRole, 'ssc_admin');
  assert.equal(president.governanceScope, 'councils');

  const internal = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.vp.internal@cspc-orbit.test');
  const external = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.vp.external@cspc-orbit.test');
  const secretary = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.secretary@cspc-orbit.test');
  const finance = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.finance@cspc-orbit.test');
  const deputyFinance = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.deputy.finance@cspc-orbit.test');
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[president.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor);
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[internal.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.vice_governor);
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[external.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.vice_governor);
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[secretary.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.executive_secretary);
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[finance.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.chief_finance_officer);
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[deputyFinance.positionPermissionSet], COLLEGE_COUNCIL_POSITION_PERMISSIONS.deputy_finance_officer);
  assert.ok(SSC_DEMO_ACCOUNTS.every((account) => account.position && account.positionPermissionSet));
  assert.ok(SSC_DEMO_ACCOUNTS.every((account) =>
    !COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet]
      .some((permission) => permission.startsWith('organization.proposal_'))
  ));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.includes('organization.event_publish'));
  assert.ok(!COLLEGE_COUNCIL_POSITION_PERMISSIONS.governor.some((permission) => permission.startsWith('organization.proposal_')));

  const auditorsAndEthics = SSC_DEMO_ACCOUNTS.filter(
    (account) => ['ssc.audit@cspc-orbit.test', 'ssc.ethics@cspc-orbit.test'].includes(account.email)
  );
  assert.equal(auditorsAndEthics.length, 2);
  assert.ok(auditorsAndEthics.every((account) => account.membershipRole === 'member'));
  assert.ok(auditorsAndEthics.every((account) => account.globalRole === 'ssc_staff'));

  const otherOfficers = SSC_DEMO_ACCOUNTS.filter(
    (account) => account.email !== president.email && !auditorsAndEthics.includes(account)
  );
  assert.equal(otherOfficers.length, 7);
  assert.ok(otherOfficers.every((account) => account.membershipRole === 'officer'));
  assert.ok(otherOfficers.every((account) => account.globalRole === 'ssc_staff'));
  assert.ok(otherOfficers.every((account) =>
    !COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet]
      .some((permission) => permission.startsWith('organization.proposal_'))
  ));

  const publicRelations = SSC_DEMO_ACCOUNTS.find((account) => account.email === 'ssc.pro@cspc-orbit.test');
  assert.equal(publicRelations.governanceScope, 'ssc');
  assert.equal(publicRelations.governanceScope, 'ssc');
  assert.deepEqual(COLLEGE_COUNCIL_POSITION_PERMISSIONS[publicRelations.positionPermissionSet], [
    'organization.event_view',
    'organization.event_create',
    'organization.event_edit',
  ]);
});

test('SSC demo account seeding exits without database work in production', async () => {
  await assert.doesNotReject(seedSscDemoAccounts(true));
});

test('new SSC demo memberships store office titles and the matching College Council grants', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const membershipWrites = [];
  const permissionWrites = [];
  let nextUserId = 1;

  pool.execute = async (sql) => {
    if (/organization_code = 'SSC'/.test(sql)) return [[{ id: 10 }]];
    if (/organization_type IN/.test(sql)) return [[{ id: 11 }]];
    if (/FROM roles WHERE name IN/.test(sql)) {
      return [[
        { id: 1, name: 'supreme_student_council' },
        { id: 2, name: 'ssc_staff' },
        { id: 3, name: 'ssc_admin' },
      ]];
    }
    if (/information_schema\.tables/.test(sql)) return [[{ exists: 1 }]];
    if (/FROM users WHERE email =/.test(sql)) return [[]];
    if (/FROM organization_members/.test(sql)) return [[]];
    assert.fail(`Unexpected database query: ${sql}`);
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (/INSERT INTO users/.test(sql)) return [{ insertId: nextUserId++ }];
      if (/INSERT INTO organization_members/.test(sql)) membershipWrites.push({ sql, params });
      if (/INSERT IGNORE INTO user_permissions/.test(sql)) permissionWrites.push(params[1]);
      return [{ affectedRows: 1 }];
    },
  });

  try {
    await seedSscDemoAccounts(false);
    assert.equal(membershipWrites.length, SSC_DEMO_ACCOUNTS.length);
    for (let index = 0; index < SSC_DEMO_ACCOUNTS.length; index += 1) {
      const account = SSC_DEMO_ACCOUNTS[index];
      assert.match(membershipWrites[index].sql, /position_title/);
      assert.equal(membershipWrites[index].params[3], account.position);
    }
    assert.deepEqual(
      permissionWrites.sort(),
      SSC_DEMO_ACCOUNTS.flatMap((account) =>
        COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet]
      ).sort()
    );
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

test('legacy canonical SSC demo memberships receive one-time position grants', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const accountById = new Map(SSC_DEMO_ACCOUNTS.map((account, index) => [index + 100, account]));
  const membershipUpdates = [];
  const permissionWrites = [];
  const audits = [];

  pool.execute = async (sql, params = []) => {
    if (/organization_code = 'SSC'/.test(sql)) return [[{ id: 10 }]];
    if (/organization_type IN/.test(sql)) return [[{ id: 11 }]];
    if (/FROM roles WHERE name IN/.test(sql)) {
      return [[
        { id: 1, name: 'supreme_student_council' },
        { id: 2, name: 'ssc_staff' },
        { id: 3, name: 'ssc_admin' },
      ]];
    }
    if (/information_schema\.tables/.test(sql)) return [[{ exists: 1 }]];
    if (/FROM users WHERE email =/.test(sql)) {
      const index = SSC_DEMO_ACCOUNTS.findIndex((account) => account.email === params[0]);
      return [[{ id: index + 100 }]];
    }
    assert.fail(`Unexpected database query: ${sql}`);
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (/SELECT first_name, last_name, email, account_status/.test(sql)) {
        const account = accountById.get(params[0]);
        return [[{
          first_name: account.firstName,
          last_name: account.lastName,
          email: account.email,
          account_status: 'active',
        }]];
      }
      if (/FROM organization_members WHERE user_id/.test(sql)) {
        const account = accountById.get(params[0]);
        return [[{
          id: params[0],
          organization_id: 10,
          membership_role: account.membershipRole,
          membership_status: 'active',
          position_title: null,
        }]];
      }
      if (/FROM user_roles/.test(sql)) {
        const account = accountById.get(params[0]);
        return [[
          { name: 'supreme_student_council' },
          { name: account.globalRole },
        ]];
      }
      if (/UPDATE organization_members SET position_title/.test(sql)) {
        membershipUpdates.push(params);
        return [{ affectedRows: 1 }];
      }
      if (/INSERT IGNORE INTO user_permissions/.test(sql)) {
        permissionWrites.push({ userId: params[0], permission: params[1] });
        return [{ affectedRows: 1 }];
      }
      if (/INSERT INTO audit_logs/.test(sql)) {
        audits.push(params);
        return [{ affectedRows: 1 }];
      }
      assert.fail(`Unexpected connection query: ${sql}`);
    },
  });

  try {
    await seedSscDemoAccounts(false);
    assert.equal(membershipUpdates.length, SSC_DEMO_ACCOUNTS.length);
    assert.deepEqual(
      membershipUpdates.map((params) => params[0]),
      SSC_DEMO_ACCOUNTS.map((account) => account.position)
    );
    assert.equal(permissionWrites.length, SSC_DEMO_ACCOUNTS.reduce(
      (total, account) => total + COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet].length,
      0
    ));
    assert.equal(audits.length, SSC_DEMO_ACCOUNTS.length);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

test('existing SSC accounts with noncanonical membership state are left unchanged', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const writes = [];
  pool.execute = async (sql, params = []) => {
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      writes.push({ sql, params });
      return [{ affectedRows: 1 }];
    }
    if (/organization_code = 'SSC'/.test(sql)) return [[{ id: 10 }]];
    if (/organization_type IN/.test(sql)) return [[{ id: 11 }]];
    if (/FROM roles WHERE name IN/.test(sql)) {
      return [[
        { id: 1, name: 'supreme_student_council' },
        { id: 2, name: 'ssc_staff' },
        { id: 3, name: 'ssc_admin' },
      ]];
    }
    if (/information_schema\.tables/.test(sql)) return [[{ exists: 1 }]];
    if (/FROM users WHERE email =/.test(sql)) return [[{ id: 100 }]];
    assert.fail(`Unexpected database query: ${sql}`);
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    commit: async () => assert.fail('Noncanonical SSC account must not be changed'),
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      if (/SELECT first_name, last_name, email, account_status/.test(sql)) {
        return [[{
          first_name: 'Changed',
          last_name: 'Account',
          email: 'ssc.president@cspc-orbit.test',
          account_status: 'active',
        }]];
      }
      if (/FROM organization_members WHERE user_id/.test(sql)) return [[]];
      if (/FROM user_roles/.test(sql)) return [[]];
      assert.fail(`Unexpected connection query: ${sql}`);
    },
  });

  try {
    await seedSscDemoAccounts(false);
    assert.deepEqual(writes, []);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

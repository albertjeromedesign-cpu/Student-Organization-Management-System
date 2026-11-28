const assert = require('node:assert/strict');
const { afterEach, beforeEach, test } = require('node:test');
const {
  COLLEGE_COUNCIL_DEMO_ORGANIZATIONS,
  COLLEGE_COUNCIL_POSITIONS,
  REVIEWER_DEMO_ACCOUNTS,
  SSC_DEMO_ACCOUNTS,
  seedReviewerDemoAccounts,
} = require('../database/seed');
const { pool } = require('../config/database');
const { verifyPassword } = require('../utils/password');

function reviewerPasswordEnv(account) {
  return `SEED_DEMO_REVIEWER_${account.username.toUpperCase()}_PASSWORD`;
}

function allDemoPasswordEnvNames() {
  const sscNames = SSC_DEMO_ACCOUNTS.map((account) => {
    const accountKey = account.email
      .split('@')[0]
      .replace(/^ssc\./, '')
      .replace(/[^a-z0-9]+/gi, '_')
      .toUpperCase();
    return `SEED_DEMO_SSC_${accountKey}_PASSWORD`;
  });
  const collegeNames = COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.flatMap(
    (organization) => COLLEGE_COUNCIL_POSITIONS.map(
      (position) => `SEED_DEMO_COLLEGE_COUNCIL_${organization.usernameCode.toUpperCase()}_${position.key.toUpperCase()}_PASSWORD`,
    ),
  );
  const reviewerNames = REVIEWER_DEMO_ACCOUNTS.map(reviewerPasswordEnv);
  return [...sscNames, ...collegeNames, ...reviewerNames];
}

let originalDemoEnvironment;
beforeEach(() => {
  const names = allDemoPasswordEnvNames();
  originalDemoEnvironment = new Map(
    names.map((name) => [name, process.env[name]]),
  );
  names.forEach((name, index) => {
    process.env[name] = `SyntheticDemoCredential${String(index).padStart(3, '0')}X9`;
  });
});
afterEach(() => {
  for (const [name, value] of originalDemoEnvironment) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test('adviser demo accounts retain their roles without proposal-review grants', async () => {
  const advisers = REVIEWER_DEMO_ACCOUNTS.filter((account) => account.membershipRole === 'adviser');
  const sasoReviewers = REVIEWER_DEMO_ACCOUNTS.filter((account) => account.globalRole === 'saso_reviewer');
  assert.equal(advisers.length, 6);
  assert.equal(sasoReviewers.length, 1);
  assert.deepEqual(
    advisers.map((account) => account.organizationCode).sort(),
    ['CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CHS-SC', 'CTDE-CSC', 'CTHBM-CSC'].sort()
  );
  assert.equal(new Set(REVIEWER_DEMO_ACCOUNTS.map((account) => account.username)).size, 7);
  assert.equal(new Set(REVIEWER_DEMO_ACCOUNTS.map((account) => account.email)).size, 7);
  assert.ok(REVIEWER_DEMO_ACCOUNTS.every((account) => !Object.hasOwn(account, 'password')));
  for (const account of advisers) {
    assert.deepEqual(account.permissions, []);
    assert.equal(account.positionTitle, 'Council Adviser');
    assert.equal(account.globalRole, 'college_council');
  }
  assert.deepEqual(sasoReviewers[0].permissions, []);
  assert.equal(sasoReviewers[0].organizationCode, 'SASO');
});

test('reviewer demo accounts are not seeded in production', async () => {
  const originalExecute = pool.execute;
  let queries = 0;
  pool.execute = async () => {
    queries += 1;
    throw new Error('Production seeding must not query the database.');
  };

  try {
    const result = await seedReviewerDemoAccounts(true);
    assert.deepEqual(result, { created: 0, alreadyPresent: 0, conflicts: 0 });
    assert.equal(queries, 0);
  } finally {
    pool.execute = originalExecute;
  }
});

test('reviewer accounts without configured credentials are not created', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const originalWarn = console.warn;
  const organizationIds = new Map(
    COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map((organization, index) => [
      organization.code,
      index + 10,
    ]),
  );
  REVIEWER_DEMO_ACCOUNTS.forEach((account) => delete process.env[reviewerPasswordEnv(account)]);
  let userInserts = 0;
  let rollbacks = 0;

  pool.execute = async (sql, params = []) => {
    if (/information_schema\.COLUMNS/.test(sql)) {
      return [[
        { TABLE_NAME: 'users', COLUMN_NAME: 'username' },
        { TABLE_NAME: 'organization_members', COLUMN_NAME: 'position_title' },
      ]];
    }
    if (/INSERT IGNORE INTO roles/.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM organizations WHERE organization_code IN/.test(sql)) {
      return [params.map((organization_code) => ({
        id: organizationIds.get(organization_code),
        organization_code,
        organization_type: 'college_council',
        organization_status: 'active',
      }))];
    }
    if (/FROM roles WHERE name IN/.test(sql)) {
      return [[
        { id: 2, name: 'college_council' },
        { id: 3, name: 'saso_reviewer' },
      ]];
    }
    assert.fail(`Unexpected pool query: ${sql}`);
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    rollback: async () => { rollbacks += 1; },
    release: () => {},
    execute: async (sql) => {
      if (/FROM users WHERE username = \? OR email/.test(sql)) return [[]];
      if (/FROM organization_members/.test(sql)) return [[]];
      if (/INSERT INTO users/.test(sql)) {
        userInserts += 1;
        return [{ insertId: userInserts }];
      }
      assert.fail(`Unexpected connection query: ${sql}`);
    },
  });
  console.warn = () => {};
  try {
    const result = await seedReviewerDemoAccounts(false);
    assert.equal(result.created, 0);
    assert.equal(userInserts, 0);
    assert.equal(rollbacks, 7);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    console.warn = originalWarn;
  }
});

test('seven reviewer accounts use unique environment credentials and preserve hashes on rerun', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const originalLog = console.log;
  const organizationIds = new Map(
    COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map((organization, index) => [
      organization.code,
      index + 10,
    ]),
  );
  const users = new Map();
  const memberships = new Map();
  const roles = new Map();
  let nextUserId = 1;
  let userWrites = 0;

  pool.execute = async (sql, params = []) => {
    if (/information_schema\.COLUMNS/.test(sql)) {
      return [[
        { TABLE_NAME: 'users', COLUMN_NAME: 'username' },
        { TABLE_NAME: 'organization_members', COLUMN_NAME: 'position_title' },
      ]];
    }
    if (/INSERT IGNORE INTO roles/.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM organizations WHERE organization_code IN/.test(sql)) {
      return [params.map((organization_code) => ({
        id: organizationIds.get(organization_code),
        organization_code,
        organization_type: 'college_council',
        organization_status: 'active',
      }))];
    }
    if (/FROM roles WHERE name IN/.test(sql)) {
      return [[
        { id: 2, name: 'college_council' },
        { id: 3, name: 'saso_reviewer' },
      ]];
    }
    assert.fail(`Unexpected pool query: ${sql}`);
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (/FROM users WHERE username = \? OR email/.test(sql)) {
        const user = users.get(params[0]);
        return [user ? [{ ...user }] : []];
      }
      if (/SELECT o\.organization_code, om\.membership_role/.test(sql)) {
        return [memberships.get(params[0]) || []];
      }
      if (/SELECT r\.name FROM user_roles/.test(sql)) {
        return [[{ name: roles.get(params[0]) }]];
      }
      if (/SELECT permission_key FROM user_permissions/.test(sql)) return [[]];
      if (/FROM organization_members om/.test(sql)) return [[]];
      if (/INSERT INTO users/.test(sql)) {
        userWrites += 1;
        const user = {
          id: nextUserId++,
          username: params[0],
          first_name: params[1],
          last_name: params[2],
          email: params[3],
          password_hash: params[4],
          account_status: 'active',
        };
        users.set(user.username, user);
        return [{ insertId: user.id }];
      }
      if (/INSERT INTO user_roles/.test(sql)) {
        roles.set(params[0], params[1] === 2 ? 'college_council' : 'saso_reviewer');
        return [{ affectedRows: 1 }];
      }
      if (/INSERT INTO organization_members/.test(sql)) {
        const organizationCode = [...organizationIds.entries()].find(
          ([, id]) => id === params[0],
        )[0];
        memberships.set(params[1], [{
          organization_code: organizationCode,
          membership_role: params[2],
          position_title: params[3],
          membership_status: 'active',
        }]);
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    },
  });
  console.log = () => {};
  try {
    const created = await seedReviewerDemoAccounts(false);
    assert.equal(created.created, 7);
    assert.equal(users.size, 7);
    assert.equal(userWrites, 7);
    for (const account of REVIEWER_DEMO_ACCOUNTS) {
      const user = users.get(account.username);
      assert.match(user.password_hash, /^\$2[aby]\$12\$/);
      assert.equal(
        await verifyPassword(process.env[reviewerPasswordEnv(account)], user.password_hash),
        true,
      );
    }
    const existingHashes = new Map(
      [...users].map(([username, user]) => [username, user.password_hash]),
    );
    const rerun = await seedReviewerDemoAccounts(false);
    assert.equal(rerun.alreadyPresent, 7);
    assert.equal(userWrites, 7);
    assert.deepEqual(
      new Map([...users].map(([username, user]) => [username, user.password_hash])),
      existingHashes,
    );
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    console.log = originalLog;
  }
});

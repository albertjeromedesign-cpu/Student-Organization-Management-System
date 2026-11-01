const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { validatePasswordPolicy } = require('../utils/password');
const { pool } = require('../config/database');
const { REVIEWER_DEMO_ACCOUNTS, seedReviewerDemoAccounts } = require('../database/seed');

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
  assert.equal(new Set(REVIEWER_DEMO_ACCOUNTS.map((account) => account.password)).size, 7);
  for (const account of advisers) {
    assert.deepEqual(account.permissions, []);
    assert.equal(account.positionTitle, 'Council Adviser');
    assert.equal(account.globalRole, 'college_council');
  }
  assert.deepEqual(sasoReviewers[0].permissions, []);
  assert.equal(sasoReviewers[0].organizationCode, 'SASO');
  assert.ok(REVIEWER_DEMO_ACCOUNTS.every((account) => validatePasswordPolicy(account.password).isValid));

  const readme = await fs.readFile(path.join(__dirname, '..', 'README.md'), 'utf8');
  for (const account of REVIEWER_DEMO_ACCOUNTS) {
    assert.match(readme, new RegExp(`\\| ${account.role} \\| .*\\| \\x60${account.username}\\x60 \\| \\x60${account.password}\\x60 \\|`));
  }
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

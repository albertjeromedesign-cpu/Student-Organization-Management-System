const assert = require('node:assert/strict');
const test = require('node:test');
const {
  InvalidCollegeDepartmentError,
  validateCollegeDepartmentId,
  backfillMissingCollegeDepartments,
} = require('../services/college-department.service');

test('department selection loads active College Councils and rejects inactive or nonexistent IDs', async () => {
  const executor = {
    execute: async () => [[{ id: 5 }, { id: 6 }], []],
  };
  assert.equal(await validateCollegeDepartmentId('6', executor), 6);
  await assert.rejects(validateCollegeDepartmentId('9', executor), InvalidCollegeDepartmentError);
  await assert.rejects(validateCollegeDepartmentId('invalid', executor), InvalidCollegeDepartmentError);

  await assert.rejects(
    validateCollegeDepartmentId('6', { execute: async () => [[], []] }),
    InvalidCollegeDepartmentError
  );
});

test('legacy backfill maps council affiliation, randomizes students and SSC accounts, and preserves ambiguous/protected accounts for review', async () => {
  const updates = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT id, organization_code, name') && sql.includes("organization_type = 'college_council'")) {
        return [[{ id: 5 }, { id: 6 }], []];
      }
      if (sql.includes('SELECT id FROM users WHERE college_department_id IS NULL')) {
        return [[{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }], []];
      }
      if (sql.includes('SELECT DISTINCT o.id')) {
        if (params[0] === 1) return [[{ id: 5 }], []];
        if (params[0] === 2) return [[{ id: 5 }, { id: 6 }], []];
        return [[], []];
      }
      if (sql.includes('SELECT r.name')) {
        if (params[0] === 3) return [[{ name: 'student' }], []];
        if (params[0] === 4) return [[{ name: 'system_admin' }], []];
        if (params[0] === 5) return [[{ name: 'college_council' }, { name: 'student' }], []];
        if (params[0] === 6) return [[{ name: 'ssc_staff' }], []];
      }
      if (sql.includes('o.organization_code = \'SSC\'')) return [[], []];
      if (sql.startsWith('UPDATE users SET college_department_id')) {
        updates.push({ id: params[1], departmentId: params[0] });
        return [{ affectedRows: 1 }, []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    commit: async () => {},
    rollback: async () => {},
  };

  const counts = await backfillMissingCollegeDepartments(connection, () => 1);
  assert.deepEqual(counts, {
    councilAssigned: 1,
    randomlyAssigned: 2,
    manualReview: 3,
  });
  assert.deepEqual(updates, [
    { id: 1, departmentId: 5 },
    { id: 3, departmentId: 6 },
    { id: 6, departmentId: 6 },
  ]);
});

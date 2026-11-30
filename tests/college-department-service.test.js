const assert = require('node:assert/strict');
const test = require('node:test');
const {
  InvalidCollegeDepartmentError,
  listCollegeDepartments,
  validateCollegeDepartmentId,
  backfillMissingCollegeDepartments,
} = require('../services/college-department.service');

test('department selection loads active College Councils and rejects inactive or nonexistent IDs', async () => {
  const departmentCodes = ['CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CHS-SC', 'CTDE-CSC', 'CTHBM-CSC'];
  const executor = {
    execute: async (sql, params) => {
      assert.match(sql, /organization_code IN/);
      assert.match(sql, /organization_status = 'active'/);
      assert.deepEqual(params, departmentCodes);
      return [[
        { id: 3, organization_code: 'CAS-CSC' },
        { id: 5, organization_code: 'CCS-SC' },
        { id: 7, organization_code: 'CEA-CSC' },
        { id: 9, organization_code: 'CHS-SC' },
        { id: 11, organization_code: 'CTDE-CSC' },
        { id: 13, organization_code: 'CTHBM-CSC' },
      ], []];
    },
  };
  assert.equal(await validateCollegeDepartmentId('5', executor), 5);
  await assert.rejects(validateCollegeDepartmentId('99', executor), InvalidCollegeDepartmentError);
  await assert.rejects(validateCollegeDepartmentId('invalid', executor), InvalidCollegeDepartmentError);

  await assert.rejects(
    validateCollegeDepartmentId('6', { execute: async () => [[], []] }),
    InvalidCollegeDepartmentError
  );

  const departments = await listCollegeDepartments(executor);
  assert.deepEqual(departments.map(({ name }) => name), [
    'College of Arts and Sciences',
    'College of Computer Studies',
    'College of Engineering and Architecture',
    'College of Health Sciences',
    'College of Technological and Developmental Education',
    'College of Tourism, Hospitality and Business Management',
  ]);
});

test('legacy backfill maps council affiliation, randomizes eligible accounts, and preserves ambiguous/protected accounts for review', async () => {
  const updates = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT id, organization_code, name') && sql.includes('organization_code IN')) {
        return [[
          { id: 5, organization_code: 'CAS-CSC', name: 'CAS Council' },
          { id: 6, organization_code: 'CCS-SC', name: 'CCS Council' },
        ], []];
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
        if (params[0] === 5) return [[{ name: 'organization_member' }, { name: 'student' }], []];
        if (params[0] === 6) return [[{ name: 'organization_member' }, { name: 'student' }], []];
      }
      if (sql.includes('o.organization_code IN')) {
        return params[0] === 5 ? [[{ 1: 1 }], []] : [[], []];
      }
      if (sql.includes("o.organization_code = 'SSC'")) {
        return params[0] === 6 ? [[{ 1: 1 }], []] : [[], []];
      }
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

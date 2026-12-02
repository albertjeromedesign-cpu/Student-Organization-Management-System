const assert = require('node:assert/strict');
const test = require('node:test');
const {
  InvalidCollegeDepartmentError,
  isCollegeDepartmentOrganization,
  listCollegeDepartments,
  validateCollegeDepartmentId,
  backfillMissingCollegeDepartments,
} = require('../services/college-department.service');

test('department selection loads active self-linked department councils and rejects invalid IDs', async () => {
  const executor = {
    execute: async (sql) => {
      assert.match(sql, /is_college_department = 1/);
      assert.match(sql, /organization_status = 'active'/);
      assert.doesNotMatch(sql, /join_eligibility|join_department_id/);
      return [[
        { id: 3, name: 'College of Arts and Sciences – College Student Council' },
        { id: 5, name: 'College of Computer Studies – Student Council' },
        { id: 7, name: 'College of Engineering and Architecture – College Student Council' },
        { id: 9, name: 'College of Health Sciences – Student Council' },
        { id: 11, name: 'College of Technological and Developmental Education – College Student Council' },
        { id: 13, name: 'College of Tourism, Hospitality and Business Management – College Student Council' },
      ], []];
    },
  };
  assert.equal(await validateCollegeDepartmentId('3', executor), 3);
  assert.equal(await validateCollegeDepartmentId('5', executor), 5);
  await assert.rejects(validateCollegeDepartmentId('99', executor), InvalidCollegeDepartmentError);
  await assert.rejects(validateCollegeDepartmentId('invalid', executor), InvalidCollegeDepartmentError);
  await assert.rejects(validateCollegeDepartmentId('6', executor), InvalidCollegeDepartmentError);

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

test('department classification is independent of organization join eligibility and selected department', () => {
  assert.equal(isCollegeDepartmentOrganization({
    id: 5,
    is_college_department: 1,
    join_eligibility: 'department_only',
    join_department_id: 3,
  }), true);
  assert.equal(isCollegeDepartmentOrganization({
    id: 5,
    is_college_department: 1,
    join_eligibility: 'all_students',
    join_department_id: null,
  }), true);
  assert.equal(isCollegeDepartmentOrganization({
    id: 5,
    is_college_department: 0,
    join_eligibility: 'department_only',
    join_department_id: 5,
  }), false);
});

test('legacy backfill maps council affiliation, randomizes eligible accounts, and preserves ambiguous/protected accounts for review', async () => {
  const updates = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
        return [[
          { id: 5, name: 'College of Arts and Sciences – College Student Council' },
          { id: 6, name: 'College of Computer Studies – Student Council' },
        ], []];
      }
      if (sql.includes('SELECT id FROM users WHERE college_department_id IS NULL')) {
        return [[{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 }], []];
      }
      if (sql.includes('SELECT DISTINCT o.id')) {
        assert.match(sql, /o\.is_college_department = 1/);
        assert.doesNotMatch(sql, /join_eligibility|join_department_id/);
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
      if (sql.includes('SELECT 1') && sql.includes('o.is_college_department = 1')) {
        assert.doesNotMatch(sql, /join_eligibility|join_department_id/);
        return params[0] === 5 ? [[{ 1: 1 }], []] : [[], []];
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

const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { getOrganizationsDirectory } = require('../services/organization.service');

test('organization directory paginates all active organizations without a separate SSC result', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT DISTINCT organization_type')) {
      return [[{ organization_type: 'College Council' }], []];
    }
    if (sql.includes('COUNT(*) AS total')) {
      return [[{ total: 11 }], []];
    }
    if (sql.includes('FROM organizations o')) {
      return [[
        { id: 1, organization_code: 'SSC', name: 'Supreme Student Council' },
        { id: 12, organization_code: 'CAS-CSC', name: 'College Council' },
      ], []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const result = await getOrganizationsDirectory({
      keyword: 'council',
      organizationType: 'College Council',
      page: 2,
      limit: 9,
      currentUserId: 42,
    });

    assert.equal(result.totalCount, 11);
    assert.equal(result.totalPages, 2);
    assert.equal(result.page, 2);
    assert.equal(result.sscOrganization, undefined);
    assert.equal(result.filters.organizationType, 'College Council');
    assert.deepEqual(result.organizations.map((organization) => organization.organization_code), ['SSC', 'CAS-CSC']);
    assert.equal(queries.length, 3);
    assert.doesNotMatch(queries[2].sql, /organization_code\s*(?:<>|=)\s*'SSC'/);
    assert.match(queries[2].sql, /o\.organization_type/);
    assert.match(queries[2].sql, /user_college_department_id/);
    assert.deepEqual(queries[2].params.slice(0, 4), [42, 42, 42, 42]);
    assert.deepEqual(queries[2].params.slice(-3), ['College Council', 9, 9]);
  } finally {
    pool.execute = originalExecute;
  }
});

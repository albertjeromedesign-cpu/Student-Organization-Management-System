const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { getOrganizationsDirectory } = require('../services/organization.service');

test('organization directory separates the SSC and paginates the remaining organizations', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT DISTINCT organization_type')) {
      return [[{ organization_type: 'College Council' }], []];
    }
    if (sql.includes('COUNT(*) AS total')) {
      return [[{ total: sql.includes("organization_code <> 'SSC'") ? 10 : 11 }], []];
    }
    if (sql.includes("organization_code = 'SSC'")) {
      return [[{ id: 1, organization_code: 'SSC', name: 'Supreme Student Council' }], []];
    }
    if (sql.includes("organization_code <> 'SSC'")) {
      return [[{ id: 12, organization_code: 'CAS-CSC', name: 'College Council' }], []];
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
    assert.equal(result.sscOrganization.organization_code, 'SSC');
    assert.equal(result.filters.organizationType, 'College Council');
    assert.deepEqual(result.organizations.map((organization) => organization.organization_code), ['CAS-CSC']);
    assert.match(queries[3].sql, /organization_code <> 'SSC'/);
    assert.match(queries[4].sql, /organization_code = 'SSC'/);
    assert.match(queries[3].sql, /o\.organization_type/);
    assert.match(queries[3].sql, /user_college_department_id/);
    assert.deepEqual(queries[3].params.slice(0, 4), [42, 42, 42, 42]);
    assert.deepEqual(queries[3].params.slice(-2), [9, 9]);
    assert.deepEqual(queries[3].params.slice(-3), ['College Council', 9, 9]);
  } finally {
    pool.execute = originalExecute;
  }
});

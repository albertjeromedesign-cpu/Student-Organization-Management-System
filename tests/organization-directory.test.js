const assert = require('node:assert/strict');
const ejs = require('ejs');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const { getOrganizationsDirectory } = require('../services/organization.service');
const root = path.join(__dirname, '..');

test('organization directory searches and paginates all active organizations without a type filter', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params) => {
    queries.push({ sql, params });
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
      page: 2,
      limit: 9,
      currentUserId: 42,
    });

    assert.equal(result.totalCount, 11);
    assert.equal(result.totalPages, 2);
    assert.equal(result.page, 2);
    assert.equal(result.sscOrganization, undefined);
    assert.equal(result.organizationTypes, undefined);
    assert.equal(result.filters, undefined);
    assert.deepEqual(result.organizations.map((organization) => organization.organization_code), ['SSC', 'CAS-CSC']);
    assert.equal(queries.length, 2);
    assert.doesNotMatch(queries[1].sql, /organization_type/);
    assert.match(queries[1].sql, /user_college_department_id/);
    assert.deepEqual(queries[1].params.slice(0, 4), [42, 42, 42, 42]);
    assert.deepEqual(queries[1].params.slice(4, 7), ['%council%', '%council%', '%council%']);
    assert.deepEqual(queries[1].params.slice(-2), [9, 9]);
  } finally {
    pool.execute = originalExecute;
  }
});

test('organization directory and admin views render without type controls or fields', async () => {
  const studentHtml = await ejs.renderFile(path.join(root, 'views', 'student', 'organizations.ejs'), {
    organizations: [],
    totalCount: 0,
    page: 1,
    totalPages: 1,
    keyword: '',
  });
  const adminListHtml = await ejs.renderFile(path.join(root, 'views', 'admin', 'organizations.ejs'), {
    organizations: [],
    canManageOrganizations: false,
  });
  const adminDetailSource = require('node:fs').readFileSync(
    path.join(root, 'views', 'admin', 'organization-detail.ejs'),
    'utf8'
  );

  assert.match(studentHtml, /name="keyword"/);
  assert.doesNotMatch(studentHtml, /organization-type-filter|organizationType|Organization type/i);
  assert.doesNotMatch(studentHtml, /class="system-search-filter"/);
  assert.match(adminListHtml, /<th>Status<\/th>/);
  assert.match(adminListHtml, /colspan="4"/);
  assert.doesNotMatch(adminListHtml, /<th>Type<\/th>|organization_type/i);
  assert.doesNotMatch(adminDetailSource, /organization_type|<dt>Type<\/dt>/i);
});

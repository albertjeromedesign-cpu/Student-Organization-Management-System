const assert = require('node:assert/strict');
const ejs = require('ejs');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const { getOrganizationsDirectory } = require('../services/organization.service');
const { listOrganizations } = require('../controllers/organizations.controller');
const root = path.join(__dirname, '..');

test('organization directory searches and paginates active organizations six at a time', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) {
      return [[{ total: 14 }], []];
    }
    if (sql.includes('FROM organizations o')) {
      return [[
        { id: 7, name: 'Arts Council' },
        { id: 8, name: 'Business Council' },
        { id: 9, name: 'College Council' },
        { id: 10, name: 'Education Council' },
        { id: 11, name: 'Engineering Council' },
        { id: 12, name: 'Science Council' },
      ], []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  };

  try {
    const result = await getOrganizationsDirectory({
      keyword: 'council',
      page: 2,
      currentUserId: 42,
    });

    assert.equal(result.totalCount, 14);
    assert.equal(result.totalPages, 3);
    assert.equal(result.page, 2);
    assert.equal(result.rangeStart, 7);
    assert.equal(result.rangeEnd, 12);
    assert.equal(result.sscOrganization, undefined);
    assert.equal(result.organizationTypes, undefined);
    assert.equal(result.filters, undefined);
    assert.deepEqual(result.organizations.map((organization) => organization.name), [
      'Arts Council',
      'Business Council',
      'College Council',
      'Education Council',
      'Engineering Council',
      'Science Council',
    ]);
    assert.equal(queries.length, 2);
    assert.doesNotMatch(queries[1].sql, /organization_type/);
    assert.match(queries[1].sql, /user_college_department_id/);
    assert.deepEqual(queries[1].params.slice(0, 4), [42, 42, 42, 42]);
    assert.deepEqual(queries[1].params.slice(4, 6), ['%council%', '%council%']);
    assert.deepEqual(queries[1].params.slice(-2), [6, 6]);
  } finally {
    pool.execute = originalExecute;
  }
});

test('organization directory combines search and application filters and safely sorts', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  pool.execute = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 1 }], []];
    return [[{ id: 7, name: 'Arts Council' }], []];
  };

  try {
    for (const [applications, expectedCondition] of [
      ['open', /o\.membership_applications_open = 1/],
      ['closed', /o\.membership_applications_open = 0/],
    ]) {
      queries.length = 0;
      const result = await getOrganizationsDirectory({
        keyword: 'council',
        applications,
        sort: 'newest',
      });

      assert.equal(result.applications, applications);
      assert.equal(result.sort, 'newest');
      assert.equal(queries.length, 2);
      for (const query of queries) {
        assert.match(query.sql, /\(o\.name LIKE \? OR o\.description LIKE \?\)/);
        assert.match(query.sql, expectedCondition);
        assert.deepEqual(query.params.slice(0, 2), ['%council%', '%council%']);
      }
      assert.match(queries[1].sql, /ORDER BY o\.created_at DESC, o\.id DESC/);
      assert.deepEqual(queries[1].params, ['%council%', '%council%', 6, 0]);
    }

    const sortOrders = {
      name_asc: /ORDER BY o\.name ASC, o\.id ASC/,
      name_desc: /ORDER BY o\.name DESC, o\.id DESC/,
      newest: /ORDER BY o\.created_at DESC, o\.id DESC/,
      oldest: /ORDER BY o\.created_at ASC, o\.id ASC/,
    };
    for (const [sort, expectedOrder] of Object.entries(sortOrders)) {
      queries.length = 0;
      const result = await getOrganizationsDirectory({ sort });
      assert.equal(result.sort, sort);
      assert.match(queries[1].sql, expectedOrder);
    }

    queries.length = 0;
    const invalidValues = await getOrganizationsDirectory({
      applications: 'unknown',
      sort: 'name_desc; DROP TABLE organizations',
    });
    assert.equal(invalidValues.applications, '');
    assert.equal(invalidValues.sort, 'name_asc');
    assert.doesNotMatch(queries[0].sql, /membership_applications_open/);
    assert.match(queries[1].sql, sortOrders.name_asc);
  } finally {
    pool.execute = originalExecute;
  }
});

test('organization directory controller forwards filter and sort state to the listing', async () => {
  const originalExecute = pool.execute;
  const queries = [];
  let renderedView;
  let renderedLocals;
  pool.execute = async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 1 }], []];
    return [[{ id: 7, name: 'Arts Council', description: '' }], []];
  };

  try {
    await listOrganizations(
      {
        query: { keyword: 'arts', applications: 'open', sort: 'newest', page: '1' },
        currentUser: { id: 42 },
      },
      {
        renderPage(view, locals) {
          renderedView = view;
          renderedLocals = locals;
        },
      },
      (error) => {
        throw error;
      }
    );

    assert.equal(renderedView, 'student/organizations');
    assert.deepEqual(renderedLocals.filters, {
      keyword: 'arts',
      applications: 'open',
      sort: 'newest',
    });
    assert.match(queries[0].sql, /membership_applications_open = 1/);
    assert.match(queries[1].sql, /ORDER BY o\.created_at DESC, o\.id DESC/);
    assert.deepEqual(queries[1].params.slice(0, 4), [42, 42, 42, 42]);
    assert.deepEqual(queries[1].params.slice(-4), ['%arts%', '%arts%', 6, 0]);
  } finally {
    pool.execute = originalExecute;
  }
});

test('organization directory calculates page counts from filtered results and normalizes page values', async () => {
  const originalExecute = pool.execute;
  let totalCount = 0;
  const queryParams = [];
  pool.execute = async (sql, params) => {
    if (sql.includes('COUNT(*) AS total')) {
      return [[{ total: totalCount }], []];
    }
    queryParams.push(params);
    return [[], []];
  };

  try {
    for (let count = 0; count <= 13; count += 1) {
      totalCount = count;
      const result = await getOrganizationsDirectory();
      assert.equal(result.totalPages, Math.ceil(count / 6));
      assert.equal(result.page, 1);
      assert.equal(result.rangeStart, count ? 1 : 0);
      assert.equal(result.rangeEnd, Math.min(count, 6));
    }

    totalCount = 14;
    for (const invalidPage of ['0', '-2', 'abc', '9007199254740992']) {
      const result = await getOrganizationsDirectory({ page: invalidPage });
      assert.equal(result.page, 1);
      assert.deepEqual(queryParams.pop().slice(-2), [6, 0]);
    }

    const lastPage = await getOrganizationsDirectory({ page: 999 });
    assert.equal(lastPage.page, 3);
    assert.equal(lastPage.totalPages, 3);
    assert.equal(lastPage.rangeStart, 13);
    assert.equal(lastPage.rangeEnd, 14);
    assert.deepEqual(queryParams.pop().slice(-2), [6, 12]);
  } finally {
    pool.execute = originalExecute;
  }
});

test('organization directory renders page numbers and disables boundary controls', async () => {
  const file = path.join(root, 'views', 'student', 'organizations.ejs');
  const firstPage = await ejs.renderFile(file, {
    keyword: 'arts & sciences',
    filters: { keyword: 'arts & sciences', applications: 'open', sort: 'newest' },
    totalCount: 14,
    page: 1,
    totalPages: 3,
    rangeStart: 1,
    rangeEnd: 6,
    organizations: [
      { id: 1, name: 'Arts Council', description: 'College council.', active_members_count: 12 },
      { id: 2, name: 'Science Council', description: 'College council.', active_members_count: 5 },
      { id: 3, name: 'Business Council', description: 'College council.', active_members_count: 7 },
      { id: 4, name: 'Education Council', description: 'College council.', active_members_count: 4 },
      { id: 5, name: 'Engineering Council', description: 'College council.', active_members_count: 3 },
      { id: 6, name: 'Health Council', description: 'College council.', active_members_count: 6 },
    ],
  });
  const lastPage = await ejs.renderFile(file, {
    keyword: 'arts & sciences',
    filters: { keyword: 'arts & sciences', applications: 'closed', sort: 'oldest' },
    totalCount: 14,
    page: 3,
    totalPages: 3,
    rangeStart: 13,
    rangeEnd: 14,
    organizations: [
      { id: 13, name: 'Natural Sciences Council', description: '', active_members_count: 1 },
      { id: 14, name: 'Student Council', description: '', active_members_count: 2 },
    ],
  });
  const onePage = await ejs.renderFile(file, {
    keyword: '',
    filters: { keyword: '', applications: '', sort: 'name_asc' },
    totalCount: 1,
    page: 1,
    totalPages: 1,
    rangeStart: 1,
    rangeEnd: 1,
    organizations: [{ id: 1, name: 'Arts Council', description: '', active_members_count: 1 }],
  });
  const emptyPage = await ejs.renderFile(file, {
    keyword: '',
    filters: { keyword: '', applications: '', sort: 'name_asc' },
    totalCount: 0,
    page: 1,
    totalPages: 0,
    rangeStart: 0,
    rangeEnd: 0,
    organizations: [],
  });
  const filteredEmptyPage = await ejs.renderFile(file, {
    keyword: 'missing',
    filters: { keyword: 'missing', applications: 'closed', sort: 'name_asc' },
    totalCount: 0,
    page: 1,
    totalPages: 0,
    rangeStart: 0,
    rangeEnd: 0,
    organizations: [],
  });

  assert.equal((firstPage.match(/class="bento-card workspace-panel organization-card/g) || []).length, 6);
  const gridIndex = firstPage.indexOf('<div class="workspace-grid organization-directory__grid">');
  const paginationIndex = firstPage.indexOf('<div class="organization-directory__pagination">');
  const lastCardEnd = firstPage.lastIndexOf('</article>', paginationIndex);
  const gridEnd = firstPage.indexOf('</div>', lastCardEnd);
  assert.ok(gridIndex >= 0);
  assert.ok(gridEnd > gridIndex && gridEnd < paginationIndex);
  assert.ok(paginationIndex > gridEnd);
  assert.ok(firstPage.indexOf('Showing 1&ndash;6 of 14 organizations') > paginationIndex);
  assert.ok(firstPage.indexOf('<nav class="workspace-actions organization-directory__pagination-controls"') > paginationIndex);
  assert.match(firstPage, /<button[^>]*disabled[^>]*>[\s\S]*?Previous/);
  assert.match(firstPage, /aria-current="page">1<\/span>/);
  assert.match(firstPage, /placeholder="Name or description"/);
  assert.match(firstPage, /name="applications" data-live-search-filter[\s\S]*?<option value="open" selected>Applications open/);
  assert.match(firstPage, /name="sort" data-live-search-sort data-reset-value="name_asc"[\s\S]*?<option value="newest" selected>Newest first/);
  assert.match(firstPage, /href="\/student\/organizations\?keyword=arts\+%26\+sciences&amp;applications=open&amp;sort=newest&amp;page=2"/);
  assert.match(firstPage, /aria-label="Page 3"/);
  assert.doesNotMatch(firstPage, /href="\/student\/organizations\?keyword=arts\+%26\+sciences&amp;page=1"/);

  assert.equal((lastPage.match(/class="bento-card workspace-panel organization-card/g) || []).length, 2);
  assert.match(lastPage, /Showing 13&ndash;14 of 14 organizations/);
  assert.match(lastPage, /href="\/student\/organizations\?keyword=arts\+%26\+sciences&amp;applications=closed&amp;sort=oldest&amp;page=2"/);
  assert.match(lastPage, /<button[^>]*disabled[^>]*>Next/);
  assert.match(lastPage, /aria-current="page">3<\/span>/);
  assert.match(onePage, /Showing 1&ndash;1 of 1 organization/);
  assert.match(onePage, /class="organization-directory__pagination"/);
  assert.doesNotMatch(onePage, /Organization pages/);
  assert.doesNotMatch(emptyPage, /Organization pages|disabled/);
  assert.doesNotMatch(emptyPage, /Showing 0&ndash;0 of 0 organizations/);
  assert.match(emptyPage, /No organizations found/);
  assert.match(filteredEmptyPage, /No organizations match your search or filters/);
  assert.match(filteredEmptyPage, /data-live-search-reset/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.organization-directory__pagination\s*\{[^}]*width:\s*100%;[^}]*align-items:\s*center;[^}]*justify-content:\s*space-between;[^}]*margin-top:\s*24px;/);
  assert.match(styles, /\.organization-directory__pagination-controls > \.button\s*\{[^}]*height:\s*42px;[^}]*min-height:\s*42px;/);
  assert.match(styles, /\.organization-directory__page-number\s*\{[^}]*width:\s*42px;[^}]*min-width:\s*42px;/);
});

test('organization directory and admin views render without type controls or fields', async () => {
  const studentHtml = await ejs.renderFile(path.join(root, 'views', 'student', 'organizations.ejs'), {
    organizations: [],
    totalCount: 0,
    page: 1,
    totalPages: 0,
    rangeStart: 0,
    rangeEnd: 0,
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
  assert.match(studentHtml, /class="system-search-filter"/);
  assert.match(studentHtml, /name="applications" data-live-search-filter/);
  assert.match(studentHtml, /name="sort" data-live-search-sort/);
  assert.match(studentHtml, /data-live-search-reset/);
  assert.match(adminListHtml, /<th>Status<\/th>/);
  assert.match(adminListHtml, /colspan="3"/);
  assert.doesNotMatch(adminListHtml, /<th>Type<\/th>|organization_type/i);
  assert.doesNotMatch(adminDetailSource, /organization_type|<dt>Type<\/dt>/i);
});

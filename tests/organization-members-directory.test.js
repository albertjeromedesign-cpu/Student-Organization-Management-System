const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { getMembers } = require('../services/organization-workspace.service');

const root = path.join(__dirname, '..');

test('organization member page size follows the adaptive request', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT COUNT(*) AS total')) return [[{ total: 45 }]];
    if (sql.includes('SELECT om.id AS membership_id')) return [[]];
    return [[]];
  });

  const result = await getMembers(7, { page: '2', pageSize: '12' });
  const memberQuery = queries.find(({ sql }) => sql.includes('SELECT om.id AS membership_id'));

  assert.equal(result.page, 2);
  assert.equal(result.pageSize, 12);
  assert.equal(result.totalPages, 4);
  assert.deepEqual(memberQuery.params.slice(-2), [12, 12]);
});

function directoryLocals({ members, keyword = '', page = 1, totalPages = 1, totalCount = members.length }) {
  return {
    organization: { id: 7, name: 'College Student Council', organization_code: 'CSC' },
    membership: { membership_role: 'president', position_title: 'President' },
    activeNav: 'workspace-members',
    currentUser: { id: 5 },
    canManageMembers: true,
    canViewEvents: false,
    canViewDocuments: false,
    canViewMinutes: false,
    canManageMinutes: false,
    canViewTasks: false,
    canManageTasks: false,
    csrfToken: 'test-token',
    members,
    keyword,
    filters: { membershipRole: '', membershipStatus: '' },
    page,
    pageSize: 20,
    totalPages,
    totalCount,
  };
}

test('organization member directory renders search, statuses, permitted actions, and keyword-preserving pagination', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({
      members: [
        {
          membership_id: 13,
          user_id: 21,
          first_name: 'Alex',
          middle_name: 'J',
          last_name: 'Adams',
          position_title: 'Treasurer',
          membership_role: 'officer',
          membership_status: 'active',
          joined_at: new Date('2026-06-15T00:00:00Z'),
        },
        {
          membership_id: 14,
          user_id: 22,
          first_name: 'Bailey',
          middle_name: null,
          last_name: 'Baker',
          position_title: null,
          membership_role: 'member',
          membership_status: 'inactive',
          joined_at: null,
        },
      ],
      keyword: 'Alex',
      page: 2,
      totalPages: 3,
      totalCount: 27,
    })
  );

  assert.match(html, /class="workspace-page workspace-page--with-nav"/);
  assert.match(html, /action="\/organizations\/7\/members" method="GET"/);
  assert.match(html, /id="member-search" type="search" name="keyword" value="Alex"/);
  assert.match(html, /27 matching members/);
  assert.match(html, /data-adaptive-pagination="server" data-page-size="20"/);
  assert.match(html, /status-badge--active">active/);
  assert.match(html, /status-badge--inactive">inactive/);
  assert.match(html, /\/members\/13\/role/);
  assert.match(html, /\/members\/13\/status/);
  assert.doesNotMatch(html, /No permitted action/);
  assert.match(html, /href="\?page=1&amp;keyword=Alex&amp;membershipRole=&amp;membershipStatus="/);
  assert.match(html, /href="\?page=3&amp;keyword=Alex&amp;membershipRole=&amp;membershipStatus="/);
  assert.match(html, /aria-current="page"/);
});

test('organization member directory shows a clear empty search state without management controls', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    {
      ...directoryLocals({ members: [], keyword: 'Nobody', totalCount: 0 }),
      canManageMembers: false,
    }
  );

  assert.match(html, /No members matched your search or filters\./);
  assert.match(html, /href="\/organizations\/7\/members">Clear search and filters/);
  assert.doesNotMatch(html, /\/members\/\d+\/role|\/members\/\d+\/status/);
  assert.doesNotMatch(html, /<table class="workspace-table organization-members__table">/);
});

test('member directory responsive rules stack rows and action controls below tablet width', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const responsiveDirectory = css.match(
    /@media \(max-width: 1024px\) \{[\s\S]*?\.organization-members__table tbody tr \{[\s\S]*?\n\}/
  )?.[0];

  assert.ok(responsiveDirectory);
  assert.match(responsiveDirectory, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveDirectory, /overflow:\s*visible/);
  assert.match(css, /\.organization-members__table tbody \.organization-members__actions-cell\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/);
  assert.match(css, /\.organization-members__actions,\s*\.organization-members__role-form,\s*\.organization-members__deactivate-form\s*\{[^}]*align-items:\s*center;/);
  assert.match(css, /\.organization-members__role-form \.visually-hidden\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);/);
});

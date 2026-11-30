const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { getMembers } = require('../services/organization-workspace.service');

const root = path.join(__dirname, '..');

test('organization member directory returns every matching member and ignores stale pagination parameters', async (t) => {
  let memberQuery;
  const members = Array.from({ length: 25 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    membership_role: 'member',
    membership_status: 'active',
    first_name: `Member${index + 1}`,
    last_name: 'Organization',
  }));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    memberQuery = { sql, params };
    return [members];
  });

  const result = await getMembers(7, { page: '2', pageSize: '12' });

  assert.equal(result.members.length, 25);
  assert.equal(result.totalCount, 25);
  assert.equal(result.members[24].first_name, 'Member25');
  assert.deepEqual(memberQuery.params, [7]);
  assert.match(memberQuery.sql, /WHERE om\.organization_id = \?/);
  assert.doesNotMatch(memberQuery.sql, /LIMIT|OFFSET/);
});

function directoryLocals({ members, keyword = '', totalCount = members.length }) {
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
    csrfToken: 'test-token',
    members,
    keyword,
    filters: { membershipRole: '', membershipStatus: '' },
    totalCount,
  };
}

test('organization member directory renders search, statuses, permitted actions, and all-match count without pagination', async () => {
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
      totalCount: 2,
    })
  );

  assert.match(html, /class="workspace-page workspace-page--with-nav"/);
  assert.match(html, /action="\/organizations\/7\/members" method="GET"/);
  assert.match(html, /id="member-search" type="search" name="keyword" value="Alex"/);
  assert.match(html, /2 matching members/);
  assert.match(html, /Showing all matching members/);
  assert.match(html, /status-badge--active">active/);
  assert.match(html, /status-badge--inactive">inactive/);
  assert.match(html, /\/members\/13\/role/);
  assert.match(html, /\/members\/13\/status/);
  assert.doesNotMatch(html, /No permitted action/);
  assert.doesNotMatch(html, /data-adaptive-pagination|data-page-size|data-live-search-page|workspace-pagination|organization-members__pagination|Page \d+ of/);
});

test('organization member directory displays more than ten matching members in one result set', async () => {
  const members = Array.from({ length: 25 }, (_, index) => ({
    membership_id: index + 1,
    user_id: index + 101,
    first_name: `Member${index + 1}`,
    middle_name: null,
    last_name: 'Organization',
    position_title: 'Member',
    membership_role: 'member',
    membership_status: 'active',
    joined_at: null,
  }));
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'members.ejs'),
    directoryLocals({ members })
  );

  assert.equal((html.match(/<tr>/g) || []).length, 26);
  assert.match(html, /Member25/);
  assert.match(html, /25 matching members/);
  assert.doesNotMatch(html, /data-adaptive-pagination|data-page-size|data-live-search-page|workspace-pagination|organization-members__pagination|Page \d+ of/);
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

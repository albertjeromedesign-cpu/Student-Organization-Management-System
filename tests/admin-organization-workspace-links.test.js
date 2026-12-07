const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('organization list opens edit modal and preserves management, delete, and active-workspace actions', async () => {
  const organizations = [
    {
      id: 11,
      name: 'Active Organization',
      description: 'Active description',
      organization_status: 'active',
      join_eligibility: 'all_students',
      join_department_id: null,
    },
    {
      id: 12,
      name: 'Inactive Organization',
      description: 'Inactive description',
      organization_status: 'inactive',
      join_eligibility: 'department_only',
      join_department_id: 5,
    },
    {
      id: 13,
      name: 'Pending Organization',
      description: '',
      organization_status: 'pending',
      join_eligibility: 'all_students',
      join_department_id: null,
    },
  ];
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organizations.ejs'),
    {
      organizations,
      collegeDepartments: [{ id: 5, name: 'College of Computer Studies', inactive: true }],
      canManageOrganizations: true,
      csrfToken: 'test-token',
    }
  );
  const rows = Array.from(html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g), (match) => match[1]);

  for (const organization of organizations) {
    const row = rows.find((content) => content.includes(
      `data-organization-id="${organization.id}"`
    ));
    assert.ok(row, `expected edit action for organization ${organization.id}`);
    assert.match(row, />\s*Edit Organization\s*<\/button>/);
    assert.match(row, new RegExp(
      `data-organization-name="${organization.name}"`
    ));
    assert.match(row, new RegExp(
      `data-organization-join-department-id="${organization.join_department_id || ''}"`
    ));
    assert.doesNotMatch(row, /Open Profile/);
    assert.match(row, new RegExp(
      `action="/admin/organizations/${organization.id}/delete"`
    ));
    assert.match(row, new RegExp(
      `href="/admin/organizations/${organization.id}/members">Manage Members</a>`
    ));

    if (organization.organization_status === 'active') {
      assert.match(row, new RegExp(
        `href="/organizations/${organization.id}/workspace" data-organization-workspace-action>Open Workspace</a>`
      ));
    } else {
      assert.doesNotMatch(row, /Open Workspace/);
    }
  }

  assert.match(html, /class="organization-management" data-organization-list/);
  assert.match(html, /data-organization-search/);
  assert.match(html, /<option value="">All Statuses<\/option>/);
  assert.match(html, /<option value="active">Active<\/option>/);
  assert.match(html, /<option value="pending">Pending<\/option>/);
  assert.match(html, /<option value="inactive">Inactive<\/option>/);
  assert.match(html, /data-lucide="search"/);
  assert.match(html, /data-lucide="more-horizontal"/);
  assert.match(html, /class="organization-actions__item organization-actions__item--danger"/);
  assert.match(html, /class="organization-actions__divider"/);
  assert.match(html, /data-confirm-title="Delete this organization\?"/);
  assert.doesNotMatch(html, /<section class="panel">/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  assert.match(styles, /\.organization-management__status-badge\s*\{\s*white-space:\s*nowrap;/);
  assert.match(styles, /\.organization-management > \.adaptive-table-pagination,[\s\S]*?\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\) max-content max-content;/);
  assert.match(styles, /\.organization-actions__item--danger[^}]*color:\s*var\(--color-danger-text\);/);

  assert.match(html, /<dialog class="organization-edit-dialog" data-organization-edit-dialog/);
  const editDialog = html.match(/<dialog\b[\s\S]*?<\/dialog>/)?.[0] || '';
  assert.match(editDialog, /<input type="hidden" name="_csrf" value="test-token"/);
  assert.match(html, /name="name" maxlength="255" required/);
  assert.match(html, /name="description" rows="5" maxlength="65535"/);
  assert.match(html, /value="active">Active/);
  assert.match(html, /value="pending">Pending/);
  assert.match(html, /value="inactive">Inactive/);
  assert.match(html, /value="all_students">All Students/);
  assert.match(html, /value="department_only">Specific College Department Only/);
  assert.match(html, /College of Computer Studies \(Inactive\)/);
  assert.match(html, /data-organization-edit-dismiss>[\s\S]*?data-lucide="x"[\s\S]*?<\/button>/);
  assert.match(html, />Cancel<\/button>/);
  assert.match(html, />Save Organization<\/button>/);
});

test('organization action menu is only rendered for administrators with organization-management permission', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organizations.ejs'),
    {
      organizations: [{
        id: 21,
        name: 'Restricted Organization',
        description: '',
        organization_status: 'active',
        join_eligibility: 'all_students',
        join_department_id: null,
      }],
      collegeDepartments: [],
      canManageOrganizations: false,
      csrfToken: 'test-token',
    }
  );

  assert.doesNotMatch(html, /data-edit-organization|data-organization-delete-form|Manage Members|data-organization-workspace-action/);
});

test('organization detail links to workspace only when the organization is active', async () => {
  const viewPath = path.join(root, 'views', 'admin', 'organization-detail.ejs');
  const renderDetail = (organization_status) => ejs.renderFile(viewPath, {
    organization: {
      id: 27,
      name: 'Test Organization',
      description: '',
      logo_path: null,
      cover_path: null,
      join_eligibility: 'all_students',
      join_department_id: null,
      organization_status,
      created_at: new Date('2026-01-01T00:00:00Z'),
    },
    members: [],
    academicYear: null,
    organizationPositions: [],
    collegeDepartments: [],
    membershipRoles: [],
    canManageBranding: false,
    brandingAction: '',
    csrfToken: 'test-token',
  });

  const activeHtml = await renderDetail('active');
  assert.match(activeHtml, /href="\/organizations\/27\/workspace">Open Workspace<\/a>/);
  assert.match(activeHtml, /href="\/admin\/organizations">Back to organizations<\/a>/);
  assert.match(activeHtml, /action="\/admin\/organizations\/27\/delete"/);

  for (const status of ['inactive', 'pending']) {
    const html = await renderDetail(status);
    assert.doesNotMatch(html, /Open Workspace/);
    assert.match(html, /href="\/admin\/organizations">Back to organizations<\/a>/);
    assert.match(html, /action="\/admin\/organizations\/27\/delete"/);
  }
});

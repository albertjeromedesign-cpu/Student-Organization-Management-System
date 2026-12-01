const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('organization list preserves profile and delete actions and only links active workspaces', async () => {
  const organizations = [
    { id: 11, name: 'Active Organization', organization_status: 'active' },
    { id: 12, name: 'Inactive Organization', organization_status: 'inactive' },
    { id: 13, name: 'Pending Organization', organization_status: 'pending' },
  ];
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organizations.ejs'),
    { organizations, canManageOrganizations: true, csrfToken: 'test-token' }
  );
  const rows = Array.from(html.matchAll(/<tr>([\s\S]*?)<\/tr>/g), (match) => match[1]);

  for (const organization of organizations) {
    const row = rows.find((content) => content.includes(
      `href="/admin/organizations/${organization.id}"`
    ));
    assert.ok(row, `expected profile action for organization ${organization.id}`);
    assert.match(row, />Open Profile<\/a>/);
    assert.match(row, new RegExp(
      `action="/admin/organizations/${organization.id}/delete"`
    ));

    if (organization.organization_status === 'active') {
      assert.match(row, new RegExp(
        `href="/organizations/${organization.id}/workspace">Open Workspace</a>`
      ));
    } else {
      assert.doesNotMatch(row, /Open Workspace/);
    }
  }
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

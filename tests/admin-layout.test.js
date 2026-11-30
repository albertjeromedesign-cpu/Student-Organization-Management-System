const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('all administrator pages use their dedicated page layout classes', () => {
  const pageClasses = {
    'dashboard.ejs': 'page-admin-dashboard',
    'organizations.ejs': 'page-admin-organizations',
    'organization-detail.ejs': 'page-admin-organization-detail',
    'organization-create.ejs': 'page-admin-organization-create',
    'users.ejs': 'page-admin-users',
    'user-detail.ejs': 'page-admin-user-detail',
    'organization-academic-years.ejs': 'page-admin-organization-years',
    'organization-academic-year-detail.ejs': 'page-admin-organization-year',
  };
  for (const [filename, className] of Object.entries(pageClasses)) {
    const template = fs.readFileSync(path.join(root, 'views', 'admin', filename), 'utf8');
    assert.match(template, new RegExp(`<div class="${className}">`));
    assert.match(template, /<header class="page-header admin-page-header">/);
  }
});

test('administrator pages share scoped header, content rhythm, and responsive treatments', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');

  assert.match(css, /main > \[class\^="page-admin-"\] \{\s*display: grid;[\s\S]*?gap: var\(--section-space\);/);
  assert.match(css, /\.admin-page-header \{\s*display: flex;[\s\S]*?background: transparent;/);
  assert.match(responsiveCss, /@media \(max-width: 760px\) \{[\s\S]*?\.admin-page-header \{\s*flex-direction: column;/);
});

test('organization overview details use a responsive information layout', () => {
  const template = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-detail.ejs'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const overview = template.match(/<section class="panel organization-overview-card">[\s\S]*?<\/section>/);

  assert.ok(overview);
  assert.match(overview[0], /organization-overview-card__header[\s\S]*?status-badge[\s\S]*?organization-overview-card__grid/);
  assert.match(overview[0], /organization-overview-card__item"><dt>Code<\/dt>/);
  assert.match(overview[0], /organization-overview-card__item"><dt>Type<\/dt>/);
  assert.match(overview[0], /organization-overview-card__item"><dt>Created<\/dt>/);
  assert.match(overview[0], /organization-overview-card__description"><dt>Description<\/dt>/);
  assert.match(css, /\.page-admin-organization-detail \.organization-overview-card__grid\s*\{\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.organization-overview-card__grid\s*\{\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 560px\)[\s\S]*?\.organization-overview-card__grid\s*\{\s*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /@media \(max-width: 560px\)[\s\S]*?\.organization-overview-card \.organization-overview-card__header\s*\{\s*flex-direction: row;/);
});

test('organization settings save action stays right-aligned at all viewport sizes', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const template = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-detail.ejs'), 'utf8');

  assert.match(template, /action="\/admin\/organizations\/<%= organization\.id %>\/update"[\s\S]*?<div class="form-actions">[\s\S]*?<button type="submit" class="button button--primary">Save organization<\/button>/);
  assert.match(css, /\.page-admin-organization-detail form\[action\$="\/update"\] > \.form-actions\s*\{\s*justify-self: end;\s*justify-content: flex-end;\s*width: auto;/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?\.page-admin-organization-detail form\[action\$="\/update"\] > \.form-actions > \.button\s*\{\s*flex: 0 0 auto;/);
});

test('system administrator dashboard separates snapshot and quick actions into responsive grids', () => {
  const dashboard = fs.readFileSync(path.join(root, 'views', 'admin', 'dashboard.ejs'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');

  assert.match(dashboard, /<p class="eyebrow">System Administrator<\/p>[\s\S]*?<h1 class="page-title">Dashboard<\/h1>[\s\S]*?Manage system resources, organizations, and administrative settings\./);
  assert.match(dashboard, /page-admin-dashboard__snapshot[\s\S]*?System snapshot[\s\S]*?Total users[\s\S]*?Total organizations[\s\S]*?Active organizations/);
  assert.match(dashboard, /page-admin-dashboard__quick-actions[\s\S]*?Quick Actions[\s\S]*?Manage system resources/);
  for (const [label, href] of [
    ['User Management', '/admin/users'],
    ['Organization Management', '/admin/organizations'],
    ['Organization Positions &amp; Academic Years', '/admin/organization-academic-years'],
  ]) {
    assert.match(dashboard, new RegExp(`href="${href}"[^>]*>${label}`));
  }
  assert.match(css, /\.page-admin-dashboard \.detail-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.page-admin-dashboard \.form-actions--admin-overview\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveCss, /@media \(max-width: 900px\)[\s\S]*?\.page-admin-dashboard \.form-actions--admin-overview\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveCss, /@media \(max-width: 560px\)[\s\S]*?\.page-admin-dashboard \.form-actions--admin-overview\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('administrator tables remain contained and organization tables adapt to narrow screens', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  assert.match(css, /main > \[class\^="page-admin-"\] > \* \{\s*min-width: 0;/);
  assert.match(css, /\.page-admin-organization-years \.table-scroll,[\s\S]*?overflow-x: auto;/);

  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(organizationCss, /@media \(max-width: 760px\)[\s\S]*?\.workspace-grid,[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/);
});

test('User Management layout prioritizes readable columns and keeps controls responsive', () => {
  const users = fs.readFileSync(path.join(root, 'views', 'admin', 'users.ejs'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');

  assert.match(users, /<h1 class="page-title">User Management<\/h1>[\s\S]*?Manage system users, their roles, and access permissions\./);
  assert.match(users, /data-adaptive-min-page-size="10"/);
  assert.match(css, /\.page-admin-users \.data-table\s*\{\s*min-width:\s*1080px;\s*table-layout:\s*fixed;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(1\),\s*\.page-admin-users \.data-table td:nth-child\(1\)\s*\{\s*width:\s*24%;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(2\),\s*\.page-admin-users \.data-table td:nth-child\(2\)\s*\{\s*width:\s*25%;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(3\),\s*\.page-admin-users \.data-table td:nth-child\(3\)\s*\{\s*width:\s*15%;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(4\),\s*\.page-admin-users \.data-table td:nth-child\(4\)\s*\{\s*width:\s*8%;\s*white-space:\s*nowrap;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(5\),\s*\.page-admin-users \.data-table td:nth-child\(5\)\s*\{\s*width:\s*11%;\s*white-space:\s*nowrap;/);
  assert.match(css, /\.page-admin-users \.data-table th:nth-child\(6\),\s*\.page-admin-users \.data-table td:nth-child\(6\)\s*\{\s*width:\s*17%;/);
  assert.match(css, /\.page-admin-users \.data-table td:last-child \.inline-actions\s*\{\s*display:\s*flex;[\s\S]*?gap:\s*8px;/);
  assert.match(css, /\.page-admin-users \.table-scroll,[\s\S]*?overflow-x:\s*auto;/);
  assert.match(css, /\.page-admin-users \.adaptive-table-pagination\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(0,\s*1fr\) auto minmax\(0,\s*1fr\);/);
  assert.match(css, /\.page-admin-users \.adaptive-table-pagination__status\s*\{\s*justify-self:\s*center;/);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*?\.page-admin-users \.system-search-controls__row\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
});

test('organization year management forms, tables, and action groups stay aligned responsively', () => {
  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const catalog = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-academic-years.ejs'), 'utf8');
  const yearDetail = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-academic-year-detail.ejs'), 'utf8');

  assert.match(catalog, /organization-year-admin__organization-form/);
  assert.match(catalog, /organization-year-admin__academic-year-form-fields/);
  assert.match(catalog, /organization-year-admin__row-actions/);
  assert.match(catalog, /organization-year-admin__academic-years-table/);
  assert.match(catalog, /class="stacked-form organization-year-admin__academic-year-form"/);
  assert.match(catalog, /<label class="field organization-year-admin__position-source">[\s\S]*?<small class="organization-year-admin__field-help">The default template is preselected\.[\s\S]*?assignments remain blank\.<\/small>/);
  assert.match(yearDetail, /organization-year-admin__row-actions/);
  assert.match(organizationCss, /\.page-admin-organization-years \.table-scroll,[\s\S]*?overflow-x:\s*auto/);
  assert.match(organizationCss, /\.page-admin-organization-years > \.admin-page-header\s*\{[^}]*align-items:\s*center;[\s\S]*?border-bottom:\s*1px solid var\(--color-border\);/);
  assert.match(organizationCss, /\.organization-year-admin__organization-form\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;[\s\S]*?align-items:\s*end/);
  assert.match(organizationCss, /\.organization-year-admin__new-position\s*\{[^}]*display:\s*grid;[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/);
  assert.match(organizationCss, /\.organization-year-admin__academic-year-form-fields\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);[\s\S]*?align-items:\s*start/);
  assert.match(organizationCss, /\.page-admin-organization-years[\s\S]*?\.organization-year-admin__academic-years-table[\s\S]*?\.data-table\s*\{\s*min-width:\s*1080px;\s*table-layout:\s*fixed;/);
  assert.match(organizationCss, /\.organization-year-admin__year-form\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(organizationCss, /\.organization-year-admin__year-actions\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(organizationCss, /@media \(max-width: 760px\)[\s\S]*?\.page-admin-organization-years > \.admin-page-header\s*\{\s*align-items:\s*flex-start/);
  assert.match(organizationCss, /\.page-admin-organization-year \.data-table\s*\{\s*min-width:\s*900px/);
  assert.match(organizationCss, /\.organization-year-admin__academic-years-table \.data-table td,[\s\S]*?\.organization-year-admin__template-table \.data-table td\s*\{\s*vertical-align:\s*middle/);
  assert.match(organizationCss, /\.organization-year-admin__academic-years-table\s+\.organization-year-admin__year-actions\s*\{\s*align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__position-form\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__year-form\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.page-admin-organization-year\s+\.organization-year-admin__positions-table\s+\.organization-year-admin__assignment-form\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__row-actions\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /@media \(max-width: 900px\)[\s\S]*?organization-year-admin__academic-year-form-fields/);
  assert.match(organizationCss, /@media \(max-width: 600px\)[\s\S]*?organization-year-admin__row-actions/);
  assert.match(organizationCss, /@media \(max-width: 600px\)[\s\S]*?\.organization-year-admin__new-position\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.doesNotMatch(organizationCss, /@media \(max-width: 600px\)[\s\S]*?\.organization-year-admin__year-actions > \.button\s*\{\s*flex:\s*1 1 100%/);
});

test('Manage Positions table centers every row control without changing other tables', () => {
  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const yearDetail = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-academic-year-detail.ejs'), 'utf8');

  assert.match(yearDetail, /<table class="data-table organization-year-admin__positions-table">/);
  assert.match(organizationCss, /\.page-admin-organization-year \.organization-year-admin__positions-table td\s*\{\s*vertical-align:\s*middle/);
  assert.match(organizationCss, /\.page-admin-organization-year\s+\.organization-year-admin__positions-table\s+\.organization-year-admin__position-editor,[\s\S]*?\.organization-year-admin__row-actions\s*\{\s*align-items:\s*center/);
  assert.match(organizationCss, /\.page-admin-organization-year\s+\.organization-year-admin__positions-table\s+\.organization-year-admin__delete-button\s*\{\s*margin-top:\s*0/);
});

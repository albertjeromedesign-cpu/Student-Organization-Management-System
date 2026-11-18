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
    'event-publications.ejs': 'page-admin-event-publications',
    'event-publication-detail.ejs': 'page-admin-event-publication-detail',
    'proposal-workflows.ejs': 'page-admin-proposal-workflows',
    'proposal-stage-assignments.ejs': 'page-admin-proposal-reviewers',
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

test('administrator tables remain contained and event review columns adapt to narrow screens', () => {
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  assert.match(css, /main > \[class\^="page-admin-"\] > \* \{\s*min-width: 0;/);
  assert.match(css, /\.page-admin-organization-years \.table-scroll,[\s\S]*?overflow-x: auto;/);
  assert.match(css, /\.page-admin-event-publication-detail \.workspace-grid \{\s*grid-template-columns: minmax\(0, 1\.6fr\) minmax\(280px, 0\.8fr\);/);
  assert.match(css, /@media \(max-width: 760px\) \{\s*\.page-admin-event-publication-detail \.workspace-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/);

  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(organizationCss, /@media \(max-width: 760px\)[\s\S]*?\.workspace-grid,[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/);
});

test('organization year management forms, tables, and action groups stay aligned responsively', () => {
  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const catalog = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-academic-years.ejs'), 'utf8');
  const yearDetail = fs.readFileSync(path.join(root, 'views', 'admin', 'organization-academic-year-detail.ejs'), 'utf8');

  assert.match(catalog, /organization-year-admin__organization-form/);
  assert.match(catalog, /organization-year-admin__academic-year-form-fields/);
  assert.match(catalog, /organization-year-admin__row-actions/);
  assert.match(catalog, /organization-year-admin__academic-years-table/);
  assert.match(yearDetail, /organization-year-admin__row-actions/);
  assert.match(organizationCss, /\.page-admin-organization-years \.table-scroll,[\s\S]*?overflow-x:\s*auto/);
  assert.match(organizationCss, /\.page-admin-organization-year \.data-table\s*\{\s*min-width:\s*900px/);
  assert.match(organizationCss, /\.organization-year-admin__academic-years-table \.data-table td,[\s\S]*?\.organization-year-admin__template-table \.data-table td\s*\{\s*vertical-align:\s*middle/);
  assert.match(organizationCss, /\.organization-year-admin__academic-years-table\s+\.organization-year-admin__year-actions\s*\{\s*align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__position-form\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__year-form\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.page-admin-organization-year\s+\.organization-year-admin__positions-table\s+\.organization-year-admin__assignment-form\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /\.organization-year-admin__row-actions\s*\{[\s\S]*?align-items:\s*center/);
  assert.match(organizationCss, /@media \(max-width: 900px\)[\s\S]*?organization-year-admin__academic-year-form-fields/);
  assert.match(organizationCss, /@media \(max-width: 600px\)[\s\S]*?organization-year-admin__row-actions/);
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

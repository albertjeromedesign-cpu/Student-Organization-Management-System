const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('shared search component retains accessible labels and page-specific placeholders', () => {
  const partial = fs.readFileSync(path.join(root, 'views', 'partials', 'live-search-controls.ejs'), 'utf8');
  assert.match(partial, /<span class="visually-hidden"><%= locals\.searchLabel %><\/span>/);
  assert.match(partial, /placeholder="<%= locals\.searchPlaceholder %>"[^>]*data-live-search-input/);

  const sharedSearchPages = [
    'views/admin/users.ejs',
    'views/student/activities.ejs',
    'views/student/organizations.ejs',
    'views/student/organization-detail.ejs',
    'views/student/organization-members.ejs',
    'views/organization/documents.ejs',
    'views/organization/event-registrations.ejs',
    'views/organization/members.ejs',
    'views/organization/minutes.ejs',
  ];
  for (const relativePath of sharedSearchPages) {
    const source = fs.readFileSync(path.join(root, relativePath), 'utf8');
    assert.match(source, /live-search-controls/, relativePath);
  }
});

test('shared search controls flex to available width while actions keep natural sizing', () => {
  const organizationStyles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const pageStyles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const responsiveStyles = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const rules = (css, selector) => {
    const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = css.match(new RegExp(`^${escapedSelector}\\s*\\{([^}]*)\\}`, 'm'))?.[1];
    assert.ok(body, `expected CSS rule for ${selector}`);
    return body;
  };

  const controls = rules(organizationStyles, '.system-search-controls');
  assert.match(controls, /width:\s*100%;/);
  assert.match(controls, /min-width:\s*0;/);
  assert.match(controls, /flex:\s*1 1 100%;/);

  const searchInput = rules(organizationStyles, '.system-search-input');
  assert.match(searchInput, /min-width:\s*0;/);
  assert.match(searchInput, /flex:\s*1 1 240px;/);
  assert.match(searchInput, /width:\s*auto;/);
  assert.doesNotMatch(searchInput, /width:\s*min\(100%,\s*360px\)/);
  const accessibleLabel = rules(organizationStyles, '.system-search-input > .visually-hidden');
  assert.match(accessibleLabel, /position:\s*absolute;/);
  assert.match(accessibleLabel, /clip-path:\s*inset\(50%\);/);
  assert.doesNotMatch(organizationStyles, /\.organization-year-directory__search \.system-search-input\s*\{[^}]*width:\s*min\(100%,\s*560px\);/);

  const filter = rules(organizationStyles, '.system-search-filter');
  assert.match(filter, /flex:\s*0 0 auto;/);
  assert.match(rules(organizationStyles, '.system-search-filter__trigger'), /min-height:\s*38px;/);
  assert.match(rules(organizationStyles, '.system-search-sort > select'), /min-height:\s*38px;/);

  const adminRow = rules(pageStyles, '.page-admin-users .system-search-controls__row');
  assert.match(adminRow, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+max-content;/);
  assert.doesNotMatch(rules(pageStyles, '.page-admin-users .system-search-input'), /max-width:\s*420px/);
  const registrationFilters = [...organizationStyles.matchAll(/^\.registration-filters\s*\{([^}]*)\}/gm)]
    .map((match) => match[1])
    .find((body) => /display:\s*grid;/.test(body));
  assert.ok(registrationFilters, 'expected a grid rule for registration filters');
  assert.match(registrationFilters, /grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(organizationStyles, /@media \(max-width: 760px\)[\s\S]*?\.system-search-controls__row\s*\{[^}]*flex-wrap:\s*wrap;/);
  assert.match(responsiveStyles, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.system-search-controls \.system-search-input,[\s\S]*?\.system-search-controls \.system-search-filter__trigger,[\s\S]*?\.system-search-controls \.system-search-sort > select,[\s\S]*?\.system-search-controls \.system-search-filter__panel select,[\s\S]*?\.adaptive-table-pagination__page-size select\s*\{[^}]*min-height:\s*44px;/);
  assert.match(responsiveStyles, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.system-search-controls \.system-search-filter__reset\s*\{[^}]*min-height:\s*44px;/);
});

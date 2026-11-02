const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const organizationViews = path.join(__dirname, '..', 'views', 'organization');

function listEjsFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listEjsFiles(entryPath) : entry.name.endsWith('.ejs') ? [entryPath] : [];
  });
}

test('organization workspace views contain no Back to Workspace controls', () => {
  const files = listEjsFiles(organizationViews);
  const matches = files.flatMap((file) => {
    const source = fs.readFileSync(file, 'utf8');
    return /back to workspace/i.test(source) ? [path.relative(organizationViews, file)] : [];
  });

  assert.deepEqual(matches, []);
});

test('organization sidebar retains its dashboard navigation link', () => {
  const sidebar = fs.readFileSync(path.join(organizationViews, 'partials', 'nav.ejs'), 'utf8');
  assert.match(sidebar, /href="\/organizations\/<%= organization\.id %>\/workspace"/);
  assert.match(sidebar, /<span class="branched-menu__label">Dashboard<\/span>/);
});

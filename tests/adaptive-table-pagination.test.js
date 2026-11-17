const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { calculatePageSize } = require('../public/js/adaptive-table-pagination');

test('adaptive table page size reflects viewport space and measured row heights', () => {
  const rows = Array(30).fill(48);
  const desktopSize = calculatePageSize({
    viewportHeight: 1000,
    containerTop: 100,
    headerHeight: 48,
    rowHeights: rows,
  });
  const mobileSize = calculatePageSize({
    viewportHeight: 640,
    containerTop: 150,
    headerHeight: 48,
    rowHeights: rows,
  });
  const lowerTableSize = calculatePageSize({
    viewportHeight: 1000,
    containerTop: 550,
    headerHeight: 48,
    rowHeights: rows,
  });

  assert.ok(desktopSize > mobileSize);
  assert.ok(mobileSize > lowerTableSize);
  assert.equal(desktopSize, 16);
  assert.equal(mobileSize, 7);
  assert.equal(lowerTableSize, 6);
});

test('adaptive table page size uses a safe row-height estimate and caps very large views', () => {
  assert.equal(calculatePageSize({
    viewportHeight: 400,
    containerTop: 100,
    headerHeight: 40,
    rowHeights: [0],
  }), 3);
  assert.equal(calculatePageSize({
    viewportHeight: 20000,
    containerTop: 0,
    headerHeight: 0,
    rowHeights: [52],
  }), 200);
});

test('shared page shell loads adaptive pagination after live search and includes shared controls', () => {
  const root = path.join(__dirname, '..');
  const layout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');

  assert.match(layout, /src="\/js\/live-search\.js" defer><\/script>[\s\S]*src="\/js\/adaptive-table-pagination\.js" defer/);
  assert.match(styles, /\.adaptive-table-pagination\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*space-between;/);
  assert.match(styles, /\.adaptive-table-pagination__status\s*\{[^}]*text-align:\s*center;/);
});

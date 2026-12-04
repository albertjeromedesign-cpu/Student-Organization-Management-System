const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');

const partialPath = path.join(__dirname, '..', 'views', 'partials', 'table-pagination.ejs');

async function renderPagination(currentPage, totalPages, rangeStart, rangeEnd, totalCount) {
  return ejs.renderFile(partialPath, {
    ariaLabel: 'Test table pages',
    currentPage,
    totalPages,
    rangeStart,
    rangeEnd,
    totalCount,
    pageHref: (page) => `?page=${page}`,
  });
}

test('server table pagination renders clickable compact page numbers and an exact record range', async () => {
  const html = await renderPagination(5, 12, 41, 50, 74);

  assert.match(html, /Showing\s+41-50 of 74/);
  assert.match(html, /href="\?page=5"[\s\S]*?aria-label="Page 5"[\s\S]*?aria-current="page"/);
  assert.match(html, /href="\?page=4"[\s\S]*?aria-label="Page 4"/);
  assert.match(html, /href="\?page=6"[\s\S]*?aria-label="Page 6"/);
  assert.match(html, /<span class="table-pagination__ellipsis" aria-hidden="true">…<\/span>/);
  assert.match(html, /aria-label="Previous page" href="\?page=4"/);
  assert.match(html, /aria-label="Next page" href="\?page=6"/);
  assert.doesNotMatch(html, />Previous<|>Next</);
});

test('server table pagination disables boundary arrows and keeps page one clickable', async () => {
  const firstPage = await renderPagination(1, 8, 1, 10, 74);
  const lastPage = await renderPagination(8, 8, 71, 74, 74);

  assert.match(firstPage, /aria-label="Previous page" disabled/);
  assert.match(firstPage, /href="\?page=1"[\s\S]*?aria-label="Page 1"[\s\S]*?aria-current="page"/);
  assert.match(lastPage, /aria-label="Next page" disabled/);
  assert.match(lastPage, /href="\?page=8"[\s\S]*?aria-label="Page 8"[\s\S]*?aria-current="page"/);
});

test('mobile pagination controls retain the existing layout with touch-sized controls', () => {
  const responsiveCss = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'responsive.css'), 'utf8');

  assert.match(responsiveCss, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.table-pagination__arrow,[\s\S]*?\.table-pagination__page\s*\{[^}]*width:\s*44px;[^}]*min-width:\s*44px;[^}]*height:\s*44px;/);
  assert.match(responsiveCss, /@media \(max-width: 640px\)\s*\{[\s\S]*?\.adaptive-table-pagination__page-size select\s*\{[^}]*min-height:\s*44px;/);
});

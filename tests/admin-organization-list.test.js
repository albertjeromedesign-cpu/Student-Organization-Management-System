const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

function createInput(value = '') {
  const listeners = new Map();
  return {
    value,
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    dispatch(type) {
      listeners.get(type)?.();
    },
  };
}

function initializeOrganizationFilters(organizations) {
  let onReady;
  let contentObserver;
  const searchInput = createInput();
  const statusFilter = createInput();
  const rows = organizations.map(({ name, status }) => {
    const nameCell = { textContent: name };
    const statusBadge = { textContent: status };
    return {
      hidden: false,
      querySelector(selector) {
        if (selector === '[data-organization-name-cell]') return nameCell;
        if (selector === '[data-organization-status]') return statusBadge;
        return null;
      },
    };
  });
  const emptyCell = { textContent: '' };
  const emptyRow = {
    hidden: true,
    querySelector: () => emptyCell,
  };
  const body = {
    querySelectorAll: () => rows,
    querySelector: () => emptyRow,
  };
  const table = { tBodies: [body] };
  const list = {
    querySelector(selector) {
      if (selector === '[data-organization-table]') return table;
      if (selector === '[data-organization-search]') return searchInput;
      if (selector === '[data-organization-status-filter]') return statusFilter;
      return null;
    },
    querySelectorAll: () => [],
  };
  const document = {
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') onReady = callback;
    },
    querySelector: () => list,
  };
  class MutationObserverMock {
    constructor(callback) {
      contentObserver = callback;
    }

    observe() {}
  }

  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'public', 'js', 'admin-organization-list.js'), 'utf8'),
    { document, MutationObserver: MutationObserverMock, console },
  );
  onReady();

  return {
    rows,
    emptyRow,
    emptyCell,
    searchInput,
    statusFilter,
    notifyContentChanged: () => contentObserver(),
  };
}

test('organization search and status filter combine and update the empty state', () => {
  const list = initializeOrganizationFilters([
    { name: 'Alpha Society', status: 'active' },
    { name: 'Beta Society', status: 'inactive' },
    { name: 'Gamma Club', status: 'pending' },
  ]);

  list.searchInput.value = 'society';
  list.searchInput.dispatch('input');
  assert.deepEqual(list.rows.map((row) => row.hidden), [false, false, true]);

  list.statusFilter.value = 'active';
  list.statusFilter.dispatch('change');
  assert.deepEqual(list.rows.map((row) => row.hidden), [false, true, true]);
  assert.equal(list.emptyRow.hidden, true);

  list.searchInput.value = 'no match';
  list.searchInput.dispatch('input');
  assert.deepEqual(list.rows.map((row) => row.hidden), [true, true, true]);
  assert.equal(list.emptyRow.hidden, false);
  assert.equal(list.emptyCell.textContent, 'No organizations match your filters.');

  list.searchInput.value = '';
  list.searchInput.dispatch('input');
  assert.deepEqual(list.rows.map((row) => row.hidden), [false, true, true]);
  assert.equal(list.emptyRow.hidden, true);
});

test('organization filters reapply after an organization is edited', () => {
  const list = initializeOrganizationFilters([
    { name: 'Alpha Society', status: 'active' },
    { name: 'Beta Society', status: 'inactive' },
  ]);

  list.statusFilter.value = 'active';
  list.statusFilter.dispatch('change');
  list.rows[0].querySelector('[data-organization-status]').textContent = 'inactive';
  list.rows[1].querySelector('[data-organization-status]').textContent = 'active';
  list.notifyContentChanged();

  assert.deepEqual(list.rows.map((row) => row.hidden), [true, false]);
});

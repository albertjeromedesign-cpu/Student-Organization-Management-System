const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const {
  calculatePageSize,
  getPaginationItems,
} = require('../public/js/adaptive-table-pagination');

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

test('adaptive page size honors a table-specific minimum of five', () => {
  const narrowViewportSize = calculatePageSize({
    viewportHeight: 360,
    containerTop: 220,
    headerHeight: 48,
    rowHeights: Array(20).fill(48),
    minPageSize: 5,
  });
  const spaciousViewportSize = calculatePageSize({
    viewportHeight: 1000,
    containerTop: 100,
    headerHeight: 48,
    rowHeights: Array(20).fill(48),
    minPageSize: 5,
  });

  assert.equal(narrowViewportSize, 5);
  assert.ok(spaciousViewportSize >= 5);
});

test('pagination numbers stay clickable in compact ranges with ellipses', () => {
  assert.deepEqual(getPaginationItems(1, 8), [1, 2, 3, 4, 5, '…', 8]);
  assert.deepEqual(getPaginationItems(5, 12), [1, '…', 4, 5, 6, '…', 12]);
  assert.deepEqual(getPaginationItems(11, 12), [1, '…', 8, 9, 10, 11, 12]);
});

function initializeClientPagination({
  minPageSize,
  rowCount,
  viewportHeight,
  tableLabel,
  paginationLabel,
  adaptivePaginationOff = false,
  usePaginationFooter = false,
  tableConfigs,
}) {
  let domContentLoaded;
  const queriedSelectors = [];
  const pagers = [];
  const observers = [];
  const configs = tableConfigs || [{
    minPageSize,
    rowCount,
    tableLabel,
    paginationLabel,
    adaptivePaginationOff,
    usePaginationFooter,
  }];
  const rowsByTable = configs.map(({ rowCount: configuredRowCount }) => (
    Array.from({ length: configuredRowCount }, () => ({
      hidden: false,
      style: { display: '' },
      classList: { contains: () => false },
      hasAttribute: () => false,
      getBoundingClientRect: () => ({ height: 48 }),
    }))
  ));
  const containers = configs.map((_, index) => ({
    getBoundingClientRect: () => ({ top: 220, width: 900 }),
    insertAdjacentElement(position, element) {
      assert.equal(position, 'afterend');
      pagers[index] = element;
    },
  }));
  const paginationFooters = configs.map((config, index) => (
    config.usePaginationFooter
      ? {
        append(element) {
          pagers[index] = element;
          this.inserted = true;
        },
      }
      : null
  ));
  const paginationCards = configs.map((_, index) => ({
    querySelector(selector) {
      return selector === '[data-adaptive-pagination-footer]'
        ? paginationFooters[index]
        : null;
    },
  }));
  const tables = configs.map((config, index) => ({
    dataset: {
      adaptiveMinPageSize: String(config.minPageSize || 1),
      adaptivePaginationLabel: config.paginationLabel || '',
    },
    getAttribute(name) {
      if (name === 'data-adaptive-pagination' && config.adaptivePaginationOff) return 'off';
      return name === 'aria-label' ? config.tableLabel : null;
    },
    tBodies: [{ rows: rowsByTable[index] }],
    tHead: { getBoundingClientRect: () => ({ height: 48 }) },
    closest(selector) {
      if (selector === '[data-adaptive-pagination-card]') {
        return config.usePaginationFooter ? paginationCards[index] : null;
      }
      return selector === '.table-scroll, .workspace-table-wrap, .governance-table-wrap, .registration-table-wrap'
        ? containers[index]
        : null;
    },
    querySelector: () => null,
  }));
  const document = {
    body: {},
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') domContentLoaded = callback;
    },
    createElement(tag) {
      return {
        tag,
        children: [],
        listeners: {},
        attributes: {},
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        append(...children) {
          this.children.push(...children);
        },
        replaceChildren(...children) {
          this.children = children;
        },
        addEventListener(type, callback) {
          this.listeners[type] = callback;
        },
      };
    },
    querySelectorAll(selector) {
      queriedSelectors.push(selector);
      if (selector !== 'table:not([data-adaptive-pagination="off"])') return [];
      return tables.filter((table) => table.getAttribute('data-adaptive-pagination') !== 'off');
    },
  };
  class MutationObserverMock {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      observers.push(this);
    }

    observe(target) {
      this.targets.push(target);
    }

    disconnect() {}
  }
  const window = {
    document,
    innerHeight: viewportHeight,
    addEventListener() {},
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'adaptive-table-pagination.js'), 'utf8'),
    { window, MutationObserver: MutationObserverMock, module: { exports: {} }, console },
  );
  domContentLoaded();

  return {
    rows: rowsByTable[0],
    pager: pagers[0],
    paginationFooter: paginationFooters[0],
    rowsByTable,
    pagers,
    queriedSelectors,
    triggerTableMutation() {
      const body = tables[0].tBodies[0];
      const observer = observers.find((candidate) => candidate.targets.includes(body));
      assert.ok(observer, 'expected pagination to observe the table body');
      observer.callback([]);
    },
  };
}

test('adaptive pagination can render into a table card footer when provided', () => {
  const { pager, paginationFooter } = initializeClientPagination({
    rowCount: 7,
    viewportHeight: 360,
    tableLabel: 'All Files',
    usePaginationFooter: true,
  });

  assert.ok(pager);
  assert.equal(paginationFooter.inserted, true);
});

test('adaptive pagination skips explicitly opted-out tables and leaves all rows visible', () => {
  const { rows, pager, queriedSelectors } = initializeClientPagination({
    rowCount: 15,
    viewportHeight: 360,
    tableLabel: 'Member Directory',
    adaptivePaginationOff: true,
  });

  assert.deepEqual(queriedSelectors, ['table:not([data-adaptive-pagination="off"])']);
  assert.equal(pager, undefined);
  assert.deepEqual(rows.map(({ style }) => style.display), Array(15).fill(''));
});

test('admin organization table displays five rows on a viewport that would otherwise fit fewer', () => {
  const { rows, pager } = initializeClientPagination({
    minPageSize: 5,
    rowCount: 7,
    viewportHeight: 360,
    tableLabel: 'Organization Management',
  });
  const [status, , controls] = pager.children;
  const [, pageNumbers, next] = controls.children;
  assert.equal(status.textContent, 'Showing 1-5 of 7');
  assert.deepEqual(rows.map(({ style }) => style.display), ['', '', '', '', '', 'none', 'none']);
  next.listeners.click();
  assert.equal(status.textContent, 'Showing 6-7 of 7');
  assert.equal(pageNumbers.children.length, 2);
});

test('adaptive pagination recalculates after client-side filters hide organization rows', () => {
  const { rows, pager, triggerTableMutation } = initializeClientPagination({
    minPageSize: 5,
    rowCount: 7,
    viewportHeight: 360,
    tableLabel: 'Organization Management',
  });
  const [status, , controls] = pager.children;
  const [, pageNumbers, next] = controls.children;

  rows.forEach((row, index) => {
    row.hidden = index < 4;
  });
  triggerTableMutation();

  assert.equal(status.textContent, 'Showing 1-3 of 3');
  assert.equal(pageNumbers.children.length, 1);
  assert.equal(next.disabled, true);
});

test('adaptive pagination can label its counter without changing other tables', () => {
  const { pager } = initializeClientPagination({
    minPageSize: 5,
    rowCount: 7,
    viewportHeight: 360,
    tableLabel: 'Manage Members',
    paginationLabel: 'positions',
  });

  assert.equal(pager.children[0].textContent, 'Showing 1-5 of 7 positions');
});

test('admin user table displays at least ten rows on a short viewport and all rows when fewer exist', () => {
  const { rows, pager } = initializeClientPagination({
    minPageSize: 10,
    rowCount: 12,
    viewportHeight: 360,
    tableLabel: 'User Management',
  });
  const [status, , controls] = pager.children;
  const [, pageNumbers, next] = controls.children;
  assert.equal(status.textContent, 'Showing 1-10 of 12');
  assert.deepEqual(
    rows.map(({ style }) => style.display),
    ['', '', '', '', '', '', '', '', '', '', 'none', 'none'],
  );
  next.listeners.click();
  assert.equal(status.textContent, 'Showing 11-12 of 12');

  const fewerUsers = initializeClientPagination({
    minPageSize: 10,
    rowCount: 5,
    viewportHeight: 360,
    tableLabel: 'User Management',
  });
  assert.equal(fewerUsers.pager.children[0].textContent, 'Showing 1-5 of 5');
  assert.equal(fewerUsers.pager.hidden, false);
  assert.deepEqual(fewerUsers.rows.map(({ style }) => style.display), Array(5).fill(''));
});

test('client pagination page and page-size state stay independent between tables', () => {
  const { pagers } = initializeClientPagination({
    viewportHeight: 360,
    tableConfigs: [
      { minPageSize: 5, rowCount: 35, tableLabel: 'Organizations' },
      { minPageSize: 10, rowCount: 28, tableLabel: 'Users' },
    ],
  });
  const [organizationsPager, usersPager] = pagers;
  const organizationsStatus = organizationsPager.children[0];
  const organizationsSize = organizationsPager.children[1].children[0];
  const organizationsPages = organizationsPager.children[2].children[1];
  const usersStatus = usersPager.children[0];
  const usersSize = usersPager.children[1].children[0];
  const usersControls = usersPager.children[2];

  assert.equal(organizationsStatus.textContent, 'Showing 1-5 of 35');
  assert.equal(usersStatus.textContent, 'Showing 1-10 of 28');
  organizationsSize.value = '25';
  organizationsSize.listeners.change();
  assert.equal(organizationsStatus.textContent, 'Showing 1-25 of 35');
  assert.equal(usersSize.value, '10');
  usersControls.children[1].children[1].listeners.click();
  assert.equal(usersStatus.textContent, 'Showing 11-20 of 28');
  assert.equal(organizationsStatus.textContent, 'Showing 1-25 of 35');
  assert.equal(organizationsPages.children[0].attributes['aria-current'], 'page');
});

test('server pagination stays stable across row replacements and remaps on viewport resize', () => {
  const submissions = [];
  const resizeObservers = [];
  const mutationObservers = [];
  let pageSizeInput = null;
  let currentTable;
  let currentWrapper;
  let domContentLoaded;
  let resizeHandler;
  const resultsRegion = {
    id: 'results',
    querySelector: () => null,
  };
  const form = {
    dataset: { liveSearchTarget: '#results' },
    querySelector(selector) {
      return selector === '[data-adaptive-page-size-input]' ? pageSizeInput : null;
    },
    append(input) {
      pageSizeInput = input;
    },
    requestSubmit() {
      submissions.push({
        url: this.dataset.adaptivePaginationUrl,
        pageSize: pageSizeInput.value,
      });
    },
  };
  const document = {
    body: {},
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') domContentLoaded = callback;
    },
    createElement() {
      return { dataset: {}, value: '' };
    },
    querySelectorAll(selector) {
      if (selector === '[data-live-search-form]') return [form];
      if (selector === 'table:not([data-adaptive-pagination="off"])') return [currentTable];
      return [];
    },
  };
  const window = {
    document,
    innerWidth: 1200,
    innerHeight: 1000,
    location: { href: 'https://example.test/organizations/7/events/19/registrations?page=4&pageSize=16' },
    addEventListener(type, callback) {
      if (type === 'resize') resizeHandler = callback;
    },
    ResizeObserver: class {
      constructor(callback) {
        this.callback = callback;
        resizeObservers.push(this);
      }

      observe(target) {
        this.target = target;
      }

      unobserve() {}
    },
  };
  class MutationObserverMock {
    constructor(callback) {
      this.callback = callback;
      mutationObservers.push(this);
    }

    observe(target) {
      this.target = target;
    }

    disconnect() {}
  }
  function makeTable(rowHeights, pageSize) {
    currentWrapper = {
      dataset: { pageSize: String(pageSize) },
      getBoundingClientRect: () => ({
        top: 100,
        width: 900,
        height: rowHeights.reduce((sum, height) => sum + height, 48),
      }),
    };
    currentTable = {
      isConnected: true,
      tBodies: [{
        rows: rowHeights.map((height) => ({
          hidden: false,
          style: { display: '' },
          classList: { contains: () => false },
          hasAttribute: () => false,
          getBoundingClientRect: () => ({ height }),
        })),
      }],
      tHead: { getBoundingClientRect: () => ({ height: 48 }) },
      getAttribute: () => null,
      querySelector: () => null,
      closest(selector) {
        if (selector === '[data-adaptive-pagination="server"]') return currentWrapper;
        if (selector === '[data-live-search-results]') return resultsRegion;
        return null;
      },
    };
  }
  function replaceTable(rowHeights) {
    currentTable.isConnected = false;
    makeTable(rowHeights, pageSizeInput.value);
    const addedNode = {
      nodeType: 1,
      matches: () => false,
      querySelectorAll: () => [currentTable],
    };
    const observer = mutationObservers.find(({ target }) => target === document.body);
    observer.callback([{ addedNodes: [addedNode] }]);
  }

  makeTable(Array(16).fill(48), 16);
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'adaptive-table-pagination.js'), 'utf8'),
    { window, MutationObserver: MutationObserverMock, URL, module: { exports: {} }, console },
  );
  domContentLoaded();
  assert.equal(pageSizeInput.value, '16');
  assert.equal(submissions.length, 0);

  const replacementHeights = [
    Array(16).fill(80),
    Array.from({ length: 16 }, (_, index) => index % 2 ? 40 : 90),
    Array(16).fill(48),
  ];
  assert.notEqual(
    calculatePageSize({
      viewportHeight: 1000,
      containerTop: 100,
      headerHeight: 48,
      rowHeights: replacementHeights[0],
    }),
    16,
  );
  for (const heights of replacementHeights) {
    replaceTable(heights);
    resizeObservers[0].callback([{ target: currentWrapper }]);
  }

  assert.equal(pageSizeInput.value, '16');
  assert.equal(submissions.length, 0);
  assert.equal(new URL(window.location.href).searchParams.get('page'), '4');

  window.innerHeight = 640;
  resizeHandler();
  assert.equal(submissions.length, 1);
  const adaptiveUrl = new URL(submissions[0].url);
  const newPageSize = Number(adaptiveUrl.searchParams.get('pageSize'));
  const newPage = Number(adaptiveUrl.searchParams.get('page'));
  const previousOffset = (4 - 1) * 16;
  const newOffset = (newPage - 1) * newPageSize;
  assert.equal(newPageSize, 8);
  assert.equal(newPage, 7);
  assert.ok(newOffset <= previousOffset && previousOffset < newOffset + newPageSize);

  resizeObservers[0].callback([{ target: currentWrapper }]);
  assert.equal(submissions.length, 1);
});

test('shared page shell loads adaptive pagination after live search and includes shared controls', () => {
  const root = path.join(__dirname, '..');
  const layout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const adaptivePagination = fs.readFileSync(path.join(root, 'public', 'js', 'adaptive-table-pagination.js'), 'utf8');
  const adminOrganizations = fs.readFileSync(path.join(root, 'views', 'admin', 'organizations.ejs'), 'utf8');
  const adminUsers = fs.readFileSync(path.join(root, 'views', 'admin', 'users.ejs'), 'utf8');

  assert.match(layout, /src="\/js\/live-search\.js" defer><\/script>[\s\S]*src="\/js\/adaptive-table-pagination\.js" defer/);
  assert.match(styles, /\.adaptive-table-pagination\s*\{[^}]*grid-template-columns:/);
  assert.match(styles, /\.adaptive-table-pagination__status\s*\{[^}]*grid-column:\s*1;/);
  assert.match(adminOrganizations, /<table class="data-table"[^>]*data-adaptive-min-page-size="5"/);
  assert.match(adminUsers, /<table class="data-table" data-adaptive-min-page-size="10">/);
  assert.match(adaptivePagination, /minPageSize:\s*table\.dataset\?\.adaptiveMinPageSize/);
  assert.match(adaptivePagination, /if \(reorderTable && table\.dataset\?\.adaptivePagination !== 'on'\) return;/);
  assert.match(adaptivePagination, /if \(sizeInput\.value === nextSize\) return;/);
  assert.match(adaptivePagination, /tableState\.layoutSignature === layoutSignature/);
  assert.match(adaptivePagination, /form\.dataset\.adaptivePaginationUrl = pageUrl\.toString\(\);[\s\S]*?form\.requestSubmit\(\)/);
});

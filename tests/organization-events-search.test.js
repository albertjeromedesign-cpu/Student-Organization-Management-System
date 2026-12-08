const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function createSearchHarness() {
  const formListeners = {};
  const searchListeners = {};
  const documentListeners = {};
  const windowListeners = {};
  const actionMenus = [];
  const timers = new Map();
  const submissions = [];
  let nextTimerId = 1;
  const controls = {
    search: '',
    orgId: '',
    availability: '',
    category: '',
    sort: 'recent',
  };
  const searchInput = {
    addEventListener(type, callback) {
      searchListeners[type] = callback;
    },
  };
  const form = {
    action: 'http://localhost/organizations/7/events',
    querySelector(selector) {
      return selector === '[data-live-search-input]' ? searchInput : null;
    },
    addEventListener(type, callback) {
      formListeners[type] = callback;
    },
    requestSubmit() {
      submissions.push({ ...controls });
    },
    submit() {
      submissions.push({ ...controls });
    },
  };
  const document = {
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') callback();
      else documentListeners[type] = callback;
    },
    querySelector(selector) {
      return selector === '[data-organization-events-search]' ? form : null;
    },
    querySelectorAll(selector) {
      return selector === '.organization-event-actions[open]'
        ? actionMenus.filter((details) => details.open)
        : [];
    },
  };
  const window = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener(type, callback) {
      windowListeners[type] = callback;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setTimeout(callback, delay) {
      const id = nextTimerId;
      nextTimerId += 1;
      timers.set(id, { callback, delay });
      return id;
    },
  };
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'organization-events-search.js'),
    'utf8'
  );
  vm.runInNewContext(source, { document, window });

  return {
    controls,
    form,
    formListeners,
    documentListeners,
    searchListeners,
    submissions,
    timers,
    windowListeners,
    createActionMenu() {
      const style = {
        removeProperty(name) {
          delete this[name];
        },
      };
      const trigger = {
        focused: false,
        focus() {
          this.focused = true;
        },
      };
      const menu = {
        style,
        removeAttribute(name) {
          delete this[name];
        },
      };
      const details = {
        open: false,
        matches(selector) {
          return selector === '.organization-event-actions';
        },
        contains(target) {
          return target === trigger || target === menu || target?.inside === true;
        },
        querySelector(selector) {
          if (selector === '.organization-event-actions__menu') return menu;
          if (selector === '.organization-event-actions__trigger') return trigger;
          return null;
        },
      };
      actionMenus.push(details);
      return details;
    },
    runNextTimer() {
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
      return timer.delay;
    },
  };
}

test('Workspace All Events search debounces typing and retains filters and sorting on submit', () => {
  const harness = createSearchHarness();
  harness.controls.search = 'Campus';
  harness.searchListeners.input();
  assert.equal(harness.submissions.length, 0);
  assert.equal(harness.runNextTimer(), 300);
  assert.deepEqual(harness.submissions[0], {
    search: 'Campus',
    orgId: '',
    availability: '',
    category: '',
    sort: 'recent',
  });

  harness.controls.orgId = '9';
  harness.controls.availability = 'upcoming';
  harness.controls.category = 'Academic';
  harness.controls.sort = 'published';
  harness.formListeners.change({
    target: {
      matches(selector) {
        return selector.includes('[data-live-search-filter]');
      },
    },
  });
  assert.equal(harness.runNextTimer(), 0);
  assert.deepEqual(harness.submissions[1], {
    search: 'Campus',
    orgId: '9',
    availability: 'upcoming',
    category: 'Academic',
    sort: 'published',
  });
  assert.equal(new URL(harness.form.action).search, '');
  assert.equal(Object.prototype.hasOwnProperty.call(harness.controls, 'page'), false);
});

test('Workspace All Events action menus close after selection, outside click, or Escape', () => {
  const harness = createSearchHarness();
  const menu = harness.createActionMenu();
  menu.open = true;
  harness.documentListeners.click({
    target: {
      closest() {
        return null;
      },
    },
  });
  assert.equal(menu.open, false);

  menu.open = true;
  harness.documentListeners.keydown({ key: 'Escape' });
  assert.equal(menu.open, false);
  assert.equal(menu.querySelector('.organization-event-actions__trigger').focused, true);

  menu.open = true;
  const selectedAction = { inside: true };
  harness.documentListeners.click({
    target: {
      closest() {
        return selectedAction;
      },
    },
  });
  assert.equal(menu.open, false);
});

test('Workspace All Events controller forwards selected filters and scoped filter options', async (t) => {
  const eventService = require('../services/organization-events.service');
  const organizationService = require('../services/organization.service');
  const academicYearService = require('../services/organization-academic-year.service');
  let listingArguments;
  const academicYears = [{ id: 8, name: '2026-2027', is_active: 1 }];
  const academicYearLookups = [];
  const currentYearLookups = [];
  const activeOrganizationLookups = [];
  const options = {
    organizations: [{ id: 9, name: 'Partner Organization' }],
    categories: ['Academic'],
  };
  t.mock.method(eventService, 'listOrganizationEvents', async (...args) => {
    listingArguments = args;
    return {
      events: [],
      page: 1,
      totalPages: 0,
      totalCount: 0,
      filters: {
        search: 'campus',
        orgId: '9',
        availability: 'upcoming',
        category: 'Academic',
        sort: 'published',
      },
    };
  });
  t.mock.method(eventService, 'getOrganizationEventFilterOptions', async () => options);
  t.mock.method(organizationService, 'listActiveOrganizations', async (organizationId) => {
    activeOrganizationLookups.push(organizationId);
    return [];
  });
  t.mock.method(academicYearService, 'listOrganizationDirectoryYears', async (organizationId) => {
    academicYearLookups.push(organizationId);
    return academicYears;
  });
  t.mock.method(academicYearService, 'getCurrentOrganizationYear', async (organizationId) => {
    currentYearLookups.push(organizationId);
    return { id: 2026, name: '2026-2027' };
  });
  const { showEvents } = require('../controllers/organization-events.controller');
  let renderedView;
  let renderedLocals;
  let forwardedError;
  let markContextReady;
  let contextReady = false;
  const organizationWorkspaceContextPromise = new Promise((resolve) => {
    markContextReady = () => {
      contextReady = true;
      resolve();
    };
  });

  const renderPromise = showEvents({
    currentOrganization: { id: 7, name: 'Workspace Organization' },
    currentMembership: { membership_role: 'member', position_title: 'Member' },
    currentUser: { permissions: [] },
    isSystemAdminForOrganization: true,
    currentOrganizationPermissions: [],
    organizationWorkspaceContextPromise,
    originalUrl: '/organizations/7/events?search=campus&orgId=9',
    query: {
      page: '4',
      search: 'campus',
      orgId: '9',
      availability: 'upcoming',
      category: 'Academic',
      sort: 'published',
    },
  }, {
    renderPage(view, locals) {
      renderedView = view;
      renderedLocals = locals;
    },
  }, (error) => {
    forwardedError = error;
  });

  assert.deepEqual(academicYearLookups, [7]);
  assert.deepEqual(activeOrganizationLookups, []);
  markContextReady();
  await renderPromise;

  assert.equal(forwardedError, undefined);
  assert.equal(contextReady, true);
  assert.equal(renderedView, 'organization/events');
  assert.deepEqual(listingArguments, [
    7,
    null,
    null,
    {
      page: '4',
      search: 'campus',
      orgId: '9',
      availability: 'upcoming',
      category: 'Academic',
      sort: 'published',
    },
  ]);
  assert.deepEqual(renderedLocals.eventFilterOrganizations, options.organizations);
  assert.deepEqual(renderedLocals.eventFilterCategories, options.categories);
  assert.deepEqual(renderedLocals.academicYears, academicYears);
  assert.equal(renderedLocals.currentAcademicYearId, 2026);
  assert.deepEqual(academicYearLookups, [7]);
  assert.deepEqual(activeOrganizationLookups, []);
  assert.equal(renderedLocals.extraScripts.includes('/js/organization-events-search.js'), true);

  let nonAdminLocals;
  await showEvents({
    currentOrganization: { id: 7, name: 'Workspace Organization' },
    currentMembership: { membership_role: 'member', position_title: 'Member' },
    currentUser: { permissions: [] },
    isSystemAdminForOrganization: false,
    originalUrl: '/organizations/7/events',
    query: {},
  }, {
    renderPage(_view, locals) {
      nonAdminLocals = locals;
    },
  }, (error) => {
    forwardedError = error;
  });

  assert.equal(forwardedError, undefined);
  assert.deepEqual(nonAdminLocals.academicYears, []);
  assert.equal(nonAdminLocals.currentAcademicYearId, 2026);
  assert.deepEqual(academicYearLookups, [7]);

  const contextFailure = new Error('Workspace calendar query failed');
  let contextForwardedError;
  await showEvents({
    currentOrganization: { id: 7, name: 'Workspace Organization' },
    currentMembership: { membership_role: 'member', position_title: 'Member' },
    currentUser: { permissions: [] },
    currentOrganizationPermissions: ['organization.event_view'],
    isSystemAdminForOrganization: false,
    organizationWorkspaceContextPromise: Promise.reject(contextFailure),
    originalUrl: '/organizations/7/events',
    query: {},
  }, {
    renderPage() {
      assert.fail('The Events page should not render when workspace context fails');
    },
  }, (error) => {
    contextForwardedError = error;
  });
  assert.equal(contextForwardedError, contextFailure);
  assert.deepEqual(currentYearLookups, [7, 7, 7]);
});

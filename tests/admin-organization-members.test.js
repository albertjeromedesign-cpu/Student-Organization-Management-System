const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const adminController = require('../controllers/admin.controller');
const memberService = require('../services/admin-organization-members.service');
const directoryService = require('../services/organization-academic-year.service');
const adminRoutes = require('../routes/admin.routes');

const root = path.join(__dirname, '..');

function createConnection(options = {}) {
  const statements = [];
  const connection = {
    committed: false,
    rolledBack: false,
    released: false,
    async beginTransaction() {
      statements.push({ sql: 'BEGIN', params: [] });
    },
    async commit() {
      this.committed = true;
      statements.push({ sql: 'COMMIT', params: [] });
    },
    async rollback() {
      this.rolledBack = true;
      statements.push({ sql: 'ROLLBACK', params: [] });
    },
    release() {
      this.released = true;
    },
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('SELECT u.id FROM users u')) {
        return [options.userExists === false ? [] : [{ id: 17 }], []];
      }
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [options.yearExists === false ? [] : [{
          id: 12,
          name: '2025-2026',
          start_year: 2025,
          end_year: 2026,
        }], []];
      }
      if (sql.includes('SELECT id FROM organization_members')) {
        return [options.membershipExists ? [{ id: 31 }] : [], []];
      }
      if (sql.includes('FROM organization_year_catalog') && sql.includes('is_active = 1')) {
        return [options.activeYearExists === false ? [] : [{ id: 1 }], []];
      }
      if (sql.includes('FROM organization_year_members') && sql.includes('user_id = ?')) {
        return [options.userAssignmentExists ? [{ id: 33 }] : [], []];
      }
      if (sql.includes('FROM organization_year_positions')) {
        return [options.positionExists === false ? [] : [{ id: 5, title: 'President' }], []];
      }
      if (sql.includes('FROM organization_year_members') && sql.includes('position_id = ?')) {
        return [options.positionOccupied ? [{ id: 34 }] : [], []];
      }
      if (sql.includes('INSERT INTO organization_members')) return [{ insertId: 31 }, []];
      if (sql.includes('INSERT INTO organization_year_members')) {
        if (options.failAssignmentInsert) {
          const error = new Error('assignment insert failed');
          error.code = 'ER_NO_REFERENCED_ROW_2';
          throw error;
        }
        return [{ insertId: 44 }, []];
      }
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }], []];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }], []];
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 51 }, []];
      return [{ affectedRows: 1 }, []];
    },
  };
  return { connection, statements };
}

function makeSearchApp(user) {
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = user;
    req.session = {};
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function createAutocompleteHarness(fetchImpl) {
  class Element {
    constructor() {
      this.children = [];
      this.listeners = {};
      this.attributes = {};
      this.dataset = {};
      this.hidden = false;
      this.value = '';
      this.textContent = '';
      this.parent = null;
    }

    addEventListener(name, handler) {
      (this.listeners[name] ||= []).push(handler);
    }

    dispatch(name, event = {}) {
      event.target ||= this;
      event.preventDefault ||= () => { event.defaultPrevented = true; };
      for (const handler of this.listeners[name] || []) handler(event);
    }

    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }

    getAttribute(name) {
      return this.attributes[name];
    }

    removeAttribute(name) {
      delete this.attributes[name];
    }

    append(...items) {
      items.forEach((item) => {
        item.parent = this;
        this.children.push(item);
      });
    }

    replaceChildren(...items) {
      this.children.forEach((child) => { child.parent = null; });
      this.children = [];
      this.append(...items);
    }

    querySelectorAll(selector) {
      const matches = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (selector === '[role="option"]' && child.getAttribute('role') === 'option') {
            matches.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return matches;
    }

    contains(target) {
      if (target === this) return true;
      return this.children.some((child) => child.contains(target));
    }

    scrollIntoView() {}
    focus() {}
    setCustomValidity(message) { this.validationMessage = message; }
    reportValidity() { this.validityReported = true; }
  }

  const form = new Element();
  const search = new Element();
  search.dataset.searchUrl = '/admin/organizations/7/member-account-search';
  const input = new Element();
  const selectedUserId = new Element();
  const clearButton = new Element();
  clearButton.hidden = true;
  const results = new Element();
  results.hidden = true;
  const status = new Element();
  const elements = {
    '[data-member-search]': search,
    '[data-member-search-input]': input,
    '[data-selected-user-id]': selectedUserId,
    '[data-clear-account]': clearButton,
    '[data-search-results]': results,
    '[data-search-status]': status,
  };
  form.querySelector = (selector) => elements[selector] || null;
  search.contains = (target) => target === search || target === input || target === selectedUserId
    || target === clearButton || results.contains(target);
  const documentListeners = {};
  const document = {
    querySelectorAll: () => [form],
    createElement: () => new Element(),
    addEventListener(name, handler) {
      (documentListeners[name] ||= []).push(handler);
    },
  };
  const timers = [];
  const fetchCalls = [];
  const window = {
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    clearTimeout() {},
  };
  const source = require('node:fs').readFileSync(
    path.join(root, 'public', 'js', 'admin-organization-member-search.js'),
    'utf8'
  );
  require('node:vm').runInNewContext(source, {
    document,
    window,
    fetch: async (...args) => {
      fetchCalls.push(args);
      return fetchImpl(...args);
    },
    AbortController,
  });
  documentListeners.DOMContentLoaded[0]();
  return { form, search, input, selectedUserId, clearButton, results, status, timers, fetchCalls };
}

test('account search supports partial names and email, excludes current members, and limits results', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    return [[
      { id: 17, full_name: 'Avery Taylor', email: 'avery@example.test' },
      { id: 18, full_name: 'Avery Tadeo', email: 'avery.t@example.test' },
    ], []];
  });

  const byName = await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'Avery' });
  const byEmail = await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'example.test' });

  assert.deepEqual(byName, [
    { id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' },
    { id: '18', fullName: 'Avery Tadeo', email: 'avery.t@example.test' },
  ]);
  assert.deepEqual(byEmail, byName);
  const searchQueries = queries.filter(({ sql }) => sql.includes('CONCAT_WS'));
  assert.equal(searchQueries.length, 2);
  assert.match(searchQueries[0].sql, /CONCAT_WS\(' ', u\.first_name, u\.last_name\) LIKE \?/);
  assert.match(searchQueries[0].sql, /u\.email LIKE \?/);
  assert.match(searchQueries[0].sql, /NOT EXISTS[\s\S]*organization_members/);
  assert.match(searchQueries[0].sql, /LIMIT 10/);
  assert.deepEqual(searchQueries[0].params, ['%Avery%', '%Avery%', 7]);
  assert.deepEqual(searchQueries[1].params, ['%example.test%', '%example.test%', 7]);
  assert.doesNotMatch(searchQueries[0].sql, /password|student_id|username/i);
});

test('account search returns no results for short or unmatched queries', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    return [[], []];
  });

  assert.deepEqual(
    await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'A' }),
    []
  );
  assert.deepEqual(
    await memberService.searchOrganizationAccounts({ organizationId: '7', query: 'No match' }),
    []
  );
});

test('account search is protected by the organization-management permission', async (t) => {
  t.mock.method(pool, 'execute', async () => [{ insertId: 1 }, []]);
  const response = await request(makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: [],
  })).get('/admin/organizations/7/member-account-search?q=Avery');

  assert.equal(response.status, 403);
  assert.match(response.body.message, /permission/i);
});

test('authorized account-search route returns only selector data without caching', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
    if (sql.includes('CONCAT_WS')) {
      return [[{ id: 17, full_name: 'Avery Taylor', email: 'avery@example.test' }], []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });
  const response = await request(makeSearchApp({
    id: 1,
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
  })).get('/admin/organizations/7/member-account-search?q=Avery');

  assert.equal(response.status, 200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(response.body, {
    accounts: [{ id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' }],
  });
});

test('current position list is scoped to the latest active organization school year', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2025-2026', start_year: 2025, end_year: 2026 }], []];
    }
    return [[{ id: 5, title: 'President', sort_order: 1 }], []];
  });

  const result = await directoryService.listCurrentOrganizationYearPositions(7);

  assert.equal(result.academicYear.name, '2025-2026');
  assert.deepEqual(result.positions, [{ id: 5, title: 'President', sort_order: 1 }]);
  assert.match(queries[0].sql, /oy\.is_active = 1[\s\S]*ORDER BY y\.start_year DESC, y\.id DESC[\s\S]*LIMIT 1/);
  assert.match(queries[1].sql, /p\.organization_id = \? AND p\.academic_year_id = \? AND p\.is_active = 1/);
  assert.match(
    queries[1].sql,
    /NOT EXISTS[\s\S]*assignedMember\.organization_id = p\.organization_id[\s\S]*assignedMember\.academic_year_id = p\.academic_year_id[\s\S]*assignedMember\.position_id = p\.id/
  );
  assert.deepEqual(queries[1].params, [7, 12]);
});

test('existing member editing remains independent of the new position assignment flow', async (t) => {
  const statements = [];
  const connection = {
    committed: false,
    rolledBack: false,
    released: false,
    async beginTransaction() {},
    async commit() { this.committed = true; },
    async rollback() { this.rolledBack = true; },
    release() { this.released = true; },
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('SELECT user_id FROM organization_members')) return [[{ user_id: 17 }], []];
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }], []];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }], []];
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 51 }, []];
      return [{ affectedRows: 1 }, []];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const req = {
    params: { orgId: '7', membershipId: '31' },
    body: { role: 'secretary', status: 'active' },
    session: {},
    currentUser: { id: 1 },
  };
  const res = {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };

  await adminController.updateMembership(req, res, (error) => { throw error; });

  const update = statements.find(({ sql }) => sql.includes('UPDATE organization_members SET'));
  assert.deepEqual(update.params, ['secretary', 'active', 31, 7]);
  assert.equal(statements.some(({ sql }) => sql.includes('organization_year_members')), false);
  assert.equal(connection.committed, true);
  assert.equal(connection.rolledBack, false);
  assert.equal(connection.released, true);
  assert.equal(res.redirectUrl, '/admin/organizations/7');
});

test('adding a member creates an active membership and current-year position assignment atomically', async (t) => {
  const fake = createConnection();
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  const result = await memberService.createOrganizationMembership({
    organizationId: '7',
    userId: '17',
    positionId: '5',
    actorId: 1,
  });

  const membershipInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_members'));
  const assignmentInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_year_members'));
  const auditInserts = fake.statements.filter(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  assert.equal(result.positionTitle, 'President');
  assert.match(membershipInsert.sql, /'member', 'active'/);
  assert.deepEqual(membershipInsert.params, [7, '17']);
  assert.deepEqual(assignmentInsert.params, [7, 12, '17', '5', '1', '1']);
  assert.equal(fake.statements.some(({ sql }) => /ON DUPLICATE KEY UPDATE/.test(sql)), false);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT IGNORE INTO user_roles')), true);
  assert.equal(auditInserts.length, 2);
  assert.equal(fake.connection.committed, true);
  assert.equal(fake.connection.rolledBack, false);
  assert.equal(fake.connection.released, true);
  assert.ok(fake.statements.findIndex(({ sql }) => sql === 'COMMIT') > fake.statements.findIndex(({ sql }) => sql.includes('INSERT INTO audit_logs')));
});

test('Add Member controller ignores submitted role and status and redirects with success', async (t) => {
  const fake = createConnection();
  t.mock.method(pool, 'getConnection', async () => fake.connection);
  const req = {
    params: { orgId: '7' },
    body: { userId: '17', positionId: '5', role: 'president', status: 'pending' },
    session: {},
    currentUser: { id: 1 },
  };
  const res = {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };

  await adminController.addMembership(req, res, (error) => { throw error; });

  const membershipInsert = fake.statements.find(({ sql }) => sql.includes('INSERT INTO organization_members'));
  assert.match(membershipInsert.sql, /'member', 'active'/);
  assert.equal(res.redirectUrl, '/admin/organizations/7');
  assert.deepEqual(req.session.flash, {
    type: 'success',
    message: 'Member added and position assigned.',
  });
});

test('duplicate membership is rejected without overwriting existing member data', async (t) => {
  const fake = createConnection({ membershipExists: true });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /already has a membership/ }
  );
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
  assert.equal(fake.connection.rolledBack, true);
});

test('invalid accounts and foreign or unavailable positions are rejected', async (t) => {
  const badAccount = createConnection({ userExists: false });
  t.mock.method(pool, 'getConnection', async () => badAccount.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 404, message: /active account/ }
  );
  assert.equal(badAccount.connection.rolledBack, true);

  const badPosition = createConnection({ positionExists: false });
  t.mock.method(pool, 'getConnection', async () => badPosition.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '999',
      actorId: 1,
    }),
    { status: 409, message: /available position/ }
  );
  const scopedPositionQuery = badPosition.statements.find(({ sql }) => sql.includes('FROM organization_year_positions'));
  assert.match(scopedPositionQuery.sql, /id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.deepEqual(scopedPositionQuery.params, [999, 7, 12]);
  assert.equal(badPosition.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
  assert.equal(badPosition.connection.rolledBack, true);
});

test('existing year assignments and occupied positions are rejected', async (t) => {
  const existingAssignment = createConnection({ userAssignmentExists: true });
  t.mock.method(pool, 'getConnection', async () => existingAssignment.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /already has a position assignment/ }
  );
  assert.equal(existingAssignment.connection.rolledBack, true);

  const occupiedPosition = createConnection({ positionOccupied: true });
  t.mock.method(pool, 'getConnection', async () => occupiedPosition.connection);
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    { status: 409, message: /position is no longer available/ }
  );
  assert.equal(occupiedPosition.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), false);
});

test('assignment failure rolls back the membership and does not commit', async (t) => {
  const fake = createConnection({ failAssignmentInsert: true });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: '17',
      positionId: '5',
      actorId: 1,
    }),
    /assignment insert failed/
  );
  assert.equal(fake.statements.some(({ sql }) => sql.includes('INSERT INTO organization_members')), true);
  assert.equal(fake.connection.committed, false);
  assert.equal(fake.connection.rolledBack, true);
});

test('a direct forged account name cannot substitute for a selected account ID', async () => {
  await assert.rejects(
    memberService.createOrganizationMembership({
      organizationId: '7',
      userId: 'Avery Taylor',
      positionId: '5',
      actorId: 1,
    }),
    /Choose an account/
  );
});

test('autocomplete debounces, supports keyboard selection, and submits only the selected account ID', async () => {
  const harness = createAutocompleteHarness(async () => ({
    ok: true,
    async json() {
      return {
        accounts: [
          { id: '17', fullName: 'Avery Taylor', email: 'avery@example.test' },
          { id: '18', fullName: 'Avery Tadeo', email: 'avery.t@example.test' },
        ],
      };
    },
  }));
  harness.input.value = 'Avery';
  harness.input.dispatch('input');
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.timers[0].delay, 250);
  harness.timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(harness.fetchCalls[0][0], /member-account-search\?q=Avery/);
  assert.equal(harness.results.hidden, false);
  assert.equal(harness.results.children.length, 2);
  assert.equal(harness.results.children[0].children[0].textContent, 'Avery Taylor');
  assert.equal(harness.results.children[0].children[1].textContent, 'avery@example.test');

  const keydown = { key: 'ArrowDown', preventDefault() { this.defaultPrevented = true; } };
  harness.input.dispatch('keydown', keydown);
  assert.equal(keydown.defaultPrevented, true);
  assert.equal(harness.input.getAttribute('aria-activedescendant'), 'organization-member-account-option-0');
  harness.input.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  assert.equal(harness.selectedUserId.value, '17');
  assert.equal(harness.input.value, 'Avery Taylor — avery@example.test');
  assert.equal(harness.results.hidden, true);
  assert.equal(harness.clearButton.hidden, false);

  harness.clearButton.dispatch('click');
  assert.equal(harness.selectedUserId.value, '');
  assert.equal(harness.input.value, '');
  assert.equal(harness.clearButton.hidden, true);
  harness.input.value = 'unselected text';
  harness.input.dispatch('input');
  assert.equal(harness.selectedUserId.value, '');
  const submit = { preventDefault() { this.defaultPrevented = true; } };
  harness.form.dispatch('submit', submit);
  assert.equal(submit.defaultPrevented, true);
  assert.equal(harness.input.validationMessage, 'Choose an account from the search results.');
});

test('autocomplete displays loading, empty, and server error states in the overlay', async () => {
  const empty = createAutocompleteHarness(async () => ({
    ok: true,
    async json() { return { accounts: [] }; },
  }));
  empty.input.value = 'Nobody';
  empty.input.dispatch('input');
  empty.timers[0].callback();
  assert.equal(empty.results.children[0].textContent, 'Searching accounts…');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(empty.results.children[0].textContent, 'No matching accounts found.');

  const failed = createAutocompleteHarness(async () => ({
    ok: false,
    async json() { return { message: 'Account service unavailable.' }; },
  }));
  failed.input.value = 'Taylor';
  failed.input.dispatch('input');
  failed.timers[0].callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failed.results.children[0].textContent, 'Account service unavailable.');
});

test('organization detail renders only account search and position controls in the add form', async () => {
  const viewPath = path.join(root, 'views', 'admin', 'organization-detail.ejs');
  const locals = {
    csrfToken: 'test-token',
    organization: {
      id: 7,
      name: 'Campus Organization',
      organization_code: 'CAMPUS',
      organization_type: 'student_organization',
      organization_status: 'active',
      join_eligibility: 'all_students',
      description: '',
      created_at: new Date('2024-01-01T00:00:00Z'),
    },
    members: [{
      membership_id: 2,
      full_name: 'Avery Taylor',
      first_name: 'Avery',
      last_name: 'Taylor',
      email: 'avery@example.test',
      membership_role: 'member',
      membership_status: 'active',
      position_title: 'President',
    }],
    academicYear: { id: 12, name: '2025-2026' },
    organizationPositions: [{ id: 5, title: 'President' }],
    collegeDepartments: [],
    canManageBranding: false,
    brandingAction: '',
  };
  const html = await ejs.renderFile(viewPath, locals);
  const emptyHtml = await ejs.renderFile(viewPath, {
    ...locals,
    organizationPositions: [],
  });
  const addForm = html.match(/<form method="POST" action="\/admin\/organizations\/7\/members"[\s\S]*?<\/form>/)[0];
  assert.match(addForm, /Account Name/);
  assert.match(addForm, /Only unassigned positions are shown\./);
  assert.match(addForm, /name="positionId"/);
  assert.match(addForm, /Select an available position\.\.\./);
  assert.match(addForm, /name="userId"/);
  assert.doesNotMatch(addForm, /name="(?:role|status)"/);
  assert.match(addForm, /data-search-results/);
  assert.match(addForm, /member-account-search/);
  assert.match(html, /Avery Taylor/);
  assert.match(html, /President/);
  assert.match(emptyHtml, /No available positions\. All positions are currently assigned\./);
  assert.match(
    emptyHtml.match(/<form method="POST" action="\/admin\/organizations\/7\/members"[\s\S]*?<\/form>/)[0],
    /name="positionId" required disabled/
  );
});

test('Add Member layout uses aligned 60/40 fields, right-aligned actions, and an overlay autocomplete', async () => {
  const template = await fs.readFile(path.join(root, 'views', 'admin', 'organization-detail.ejs'), 'utf8');
  const css = require('node:fs').readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const fieldsRule = css.match(/\.page-admin-organization-detail \.admin-organization-member-form__fields\s*\{[^}]*\}/)[0];
  const actionsRule = css.match(/\.page-admin-organization-detail \.admin-organization-member-form__actions\s*\{[^}]*\}/)[0];
  const dropdownRule = css.match(/\.admin-member-search__results:not\(\[hidden\]\)\s*\{[^}]*\}/)[0];
  const addForm = template.match(/data-member-search-form[\s\S]*?<\/form>/)[0];

  assert.match(fieldsRule, /grid-template-columns:\s*minmax\(0, 3fr\)\s+minmax\(0, 2fr\)/);
  assert.match(fieldsRule, /align-items:\s*start/);
  assert.match(actionsRule, /justify-content:\s*flex-end/);
  assert.match(css, /@media \(max-width: 760px\)[\s\S]*?admin-organization-member-form__fields\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
  assert.match(dropdownRule, /position:\s*absolute/);
  assert.match(dropdownRule, /z-index:\s*20/);
  assert.match(dropdownRule, /right:\s*0/);
  assert.match(dropdownRule, /left:\s*0/);
  assert.ok(addForm.indexOf('admin-organization-member-form__fields') < addForm.indexOf('admin-organization-member-form__actions'));
});

test('organization detail loads assigned position titles for the current year roster', async (t) => {
  const seenQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    seenQueries.push({ sql, params });
    if (sql.includes('SELECT * FROM organizations WHERE id')) {
      return [[{
        id: 7,
        name: 'Campus Organization',
        organization_code: 'CAMPUS',
        organization_status: 'active',
        join_eligibility: 'all_students',
        created_at: new Date(),
      }], []];
    }
    if (sql.includes("organization_type = 'college_council'")) return [[], []];
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2025-2026', start_year: 2025, end_year: 2026 }], []];
    }
    if (sql.includes('FROM organization_year_positions')) return [[{ id: 5, title: 'President', sort_order: 1 }], []];
    if (sql.includes('LEFT JOIN organization_year_members yearMember')) {
      assert.deepEqual(params, [12, 7]);
      return [[{
        membership_id: 31,
        user_id: 17,
        full_name: 'Avery Taylor',
        email: 'avery@example.test',
        membership_role: 'member',
        position_title: 'President',
        membership_status: 'active',
      }], []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  });

  let locals;
  await adminController.showOrganization({ params: { orgId: '7' } }, {
    renderPage(view, pageLocals) {
      assert.equal(view, 'admin/organization-detail');
      locals = pageLocals;
    },
    status() { return this; },
  }, (error) => { throw error; });

  assert.equal(locals.academicYear.name, '2025-2026');
  assert.equal(locals.members[0].position_title, 'President');
  assert.equal(locals.organizationPositions[0].id, 5);
  assert.ok(seenQueries.some(({ sql }) => sql.includes('LEFT JOIN organization_year_positions yearPosition')));
});

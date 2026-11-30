const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const test = require('node:test');
const { pool } = require('../config/database');
const adminController = require('../controllers/admin.controller');

const root = path.join(__dirname, '..');
const departments = [
  { id: 5, organization_code: 'CCS-SC', name: 'College of Computer Studies' },
];

function mockDatabase(t, execute) {
  return t.mock.method(pool, 'execute', execute);
}

function makeRequest(body, orgId = null) {
  return {
    body,
    params: orgId ? { orgId: String(orgId) } : {},
    session: {},
    currentUser: { id: 71 },
  };
}

function makeResponse() {
  return {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };
}

function nextOrThrow(error) {
  if (error) throw error;
}

test('create form exposes only the requested organization fields and department choices', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organization-create.ejs'),
    {
      csrfToken: 'test-token',
      collegeDepartments: departments,
    }
  );

  assert.match(html, /name="name"/);
  assert.match(html, /name="description"/);
  assert.match(html, /name="status"/);
  assert.match(html, /name="joinEligibility"/);
  assert.match(html, /All Students/);
  assert.match(html, /Specific College Department Only/);
  assert.match(html, /name="joinDepartmentId"/);
  assert.match(html, /College of Computer Studies/);
  assert.doesNotMatch(html, /name="(?:code|type)"/);
});

test('creating an All Students organization stores no department restriction', async (t) => {
  let inserted;
  let insertSql;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id FROM organizations WHERE organization_code')) return [[], []];
    if (sql.includes('INSERT INTO organizations')) {
      inserted = params;
      insertSql = sql;
      return [{ insertId: 90 }, []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Campus Service Group',
    description: 'A new student organization.',
    status: 'active',
    joinEligibility: 'all_students',
    joinDepartmentId: '5',
  });
  const res = makeResponse();
  await adminController.createOrganization(req, res, nextOrThrow);

  assert.equal(res.redirectUrl, '/admin/organizations');
  assert.equal(req.session.flash.type, 'success');
  assert.equal(inserted[0], 'CAMPUS_SERVICE_GROUP');
  assert.equal(inserted[1], 'Campus Service Group');
  assert.equal(inserted[3], 'active');
  assert.equal(inserted[4], 'all_students');
  assert.equal(inserted[5], null);
  assert.doesNotMatch(insertSql, /organization_type/);
});

test('generated organization codes avoid existing names', async (t) => {
  let codeLookups = 0;
  let inserted;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id FROM organizations WHERE organization_code')) {
      codeLookups += 1;
      return codeLookups === 1 ? [[{ id: 8 }], []] : [[], []];
    }
    if (sql.includes('INSERT INTO organizations')) {
      inserted = params;
      return [{ insertId: 92 }, []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Campus Service Group',
    description: '',
    status: 'active',
    joinEligibility: 'all_students',
  });
  const res = makeResponse();
  await adminController.createOrganization(req, res, nextOrThrow);

  assert.equal(codeLookups, 2);
  assert.equal(inserted[0], 'CAMPUS_SERVICE_GROUP_2');
});

test('creating a department-restricted organization requires and saves an active department', async (t) => {
  let inserted;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id, organization_code, name') && sql.includes("organization_status = 'active'")) {
      return [departments, []];
    }
    if (sql.includes('SELECT id FROM organizations WHERE organization_code')) return [[], []];
    if (sql.includes('INSERT INTO organizations')) {
      inserted = params;
      return [{ insertId: 91 }, []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Department Service Group',
    description: '',
    status: 'active',
    joinEligibility: 'department_only',
    joinDepartmentId: '5',
  });
  const res = makeResponse();
  await adminController.createOrganization(req, res, nextOrThrow);

  assert.equal(res.redirectUrl, '/admin/organizations');
  assert.equal(req.session.flash.type, 'success');
  assert.equal(inserted[4], 'department_only');
  assert.equal(inserted[5], 5);
});

test('a restricted organization cannot be created without an active department', async (t) => {
  let insertAttempted = false;
  mockDatabase(t, async (sql) => {
    if (sql.includes('SELECT id, organization_code, name') && sql.includes("organization_status = 'active'")) {
      return [departments, []];
    }
    if (sql.includes('INSERT INTO organizations')) insertAttempted = true;
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Department Service Group',
    description: '',
    status: 'active',
    joinEligibility: 'department_only',
    joinDepartmentId: '',
  });
  const res = makeResponse();
  await adminController.createOrganization(req, res, nextOrThrow);

  assert.equal(res.redirectUrl, '/admin/organizations/create');
  assert.match(req.session.flash.message, /Select an active College Department/);
  assert.equal(insertAttempted, false);
});

test('editing saves eligibility and changes only the organization row', async (t) => {
  const statements = [];
  mockDatabase(t, async (sql, params = []) => {
    statements.push(sql);
    if (sql.includes('SELECT id, organization_code, name') && sql.includes("organization_status = 'active'")) {
      return [departments, []];
    }
    if (sql.includes('SELECT id FROM organizations WHERE id')) return [[{ id: 12 }], []];
    if (sql.includes('UPDATE organizations')) return [{ affectedRows: 1 }, []];
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Updated Organization',
    description: 'Updated description',
    status: 'active',
    joinEligibility: 'department_only',
    joinDepartmentId: '5',
  }, 12);
  const res = makeResponse();
  await adminController.updateOrganization(req, res, nextOrThrow);

  assert.equal(res.redirectUrl, '/admin/organizations/12');
  assert.equal(req.session.flash.type, 'success');
  const update = statements.find((sql) => sql.includes('UPDATE organizations'));
  assert.ok(update);
  assert.deepEqual(
    statements.filter((sql) => /\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql) && sql.includes('organization_members')),
    []
  );
});

test('editing to All Students clears the department selection', async (t) => {
  let updateParams;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id FROM organizations WHERE id')) return [[{ id: 12 }], []];
    if (sql.includes('UPDATE organizations')) {
      updateParams = params;
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Updated Organization',
    description: '',
    status: 'active',
    joinEligibility: 'all_students',
    joinDepartmentId: '5',
  }, 12);
  const res = makeResponse();
  await adminController.updateOrganization(req, res, nextOrThrow);

  assert.equal(updateParams[3], 'all_students');
  assert.equal(updateParams[4], null);
});

test('edit form shows the saved eligibility and selected department', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'admin', 'organization-detail.ejs'),
    {
      csrfToken: 'test-token',
      organization: {
        id: 12,
        name: 'Department Service Group',
        organization_code: 'DEPARTMENT_SERVICE_GROUP',
        organization_status: 'active',
        join_eligibility: 'department_only',
        join_department_id: 5,
        description: '',
        created_at: new Date('2024-01-01T00:00:00Z'),
        logo_path: null,
        cover_path: null,
      },
      members: [],
      collegeDepartments: departments,
      membershipRoles: [],
      canManageBranding: false,
      brandingAction: '',
    }
  );

  const editForm = html.match(/<form method="POST" action="\/admin\/organizations\/12\/update"[\s\S]*?<\/form>/);
  assert.ok(editForm);
  assert.match(editForm[0], /name="joinEligibility"[\s\S]*value="department_only" selected/);
  assert.match(editForm[0], /name="joinDepartmentId"[\s\S]*value="5" selected/);
  assert.doesNotMatch(editForm[0], /name="(?:code|type)"/);
});

test('eligibility selection hides and clears the department for All Students and requires it when restricted', () => {
  const script = fs.readFileSync(path.join(root, 'public', 'js', 'admin-organization-eligibility.js'), 'utf8');
  const listeners = {};
  const eligibility = {
    value: 'all_students',
    addEventListener(event, handler) {
      listeners[event] = handler;
    },
  };
  const departmentField = { hidden: false };
  const departmentSelect = { disabled: false, required: true, value: '5' };
  const form = {
    querySelector(selector) {
      if (selector === '[data-join-eligibility]') return eligibility;
      if (selector === '[data-join-department-field]') return departmentField;
      if (selector === '[data-join-department]') return departmentSelect;
      return null;
    },
  };
  let initialize;
  const document = {
    addEventListener(event, handler) {
      if (event === 'DOMContentLoaded') initialize = handler;
    },
    querySelectorAll(selector) {
      return selector === '[data-organization-eligibility-form]' ? [form] : [];
    },
  };

  vm.runInNewContext(script, { document });
  initialize();
  assert.equal(departmentField.hidden, true);
  assert.equal(departmentSelect.disabled, true);
  assert.equal(departmentSelect.required, false);
  assert.equal(departmentSelect.value, '');

  eligibility.value = 'department_only';
  listeners.change();
  assert.equal(departmentField.hidden, false);
  assert.equal(departmentSelect.disabled, false);
  assert.equal(departmentSelect.required, true);
});

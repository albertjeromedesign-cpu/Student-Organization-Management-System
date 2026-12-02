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
  { id: 3, name: 'College of Arts and Sciences' },
  { id: 5, name: 'College of Computer Studies' },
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
    get(name) {
      return name === 'X-Requested-With' && this.isAjax ? 'XMLHttpRequest' : undefined;
    },
  };
}

function makeResponse() {
  return {
    statusCode: 200,
    redirectUrl: null,
    jsonBody: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.jsonBody = body;
      return this;
    },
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
  assert.equal(inserted[0], 'Campus Service Group');
  assert.equal(inserted[2], 'active');
  assert.equal(inserted[3], 'all_students');
  assert.equal(inserted[4], null);
  assert.doesNotMatch(insertSql, /organization_code/);
  assert.doesNotMatch(insertSql, /organization_type/);
});

test('creating an organization does not generate or require an organization code', async (t) => {
  let inserted;
  let insertSql;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('INSERT INTO organizations')) {
      inserted = params;
      insertSql = sql;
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

  assert.deepEqual(inserted, ['Campus Service Group', '', 'active', 'all_students', null]);
  assert.doesNotMatch(insertSql, /organization_code/);
});

test('creating a department-restricted organization requires and saves an active department', async (t) => {
  let inserted;
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
      return [departments, []];
    }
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
  assert.equal(inserted[3], 'department_only');
  assert.equal(inserted[4], 5);
});

test('a restricted organization cannot be created without an active department', async (t) => {
  let insertAttempted = false;
  mockDatabase(t, async (sql) => {
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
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
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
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

test('AJAX organization edits return the saved organization for the list modal', async (t) => {
  const statements = [];
  mockDatabase(t, async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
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
  req.isAjax = true;
  const res = makeResponse();
  await adminController.updateOrganization(req, res, nextOrThrow);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, {
    success: true,
    organization: {
      id: 12,
      name: 'Updated Organization',
      description: 'Updated description',
      status: 'active',
      joinEligibility: 'department_only',
      joinDepartmentId: 5,
    },
  });
  assert.ok(statements.some(({ sql }) => sql.includes('UPDATE organizations')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
});

test('editing can switch between active departments repeatedly using their submitted IDs', async (t) => {
  const updates = [];
  const organizationState = { is_college_department: 1 };
  mockDatabase(t, async (sql, params = []) => {
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
      return [departments, []];
    }
    if (sql.includes('SELECT id FROM organizations WHERE id')) return [[{ id: 12 }], []];
    if (sql.includes('UPDATE organizations')) {
      assert.doesNotMatch(sql, /is_college_department/);
      updates.push({ sql, params });
      organizationState.join_eligibility = params[3];
      organizationState.join_department_id = params[4];
      return [{ affectedRows: 1 }, []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  for (const departmentId of ['3', '5', '3']) {
    const req = makeRequest({
      name: 'Updated Organization',
      description: '',
      status: 'active',
      joinEligibility: 'department_only',
      joinDepartmentId: departmentId,
    }, 12);
    req.isAjax = true;
    const res = makeResponse();
    await adminController.updateOrganization(req, res, nextOrThrow);
    assert.equal(res.statusCode, 200);
    assert.equal(res.jsonBody.organization.joinDepartmentId, Number(departmentId));
  }

  assert.deepEqual(updates.map(({ params }) => params[4]), [3, 5, 3]);
  assert.equal(organizationState.is_college_department, 1);
});

test('AJAX organization edit returns the existing validation message without updating', async (t) => {
  let updateAttempted = false;
  mockDatabase(t, async (sql) => {
    if (sql.includes('UPDATE organizations')) updateAttempted = true;
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: '',
    description: '',
    status: 'active',
    joinEligibility: 'all_students',
  }, 12);
  req.isAjax = true;
  const res = makeResponse();
  await adminController.updateOrganization(req, res, nextOrThrow);

  assert.equal(res.statusCode, 400);
  assert.equal(res.jsonBody.success, false);
  assert.match(res.jsonBody.message, /valid organization name/);
  assert.equal(updateAttempted, false);
});

test('AJAX organization edit rejects a department ID that is not active', async (t) => {
  let updateAttempted = false;
  mockDatabase(t, async (sql) => {
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) {
      return [departments, []];
    }
    if (sql.includes('UPDATE organizations')) updateAttempted = true;
    throw new Error(`Unexpected query: ${sql}`);
  });

  const req = makeRequest({
    name: 'Updated Organization',
    description: '',
    status: 'active',
    joinEligibility: 'department_only',
    joinDepartmentId: '6',
  }, 12);
  req.isAjax = true;
  const res = makeResponse();
  await adminController.updateOrganization(req, res, nextOrThrow);

  assert.equal(res.statusCode, 400);
  assert.match(res.jsonBody.message, /Select an active College Department/);
  assert.equal(updateAttempted, false);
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

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  SYSTEM_PERMISSION_KEYS,
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DETAILS,
} = require('../config/permission-keys');
const {
  deleteUser,
  deleteOrganization,
  showUser,
  getUserEditData,
  removeMembership,
  updateUserCollegeDepartment,
  updateStudentRole,
  updateUserPermissions,
  updateUserStatus,
} = require('../controllers/admin.controller');

test('user detail omits manual role and permission editors while retaining account controls', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM users WHERE id = ?')) {
      return [[{
        id: 42,
        first_name: 'Taylor',
        last_name: 'Student',
        fullName: 'Taylor Student',
        email: 'taylor@example.test',
        account_status: 'pending',
        college_department_id: 6,
      }], []];
    }
    if (sql.includes('SELECT name FROM organizations WHERE id = ?')) return [[{ name: 'School of Education' }], []];
    if (sql.includes('SELECT id, name') && sql.includes('is_college_department = 1')) return [[{ id: 6, name: 'College of Computer Studies – Student Council' }], []];
    if (sql.includes('SELECT DISTINCT o.id')) return [[], []];
    if (sql.includes('FROM user_roles ur')) return [[], []];
    throw new Error(`Unexpected user-detail query: ${sql}`);
  });

  let renderedView;
  let renderedLocals;
  await showUser({
    params: { userId: '42' },
    currentUser: { id: 1, accountStatus: 'active', roles: ['system_admin'], permissions: [] },
  }, {
    renderPage(view, locals) {
      renderedView = view;
      renderedLocals = locals;
    },
  }, (error) => { throw error; });

  assert.equal(renderedView, 'admin/user-detail');
  assert.deepEqual(renderedLocals.accountStatuses, ['active', 'pending', 'suspended']);

  const ejs = require('ejs');
  const path = require('node:path');
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'admin', 'user-detail.ejs'), {
    ...renderedLocals,
    currentUser: { id: 1 },
    csrfToken: 'test-token',
    collegeDepartments: [{ id: 6, name: 'School of Education' }],
    hasAmbiguousCollegeDepartment: false,
    canManageUsers: true,
  });
  assert.match(html, /<option value="active" >Active<\/option>/);
  assert.match(html, /<option value="pending" selected>Pending<\/option>/);
  assert.match(html, /<option value="suspended" >Suspended<\/option>/);
  assert.match(html, /action="\/admin\/users\/42\/status" method="POST"/);
  assert.doesNotMatch(html, /System Roles|Assign system roles|name="roles"/);

  assert.equal(ORGANIZATION_PERMISSION_KEYS.length, 15);
  assert.ok(SYSTEM_PERMISSION_KEYS.every((permission) => PERMISSION_DETAILS[permission]));
  assert.doesNotMatch(html, /System Permissions|System-level permissions|name="permissions"|\/users\/42\/permissions/);
  assert.doesNotMatch(renderedLocals.extraScripts.join(' '), /admin-user-permissions\.js/);
});

test('authorized user edit-data loader returns modal-safe user and department data', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM users WHERE id = ?')) {
      return [[{
        id: 42,
        first_name: 'Taylor',
        middle_name: 'A.',
        last_name: 'Student',
        email: 'taylor@example.test',
        account_status: 'pending',
        college_department_id: 6,
      }], []];
    }
    if (sql.includes('SELECT name FROM organizations WHERE id = ?')) return [[{ name: 'School of Education' }], []];
    if (sql.includes('WHERE is_college_department = 1')) {
      return [[{ id: 6, name: 'School of Education' }], []];
    }
    if (sql.includes('SELECT DISTINCT o.id')) return [[{ id: 6 }, { id: 7 }], []];
    if (sql.includes('FROM user_roles ur')) return [[{ 1: 1 }], []];
    throw new Error(`Unexpected edit-data query: ${sql}`);
  });

  let responseBody;
  let responseStatus;
  const headers = {};
  await getUserEditData({
    params: { userId: '42' },
    currentUser: { id: 1, accountStatus: 'active', roles: ['system_admin'], permissions: [] },
  }, {
    set(name, value) { headers[name] = value; return this; },
    json(body) { responseBody = body; return this; },
    status(code) { responseStatus = code; return this; },
  }, (error) => { throw error; });

  assert.equal(responseStatus, undefined);
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(responseBody.success, true);
  assert.deepEqual(responseBody.user, {
    id: 42,
    firstName: 'Taylor',
    middleName: 'A.',
    lastName: 'Student',
    fullName: 'Taylor A. Student',
    email: 'taylor@example.test',
    accountStatus: 'pending',
    collegeDepartmentId: 6,
    collegeDepartmentName: 'School of Education',
  });
  assert.equal(responseBody.hasAmbiguousCollegeDepartment, true);
  assert.equal(responseBody.hasStudentRole, true);
  assert.equal(responseBody.canManageUsers, true);
  assert.equal(Object.prototype.hasOwnProperty.call(responseBody.user, 'roleNames'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(responseBody.user, 'password_hash'), false);
});

test('organization deletion is blocked with a clear message while assigned as a user department', async (t) => {
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async execute(sql) {
      if (sql.startsWith('SELECT id, name, join_department_id FROM organizations')) {
        return [[{ id: 6, name: 'School of Education', join_department_id: null }], []];
      }
      if (sql.startsWith('SELECT id FROM organization_members')) return [[], []];
      if (sql.startsWith('SELECT id FROM users WHERE college_department_id')) return [[{ id: 42 }], []];
      throw new Error(`Unexpected query: ${sql}`);
    },
    async rollback() { rolledBack = true; },
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const req = { params: { orgId: '6' }, session: {} };
  let redirect;
  await deleteOrganization(req, { redirect: (path) => { redirect = path; } }, (error) => { throw error; });
  assert.equal(redirect, '/admin/organizations/6');
  assert.equal(rolledBack, true);
  assert.deepEqual(req.session.flash, {
    type: 'error',
    message: 'Reassign users to another College Department before deleting this organization.',
  });
});

test('admin can update a user department only to an active College Council', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT id, name, is_college_department FROM organizations')) return [[{ id: 6, name: 'School of Education', is_college_department: 1 }], []];
      if (sql.includes('SELECT id, college_department_id FROM users')) {
        return [[{ id: 42, college_department_id: null }], []];
      }
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;
  const req = {
    params: { userId: '42' },
    body: { collegeDepartmentId: '6' },
    currentUser: { id: 1 },
    session: {},
    ip: '127.0.0.1',
  };
  let redirect;
  let forwardedError;
  try {
    await updateUserCollegeDepartment(req, { redirect: (path) => { redirect = path; } }, (error) => { forwardedError = error; });
    assert.equal(forwardedError, undefined);
    assert.equal(redirect, '/admin/users/42');
    assert.equal(req.session.flash.type, 'success');
    assert.ok(statements.some(({ sql, params }) =>
      sql.startsWith('UPDATE users SET college_department_id') && params[0] === 6 && params[1] === 42
    ));
    assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('AJAX department update returns the refreshed department label', async () => {
  const originalGetConnection = pool.getConnection;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT id, name, is_college_department FROM organizations')) {
        return [[{ id: 6, name: 'School of Education — Student Council', is_college_department: 1 }], []];
      }
      if (sql.includes('SELECT id, college_department_id FROM users')) {
        return [[{ id: 42, college_department_id: null }], []];
      }
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => {},
    rollback: async () => assert.fail('valid department update should commit'),
    release: () => {},
  };
  pool.getConnection = async () => connection;
  const req = {
    params: { userId: '42' },
    body: { collegeDepartmentId: '6', _csrf: 'test-token' },
    currentUser: { id: 1 },
    ip: '127.0.0.1',
    get(name) { return name === 'X-Requested-With' ? 'XMLHttpRequest' : undefined; },
  };
  let responseStatus;
  let responseBody;
  try {
    await updateUserCollegeDepartment(req, {
      status(code) { responseStatus = code; return this; },
      json(body) { responseBody = body; return this; },
      redirect: () => assert.fail('AJAX department updates must not redirect'),
    }, (error) => { throw error; });
    assert.equal(responseStatus, 200);
    assert.deepEqual(responseBody, {
      success: true,
      message: 'College Department updated successfully.',
      collegeDepartmentId: 6,
      collegeDepartmentName: 'School of Education',
      redirectUrl: '/admin/users/42',
    });
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('admin department update rejects inactive or non-council organizations without changing the user', async () => {
  const originalGetConnection = pool.getConnection;
  let userUpdated = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT id, name, is_college_department FROM organizations')) return [[], []];
      if (sql.startsWith('UPDATE users SET college_department_id')) userUpdated = true;
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => assert.fail('invalid department must not commit'),
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;
  const req = {
    params: { userId: '42' },
    body: { collegeDepartmentId: '6' },
    currentUser: { id: 1 },
    session: {},
  };
  let redirect;
  try {
    await updateUserCollegeDepartment(req, { redirect: (path) => { redirect = path; } }, (error) => { throw error; });
    assert.equal(redirect, '/admin/users/42');
    assert.equal(req.session.flash.type, 'error');
    assert.equal(userUpdated, false);
    assert.equal(rolledBack, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

function createRoleUpdateConnection(initialRoles = [], accountStatus = 'active') {
  const roles = new Set(initialRoles);
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT account_status FROM users')) return [[{ account_status: accountStatus }], []];
      if (sql.includes("SELECT id FROM roles WHERE name = 'student'")) return [[{ id: 4 }], []];
      if (sql.includes('SELECT ur.role_id')) return [roles.has('student') ? [{ role_id: 4 }] : [], []];
      if (sql.startsWith('INSERT IGNORE INTO user_roles')) roles.add('student');
      if (sql.startsWith('DELETE ur FROM user_roles')) roles.delete('student');
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  return {
    connection,
    roles,
    statements,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

function createRoleUpdateRequest(body, currentUser = {
  id: 1,
  accountStatus: 'active',
  roles: ['system_admin'],
}) {
  return {
    params: { userId: '42' },
    body,
    currentUser,
    session: {},
    get(name) { return name === 'X-Requested-With' ? 'XMLHttpRequest' : undefined; },
  };
}

test('admin can add the Student role without replacing other roles', async () => {
  const originalGetConnection = pool.getConnection;
  const state = createRoleUpdateConnection(['organization_member', 'system_admin']);
  pool.getConnection = async () => state.connection;
  let responseBody;
  let responseStatus;
  try {
    await updateStudentRole(createRoleUpdateRequest({ studentRoleEnabled: 'true' }), {
      status(code) { responseStatus = code; return this; },
      json(body) { responseBody = body; return this; },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 200);
    assert.equal(responseBody.success, true);
    assert.equal(responseBody.studentRoleEnabled, true);
    assert.deepEqual([...state.roles].sort(), ['organization_member', 'student', 'system_admin']);
    assert.ok(state.statements.some(({ sql, params }) =>
      sql.startsWith('INSERT IGNORE INTO user_roles') && params[0] === 42 && params[1] === 4 && params[2] === 1
    ));
    const auditInsert = state.statements.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
    assert.ok(auditInsert);
    assert.equal(auditInsert.params[1], 'admin.user.role_updated');
    assert.deepEqual(JSON.parse(auditInsert.params[4]), { role: 'student', enabled: true });
    assert.equal(state.committed, true);
    assert.equal(state.rolledBack, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('admin can remove only the Student role while preserving automatic and admin roles', async () => {
  const originalGetConnection = pool.getConnection;
  const state = createRoleUpdateConnection(['student', 'organization_member', 'system_admin']);
  pool.getConnection = async () => state.connection;
  let responseBody;
  try {
    await updateStudentRole(createRoleUpdateRequest({ studentRoleEnabled: 'false' }), {
      status() { return this; },
      json(body) { responseBody = body; return this; },
    }, (error) => { throw error; });

    assert.equal(responseBody.success, true);
    assert.equal(responseBody.studentRoleEnabled, false);
    assert.deepEqual([...state.roles].sort(), ['organization_member', 'system_admin']);
    assert.ok(state.statements.some(({ sql }) =>
      sql.startsWith('DELETE ur FROM user_roles') && sql.includes("r.name = 'student'")
    ));
    assert.equal(state.statements.some(({ sql }) => sql.startsWith('DELETE FROM user_roles WHERE user_id')), false);
    const auditInsert = state.statements.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
    assert.ok(auditInsert);
    assert.deepEqual(JSON.parse(auditInsert.params[4]), { role: 'student', enabled: false });
    assert.equal(state.committed, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('repeated Student role enablement does not create duplicate assignments or audit a change', async () => {
  const originalGetConnection = pool.getConnection;
  const state = createRoleUpdateConnection(['student', 'organization_member']);
  pool.getConnection = async () => state.connection;
  let responseBody;
  try {
    await updateStudentRole(createRoleUpdateRequest({ studentRoleEnabled: 'true' }), {
      status() { return this; },
      json(body) { responseBody = body; return this; },
    }, (error) => { throw error; });

    assert.equal(responseBody.studentRoleEnabled, true);
    assert.deepEqual([...state.roles].sort(), ['organization_member', 'student']);
    assert.equal(state.statements.some(({ sql }) => sql.startsWith('INSERT IGNORE INTO user_roles')), false);
    assert.equal(state.statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')), false);
    assert.equal(state.committed, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('role endpoint rejects other roles, unknown fields, and invalid Student values', async () => {
  const originalGetConnection = pool.getConnection;
  let connectionAttempts = 0;
  pool.getConnection = async () => {
    connectionAttempts += 1;
    throw new Error('Invalid role payloads must be rejected before database access.');
  };
  const payloads = [
    { role: 'organization_member' },
    { role: 'system_admin' },
    { role: 'unknown_role' },
    { roles: ['student'] },
    { studentRoleEnabled: 'organization_member' },
    { studentRoleEnabled: 'true', extraRole: 'system_admin' },
  ];
  try {
    for (const body of payloads) {
      const req = createRoleUpdateRequest(body);
      let responseStatus;
      let responseBody;
      await updateStudentRole(req, {
        status(code) { responseStatus = code; return this; },
        json(data) { responseBody = data; return this; },
      }, (error) => { throw error; });
      assert.equal(responseStatus, 400);
      assert.equal(responseBody.success, false);
      assert.match(responseBody.message, /Only an explicit Student role change/);
    }
    assert.equal(connectionAttempts, 0);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('unauthorized users cannot modify the Student role', async () => {
  const originalGetConnection = pool.getConnection;
  let connectionAttempts = 0;
  pool.getConnection = async () => {
    connectionAttempts += 1;
    throw new Error('Unauthorized users must be rejected before database access.');
  };
  let responseStatus;
  let responseBody;
  try {
    await updateStudentRole(createRoleUpdateRequest({ studentRoleEnabled: 'true' }, {
      id: 2,
      accountStatus: 'active',
      roles: ['student'],
    }), {
      status(code) { responseStatus = code; return this; },
      json(body) { responseBody = body; return this; },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 403);
    assert.equal(responseBody.success, false);
    assert.equal(connectionAttempts, 0);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('deleted accounts cannot have the Student role changed', async () => {
  const originalGetConnection = pool.getConnection;
  const state = createRoleUpdateConnection(['student'], 'deleted');
  pool.getConnection = async () => state.connection;
  let responseStatus;
  let responseBody;
  try {
    await updateStudentRole(createRoleUpdateRequest({ studentRoleEnabled: 'false' }), {
      status(code) { responseStatus = code; return this; },
      json(body) { responseBody = body; return this; },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 409);
    assert.equal(responseBody.success, false);
    assert.deepEqual([...state.roles], ['student']);
    assert.equal(state.committed, false);
    assert.equal(state.rolledBack, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('user deletion revokes access and retains attributable institutional records', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  let released = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('SELECT id, email, account_status FROM users')) {
        return [[{ id: 42, email: 'student@example.test', account_status: 'active' }], []];
      }
      if (sql.includes('SELECT r.name FROM user_roles')) return [[], []];
      if (sql.includes('SELECT permission_key FROM user_permissions')) return [[], []];
      if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) return [[], []];
      if (sql.includes("UPDATE users") && sql.includes("account_status = 'deleted'")) return [{ affectedRows: 1 }, []];
      return [[], []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => { released = true; },
  };

  pool.getConnection = async () => connection;

  const req = {
    params: { userId: '42' },
    currentUser: { id: 1 },
    session: {},
  };
  const res = { redirect: (location) => location };
  let forwardedError;

  try {
    const result = await deleteUser(req, res, (error) => { forwardedError = error; });
    assert.equal(forwardedError, undefined);
    assert.equal(result, '/admin/users');
    assert.equal(req.session.flash.type, 'success');
    assert.ok(statements.some((sql) => sql.includes("UPDATE event_registrations") && sql.includes("status = 'cancelled'")));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM sessions')));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM password_reset_tokens')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE organization_president_authorities')));
    assert.ok(statements.some((sql) => sql.includes("SET membership_status = 'inactive'")));
    assert.ok(statements.some((sql) => sql.includes("SET status = 'withdrawn', review_note = 'Applicant account deleted'")));
    assert.ok(!statements.some((sql) => sql.includes('DELETE FROM membership_applications')));
    assert.ok(!statements.some((sql) => sql.includes('DELETE FROM event_attendance')));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM user_roles')));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM user_permissions')));
    assert.ok(statements.some((sql) => sql.includes("UPDATE users") && sql.includes("account_status = 'deleted'")));
    assert.equal(statements.some((sql) => sql.includes('DELETE FROM users')), false);
    assert.equal(statements.some((sql) => /DELETE FROM (audit_logs|event_attendance|event_registrations|membership_applications|organization_members|organization_year_members|organization_documents|organization_meeting_minutes|notifications)/.test(sql)), false);
    assert.equal(statements.some((sql) => /UPDATE (audit_logs|event_attendance|events|membership_applications|organization_year_members|organization_documents|organization_meeting_minutes|event_approved_proposal_documents)/.test(sql) && /SET .*user_id = NULL|SET .*actor_user_id = NULL|SET .*created_by = NULL|SET .*uploaded_by = NULL|SET .*linked_by = NULL|SET .*verified_by = NULL/.test(sql)), false);
    assert.ok(statements.every((sql) => !/organization_tasks|organization_task_history|organization_task_attachments/.test(sql)));
    assert.ok(statements.every((sql) => !/proposal_workflows\b/.test(sql)));
    assert.ok(statements.every((sql) => !/organization_workspaces\b/.test(sql)));
    assert.ok(
      statements.findIndex((sql) => sql.includes('DELETE FROM sessions')) <
        statements.findIndex((sql) => sql.includes("account_status = 'deleted'"))
    );
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
    assert.equal(released, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('organization membership removal rolls back once on failure and always releases the connection', async () => {
    const originalGetConnection = pool.getConnection;
    const steps = [];
    const deleteError = new Error('membership delete failed');
    const connection = {
      beginTransaction: async () => { steps.push('begin'); },
      execute: async (sql) => {
        steps.push(sql);
        if (sql.startsWith('SELECT user_id FROM organization_members')) {
          return [[{ user_id: 42 }], []];
        }
        if (sql.startsWith('DELETE FROM organization_members')) throw deleteError;
        return [{ affectedRows: 1 }, []];
      },
      commit: async () => { steps.push('commit'); },
      rollback: async () => { steps.push('rollback'); },
      release: () => { steps.push('release'); },
    };
    pool.getConnection = async () => connection;

    let forwardedError;
    try {
      await removeMembership({
        params: { orgId: '6', membershipId: '12' },
        currentUser: { id: 1 },
        session: {},
      }, {
        redirect: () => assert.fail('failed removal must not redirect as successful'),
      }, (error) => { forwardedError = error; });

      assert.equal(forwardedError, deleteError);
      assert.equal(steps.filter((step) => step === 'rollback').length, 1);
      assert.equal(steps.includes('commit'), false);
      assert.equal(steps.at(-1), 'release');
    } finally {
      pool.getConnection = originalGetConnection;
    }
});

test('account status updates cannot deactivate the last active system administrator', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let rolledBack = false;
  let committed = false;
  let released = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT r.name')) return [[{ name: 'system_admin' }], []];
      if (sql.startsWith('SELECT permission_key')) return [[{ permission_key: 'system.permission_manage' }], []];
      if (sql.includes('FROM user_permissions up')) return [[], []];
      if (sql.includes("r.name = 'system_admin'")) return [[{ id: 42 }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => { released = true; },
  };
  pool.getConnection = async () => connection;

  const req = {
    params: { userId: '42' },
    body: { status: 'suspended' },
    currentUser: { id: 1 },
    session: {},
  };
  let redirect;
  let forwardedError;

  try {
    await updateUserStatus(req, { redirect: (path) => { redirect = path; } }, (error) => {
      forwardedError = error;
    });

    assert.equal(forwardedError, undefined);
    assert.equal(redirect, '/admin/users/42');
    assert.equal(req.session.flash.type, 'error');
    assert.match(req.session.flash.message, /last active system administrator/);
    assert.equal(statements.some(({ sql }) => sql.startsWith('UPDATE users SET account_status')), false);
    assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')), false);
    assert.equal(rolledBack, true);
    assert.equal(committed, false);
    assert.equal(released, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('account status update commits when another active system administrator remains', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT r.name')) return [[{ name: 'system_admin' }], []];
      if (sql.startsWith('SELECT permission_key')) return [[{ permission_key: 'system.permission_manage' }], []];
      if (sql.includes('user_permissions up')) return [[{ id: 43 }], []];
      if (sql.includes("r.name = 'system_admin'")) return [[{ id: 42 }, { id: 43 }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;

  const req = {
    params: { userId: '42' },
    body: { status: 'pending' },
    currentUser: { id: 1 },
    session: {},
  };
  let redirect;
  let forwardedError;

  try {
    await updateUserStatus(req, { redirect: (path) => { redirect = path; } }, (error) => {
      forwardedError = error;
    });

    assert.equal(forwardedError, undefined);
    assert.equal(redirect, '/admin/users/42');
    assert.ok(statements.some(({ sql, params }) =>
      sql.startsWith('UPDATE users SET account_status') && params[0] === 'pending'
    ));
    assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('deleted accounts cannot be reactivated through the status endpoint', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'deleted' }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;
  const req = {
    params: { userId: '42' },
    body: { status: 'active' },
    session: {},
  };
  let redirect;

  try {
    await updateUserStatus(req, { redirect: (path) => { redirect = path; } }, (error) => { throw error; });
    assert.equal(redirect, '/admin/users/42');
    assert.match(req.session.flash.message, /deleted account cannot be reactivated/);
    assert.equal(statements.length, 1);
    assert.equal(committed, false);
    assert.equal(rolledBack, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('AJAX account status update returns the refreshed status without a redirect', async () => {
  const originalGetConnection = pool.getConnection;
  let committed = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT r.name')) return [[], []];
      if (sql.includes("r.name = 'system_admin'")) return [[], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => assert.fail('valid status updates should commit'),
    release: () => {},
  };
  pool.getConnection = async () => connection;

  const req = {
    params: { userId: '42' },
    body: { status: 'pending' },
    currentUser: { id: 1 },
    get(name) { return name === 'X-Requested-With' ? 'XMLHttpRequest' : undefined; },
  };
  let statusCode;
  let responseBody;
  try {
    await updateUserStatus(req, {
      status(code) { statusCode = code; return this; },
      json(body) { responseBody = body; return this; },
      redirect: () => assert.fail('AJAX status updates must not redirect'),
    }, (error) => { throw error; });
    assert.equal(statusCode, 200);
    assert.deepEqual(responseBody, {
      success: true,
      message: 'Account status updated to pending.',
      accountStatus: 'pending',
      redirectUrl: '/admin/users/42',
    });
    assert.equal(committed, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('permission assignment endpoint rejects system permission grants without persistence', async (t) => {
  const originalGetConnection = pool.getConnection;
  let connectionRequested = false;
  let statusCode;
  let responseBody;
  pool.getConnection = async () => {
    connectionRequested = true;
    throw new Error('system permission grants must never be persisted');
  };

  try {
    await updateUserPermissions({
      params: { userId: '42' },
      body: { permissions: SYSTEM_PERMISSION_KEYS },
      currentUser: { id: 1, accountStatus: 'active', roles: ['system_admin'], permissions: [] },
      accepts: () => 'json',
    }, {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        responseBody = body;
        return this;
      },
      redirect: () => assert.fail('a rejected permission request must not redirect as successful'),
    }, (error) => {
      assert.ifError(error);
    });

    assert.equal(statusCode, 403);
    assert.match(responseBody.message, /determined by the System Admin role/);
    assert.equal(connectionRequested, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

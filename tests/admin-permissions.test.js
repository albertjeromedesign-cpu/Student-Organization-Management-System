const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { pool } = require('../config/database');
const { GLOBAL_PERMISSION_KEYS, PERMISSION_DETAILS } = require('../config/permission-keys');
const { SYSTEM_ROLE_NAMES } = require('../config/system-roles');
const {
  deleteUser,
  deleteOrganization,
  showUser,
  removeMembership,
  updateUserCollegeDepartment,
  updateUserRole,
  updateUserPermissions,
  updateUserStatus,
} = require('../controllers/admin.controller');

test('user detail renders account status and supported direct permission grants', async (t) => {
  const roleQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.startsWith('SELECT * FROM users')) {
      return [[{
        id: 42,
        first_name: 'Taylor',
        last_name: 'Student',
        fullName: 'Taylor Student',
        email: 'taylor@example.test',
        account_status: 'pending',
      }], []];
    }
    if (sql.includes('FROM roles r INNER JOIN user_roles')) {
      roleQueries.push({ sql, params: [...params] });
      return [[{ id: 2, name: 'student', description: 'Student' }], []];
    }
    if (sql.includes('FROM organization_members')) return [[], []];
    if (sql.includes('FROM user_permissions WHERE user_id')) return [[], []];
    if (sql.includes('SELECT name FROM organizations WHERE id = ?')) return [[{ name: 'College of Computer Studies' }], []];
    if (sql.includes('SELECT id, name FROM organizations WHERE id = ?')) return [[{ id: 6, name: 'CAS Council' }], []];
    if (sql.includes('SELECT id, name') && sql.includes('join_department_id = id')) return [[{ id: 6, name: 'College of Computer Studies – Student Council' }], []];
    if (sql.includes('SELECT DISTINCT o.id')) return [[], []];
    if (sql === 'SELECT id, name FROM organizations ORDER BY name') return [[], []];
    if (sql.startsWith('SELECT id, name, description FROM roles WHERE name IN')) {
      roleQueries.push({ sql, params: [...params] });
      return [[{ id: 2, name: 'student', description: 'Student' }], []];
    }
    throw new Error(`Unexpected user-detail query: ${sql}`);
  });

  let renderedView;
  let renderedLocals;
  await showUser({
    params: { userId: '42' },
    currentUser: { id: 1, permissions: ['system.user_manage'] },
  }, {
    renderPage(view, locals) {
      renderedView = view;
      renderedLocals = locals;
    },
  }, (error) => { throw error; });

  const rolePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const userRoleQuery = roleQueries.find(({ sql }) => sql.includes('INNER JOIN user_roles'));
  const roleListQuery = roleQueries.find(({ sql }) => sql.startsWith('SELECT id, name, description'));
  assert.ok(userRoleQuery.sql.includes(`r.name IN (${rolePlaceholders})`));
  assert.deepEqual(userRoleQuery.params, [42, ...SYSTEM_ROLE_NAMES]);
  assert.match(userRoleQuery.sql, /r\.name <> 'organization_member'[\s\S]*membership_status = 'active'[\s\S]*organization_status = 'active'/);
  assert.equal(
    roleListQuery.sql,
    `SELECT id, name, description FROM roles WHERE name IN (${rolePlaceholders}) ORDER BY name`,
  );
  assert.deepEqual(roleListQuery.params, [...SYSTEM_ROLE_NAMES]);

  assert.equal(renderedView, 'admin/user-detail');
  assert.deepEqual(renderedLocals.accountStatuses, ['active', 'pending', 'suspended']);

  const ejs = require('ejs');
  const path = require('node:path');
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'admin', 'user-detail.ejs'), {
    ...renderedLocals,
    currentUser: { id: 1 },
    csrfToken: 'test-token',
    allPermissions: GLOBAL_PERMISSION_KEYS,
    collegeDepartments: [{ id: 6, name: 'School of Education' }],
    hasAmbiguousCollegeDepartment: false,
    permissionDetails: PERMISSION_DETAILS,
    userPermissions: [],
    canManageUsers: true,
    canManagePermissions: true,
  });
  assert.match(html, /<option value="active" >Active<\/option>/);
  assert.match(html, /<option value="pending" selected>Pending<\/option>/);
  assert.match(html, /<option value="suspended" >Suspended<\/option>/);
  assert.match(html, /action="\/admin\/users\/42\/status" method="POST"/);

  const permissionList = html.match(/<fieldset class="admin-permission-list">\s*<legend class="section-heading">Supported permissions<\/legend>[\s\S]*?<\/fieldset>/)[0];
  const displayedPermissions = [...permissionList.matchAll(/name="permissions" value="([^"]+)"/g)]
    .map((match) => match[1]);
  const organizationPermissions = GLOBAL_PERMISSION_KEYS.filter((permission) => permission.startsWith('organization.'));
  assert.deepEqual(renderedLocals.allPermissions, GLOBAL_PERMISSION_KEYS);
  assert.equal(organizationPermissions.length, 13);
  assert.deepEqual(
    GLOBAL_PERMISSION_KEYS.filter((permission) => permission.startsWith('system.')),
    [
      'system.user_manage',
      'system.organization_manage',
      'system.audit_view',
      'system.permission_manage',
    ],
  );
  assert.deepEqual(displayedPermissions, organizationPermissions);
  for (const permission of organizationPermissions) {
    assert.ok(permissionList.includes(`<strong>${PERMISSION_DETAILS[permission].label}</strong>`));
    assert.ok(permissionList.includes(`<small>${permission} · ${PERMISSION_DETAILS[permission].description}</small>`));
  }
  assert.match(permissionList, /value="organization\.event_create" data-requires-permissions="organization\.event_view"/);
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
      if (sql.includes('SELECT id, join_eligibility, join_department_id FROM organizations')) return [[{ id: 6, join_eligibility: 'department_only', join_department_id: 6 }], []];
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

test('admin department update rejects inactive or non-council organizations without changing the user', async () => {
  const originalGetConnection = pool.getConnection;
  let userUpdated = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT id, join_eligibility, join_department_id FROM organizations')) return [[], []];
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

test('role assignment rejects legacy role names before opening a transaction', async () => {
  const originalGetConnection = pool.getConnection;
  let connectionAttempts = 0;
  pool.getConnection = async () => {
    connectionAttempts += 1;
    throw new Error('Legacy role names must be rejected before database access.');
  };
  const req = {
    params: { userId: '42' },
    body: { roles: ['ssc_admin'] },
    currentUser: { id: 1 },
    session: {},
  };
  let redirect;
  try {
    await updateUserRole(req, { redirect: (path) => { redirect = path; } }, (error) => { throw error; });
    assert.equal(redirect, '/admin/users/42');
    assert.equal(req.session.flash.type, 'error');
    assert.equal(connectionAttempts, 0);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('organization_member cannot be assigned without an active organization membership', async () => {
  const originalGetConnection = pool.getConnection;
  let committed = false;
  let rolledBack = false;
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT id, name FROM roles')) {
        return [[
          { id: 1, name: 'student' },
          { id: 2, name: 'organization_member' },
        ], []];
      }
      if (sql.includes('FROM organization_members om')) return [[], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;
  const req = {
    params: { userId: '42' },
    body: { roles: ['student', 'organization_member'] },
    currentUser: { id: 1 },
    session: {},
  };
  let redirect;
  try {
    await updateUserRole(req, { redirect: (path) => { redirect = path; } }, (error) => { throw error; });
    assert.equal(redirect, '/admin/users/42');
    assert.equal(req.session.flash.type, 'error');
    assert.equal(committed, false);
    assert.equal(rolledBack, true);
    assert.equal(statements.some((sql) => sql.startsWith('DELETE FROM user_roles')), false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('role assignment is transactional and never inserts implicit permissions', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT id, name FROM roles')) return [[{ id: 4, name: 'system_admin' }], []];
      if (sql.includes('FROM organization_members om')) return [[], []];
      if (sql.startsWith('SELECT r.name')) return [[], []];
      if (sql.startsWith('SELECT permission_key')) return [[], []];
      if (sql.startsWith('SELECT u.id')) return [[], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;

  try {
    let redirect;
    let forwardedError;
    await updateUserRole({
      params: { userId: '42' },
      body: { roles: ['system_admin'] },
      currentUser: { id: 1 },
      session: {},
    }, { redirect: (path) => { redirect = path; } }, (error) => { forwardedError = error; });

    assert.equal(forwardedError, undefined);
    assert.equal(redirect, '/admin/users/42');
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
    assert.ok(statements.some(({ sql }) => sql.startsWith('DELETE FROM user_roles')));
    assert.ok(statements.some(({ sql }) => sql.startsWith('INSERT INTO user_roles')));
    assert.equal(statements.some(({ sql }) => sql.startsWith('INSERT INTO user_permissions')), false);
    assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('user deletion removes personal links and preserves attributable historical records', async () => {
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
      if (sql.includes('DELETE FROM users')) return [{ affectedRows: 1 }, []];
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
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM event_registrations')));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM sessions')));
    assert.ok(statements.some((sql) => sql.includes('DELETE FROM users')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE membership_applications SET user_id = NULL')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE event_attendance SET user_id = NULL')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE organization_year_members SET user_id = NULL')));
    assert.ok(statements.some((sql) => sql.includes("SET status = 'withdrawn', review_note = 'Applicant account deleted'")));
    assert.ok(!statements.some((sql) => sql.includes('DELETE FROM membership_applications')));
    assert.ok(!statements.some((sql) => sql.includes('DELETE FROM event_attendance')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE user_roles SET assigned_by = NULL')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE user_permissions SET granted_by = NULL')));
    assert.ok(statements.some((sql) => sql.includes('UPDATE event_approved_proposal_documents SET linked_by = NULL')));
    assert.ok(statements.every((sql) => !/proposal_review_history|event_proposals|proposal_category_|proposal_stage_assignments|proposal_compliance_items|ssc_governance_scopes/.test(sql)));
    assert.ok(statements.some((sql) => sql.includes('UPDATE organization_documents SET uploaded_by = NULL')));
    assert.ok(statements.every((sql) => !/organization_tasks|organization_task_history|organization_task_attachments/.test(sql)));
    assert.ok(statements.every((sql) => !/proposal_workflows\b/.test(sql)));
    assert.ok(statements.every((sql) => !/organization_workspaces\b/.test(sql)));
    assert.ok(
      statements.findIndex((sql) => sql.includes('DELETE FROM event_registrations')) <
        statements.findIndex((sql) => sql.includes('DELETE FROM users'))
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

test('permission replacement rolls back if inserting the selected permissions fails', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  let released = false;
  const insertError = new Error('permission insert failed');
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT account_status')) return [[{ account_status: 'active' }], []];
      if (sql.startsWith('SELECT r.name')) return [[{ name: 'system_admin' }], []];
      if (sql.startsWith('SELECT permission_key')) return [[{ permission_key: 'system.permission_manage' }], []];
      if (sql.includes('user_permissions up')) return [[{ id: 43 }], []];
      if (sql.startsWith('INSERT INTO user_permissions')) throw insertError;
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => { released = true; },
  };
  pool.getConnection = async () => connection;

  let forwardedError;
  try {
    await updateUserPermissions({
      params: { userId: '42' },
      body: {
        permissions: [
          'system.permission_manage',
          'organization.document_view',
          'organization.document_upload',
        ],
      },
      currentUser: { id: 1 },
      session: {},
    }, { redirect: () => assert.fail('failed permission save must not redirect as successful') }, (error) => {
      forwardedError = error;
    });

    assert.equal(forwardedError, insertError);
    assert.ok(statements.some(({ sql }) => sql.startsWith('DELETE FROM user_permissions')));
    assert.equal(committed, false);
    assert.equal(rolledBack, true);
    assert.equal(released, true);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('permission editor rejects action grants without explicitly selected view dependencies', async () => {
  const originalGetConnection = pool.getConnection;
  let connectionRequested = false;
  let redirect;
  pool.getConnection = async () => {
    connectionRequested = true;
    throw new Error('incomplete permission selection must be rejected before persistence');
  };

  try {
    await updateUserPermissions({
      params: { userId: '42' },
      body: { permissions: ['organization.document_upload'] },
      currentUser: { id: 1 },
      session: {},
    }, { redirect: (path) => { redirect = path; } }, (error) => {
      assert.ifError(error);
    });

    assert.equal(connectionRequested, false);
    assert.equal(redirect, '/admin/users/42');
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('permission editor warns on missing dependencies without silently enabling them', () => {
  const actionPermission = {
    checked: true,
    value: 'organization.document_upload',
    dataset: { requiresPermissions: 'organization.document_view' },
  };
  const viewPermission = {
    checked: false,
    value: 'organization.document_view',
    dataset: { requiresPermissions: '' },
  };
  const checkboxes = [actionPermission, viewPermission];
  const listeners = {};
  const errorText = { textContent: '' };
  const errorMessage = {
    hidden: true,
    focus() {},
    querySelector: () => errorText,
  };
  const form = {
    querySelector: () => errorMessage,
    querySelectorAll: () => checkboxes,
    addEventListener: (name, listener) => { listeners[name] = listener; },
  };
  const script = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'js', 'admin-user-permissions.js'),
    'utf8',
  );
  vm.runInNewContext(script, {
    document: { querySelector: () => form },
  });

  let prevented = false;
  listeners.submit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(viewPermission.checked, false);
  assert.match(errorText.textContent, /organization\.document_upload requires organization\.document_view/);

  viewPermission.checked = true;
  listeners.change();
  prevented = false;
  listeners.submit({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  assert.equal(errorMessage.hidden, true);
});

test('permission replacement commits its delete, inserts, baseline grants, and audit together', async () => {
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
      if (sql.startsWith('SELECT permission_key')) {
        return [[{ permission_key: 'system.permission_manage' }], []];
      }
      if (sql.includes('user_permissions up')) return [[{ id: 43 }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;

  let redirect;
  let forwardedError;
  try {
    await updateUserPermissions({
      params: { userId: '42' },
      body: {
        permissions: [
          'system.permission_manage',
          'organization.document_view',
          'organization.document_upload',
        ],
      },
      currentUser: { id: 1 },
      session: {},
    }, { redirect: (path) => { redirect = path; } }, (error) => {
      forwardedError = error;
    });

    assert.equal(forwardedError, undefined);
    assert.equal(redirect, '/admin/users/42');
    assert.ok(statements.some(({ sql }) => sql.startsWith('DELETE FROM user_permissions')));
    const insert = statements.find(({ sql }) => sql.startsWith('INSERT INTO user_permissions'));
    assert.ok(insert);
    assert.deepEqual(
      insert.params.filter((_, index) => index % 3 === 1),
      ['system.permission_manage', 'organization.document_view', 'organization.document_upload'],
    );
    assert.equal(statements.some(({ sql }) => sql.includes('system.user_manage') && sql.startsWith('INSERT INTO user_permissions')), false);
    assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

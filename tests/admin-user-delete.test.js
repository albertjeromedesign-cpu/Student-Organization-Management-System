const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const ejs = require('ejs');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const adminRoutes = require('../routes/admin.routes');

function createAdminApp(user) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = { accountStatus: 'active', ...user };
    req.session = {};
    app.locals.lastSession = req.session;
    res.renderPage = (view, locals) => res.status(res.statusCode || 200).json({ view, ...locals });
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function mockDeleteConnection(t, {
  userId = 42,
  email = 'student@example.test',
  accountStatus = 'active',
  roles = ['student'],
  permissions = [],
  adminIds = [10, 11],
  activeAdminIds = adminIds,
  failOnStatement = null,
  updateAffectedRows = 1,
} = {}) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('SELECT id, email, account_status FROM users')) {
        return [[{ id: userId, email, account_status: accountStatus }]];
      }
      if (sql.includes('SELECT r.name FROM user_roles')) {
        return [roles.map((name) => ({ name }))];
      }
      if (sql.includes('SELECT permission_key FROM user_permissions')) {
        return [permissions.map((permission_key) => ({ permission_key }))];
      }
      if (sql.includes('INNER JOIN user_permissions up')) return [[]];
      if (sql.includes('FROM users u') && sql.includes("r.name = 'system_admin'")) {
        const ids = sql.includes("u.account_status = 'active' AND u.id <> ?")
          ? activeAdminIds.filter((id) => Number(id) !== Number(params[0]))
          : adminIds;
        return [ids.map((id) => ({ id }))];
      }
      if (failOnStatement && sql.includes(failOnStatement)) {
        const error = new Error('Foreign key restriction');
        error.code = 'ER_ROW_IS_REFERENCED_2';
        throw error;
      }
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      if (sql.includes("UPDATE users") && sql.includes("account_status = 'deleted'")) {
        return [{ affectedRows: updateAffectedRows }];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);
  return {
    statements,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

test('System Administrator safely deletes an account with historical records in one transaction', async (t) => {
  const fake = mockDeleteConnection(t, { email: 'student@gmail.com' });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });

  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest')
    .type('form')
    .send({ _csrf: 'test-token' });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    success: true,
    message: 'User account deleted. Historical institutional records have been retained.',
    redirectUrl: '/admin/users',
  });
  assert.deepEqual(app.locals.lastSession.flash, {
    type: 'success',
    message: 'User account deleted. Historical institutional records have been retained.',
  });
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
  assert.ok(fake.statements.some(({ sql, params }) =>
    sql.includes('DELETE FROM sessions') && params[0] === '42'
  ));
  assert.ok(fake.statements.some(({ sql, params }) =>
    sql.includes('DELETE FROM password_reset_tokens') && params[0] === 42
  ));
  assert.ok(fake.statements.some(({ sql, params }) =>
    sql.includes('UPDATE organization_president_authorities') &&
    sql.includes('revoked_by = ?') && params[0] === 10 && params[1] === 42
  ));
  assert.ok(fake.statements.some(({ sql, params }) =>
    sql.includes("SET membership_status = 'inactive'") && params[0] === 42
  ));
  assert.ok(fake.statements.some(({ sql, params }) =>
    sql.includes("SET status = 'cancelled'") && sql.includes('UPDATE event_registrations') && params[0] === 42
  ));
  assert.ok(fake.statements.some(({ sql }) => sql.includes("SET status = 'withdrawn', review_note = 'Applicant account deleted'")));
  assert.ok(fake.statements.some(({ sql }) => sql.includes('DELETE FROM user_permissions')));
  assert.ok(fake.statements.some(({ sql }) => sql.includes('DELETE FROM user_roles')));
  assert.ok(fake.statements.some(({ sql }) => sql.includes("UPDATE users") && sql.includes("account_status = 'deleted'")));
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
  assert.equal(fake.statements.some(({ sql }) => /DELETE FROM (audit_logs|event_attendance|event_registrations|membership_applications|organization_members|organization_year_members|organization_documents|organization_meeting_minutes|notifications)/.test(sql)), false);
  assert.equal(fake.statements.some(({ sql }) => /UPDATE (audit_logs|event_attendance|events|membership_applications|organization_year_members|organization_documents|organization_meeting_minutes|event_approved_proposal_documents)/.test(sql) && /SET .*user_id = NULL|SET .*actor_user_id = NULL|SET .*created_by = NULL|SET .*uploaded_by = NULL|SET .*linked_by = NULL|SET .*verified_by = NULL/.test(sql)), false);
  assert.ok(!fake.statements.some(({ sql }) => sql.includes('DELETE FROM membership_applications')));
  assert.ok(!fake.statements.some(({ sql }) => sql.includes('DELETE FROM event_attendance')));
});

test('System Administrator can delete an account without related records using the same safe workflow', async (t) => {
  const fake = mockDeleteConnection(t, {
    userId: 43,
    email: 'new.user@gmail.test',
    roles: [],
    adminIds: [10, 11],
  });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });

  const response = await request(app)
    .post('/admin/users/43/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest')
    .type('form')
    .send({ _csrf: 'test-token' });

  assert.equal(response.status, 200);
  assert.equal(fake.committed, true);
  assert.ok(fake.statements.some(({ sql }) => sql.includes("account_status = 'deleted'")));
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('non-AJAX user deletion still redirects with a success flash', async (t) => {
  mockDeleteConnection(t);
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });

  const response = await request(app)
    .post('/admin/users/42/delete')
    .type('form')
    .send({ _csrf: 'test-token' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/admin/users');
  assert.deepEqual(app.locals.lastSession.flash, {
    type: 'success',
    message: 'User account deleted. Historical institutional records have been retained.',
  });
});

test('System Administrator authorization is enforced on the delete route', async (t) => {
  const fake = mockDeleteConnection(t);
  const app = createAdminApp({
    id: 10,
    roles: ['student'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json');

  assert.equal(response.status, 403);
  assert.equal(fake.committed, false);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('self-deletion is blocked before starting a transaction', async (t) => {
  let connectionRequested = false;
  t.mock.method(pool, 'getConnection', async () => {
    connectionRequested = true;
    throw new Error('Should not start a delete transaction');
  });
  const app = createAdminApp({
    id: 42,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /cannot delete your own account/);
  assert.equal(connectionRequested, false);
});

test('the last System Administrator cannot be deleted', async (t) => {
  const fake = mockDeleteConnection(t, {
    roles: ['system_admin'],
    adminIds: [42],
  });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /last remaining System Administrator/);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('the last active System Administrator cannot be deleted even if inactive admins remain', async (t) => {
  const fake = mockDeleteConnection(t, {
    roles: ['system_admin'],
    adminIds: [42, 99],
    activeAdminIds: [42],
  });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /last active System Administrator/);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('ordinary user with a stale user-management grant cannot delete accounts', async (t) => {
  const fake = mockDeleteConnection(t);
  const app = createAdminApp({
    id: 10,
    roles: ['student'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json');

  assert.equal(response.status, 403);
  assert.equal(fake.committed, false);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('the configured bootstrap administrator account is protected', async (t) => {
  const previousEmail = process.env.SEED_ADMIN_EMAIL;
  process.env.SEED_ADMIN_EMAIL = 'root-admin@example.test';
  t.after(() => {
    if (previousEmail === undefined) delete process.env.SEED_ADMIN_EMAIL;
    else process.env.SEED_ADMIN_EMAIL = previousEmail;
  });
  const fake = mockDeleteConnection(t, { email: 'ROOT-ADMIN@example.test' });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /bootstrap System Administrator account is protected/);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM users')), false);
});

test('a failed account state update rolls back all deletion changes', async (t) => {
  const fake = mockDeleteConnection(t, { failOnStatement: 'UPDATE users' });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /database schema is missing a required migration|still referenced by records/);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('an account state update that affects no row cannot report success', async (t) => {
  const fake = mockDeleteConnection(t, { updateAffectedRows: 0 });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.equal(response.body.success, false);
  assert.match(response.body.message, /account could not be marked as deleted/);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('a previously deleted account cannot be deleted or reactivated again', async (t) => {
  const fake = mockDeleteConnection(t, { accountStatus: 'deleted' });
  const app = createAdminApp({
    id: 10,
    roles: ['system_admin'],
    permissions: ['system.user_manage'],
  });
  const response = await request(app)
    .post('/admin/users/42/delete')
    .set('Accept', 'application/json')
    .set('X-Requested-With', 'XMLHttpRequest');

  assert.equal(response.status, 409);
  assert.match(response.body.message, /already been deleted/);
  assert.equal(fake.committed, false);
  assert.equal(fake.statements.some(({ sql }) => sql.includes('DELETE FROM sessions')), false);
});

test('account deletion schema state and academic-year history are migrated safely', () => {
  const root = path.join(__dirname, '..');
  const schema = fs.readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8');
  const accountDeletionMigration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '069_soft_delete_user_accounts.sql'),
    'utf8'
  );
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '036_preserve_organization_year_member_history.sql'),
    'utf8'
  );

  const yearMembersTable = schema.match(/CREATE TABLE IF NOT EXISTS `organization_year_members` \([\s\S]*?\n\) ENGINE=/);
  assert.ok(yearMembersTable);
  assert.match(yearMembersTable[0], /`user_id` BIGINT NULL/);
  assert.match(yearMembersTable[0], /fk_org_year_member_user` FOREIGN KEY \(`user_id`\).*ON DELETE SET NULL/);
  assert.match(migration, /MODIFY `user_id` BIGINT NULL/);
  assert.match(migration, /ON DELETE SET NULL/);
  assert.match(migration, /036_preserve_organization_year_member_history/);
  assert.match(schema, /`account_status` ENUM\('active', 'pending', 'suspended', 'deleted'\)/);
  assert.match(accountDeletionMigration, /ENUM\(''active'', ''pending'', ''suspended'', ''deleted''\)/);
  assert.match(schema, /fk_org_president_authority_membership_scope/);
  assert.match(schema, /fk_org_president_authority_user/);
  assert.match(accountDeletionMigration, /@has_deleted_user_status/);
  assert.match(accountDeletionMigration, /069_soft_delete_user_accounts/);
});

test('delete confirmation names the selected user and cancellation sends no request', async () => {
  const root = path.join(__dirname, '..');
  const html = await ejs.renderFile(path.join(root, 'views', 'admin', 'users.ejs'), {
    csrfToken: 'test-token',
    users: [{
      id: 42,
      first_name: 'Taylor',
      last_name: 'Student',
      email: 'taylor@example.test',
      username: 'taylor',
      student_id: 'CSPC-123',
      role_names: 'student,organization_member',
      account_status: 'active',
      created_at: new Date('2026-01-01T00:00:00Z'),
    }],
    roleOptions: [],
    accountStatuses: [],
    filters: { search: '', role: '', status: '' },
    canViewUserAdministration: true,
    canManageUsers: true,
    currentUser: { id: 10 },
  });
  assert.match(html, /data-user-name="Taylor Student"/);
  assert.match(html, /action="\/admin\/users\/42\/delete" class="inline-form" data-admin-user-delete/);
  assert.match(html, /data-confirm-title="Delete this user account\?"/);
  assert.match(html, /data-confirm-message="Mark Taylor Student's account as deleted\?/);
  assert.match(html, /role="region" aria-label="User accounts table" tabindex="0"/);
  assert.match(html, /View \/ Edit/);
  assert.match(html, /class="users-management"/);
  assert.match(html, /class="users-management__search"/);
  assert.match(html, /class="users-management__results" data-live-search-results/);
  assert.match(html, /class="users-management__role-badge">Student<\/span>/);
  assert.match(html, /class="users-management__role-badge">Org Member<\/span>/);
  assert.match(html, /class="users-management__email" title="taylor@example\.test">taylor@example\.test<\/span>/);
  assert.match(html, /class="users-management__secondary" title="@taylor · ID: CSPC-123"/);
  assert.equal((html.match(/<details class="user-actions">/g) || []).length, 1);
  assert.equal((html.match(/data-lucide="more-horizontal"/g) || []).length, 1);
  assert.doesNotMatch(html, /button--danger button--small|class="inline-actions"|>organization_member</);
  assert.match(html, /Back to dashboard/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  assert.match(styles, /\.page-admin-users \.users-management\s*\{[^}]*border:\s*1px solid var\(--color-border\);/);
  assert.match(styles, /\.page-admin-users \.users-management__email\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/);
  assert.match(styles, /\.page-admin-users \.users-management__role-badge\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(styles, /\.page-admin-users \.page-admin-users__dashboard-link\s*\{\s*border-radius:\s*999px;/);
  const actionScript = fs.readFileSync(path.join(root, 'public', 'js', 'admin-user-actions.js'), 'utf8');
  assert.match(actionScript, /function positionMenu/);
  const sharedStyles = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  assert.match(sharedStyles, /\.confirmation-dialog::backdrop/);

  const script = fs.readFileSync(path.join(root, 'public', 'js', 'admin-user-delete.js'), 'utf8');
  let submitHandler;
  let fetchCalls = 0;
  let prevented = false;
  let confirmationOptions;
  const button = {
    disabled: false,
    textContent: 'Delete',
    dataset: {},
  };
  const form = {
    dataset: {
      userName: 'Taylor Student',
      confirmContext: 'Delete user',
      confirmTitle: 'Delete this user account?',
      confirmMessage: "Mark Taylor Student's account as deleted? They will lose access, and historical records will be retained.",
      confirmLabel: 'Delete user',
      confirmVariant: 'danger',
    },
    getAttribute: () => null,
    hasAttribute: () => false,
    setAttribute() {},
    removeAttribute() {},
    querySelector: (selector) => selector.includes('button') ? button : null,
  };
  const document = {
    addEventListener: (eventName, handler) => {
      if (eventName === 'submit') submitHandler = handler;
    },
  };
  vm.runInNewContext(script, {
    document,
    window: {
      OrbitConfirm: {
        confirm: async (options) => {
          confirmationOptions = options;
          return false;
        },
      },
    },
    fetch: () => { fetchCalls += 1; throw new Error('Canceled action must not send a request'); },
    console,
    URLSearchParams,
    FormData,
  });

  await submitHandler({
    target: { closest: () => form },
    preventDefault: () => { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.equal(JSON.stringify(confirmationOptions), JSON.stringify({
    context: 'Delete user',
    title: 'Delete this user account?',
    message: "Mark Taylor Student's account as deleted? They will lose access, and historical records will be retained.",
    confirmLabel: 'Delete user',
    variant: 'danger',
  }));
  assert.equal(fetchCalls, 0);
  assert.equal(button.disabled, false);
});

test('user list explains when deletion is unavailable for self or missing permission', async () => {
  const root = path.join(__dirname, '..');
  const user = {
    id: 42,
    first_name: 'Taylor',
    last_name: 'Student',
    email: 'taylor@example.test',
    role_names: 'student',
    account_status: 'active',
    created_at: new Date('2026-01-01T00:00:00Z'),
  };
  const commonLocals = {
    csrfToken: 'test-token',
    users: [user],
    roleOptions: [],
    accountStatuses: [],
    filters: { search: '', role: '', status: '' },
    canViewUserAdministration: true,
  };

  const selfHtml = await ejs.renderFile(path.join(root, 'views', 'admin', 'users.ejs'), {
    ...commonLocals,
    canManageUsers: true,
    currentUser: { id: 42 },
  });
  assert.match(selfHtml, /class="user-actions__item user-actions__item--danger" disabled title="You cannot delete your own account\."/);
  assert.match(selfHtml, /aria-label="Delete unavailable\. You cannot delete your own account\."/);
  assert.doesNotMatch(selfHtml, /action="\/admin\/users\/42\/delete"/);

  const permissionHtml = await ejs.renderFile(path.join(root, 'views', 'admin', 'users.ejs'), {
    ...commonLocals,
    canManageUsers: false,
    currentUser: { id: 10 },
  });
  assert.match(permissionHtml, /title="You need user-management permission to delete accounts\."/);
  assert.doesNotMatch(permissionHtml, /action="\/admin\/users\/42\/delete"/);

  const deletedHtml = await ejs.renderFile(path.join(root, 'views', 'admin', 'users.ejs'), {
    ...commonLocals,
    users: [{ ...user, account_status: 'deleted' }],
    canManageUsers: true,
    currentUser: { id: 10 },
  });
  assert.match(deletedHtml, /status-badge--deleted">Deleted<\/span>/);
  assert.doesNotMatch(deletedHtml, /action="\/admin\/users\/42\/delete"/);
  assert.match(deletedHtml, /This account has already been deleted\./);
});

test('user detail view lays out account editing without a system-permission editor', async () => {
  const root = path.join(__dirname, '..');
  const html = await ejs.renderFile(path.join(root, 'views', 'admin', 'user-detail.ejs'), {
    user: {
      id: 42,
      fullName: 'Taylor Student',
      first_name: 'Taylor',
      last_name: 'Student',
      username: 'taylor',
      email: 'taylor@example.test',
      account_status: 'active',
      roleNames: ['student'],
    },
    accountStatuses: ['active', 'pending', 'suspended'],
    collegeDepartments: [],
    hasAmbiguousCollegeDepartment: false,
    allRoles: [],
    canManageUsers: true,
    currentUser: { id: 10 },
    csrfToken: 'test-token',
  });
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');

  assert.match(html, /class="page-header admin-page-header"/);
  assert.match(html, /Taylor Student/);
  assert.match(html, /@taylor · taylor@example\.test · ID 42/);
  assert.match(html, /href="\/admin\/users">Back to User Management/);
  assert.match(html, /class="admin-user-detail-grid"/);
  assert.match(html, /Account Status/);
  assert.doesNotMatch(html, /System Roles|Assign system roles|name="roles"/);
  assert.match(html, /College Department/);
  assert.doesNotMatch(html, /System Permissions|System-level permissions|Direct Permission Grants|name="permissions"/);
  assert.match(html, /Danger Zone/);
  assert.ok(html.indexOf('Account Status') < html.indexOf('Danger Zone'));
  assert.match(styles, /\.admin-user-detail-grid\s*\{\s*display:\s*grid;\s*grid-template-columns:\s*minmax\(260px,\s*0\.78fr\)\s+minmax\(0,\s*1\.5fr\)/);
  assert.match(styles, /\.admin-user-detail-grid > \.bento-card--danger\s*\{\s*grid-column:\s*1\s*\/\s*-1;/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.admin-user-detail-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(styles, /\.page-admin-user-detail \.stack > \.button\s*\{\s*width:\s*100%;/);
});

test('confirmed deletion shows loading state and blocks duplicate submissions', async () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'admin-user-delete.js'), 'utf8');
  let submitHandler;
  let fetchCalls = 0;
  let busy = null;
  let confirming = false;
  let location;
  let resolveFetch;
  let confirmCalls = 0;
  const feedback = {
    hidden: true,
    className: '',
    textContent: '',
    classList: { add() {} },
    setAttribute() {},
  };
  const button = { disabled: false, textContent: 'Delete', dataset: {} };
  const form = {
    dataset: { userName: 'Taylor Student' },
    action: '/admin/users/42/delete',
    getAttribute: () => busy,
    hasAttribute: (name) => name === 'data-delete-confirming' ? confirming : busy === 'true',
    setAttribute: (name, value) => {
      if (name === 'data-delete-confirming') confirming = true;
      if (name === 'aria-busy') busy = value;
    },
    removeAttribute: (name) => {
      if (name === 'data-delete-confirming') confirming = false;
      if (name === 'aria-busy') busy = null;
    },
    querySelector: (selector) => selector.startsWith('button') ? button : feedback,
  };
  class FakeFormData {
    [Symbol.iterator]() {
      return [['_csrf', 'test-token']][Symbol.iterator]();
    }
  }
  const document = {
    addEventListener: (eventName, handler) => {
      if (eventName === 'submit') submitHandler = handler;
    },
  };
  vm.runInNewContext(script, {
    document,
    window: {
      OrbitConfirm: {
        confirm: async () => {
          confirmCalls += 1;
          return true;
        },
      },
      location: { assign: (destination) => { location = destination; } },
    },
    fetch: () => {
      fetchCalls += 1;
      return new Promise((resolve) => { resolveFetch = resolve; });
    },
    console,
    URLSearchParams,
    FormData: FakeFormData,
  });
  const submitEvent = () => ({
    target: { closest: () => form },
    preventDefault() {},
  });

  const firstSubmission = submitHandler(submitEvent());
  const secondSubmission = submitHandler(submitEvent());
  await Promise.all([firstSubmission, secondSubmission]);
  assert.equal(confirmCalls, 1);
  assert.equal(fetchCalls, 1);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Deleting...');
  assert.equal(busy, 'true');
  assert.equal(feedback.hidden, false);
  assert.equal(feedback.textContent, 'Deleting user...');

  resolveFetch({
    ok: true,
    text: async () => JSON.stringify({
      success: true,
      message: 'User account deleted. Historical institutional records have been retained.',
      redirectUrl: '/admin/users',
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(location, '/admin/users');
  assert.equal(feedback.textContent, 'Deleting user...');
});

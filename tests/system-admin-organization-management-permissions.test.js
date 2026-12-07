const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const { SYSTEM_PERMISSION_KEYS } = require('../config/permission-keys');
const requireUserPermission = require('../middleware/require-user-permission');
const { userHasPermission } = require('../utils/permissions');

function makeAdminApp(currentUser) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = currentUser;
    req.session = {};
    res.renderPage = (view, data) => res.status(200).json({ view, data });
    next();
  });
  app.use('/admin', require('../routes/admin.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));
  return app;
}

test('all system permissions are derived from the active System Admin role only', () => {
  for (const permission of SYSTEM_PERMISSION_KEYS) {
    assert.equal(userHasPermission({
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: [],
    }, permission), true);

    assert.equal(userHasPermission({
      accountStatus: 'active',
      roles: ['student'],
      permissions: [permission],
    }, permission), false);

    assert.equal(userHasPermission({
      accountStatus: 'suspended',
      roles: ['system_admin'],
      permissions: [permission],
    }, permission), false);
  }

  assert.equal(userHasPermission({
    accountStatus: 'active',
    roles: ['student'],
    permissions: ['organization.event_view'],
  }, 'organization.event_view'), false);
});

test('ordinary users cannot use stale grants and the permission assignment route rejects direct grants', async (t) => {
  const statements = [];
  let connectionRequested = false;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    return [[], []];
  });
  t.mock.method(pool, 'getConnection', async () => {
    connectionRequested = true;
    throw new Error('individual system permissions must not be persisted');
  });

  const ordinaryUser = makeAdminApp({
    id: 8,
    accountStatus: 'active',
    roles: ['student'],
    permissions: SYSTEM_PERMISSION_KEYS,
  });
  await request(ordinaryUser)
    .get('/admin/organizations')
    .set('Accept', 'application/json')
    .expect(403);
  await request(ordinaryUser)
    .post('/admin/users/42/permissions')
    .set('Accept', 'application/json')
    .type('form')
    .send({ permissions: SYSTEM_PERMISSION_KEYS })
    .expect(403);

  const systemAdmin = makeAdminApp({
    id: 5,
    accountStatus: 'active',
    roles: ['system_admin'],
    permissions: [],
  });
  const attemptedAssignment = await request(systemAdmin)
    .post('/admin/users/42/permissions')
    .set('Accept', 'application/json')
    .type('form')
    .send({ permissions: SYSTEM_PERMISSION_KEYS })
    .expect(403);

  assert.match(attemptedAssignment.body.message, /determined by the System Admin role/);
  assert.equal(connectionRequested, false);
  assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO user_permissions')), false);
});

test('active System Admin can create, edit, change status, and attempt a protected organization deletion without a direct grant', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organizations ORDER BY name')) {
      return [[{
        id: 7,
        name: 'Protected Organization',
        description: 'Existing organization details.',
        join_eligibility: 'department_only',
        join_department_id: 8,
        organization_status: 'active',
      }], []];
    }
    if (sql.includes('WHERE is_college_department = 1')) {
      return [[], []];
    }
    if (sql.includes('FROM organizations WHERE id IN (')) {
      return [[{
        id: 8,
        name: 'College of Computer Studies – Department',
        is_college_department: 1,
        organization_status: 'inactive',
      }], []];
    }
    if (sql.includes('INSERT INTO organizations')) return [{ insertId: 90, affectedRows: 1 }, []];
    if (sql.includes('SELECT id FROM organizations WHERE id = ?')) return [[{ id: 7 }], []];
    if (sql.includes('UPDATE organizations')) return [{ affectedRows: 1 }, []];
    if (sql.includes('SELECT id, name FROM organizations WHERE id = ?')) {
      return [[{ id: 7, name: 'Protected Organization' }], []];
    }
    if (sql.includes('SELECT id FROM organization_members WHERE organization_id = ?')) {
      return [[{ id: 31 }], []];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    throw new Error(`Unexpected query: ${sql}`);
  });

  const app = makeAdminApp({
    id: 5,
    accountStatus: 'active',
    roles: ['system_admin'],
    permissions: [],
  });

  const organizationForm = {
    name: 'Protected Organization',
    description: 'Existing records must remain protected.',
    joinEligibility: 'all_students',
  };

  const organizationList = await request(app)
    .get('/admin/organizations')
    .expect(200);
  assert.equal(organizationList.body.view, 'admin/organizations');
  assert.equal(organizationList.body.data.canManageOrganizations, true);
  assert.equal(organizationList.body.data.organizations[0].description, 'Existing organization details.');
  assert.equal(organizationList.body.data.organizations[0].join_department_id, 8);
  assert.deepEqual(organizationList.body.data.collegeDepartments, [{
    id: 8,
    name: 'College of Computer Studies',
    inactive: true,
  }]);
  assert.deepEqual(
    organizationList.body.data.extraScripts,
    [
      '/js/admin-organization-eligibility.js',
      '/js/admin-organization-edit.js',
      '/js/admin-organization-list.js',
    ]
  );

  await request(app)
    .post('/admin/organizations/create')
    .type('form')
    .send({ ...organizationForm, status: 'active' })
    .expect(302)
    .expect('Location', '/admin/organizations');

  for (const status of ['inactive', 'active']) {
    await request(app)
      .post('/admin/organizations/7/update')
      .type('form')
      .send({ ...organizationForm, status })
      .expect(302)
      .expect('Location', '/admin/organizations/7');
  }

  await request(app)
    .post('/admin/organizations/7/delete')
    .expect(302)
    .expect('Location', '/admin/organizations/7');

  assert.deepEqual(
    statements.filter(({ sql }) => sql.includes('UPDATE organizations')).map(({ params }) => params[2]),
    ['inactive', 'active']
  );
  assert.equal(
    statements.some(({ sql }) => sql.includes('DELETE FROM organizations')),
    false,
    'existing membership safeguards must prevent deletion'
  );
});

test('non-System Admin without the permission remains denied and denial is audited', async (t) => {
  const auditStatements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    auditStatements.push({ sql, params });
    return [{ insertId: 1 }, []];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 22,
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
    };
    next();
  });
  app.get('/organization-management', requireUserPermission('system.organization_manage'), (req, res) => {
    res.sendStatus(200);
  });
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  await request(app)
    .get('/organization-management')
    .expect(403)
    .expect('Your account does not have permission to perform this action.');
  assert.ok(auditStatements.some(({ sql, params }) => (
    sql.includes('INSERT INTO audit_logs') && params[1] === 'auth.permission_denied'
  )));
});

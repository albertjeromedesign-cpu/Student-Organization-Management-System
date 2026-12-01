const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const organizationRoutes = require('../routes/organization-workspace.routes');
const { submitApplication } = require('../services/membership-application.service');
const { updateMembershipApplicationsStatus } = require('../services/organization-workspace.service');

function createWorkspaceApp(user) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = user;
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode || 200).json({ view, ...locals });
    next();
  });
  app.use('/organizations', organizationRoutes);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function mockOrganizationAuthorization(t, membershipRole, positionTitle) {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: 3,
        position_title: 'Governor',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{
        id: 17,
        name: 'Organization 17',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('organization_name') && sql.includes('FROM organization_members om')) {
      return [[{
        organization_id: 17,
        user_id: 42,
        membership_role: membershipRole,
        position_title: positionTitle,
        membership_status: 'active',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [[{
        permission_key: 'organization.membership_manage',
        effect: 'allow',
        expires_at: null,
      }]];
    }
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected pool query: ${sql}`);
  });
}

function createStatusConnection(t, {
  membershipRole = 'president',
  membershipStatus = 'active',
  accountStatus = 'active',
  hasPermission = true,
  isSystemAdmin = false,
  assignedOrganizationId = 17,
} = {}) {
  const organizationWrites = [];
  const inserts = [];
  let organizationStatus = 'active';
  let applicationsOpen = 1;
  let committed = false;
  let rolledBack = false;

  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('FROM organizations WHERE id = ? FOR UPDATE')) {
        return [[{
          id: params[0],
          name: `Organization ${params[0]}`,
          join_eligibility: 'all_students',
          join_department_id: null,
          organization_status: organizationStatus,
          membership_applications_open: applicationsOpen,
        }]];
      }
      if (sql.includes('SELECT college_department_id FROM users WHERE id = ? FOR UPDATE')) {
        return [[{ college_department_id: null }]];
      }
      if (sql.includes('FROM organization_members om') && sql.includes('u.account_status')) {
        return [params[0] === assignedOrganizationId && params[1] === 42
          ? [{ membership_role: membershipRole, membership_status: membershipStatus, account_status: accountStatus }]
          : []];
      }
      if (sql.includes('FROM organization_permission_grants')) {
        return [hasPermission && params[1] === 'organization.membership_manage'
          ? [{ permission_key: params[1], effect: 'allow', expires_at: null }]
          : []];
      }
      if (sql.includes("r.name = 'system_admin'")) {
        return [isSystemAdmin ? [{ user_id: params[0] }] : []];
      }
      if (sql.includes('UPDATE organizations SET membership_applications_open')) {
        organizationWrites.push({ sql, params });
        applicationsOpen = params[0];
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO membership_applications')) {
        inserts.push({ sql, params });
        return [{ insertId: 301 }];
      }
      if (sql.includes('SELECT id, membership_status, membership_role FROM organization_members')) return [[]];
      if (sql.includes('SELECT id FROM membership_applications')) return [[]];
      if (sql.includes('SELECT DISTINCT u.id')) return [[]];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: inserts.length + 400 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };

  t.mock.method(pool, 'getConnection', async () => connection);
  return {
    organizationWrites,
    inserts,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

test('organization president can close and reopen only the selected organization applications', async (t) => {
  const fake = createStatusConnection(t);

  await updateMembershipApplicationsStatus({
    organizationId: 17,
    actorId: 42,
    isOpen: false,
  });
  await updateMembershipApplicationsStatus({
    organizationId: 17,
    actorId: 42,
    isOpen: true,
  });

  test('assigned Governor can close membership applications through the organization route', async (t) => {
    mockOrganizationAuthorization(t, 'president', 'Governor');
    const fake = createStatusConnection(t);
    const app = createWorkspaceApp({
      id: 42,
      accountStatus: 'active',
      roles: ['student'],
      permissions: ['organization.membership_manage'],
    });

    const response = await request(app)
      .post('/organizations/17/membership-applications/status')
      .type('form')
      .send({ status: 'closed' });

    assert.equal(response.status, 302, JSON.stringify(response.body));
    assert.equal(response.headers.location, '/organizations/17/workspace');
    assert.deepEqual(fake.organizationWrites.map(({ params }) => params), [[0, 17]]);
  });

  test('an officer cannot close membership applications through the organization route', async (t) => {
    mockOrganizationAuthorization(t, 'officer', 'Vice Governor');
    const app = createWorkspaceApp({
      id: 42,
      accountStatus: 'active',
      roles: ['student'],
      permissions: ['organization.membership_manage'],
    });

    const response = await request(app)
      .post('/organizations/17/membership-applications/status')
      .type('form')
      .send({ status: 'closed' });

    assert.equal(response.status, 403, JSON.stringify(response.body));
  });

  assert.deepEqual(fake.organizationWrites.map(({ params }) => params), [[0, 17], [1, 17]]);
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
});

test('only an active president or governor membership with the explicit permission can change status', async (t) => {
  const cases = [
    { membershipRole: 'officer', hasPermission: true },
    { membershipRole: 'president', hasPermission: false },
    { membershipRole: 'president', membershipStatus: 'inactive', hasPermission: true },
    { membershipRole: 'president', accountStatus: 'disabled', hasPermission: true },
    { membershipRole: 'president', hasPermission: true, isSystemAdmin: true },
  ];

  for (const options of cases) {
    await t.test(JSON.stringify(options), async (t) => {
      const fake = createStatusConnection(t, options);
      await assert.rejects(
        updateMembershipApplicationsStatus({
          organizationId: 17,
          actorId: 42,
          isOpen: false,
        }),
        { status: 403 }
      );
      assert.deepEqual(fake.organizationWrites, []);
      assert.equal(fake.committed, false);
      assert.equal(fake.rolledBack, true);
    });
  }
});

test('a president cannot change membership availability for an organization they do not govern', async (t) => {
  const fake = createStatusConnection(t, { assignedOrganizationId: 17 });

  await assert.rejects(
    updateMembershipApplicationsStatus({
      organizationId: 18,
      actorId: 42,
      isOpen: false,
    }),
    { status: 403, message: /Active organization membership is required/ }
  );
  assert.deepEqual(fake.organizationWrites, []);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('students cannot submit applications while an organization is closed', async (t) => {
  const fake = createStatusConnection(t);
  const connection = await pool.getConnection();
  const originalExecute = connection.execute;
  t.mock.method(connection, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations WHERE id = ? FOR UPDATE')) {
      return [[{
        id: params[0],
        name: 'Closed Organization',
        join_eligibility: 'all_students',
        join_department_id: null,
        organization_status: 'active',
        membership_applications_open: 0,
      }], []];
    }
    return originalExecute.call(connection, sql, params);
  });

  await assert.rejects(
    submitApplication(17, 88, 'Please consider my application.'),
    {
      name: 'ApplicationError',
      statusCode: 403,
      message: 'Organization membership applications are currently closed. Please check back later.',
    }
  );
  assert.deepEqual(fake.inserts, []);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('students can submit an application when the organization is open', async (t) => {
  const fake = createStatusConnection(t);

  const result = await submitApplication(17, 88, '  Please consider my application.  ');

  assert.deepEqual(result, {
    id: 301,
    organizationName: 'Organization 17',
    status: 'pending',
  });
  assert.equal(fake.inserts.length, 1);
  assert.deepEqual(fake.inserts[0].params, [17, 88, 'Please consider my application.']);
  assert.equal(fake.committed, true);
});

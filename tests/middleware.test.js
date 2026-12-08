const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const session = require('express-session');
const request = require('supertest');
const requireAuth = require('../middleware/require-auth');
const requireRole = require('../middleware/require-role');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const {
  csrfProtection,
  attachCsrfToken,
  handleCsrfError,
  multipartCsrfProtection,
} = require('../middleware/csrf');
const { processLogout } = require('../controllers/auth.controller');
const attachCurrentUser = require('../middleware/attach-current-user');
const userService = require('../services/user.service');
const auditService = require('../services/audit.service');
const { pool } = require('../config/database');
const renderPage = require('../middleware/render-page');

test('multipart upload CSRF exceptions are limited to active upload routes', () => {
  const uploadRequest = {
    method: 'POST',
    path: '/organizations/1/documents',
    currentUser: { id: 1 },
    session: {},
    cookies: {},
    headers: {},
  };
  let uploadError;
  csrfProtection(uploadRequest, {}, (error) => {
    uploadError = error;
  });
  assert.equal(uploadError, undefined);

  let feedImageCsrfError;
  csrfProtection({
    ...uploadRequest,
    path: '/organizations/7/posts/12/update',
  }, {}, (error) => {
    feedImageCsrfError = error;
  });
  assert.equal(feedImageCsrfError, undefined);

  let removedMemberPhotoUploadError;
  csrfProtection({
    ...uploadRequest,
    path: '/admin/organizations/7/academic-years/12/members/31/photo',
  }, {}, (error) => {
    removedMemberPhotoUploadError = error;
  });
  assert.equal(removedMemberPhotoUploadError.code, 'EBADCSRFTOKEN');

  let organizationUpdateCsrfError;
  csrfProtection({
    ...uploadRequest,
    path: '/admin/organizations/7/update',
  }, {}, (error) => {
    organizationUpdateCsrfError = error;
  });
  assert.equal(organizationUpdateCsrfError.code, 'EBADCSRFTOKEN');

  let unrelatedAdminUploadError;
  csrfProtection({
    ...uploadRequest,
    path: '/admin/organizations/7/academic-years/12/members/31/photo/other',
  }, {}, (error) => {
    unrelatedAdminUploadError = error;
  });
  assert.equal(unrelatedAdminUploadError.code, 'EBADCSRFTOKEN');

  let documentCsrfError;
  csrfProtection({
    ...uploadRequest,
    path: '/organizations/1/nonexistent',
  }, {}, (error) => {
    documentCsrfError = error;
  });
  assert.equal(documentCsrfError.code, 'EBADCSRFTOKEN');

  const deleteRequest = {
    method: 'POST',
    path: '/organizations/1/documents/8/delete',
    currentUser: { id: 1 },
    session: {},
    body: {},
    cookies: {},
    headers: {},
  };
  let deleteError;
  csrfProtection(deleteRequest, {}, (error) => {
    deleteError = error;
  });
  assert.equal(deleteError.code, 'EBADCSRFTOKEN');

  let multipartError;
  multipartCsrfProtection(uploadRequest, {}, (error) => {
    multipartError = error;
  });
  assert.equal(multipartError.code, 'EBADCSRFTOKEN');
});

test('organization update accepts the current URL-encoded CSRF token and rejects missing or multipart tokens', async () => {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'middleware-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 1 };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/token', (req, res) => res.json({ token: res.locals.csrfToken }));
  app.post('/admin/organizations/7/update', (req, res) => res.json({ name: req.body.name }));
  app.use(handleCsrfError);

  const client = request.agent(app);
  const { body: { token } } = await client.get('/token').expect(200);
  assert.ok(token);

  await client
    .post('/admin/organizations/7/update')
    .type('form')
    .send({ _csrf: token, name: 'Updated Organization' })
    .expect(200, { name: 'Updated Organization' });

  await client
    .post('/admin/organizations/7/update')
    .set('Accept', 'application/json')
    .type('form')
    .send({ name: 'Missing Token' })
    .expect(403);

  await client
    .post('/admin/organizations/7/update')
    .set('Accept', 'application/json')
    .field('_csrf', token)
    .field('name', 'Multipart Token')
    .expect(403);
});

test('requireAuth middleware', async (t) => {
  await t.test('calls next() when user is authenticated', () => {
    let nextCalled = false;
    const req = {
      currentUser: { id: 1, email: 'student@cspc.edu.ph', roles: ['student'] },
    };
    const res = {};
    const next = () => {
      nextCalled = true;
    };

    requireAuth(req, res, next);
    assert.strictEqual(nextCalled, true);
  });

  await t.test('redirects unauthenticated browser requests to /login', () => {
    let redirectedUrl = null;
    const req = {
      currentUser: null,
      originalUrl: '/student/profile',
      accepts: () => 'html',
    };
    const res = {
      redirect: (url) => {
        redirectedUrl = url;
      },
    };
    const next = () => {};

    requireAuth(req, res, next);
    assert.strictEqual(redirectedUrl, '/login?returnTo=%2Fstudent%2Fprofile');
  });

  await t.test('returns an unauthenticated POST to its same-site referring page after login', () => {
    let redirectedUrl = null;
    const req = {
      method: 'POST',
      currentUser: null,
      originalUrl: '/student/activities/10/register',
      accepts: () => 'html',
      get(name) {
        return name === 'referer'
          ? 'http://localhost/student/activities/10?from=directory'
          : 'localhost';
      },
    };
    const res = {
      redirect: (url) => {
        redirectedUrl = url;
      },
    };

    requireAuth(req, res, () => {});
    assert.strictEqual(
      redirectedUrl,
      '/login?returnTo=%2Fstudent%2Factivities%2F10%3Ffrom%3Ddirectory'
    );
  });

  await t.test('does not preserve an external POST referrer as a login destination', () => {
    let redirectedUrl = null;
    const req = {
      method: 'POST',
      currentUser: null,
      originalUrl: '/student/activities/10/register',
      accepts: () => 'html',
      get(name) {
        return name === 'referer' ? 'https://outside.example/path' : 'localhost';
      },
    };
    const res = {
      redirect: (url) => {
        redirectedUrl = url;
      },
    };

    requireAuth(req, res, () => {});
    assert.strictEqual(redirectedUrl, '/login?returnTo=');
  });

  await t.test('returns 401 for unauthenticated JSON requests', () => {
    let statusCode = null;
    let jsonResponse = null;
    const req = {
      currentUser: null,
      accepts: () => 'json',
    };
    const res = {
      status: (code) => {
        statusCode = code;
        return {
          json: (body) => {
            jsonResponse = body;
          },
        };
      },
    };
    const next = () => {};

    requireAuth(req, res, next);
    assert.strictEqual(statusCode, 401);
    assert.strictEqual(jsonResponse.status, 'error');
  });
});

test('attachCurrentUser permits pending system administrators but invalidates other inactive accounts', async (t) => {
  const cases = [
    { label: 'active account', accountStatus: 'active', roles: ['student'], allowed: true },
    { label: 'pending system administrator', accountStatus: 'pending', roles: ['system_admin'], allowed: true },
    { label: 'pending student', accountStatus: 'pending', roles: ['student'], allowed: false },
    { label: 'suspended system administrator', accountStatus: 'suspended', roles: ['system_admin'], allowed: false },
    { label: 'deleted system administrator', accountStatus: 'deleted', roles: ['system_admin'], allowed: false },
  ];
  for (const scenario of cases) {
    await t.test(scenario.label, async (t) => {
      let destroyed = false;
      let auditDetails;
      const userContext = {
        id: 24,
        accountStatus: scenario.accountStatus,
        roles: scenario.roles,
        permissions: [],
      };
      t.mock.method(userService, 'getUserAuthContext', async () => userContext);
      t.mock.method(auditService, 'logAuditEvent', async (event) => {
        auditDetails = event.details;
      });

      const req = {
        session: {
          userId: 24,
          destroy(callback) {
            destroyed = true;
            callback(null);
          },
        },
        ip: '127.0.0.1',
      };
      const res = { locals: {} };
      let nextCalled = false;

      await attachCurrentUser(req, res, () => { nextCalled = true; });

      assert.equal(nextCalled, true);
      if (scenario.allowed) {
        assert.equal(req.currentUser, userContext);
        assert.equal(res.locals.currentUser, userContext);
        assert.equal(destroyed, false);
        assert.equal(auditDetails, undefined);
      } else {
        assert.equal(req.currentUser, null);
        assert.equal(res.locals.currentUser, null);
        assert.equal(destroyed, true);
        assert.deepEqual(auditDetails, {
          reason: 'account_not_active_session_cleared',
          accountStatus: scenario.accountStatus,
        });
      }
    });
  }
});

test('logout destroys the server session and clears its cookie', async () => {
  let sessionDestroyed = false;
  let clearedCookie;
  let redirectUrl;
  const req = {
    currentUser: null,
    session: {
      destroy(callback) {
        sessionDestroyed = true;
        callback(null);
      },
    },
  };
  const res = {
    clearCookie(name, options) {
      clearedCookie = { name, options };
    },
    redirect(url) {
      redirectUrl = url;
    },
  };

  processLogout(req, res, (error) => {
    throw error;
  });

  assert.equal(sessionDestroyed, true);
  assert.equal(clearedCookie.name, 'cspc_orbit_sid');
  assert.equal(clearedCookie.options.path, '/');
  assert.equal(clearedCookie.options.httpOnly, true);
  assert.equal(redirectUrl, '/login?logged_out=1');
});

test('logout clears the cookie and surfaces a server-session destruction error', () => {
  const destroyError = new Error('session store unavailable');
  let clearedCookie = false;
  let forwardedError;
  const req = {
    currentUser: null,
    session: {
      destroy(callback) {
        callback(destroyError);
      },
    },
  };
  const res = {
    clearCookie() {
      clearedCookie = true;
    },
    redirect() {
      assert.fail('must not report logout success if session destruction failed');
    },
  };

  processLogout(req, res, (error) => {
    forwardedError = error;
  });

  assert.equal(clearedCookie, true);
  assert.equal(forwardedError, destroyError);
});

test('requireRole middleware', async (t) => {
  await t.test('calls next() when user has the required global role', async () => {
    let nextCalled = false;
    const req = {
      currentUser: { id: 1, roles: ['system_admin', 'student'] },
    };
    const res = {};
    const next = () => {
      nextCalled = true;
    };

    const middleware = requireRole('system_admin');
    await middleware(req, res, next);
    assert.strictEqual(nextCalled, true);
  });

  await t.test('returns 403 when user lacks the required global role', async () => {
    let statusCode = null;
    let renderedPage = null;
    const req = {
      currentUser: { id: 2, roles: ['student'] },
      originalUrl: '/admin/organizations',
      ip: '127.0.0.1',
      accepts: () => 'html',
    };
    const res = {
      status: (code) => {
        statusCode = code;
      },
      renderPage: (view) => {
        renderedPage = view;
      },
    };
    const next = () => {};

    const middleware = requireRole('system_admin');
    await middleware(req, res, next);
    assert.strictEqual(statusCode, 403);
    assert.strictEqual(renderedPage, 'pages/403');
  });

  await t.test('rejects legacy roles and supports multiple canonical roles (any-of matching)', async () => {
    let nextCalled = false;
    let statusCode = null;
    const req = {
      currentUser: { id: 3, roles: ['ssc_admin'] },
      originalUrl: '/ssc',
      ip: '127.0.0.1',
      accepts: () => 'html',
    };
    const res = {
      status: (code) => {
        statusCode = code;
      },
      renderPage: () => {},
    };
    const next = () => {
      nextCalled = true;
    };

    const middleware = requireRole(['ssc_admin', 'system_admin']);
    await middleware(req, res, next);
    assert.strictEqual(nextCalled, false);
    assert.strictEqual(statusCode, 403);

    const canonicalReq = { currentUser: { id: 3, roles: ['organization_member'] } };
    const canonicalMiddleware = requireRole(['student', 'organization_member']);
    await canonicalMiddleware(canonicalReq, {}, next);
    assert.strictEqual(nextCalled, true);
  });
});

test('requireOrganizationMembership middleware unit behavior', async (t) => {
  await t.test('rejects unauthenticated requests before querying database', async () => {
    let redirectedUrl = null;
    const req = {
      currentUser: null,
      params: { orgId: '1' },
      originalUrl: '/organizations/1/manage',
      accepts: () => 'html',
    };
    const res = {
      redirect: (url) => {
        redirectedUrl = url;
      },
    };
    const next = () => {};

    const middleware = requireOrganizationMembership();
    await middleware(req, res, next);
    assert.strictEqual(redirectedUrl, '/login?returnTo=%2Forganizations%2F1%2Fmanage');
  });

  await t.test('returns 404 for invalid non-integer organization IDs', async () => {
    let statusCode = null;
    let renderedPage = null;
    const req = {
      currentUser: { id: 1, roles: ['student'], accountStatus: 'active' },
      params: { orgId: 'invalid-id' },
      accepts: () => 'html',
    };
    const res = {
      status: (code) => {
        statusCode = code;
      },
      renderPage: (view) => {
        renderedPage = view;
      },
    };
    const next = () => {};

    const middleware = requireOrganizationMembership();
    await middleware(req, res, next);
    assert.strictEqual(statusCode, 404);
    assert.strictEqual(renderedPage, 'pages/404');
  });

  await t.test('stores the verified organization workspace for return navigation', async (t) => {
    t.mock.method(pool, 'execute', async (sql) => {
      if (sql.includes('FROM organizations WHERE id = ?')) {
        return [[{ id: 9, organization_status: 'active' }]];
      }
      if (sql.includes('FROM organization_members om')) {
        return [[{
          organization_id: 9,
          user_id: 44,
          membership_role: 'officer',
          membership_status: 'active',
          organization_status: 'active',
        }]];
      }
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
      }
      if (sql.includes('FROM organization_year_members m')) {
        return [[{
          id: 1,
          position_id: 3,
          position_title: 'Officer',
          position_is_active: 1,
        }]];
      }
      return [[]];
    });
    const req = {
      currentUser: { id: 44, roles: ['student', 'college_council'], accountStatus: 'active' },
      params: { orgId: '9' },
      session: {},
      originalUrl: '/organizations/9/workspace',
      ip: '127.0.0.1',
    };
    let nextCalled = false;
    const middleware = requireOrganizationMembership();
    await middleware(req, {}, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(req.currentOrganization.id, 9);
    assert.equal(req.session.lastOrganizationWorkspaceId, 9);
  });

  await t.test('passes the saved organization workspace into student portal layouts', () => {
    let pageLocals;
    const req = { path: '/student/dashboard', session: { lastOrganizationWorkspaceId: 9 } };
    const res = {
      locals: {},
      render(view, locals, callback) {
        if (view === 'student/dashboard') pageLocals = locals;
        callback(null, '<main></main>');
      },
      send() {},
    };
    renderPage(req, res, () => {});
    res.renderPage('student/dashboard');

    assert.equal(pageLocals.workspaceReturnId, 9);
  });

  await t.test('marks public discovery views and application views correctly', () => {
    const renderLocals = (view, path) => {
      let pageLocals;
      const req = { path, originalUrl: path, session: {} };
      const res = {
        locals: {},
        render(_view, locals, callback) {
          pageLocals = locals;
          callback(null, '<main></main>');
        },
        send() {},
      };
      renderPage(req, res, () => {});
      res.renderPage(view);
      return pageLocals;
    };

    assert.equal(renderLocals('pages/home', '/').showPublicFooter, true);
    assert.equal(renderLocals('student/organizations', '/student/organizations').showPublicFooter, true);
    assert.equal(renderLocals('student/organization-detail', '/student/organizations/9').showPublicFooter, true);
    assert.equal(renderLocals('student/activities', '/student/activities').showPublicFooter, true);
    assert.equal(renderLocals('student/event-detail', '/student/activities/12').showPublicFooter, true);
    assert.equal(renderLocals('student/dashboard', '/student/dashboard').showPublicFooter, false);
    assert.equal(renderLocals('student/profile', '/student/profile').showPublicFooter, false);
  });
});

test.after(async () => {
  const { closePool } = require('../config/database');
  await closePool();
});

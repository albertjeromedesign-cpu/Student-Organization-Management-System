const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const session = require('express-session');
const request = require('supertest');
const accountRoutes = require('../routes/account.routes');
const { pool } = require('../config/database');
const {
  csrfProtection,
  attachCsrfToken,
  handleCsrfError,
} = require('../middleware/csrf');
const flashMiddleware = require('../middleware/flash');
const renderPage = require('../middleware/render-page');
const { hashPassword, verifyPassword } = require('../utils/password');

const root = path.join(__dirname, '..');

function createAccountApp(t, initialHash) {
  const state = {
    passwordHash: initialHash,
    updates: [],
    auditEntries: [],
  };

  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (/SELECT password_hash FROM users WHERE id = \?/.test(sql)) {
      return [[{ password_hash: state.passwordHash }], []];
    }
    if (/UPDATE users SET password_hash = \? WHERE id = \? AND password_hash = \?/.test(sql)) {
      const [newHash, userId, expectedHash] = params;
      state.updates.push({ newHash, userId, expectedHash });
      if (state.passwordHash !== expectedHash) return [{ affectedRows: 0 }, []];
      state.passwordHash = newHash;
      return [{ affectedRows: 1 }, []];
    }
    if (/INSERT INTO audit_logs/.test(sql)) {
      state.auditEntries.push(params);
      return [{ insertId: state.auditEntries.length }, []];
    }
    throw new Error(`Unexpected SQL in password settings test: ${sql}`);
  });

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'account-password-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, res, next) => {
    req.currentUser = req.get('x-test-user') === 'none'
      ? null
      : {
        id: 27,
        firstName: 'Avery',
        lastName: 'Student',
        roles: ['student'],
        permissions: [],
        accountStatus: 'active',
      };
    res.locals.currentUser = req.currentUser;
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.use(flashMiddleware);
  app.use(renderPage);
  app.get('/__csrf', (req, res) => res.json({ token: res.locals.csrfToken }));
  app.use('/account', accountRoutes);
  app.use(handleCsrfError);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: error.message });
  });

  return { app, state };
}

test('password settings require authentication and CSRF before changing a password', async (t) => {
  const initialHash = await hashPassword('CurrentPass123');
  const { app, state } = createAccountApp(t, initialHash);
  const client = request.agent(app);

  await client
    .get('/account/password-security')
    .set('x-test-user', 'none')
    .expect(302)
    .expect('Location', '/login?returnTo=%2Faccount%2Fpassword-security');

  await client
    .post('/account/password-security')
    .set('x-test-user', 'none')
    .type('form')
    .send({ currentPassword: 'CurrentPass123', newPassword: 'NewPassword456', confirmPassword: 'NewPassword456' })
    .expect(302)
    .expect('Location', '/login?returnTo=');
  assert.equal(state.updates.length, 0);

  const { body: { token } } = await client
    .get('/__csrf')
    .set('x-test-user', 'authenticated')
    .expect(200);
  await client
    .post('/account/password-security')
    .set('x-test-user', 'authenticated')
    .set('Accept', 'application/json')
    .type('form')
    .send({ currentPassword: 'CurrentPass123', newPassword: 'NewPassword456', confirmPassword: 'NewPassword456' })
    .expect(403);
  assert.equal(state.updates.length, 0);

  await client
    .post('/account/password-security')
    .set('x-test-user', 'authenticated')
    .type('form')
    .send({ _csrf: token, currentPassword: 'CurrentPass123', newPassword: 'NewPassword456', confirmPassword: 'NewPassword456' })
    .expect(302)
    .expect('Location', '/account/password-security');
  assert.equal(state.updates.length, 1);
});

test('password settings reject incorrect current passwords, mismatch, and policy violations', async (t) => {
  const initialHash = await hashPassword('CurrentPass123');
  const { app, state } = createAccountApp(t, initialHash);
  const client = request.agent(app);
  const { body: { token } } = await client
    .get('/__csrf')
    .set('x-test-user', 'authenticated')
    .expect(200);

  const attempts = [
    {
      body: { currentPassword: 'WrongPassword1', newPassword: 'NewPassword456', confirmPassword: 'NewPassword456' },
      message: 'The current password is incorrect.',
    },
    {
      body: { currentPassword: 'CurrentPass123', newPassword: 'NewPassword456', confirmPassword: 'DifferentPass456' },
      message: 'The new password and confirmation do not match.',
    },
    {
      body: { currentPassword: 'CurrentPass123', newPassword: 'short1', confirmPassword: 'short1' },
      message: 'Password must be at least 8 characters long.',
    },
    {
      body: { currentPassword: 'CurrentPass123', newPassword: 'LettersOnly', confirmPassword: 'LettersOnly' },
      message: 'Password must contain at least one letter and at least one number.',
    },
    {
      body: {
        currentPassword: 'CurrentPass123',
        newPassword: `${'a'.repeat(128)}1`,
        confirmPassword: `${'a'.repeat(128)}1`,
      },
      message: 'Password cannot exceed 128 characters.',
    },
    {
      body: { currentPassword: 'CurrentPass123', newPassword: 'CurrentPass123', confirmPassword: 'CurrentPass123' },
      message: 'Choose a new password that is different from your current password.',
    },
  ];

  for (const { body, message } of attempts) {
    await client
      .post('/account/password-security')
      .set('x-test-user', 'authenticated')
      .type('form')
      .send({ _csrf: token, ...body })
      .expect(302)
      .expect('Location', '/account/password-security');
    const page = await client
      .get('/account/password-security')
      .set('x-test-user', 'authenticated')
      .expect(200);
    assert.ok(page.text.includes(message), `Expected feedback: ${message}`);
  }

  assert.equal(state.updates.length, 0);
  assert.equal(state.passwordHash, initialHash);
});

test('password update hashes the new credential for the signed-in user and never stores plain text', async (t) => {
  const initialHash = await hashPassword('CurrentPass123');
  const { app, state } = createAccountApp(t, initialHash);
  const client = request.agent(app);
  const { body: { token } } = await client
    .get('/__csrf')
    .set('x-test-user', 'authenticated')
    .expect(200);

  await client
    .post('/account/password-security')
    .set('x-test-user', 'authenticated')
    .type('form')
    .send({
      _csrf: token,
      userId: '999',
      currentPassword: 'CurrentPass123',
      newPassword: 'NewPassword456',
      confirmPassword: 'NewPassword456',
    })
    .expect(302)
    .expect('Location', '/account/password-security');

  assert.equal(state.updates.length, 1);
  assert.equal(state.updates[0].userId, 27);
  assert.match(state.passwordHash, /^\$2[aby]\$12\$/);
  assert.notEqual(state.passwordHash, 'NewPassword456');
  assert.equal(await verifyPassword('NewPassword456', state.passwordHash), true);
  assert.equal(state.auditEntries.length, 1);
  assert.deepEqual(state.auditEntries[0].slice(0, 4), [27, 'user.password_changed', 'user', '27']);
  const queryParameters = state.updates.flatMap(({ newHash, expectedHash }) => [newHash, expectedHash]);
  assert.equal(queryParameters.includes('CurrentPass123'), false);
  assert.equal(queryParameters.includes('NewPassword456'), false);

  const successPage = await client
    .get('/account/password-security')
    .set('x-test-user', 'authenticated')
    .expect(200);
  assert.match(successPage.text, /Your password has been updated\./);
});

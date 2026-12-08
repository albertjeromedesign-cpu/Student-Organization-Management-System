const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const express = require('express');
const session = require('express-session');
const request = require('supertest');
const nodemailer = require('nodemailer');
const authRoutes = require('../routes/auth.routes');
const { pool } = require('../config/database');
const {
  csrfProtection,
  attachCsrfToken,
  handleCsrfError,
} = require('../middleware/csrf');
const flashMiddleware = require('../middleware/flash');
const renderPage = require('../middleware/render-page');
const emailService = require('../services/email.service');
const passwordResetService = require('../services/password-reset.service');
const passwordResetController = require('../controllers/password-reset.controller');
const { hashPassword, verifyPassword } = require('../utils/password');

const root = path.join(__dirname, '..');
const RESET_TOKEN = 'a'.repeat(64);
const GENERIC_CONFIRMATION = 'If an account exists with that email address, a password reset link has been sent.';

function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'password-reset-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use(renderPage);
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.use(flashMiddleware);
  app.get('/__csrf', (_req, res) => res.send('ready'));
  app.use(authRoutes);
  app.use(handleCsrfError);
  app.use((error, _req, res, _next) => {
    res.status(500).send(error.message);
  });
  return app;
}

async function getCsrfToken(client, url = '/forgot-password', ip = '198.51.100.10') {
  const page = await client
    .get(url)
    .set('X-Forwarded-For', ip)
    .expect(200);
  const match = page.text.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(match, `expected a CSRF token in ${url}`);
  return match[1];
}

function createDatabaseFixture(account, { tokens = [], sessions = [] } = {}) {
  const state = {
    account: account ? { ...account } : null,
    tokens: tokens.map((token) => ({ ...token })),
    sessions: sessions.map((storedSession) => ({ ...storedSession })),
    auditEntries: [],
    passwordUpdates: 0,
    nextTokenId: 10,
  };
  const locks = new Map();

  function createConnection() {
    const heldLocks = [];
    let transactionOpen = false;

    async function acquire(key) {
      let lock = locks.get(key);
      if (!lock) {
        lock = { busy: false, waiters: [] };
        locks.set(key, lock);
      }
      if (!lock.busy) {
        lock.busy = true;
      } else {
        await new Promise((resolve) => lock.waiters.push(resolve));
      }
      heldLocks.push(key);
    }

    function releaseLocks() {
      while (heldLocks.length) {
        const key = heldLocks.pop();
        const lock = locks.get(key);
        const next = lock && lock.waiters.shift();
        if (next) next();
        else if (lock) lock.busy = false;
      }
    }

    return {
      async beginTransaction() {
        transactionOpen = true;
      },
      async commit() {
        transactionOpen = false;
        releaseLocks();
      },
      async rollback() {
        transactionOpen = false;
        releaseLocks();
      },
      release() {
        if (transactionOpen) releaseLocks();
      },
      async execute(sql, params = []) {
        const query = sql.replace(/\s+/g, ' ').trim();

        if (query.includes('FROM users') && query.includes('LIMIT 1 FOR UPDATE')) {
          if (!state.account || state.account.email !== params[0] || state.account.account_status !== 'active') {
            return [[], []];
          }
          await acquire(`user:${state.account.id}`);
          return [[{
            id: state.account.id,
            email: state.account.email,
            first_name: state.account.first_name,
          }], []];
        }

        if (query.startsWith('UPDATE password_reset_tokens SET used_at') && query.includes('WHERE user_id = ? AND used_at IS NULL')) {
          state.tokens.forEach((token) => {
            if (token.user_id === params[0] && token.used_at === null) token.used_at = Date.now();
          });
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('INSERT INTO password_reset_tokens')) {
          const token = {
            id: state.nextTokenId++,
            user_id: params[0],
            token_hash: params[1],
            expires_at: Date.now() + 15 * 60 * 1000,
            used_at: null,
          };
          state.tokens.push(token);
          return [{ insertId: token.id, affectedRows: 1 }, []];
        }

        if (query.includes('FROM password_reset_tokens prt') && query.includes('FOR UPDATE')) {
          const candidate = state.tokens.find((token) => token.token_hash === params[0]);
          if (!candidate) return [[], []];
          await acquire(`token:${candidate.id}`);
          await acquire(`user:${candidate.user_id}`);
          const valid = state.account
            && state.account.id === candidate.user_id
            && state.account.account_status === 'active'
            && candidate.used_at === null
            && candidate.expires_at > Date.now();
          return [valid ? [{
            id: candidate.id,
            user_id: candidate.user_id,
            password_hash: state.account.password_hash,
          }] : [], []];
        }

        if (query.startsWith('UPDATE users SET password_hash')) {
          const [passwordHash, userId] = params;
          if (!state.account || state.account.id !== userId || state.account.account_status !== 'active') {
            return [{ affectedRows: 0 }, []];
          }
          state.account.password_hash = passwordHash;
          state.passwordUpdates += 1;
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('UPDATE password_reset_tokens SET used_at') && query.includes('WHERE id = ? AND used_at IS NULL')) {
          const token = state.tokens.find((item) => item.id === params[0]);
          if (!token || token.used_at !== null || token.expires_at <= Date.now()) {
            return [{ affectedRows: 0 }, []];
          }
          token.used_at = Date.now();
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('UPDATE password_reset_tokens SET used_at') && query.includes('id <> ?')) {
          state.tokens.forEach((token) => {
            if (token.user_id === params[0] && token.id !== params[1] && token.used_at === null) {
              token.used_at = Date.now();
            }
          });
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('DELETE FROM sessions')) {
          const userId = String(params[0]);
          state.sessions = state.sessions.filter((storedSession) => String(storedSession.userId) !== userId);
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('INSERT INTO audit_logs')) {
          state.auditEntries.push(params);
          return [{ insertId: state.auditEntries.length, affectedRows: 1 }, []];
        }

        throw new Error(`Unexpected password reset SQL: ${query}`);
      },
    };
  }

  return { state, createConnection };
}

function makeResetToken(id, userId, token, { usedAt = null, expiresAt = Date.now() + 60000 } = {}) {
  return {
    id,
    user_id: userId,
    token_hash: crypto.createHash('sha256').update(token).digest('hex'),
    expires_at: expiresAt,
    used_at: usedAt,
  };
}

test('forgot-password pages use the authentication brand and validate email format', async (t) => {
  t.mock.method(passwordResetService, 'createPasswordResetToken', async () => null);
  const app = createApp();
  const client = request.agent(app);
  const page = await client.get('/forgot-password').expect(200);

  assert.match(page.text, /Forgot Password\?/);
  assert.match(page.text, /Student Organization Management System/);
  assert.match(page.text, /type="email"/);
  assert.match(page.text, /Send Reset Link/);
  assert.match(page.text, /href="\/login"[^>]*>[\s\S]*?Back to Login/);

  const csrfToken = await getCsrfToken(client, '/forgot-password', '198.51.100.11');
  const invalid = await client
    .post('/forgot-password')
    .set('X-Forwarded-For', '198.51.100.11')
    .type('form')
    .send({ _csrf: csrfToken, email: 'not-an-email' })
    .expect(400);
  assert.match(invalid.text, /Please provide a valid email address/);
});

test('registered and unknown Gmail requests receive the same generic confirmation', async (t) => {
  const requests = [];
  const sentEmails = [];
  t.mock.method(passwordResetService, 'createPasswordResetToken', async (email) => {
    requests.push(email);
    return email === 'avery@gmail.com'
      ? { email, firstName: 'Avery', token: RESET_TOKEN }
      : null;
  });
  t.mock.method(emailService, 'sendPasswordResetEmail', async (payload) => {
    sentEmails.push(payload);
  });

  const app = createApp();
  const client = request.agent(app);
  const csrfToken = await getCsrfToken(client, '/forgot-password', '198.51.100.12');
  const responses = [];
  for (const email of [' Avery@GMAIL.com ', 'unknown@gmail.com']) {
    const response = await client
      .post('/forgot-password')
      .set('X-Forwarded-For', '198.51.100.12')
      .type('form')
      .send({ _csrf: csrfToken, email })
      .redirects(1)
      .expect(200);
    assert.match(response.text, new RegExp(GENERIC_CONFIRMATION));
    responses.push(response.status);
  }

  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests, ['avery@gmail.com', 'unknown@gmail.com']);
  assert.deepEqual(responses, [200, 200]);
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0], {
    email: 'avery@gmail.com',
    firstName: 'Avery',
    token: RESET_TOKEN,
  });
});

test('rate-limited password reset requests return 429 without running account lookups', async (t) => {
  let lookups = 0;
  t.mock.method(passwordResetService, 'createPasswordResetToken', async () => {
    lookups += 1;
    return null;
  });
  const app = createApp();
  const client = request.agent(app);
  const ip = '198.51.100.13';
  const csrfToken = await getCsrfToken(client, '/forgot-password', ip);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await client
      .post('/forgot-password')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ _csrf: csrfToken, email: `user${attempt}@gmail.com` })
      .expect(302);
  }
  const limited = await client
    .post('/forgot-password')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({ _csrf: csrfToken, email: 'another@gmail.com' })
    .expect(429);
  assert.match(limited.text, /Too many password reset requests/);
  assert.equal(lookups, 5);
});

test('SMTP failures keep the public response generic and log only safe diagnostics', async (t) => {
  t.mock.method(passwordResetService, 'createPasswordResetToken', async () => ({
    email: 'avery@gmail.com',
    firstName: 'Avery',
    token: RESET_TOKEN,
  }));
  t.mock.method(emailService, 'sendPasswordResetEmail', async () => {
    const error = new Error(`failed for ${RESET_TOKEN}`);
    error.code = 'ESOCKET';
    throw error;
  });
  const log = t.mock.method(console, 'error', () => {});

  const app = createApp();
  const client = request.agent(app);
  const ip = '198.51.100.14';
  const csrfToken = await getCsrfToken(client, '/forgot-password', ip);
  const response = await client
    .post('/forgot-password')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({ _csrf: csrfToken, email: 'avery@gmail.com' })
    .redirects(1)
    .expect(200);
  await new Promise((resolve) => setImmediate(resolve));

  assert.match(response.text, new RegExp(GENERIC_CONFIRMATION));
  assert.equal(log.mock.calls.length, 1);
  const logged = JSON.stringify(log.mock.calls[0].arguments);
  assert.match(logged, /ESOCKET/);
  assert.doesNotMatch(logged, new RegExp(RESET_TOKEN));
  assert.doesNotMatch(logged, /reset-password\?token=/);
});

test('reset-link display validates tokens and suppresses referrer leakage', async (t) => {
  t.mock.method(passwordResetService, 'isPasswordResetTokenValid', async (token) => token === RESET_TOKEN);
  const app = createApp();
  const valid = await request(app)
    .get(`/reset-password?token=${RESET_TOKEN}`)
    .set('X-Forwarded-For', '198.51.100.15')
    .expect(200);

  assert.equal(valid.headers['referrer-policy'], 'no-referrer');
  assert.match(valid.text, /New Password/);
  assert.match(valid.text, /Confirm New Password/);
  assert.match(valid.text, /At least 8 characters/);
  assert.match(valid.text, /At least one letter/);
  assert.match(valid.text, /At least one number/);
  assert.match(valid.text, /data-password-toggle/);

  const invalid = await request(app)
    .get('/reset-password?token=invalid')
    .set('X-Forwarded-For', '198.51.100.16')
    .expect(400);
  assert.match(invalid.text, /invalid, expired, or has already been used/i);
  assert.match(invalid.text, /href="\/forgot-password">Request another reset link/);
  assert.doesNotMatch(invalid.text, /name="newPassword"/);
});

test('reset form rejects mismatched and policy-invalid passwords before completing reset', async (t) => {
  let completed = 0;
  t.mock.method(passwordResetService, 'isPasswordResetTokenValid', async () => true);
  t.mock.method(passwordResetService, 'completePasswordReset', async () => {
    completed += 1;
  });
  const app = createApp();
  const client = request.agent(app);
  const ip = '198.51.100.17';
  const csrfToken = await getCsrfToken(client, `/reset-password?token=${RESET_TOKEN}`, ip);

  const mismatch = await client
    .post('/reset-password')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({
      _csrf: csrfToken,
      token: RESET_TOKEN,
      newPassword: 'ValidPass123',
      confirmPassword: 'DifferentPass123',
    })
    .expect(400);
  assert.match(mismatch.text, /new password and confirmation do not match/i);

  const weak = await client
    .post('/reset-password')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({
      _csrf: csrfToken,
      token: RESET_TOKEN,
      newPassword: 'short1',
      confirmPassword: 'short1',
    })
    .expect(400);
  assert.match(weak.text, /at least 8 characters/i);
  assert.equal(completed, 0);
});

test('reset form rate limits password submissions', async (t) => {
  t.mock.method(passwordResetService, 'isPasswordResetTokenValid', async () => false);
  const app = createApp();
  const client = request.agent(app);
  const ip = '198.51.100.18';
  const csrfToken = await getCsrfToken(client, '/forgot-password', ip);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    await client
      .post('/reset-password')
      .set('X-Forwarded-For', ip)
      .type('form')
      .send({ _csrf: csrfToken, token: RESET_TOKEN })
      .expect(400);
  }
  const limited = await client
    .post('/reset-password')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({ _csrf: csrfToken, token: RESET_TOKEN })
    .expect(429);
  assert.match(limited.text, /Too many password reset attempts/);
});

test('password reset requests persist only token hashes and invalidate previous tokens', async (t) => {
  const fixture = createDatabaseFixture({
    id: 21,
    email: 'student@gmail.com',
    first_name: 'Student',
    account_status: 'active',
    password_hash: 'old-password-hash',
  }, {
    tokens: [
      { id: 1, user_id: 21, token_hash: 'old-hash', used_at: null },
    ],
  });
  t.mock.method(pool, 'getConnection', async () => fixture.createConnection());

  const reset = await passwordResetService.createPasswordResetToken('student@gmail.com');
  const stored = fixture.state.tokens.find((token) => token.id !== 1);
  assert.ok(reset);
  assert.match(reset.token, /^[a-f0-9]{64}$/);
  assert.equal(stored.token_hash, crypto.createHash('sha256').update(reset.token).digest('hex'));
  assert.notEqual(stored.token_hash, reset.token);
  assert.ok(stored.expires_at > Date.now() && stored.expires_at <= Date.now() + 15 * 60 * 1000 + 100);
  assert.notEqual(fixture.state.tokens[0].used_at, null);
});

test('password reset request does not issue a token for unknown or inactive accounts', async (t) => {
  const fixture = createDatabaseFixture({
    id: 22,
    email: 'suspended@gmail.com',
    first_name: 'Suspended',
    account_status: 'suspended',
  });
  t.mock.method(pool, 'getConnection', async () => fixture.createConnection());

  assert.equal(await passwordResetService.createPasswordResetToken('unknown@gmail.com'), null);
  assert.equal(await passwordResetService.createPasswordResetToken('suspended@gmail.com'), null);
  assert.equal(fixture.state.tokens.length, 0);
});

test('token validation rejects malformed, expired, used, and inactive-account tokens', async (t) => {
  const fixture = createDatabaseFixture({
    id: 23,
    email: 'student@example.test',
    account_status: 'active',
  }, {
    tokens: [makeResetToken(1, 23, RESET_TOKEN)],
  });
  t.mock.method(pool, 'execute', async (sql, params) => {
    assert.match(sql, /token_hash = \?/);
    const token = fixture.state.tokens.find((item) => item.token_hash === params[0]);
    const rows = token
      && token.used_at === null
      && token.expires_at > Date.now()
      && fixture.state.account.account_status === 'active'
      ? [{ id: token.id }]
      : [];
    return [rows, []];
  });

  assert.equal(await passwordResetService.isPasswordResetTokenValid(RESET_TOKEN), true);
  assert.equal(await passwordResetService.isPasswordResetTokenValid('malformed'), false);
  fixture.state.tokens[0].expires_at = Date.now() - 1;
  assert.equal(await passwordResetService.isPasswordResetTokenValid(RESET_TOKEN), false);
  fixture.state.tokens[0].expires_at = Date.now() + 60000;
  fixture.state.tokens[0].used_at = Date.now();
  assert.equal(await passwordResetService.isPasswordResetTokenValid(RESET_TOKEN), false);
  fixture.state.tokens[0].used_at = null;
  fixture.state.account.account_status = 'suspended';
  assert.equal(await passwordResetService.isPasswordResetTokenValid(RESET_TOKEN), false);
});

test('password reset atomically changes the password, consumes tokens, invalidates sessions, and prevents reuse', async (t) => {
  const currentPasswordHash = await hashPassword('CurrentPass123');
  const fixture = createDatabaseFixture({
    id: 24,
    email: 'student@example.test',
    first_name: 'Student',
    account_status: 'active',
    password_hash: currentPasswordHash,
  }, {
    tokens: [
      makeResetToken(1, 24, RESET_TOKEN),
      makeResetToken(2, 24, 'b'.repeat(64)),
    ],
    sessions: [
      { session_id: 'current-user-session', userId: 24 },
      { session_id: 'other-user-session', userId: 99 },
    ],
  });
  t.mock.method(pool, 'getConnection', async () => fixture.createConnection());

  await passwordResetService.completePasswordReset({
    token: RESET_TOKEN,
    newPassword: 'NewPassword456!',
    confirmPassword: 'NewPassword456!',
  }, { ipAddress: '203.0.113.20' });

  assert.equal(await verifyPassword('NewPassword456!', fixture.state.account.password_hash), true);
  assert.equal(await verifyPassword('CurrentPass123', fixture.state.account.password_hash), false);
  assert.equal(fixture.state.tokens[0].used_at === null, false);
  assert.equal(fixture.state.tokens[1].used_at === null, false);
  assert.deepEqual(fixture.state.sessions.map((storedSession) => storedSession.session_id), ['other-user-session']);
  assert.equal(fixture.state.auditEntries.length, 1);
  assert.equal(fixture.state.auditEntries[0][1], 'auth.password_reset.completed');

  await assert.rejects(
    passwordResetService.completePasswordReset({
      token: RESET_TOKEN,
      newPassword: 'AnotherPassword123!',
      confirmPassword: 'AnotherPassword123!',
    }),
    { code: 'INVALID_TOKEN' }
  );
  assert.equal(fixture.state.passwordUpdates, 1);
});

test('password reset service enforces the existing password policy and confirmation', async (t) => {
  let connectionRequests = 0;
  t.mock.method(pool, 'getConnection', async () => {
    connectionRequests += 1;
    throw new Error('A database connection should not be needed for invalid input.');
  });

  await assert.rejects(passwordResetService.completePasswordReset({
    token: RESET_TOKEN,
    newPassword: 'short1',
    confirmPassword: 'short1',
  }), { code: 'INVALID_PASSWORD' });
  await assert.rejects(passwordResetService.completePasswordReset({
    token: RESET_TOKEN,
    newPassword: 'ValidPassword123',
    confirmPassword: 'DifferentPassword123',
  }), { code: 'PASSWORD_MISMATCH' });
  assert.equal(connectionRequests, 0);
});

test('concurrent reset submissions can consume a token only once', async (t) => {
  const currentPasswordHash = await hashPassword('CurrentPass123');
  const fixture = createDatabaseFixture({
    id: 25,
    email: 'concurrent@example.test',
    first_name: 'Concurrent',
    account_status: 'active',
    password_hash: currentPasswordHash,
  }, { tokens: [makeResetToken(1, 25, RESET_TOKEN)] });
  t.mock.method(pool, 'getConnection', async () => fixture.createConnection());
  const attempt = () => passwordResetService.completePasswordReset({
    token: RESET_TOKEN,
    newPassword: 'ConcurrentPassword123!',
    confirmPassword: 'ConcurrentPassword123!',
  });

  const results = await Promise.allSettled([attempt(), attempt()]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected' && result.reason.code === 'INVALID_TOKEN').length, 1);
  assert.equal(fixture.state.passwordUpdates, 1);
  assert.equal(fixture.state.auditEntries.length, 1);
});

test('Gmail SMTP mail uses configured credentials, URL, branding, and plain-text fallback', async (t) => {
  const originalEnvironment = {
    GMAIL_USER: process.env.GMAIL_USER,
    GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
    APP_BASE_URL: process.env.APP_BASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GMAIL_USER = 'orbit.sender@gmail.com';
  process.env.GMAIL_APP_PASSWORD = ' abcd efgh ijkl mnop ';
  process.env.APP_BASE_URL = 'https://orbit.example.edu';
  process.env.NODE_ENV = 'production';

  let smtpOptions;
  let email;
  t.mock.method(nodemailer, 'createTransport', (options) => {
    smtpOptions = options;
    return {
      async sendMail(message) {
        email = message;
        return { messageId: 'mock-message-id' };
      },
    };
  });

  await emailService.sendPasswordResetEmail({
    email: 'student@example.edu',
    firstName: '<Student>',
    token: RESET_TOKEN,
  });

  assert.deepEqual(smtpOptions, {
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: 'orbit.sender@gmail.com', pass: 'abcdefghijklmnop' },
  });
  assert.deepEqual(email.from, { name: 'CSPC ORBIT', address: 'orbit.sender@gmail.com' });
  assert.equal(email.subject, 'Reset Your CSPC ORBIT Password');
  assert.match(email.text, new RegExp(`https://orbit\\.example\\.edu/reset-password\\?token=${RESET_TOKEN}`));
  assert.match(email.text, /expires in 15 minutes/i);
  assert.match(email.text, /ignore this email/i);
  assert.match(email.html, /Reset Password/);
  assert.match(email.html, /&lt;Student&gt;/);
  assert.match(email.html, /expires in 15 minutes/i);
  assert.doesNotMatch(email.html, /<Student>/);
});

test('SMTP errors propagate to the caller and untrusted or missing reset origins are rejected', async (t) => {
  const originalEnvironment = {
    GMAIL_USER: process.env.GMAIL_USER,
    GMAIL_APP_PASSWORD: process.env.GMAIL_APP_PASSWORD,
    APP_BASE_URL: process.env.APP_BASE_URL,
    NODE_ENV: process.env.NODE_ENV,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GMAIL_USER = 'orbit.sender@gmail.com';
  process.env.GMAIL_APP_PASSWORD = 'app-password';
  process.env.APP_BASE_URL = 'https://orbit.example.edu';
  process.env.NODE_ENV = 'production';
  t.mock.method(nodemailer, 'createTransport', () => ({
    async sendMail() {
      const error = new Error('SMTP unavailable');
      error.code = 'ESOCKET';
      throw error;
    },
  }));

  await assert.rejects(emailService.sendPasswordResetEmail({
    email: 'student@example.edu',
    firstName: 'Student',
    token: RESET_TOKEN,
  }), { code: 'ESOCKET' });

  process.env.APP_BASE_URL = 'http://attacker.example';
  await assert.rejects(emailService.sendPasswordResetEmail({
    email: 'student@example.edu',
    firstName: 'Student',
    token: RESET_TOKEN,
  }), { code: 'INVALID_APP_BASE_URL' });
  process.env.APP_BASE_URL = '';
  await assert.rejects(emailService.sendPasswordResetEmail({
    email: 'student@example.edu',
    firstName: 'Student',
    token: RESET_TOKEN,
  }), { code: 'EMAIL_CONFIGURATION_MISSING' });
});

test('password reset EJS and schema include hash-only reset fields and migration tracking', async () => {
  const forgotPage = await ejs.renderFile(path.join(root, 'views', 'pages', 'auth', 'forgot-password.ejs'), {
    csrfToken: 'test-token',
    errors: {},
    values: { email: '' },
  });
  const resetPage = await ejs.renderFile(path.join(root, 'views', 'pages', 'auth', 'reset-password.ejs'), {
    csrfToken: 'test-token',
    errors: {},
    token: RESET_TOKEN,
    validToken: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
  });
  assert.match(forgotPage, /CSPC ORBIT/);
  assert.match(forgotPage, /name="_csrf"/);
  assert.match(resetPage, /minlength="8"[\s\S]*maxlength="128"/);
  assert.match(resetPage, /name="token" value="a{64}"/);
  assert.match(resetPage, /data-password-requirements/);

  const migration = fs.readFileSync(path.join(root, 'database', 'migrations', '068_password_reset_tokens.sql'), 'utf8');
  for (const schemaName of ['schema.sql', 'hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, 'database', schemaName), 'utf8');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `password_reset_tokens`/);
    assert.match(schema, /VALUES \('068_password_reset_tokens'\)/);
  }
  assert.match(migration, /token_hash` CHAR\(64\)/);
  assert.match(migration, /ON DELETE CASCADE/);
  assert.match(migration, /idx_password_reset_tokens_user_status/);
});

test('email-delivery diagnostics omit error text that could include tokenized URLs', (t) => {
  const log = t.mock.method(console, 'error', () => {});
  passwordResetController.logEmailDeliveryFailure(Object.assign(
    new Error(`failed for https://orbit.example/reset-password?token=${RESET_TOKEN}`),
    { code: 'ESMTP', responseCode: 451 }
  ));
  const output = JSON.stringify(log.mock.calls[0].arguments);
  assert.match(output, /ESMTP/);
  assert.match(output, /451/);
  assert.doesNotMatch(output, new RegExp(RESET_TOKEN));
  assert.doesNotMatch(output, /orbit\.example/);
});

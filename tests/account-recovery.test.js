const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const express = require('express');
const session = require('express-session');
const request = require('supertest');
const authRoutes = require('../routes/auth.routes');
const adminRoutes = require('../routes/admin.routes');
const { pool } = require('../config/database');
const { csrfProtection, attachCsrfToken, handleCsrfError } = require('../middleware/csrf');
const renderPage = require('../middleware/render-page');
const accountRecoveryService = require('../services/account-recovery.service');
const auditService = require('../services/audit.service');
const { hashPassword, verifyPassword } = require('../utils/password');

const root = path.join(__dirname, '..');
const PASSWORD_HASH = hashPassword('CurrentPass123');

function createRecoveryFixture(t, options = {}) {
  const state = {
    account: {
      id: 41,
      student_id: 'CSPC-2026-041',
      account_status: 'active',
      role: 'student',
      first_name: 'Avery',
      middle_name: null,
      last_name: 'Student',
      email: 'avery@example.test',
      password_hash: null,
    },
    requests: [],
    passwordResetTokens: [{ user_id: 41, used_at: null }],
    sessions: [{ userId: 41 }],
    auditEntries: [],
    passwordUpdates: 0,
    nextRequestId: 1,
    commitVersion: 0,
    failPasswordUpdate: false,
    failAudit: false,
    ...options,
  };
  const locks = new Map();

  function lockKey(key) {
    let lock = locks.get(key);
    if (!lock) {
      lock = { busy: false, waiters: [] };
      locks.set(key, lock);
    }
    return new Promise((resolve) => {
      if (!lock.busy) {
        lock.busy = true;
        resolve();
      } else {
        lock.waiters.push(resolve);
      }
    });
  }

  function createConnection() {
    const heldLocks = [];
    let transactionSnapshot = null;
    let transactionVersion = null;
    let transactionOpen = false;

    async function acquire(key) {
      await lockKey(key);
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

    function findRequest(id) {
      return state.requests.find((item) => String(item.id) === String(id));
    }

    function accountForStudentNumber(studentNumber) {
      return state.account
        && state.account.student_id === studentNumber
        && state.account.account_status === 'active'
        && state.account.role === 'student'
        ? state.account
        : null;
    }

    return {
      async beginTransaction() {
        transactionOpen = true;
        transactionSnapshot = structuredClone(state);
        transactionVersion = state.commitVersion;
      },
      async commit() {
        state.commitVersion += 1;
        transactionOpen = false;
        transactionSnapshot = null;
        releaseLocks();
      },
      async rollback() {
        if (transactionOpen && transactionVersion === state.commitVersion) {
          Object.assign(state, transactionSnapshot);
        }
        transactionOpen = false;
        releaseLocks();
      },
      release() {
        if (transactionOpen) releaseLocks();
      },
      async execute(sql, params = []) {
        const query = sql.replace(/\s+/g, ' ').trim();

        if (query.includes('FROM users u') && query.includes('u.student_id = ?')) {
          const account = accountForStudentNumber(params[0]);
          if (!account) return [[], []];
          await acquire(`user:${account.id}`);
          const current = accountForStudentNumber(params[0]);
          return [current ? [{ id: current.id }] : [], []];
        }

        if (query.startsWith('SELECT recovery_reference FROM account_recovery_requests')) {
          const existing = state.requests.find((item) => (
            item.student_number_snapshot === params[0]
            && ['pending_verification', 'approved'].includes(item.status)
          ));
          return [existing ? [{ recovery_reference: existing.recovery_reference }] : [], []];
        }

        if (query.startsWith('INSERT INTO account_recovery_requests')) {
          const [reference, studentNumber, requesterName, submittedEmail, userId, reason] = params;
          if (state.requests.some((item) => (
            item.student_number_snapshot === studentNumber
            && ['pending_verification', 'approved'].includes(item.status)
          ))) {
            const duplicate = new Error('Duplicate open request');
            duplicate.code = 'ER_DUP_ENTRY';
            throw duplicate;
          }
          const id = state.nextRequestId++;
          state.requests.push({
            id,
            recovery_reference: reference,
            student_number_snapshot: studentNumber,
            requester_name: requesterName,
            submitted_email: submittedEmail,
            user_id: userId,
            request_reason: reason,
            status: 'pending_verification',
            verification_method: null,
            authorization_hash: null,
            authorization_expires_at: null,
            authorization_used_at: null,
            rejection_reason: null,
            created_at: Date.now(),
          });
          return [{ insertId: id, affectedRows: 1 }, []];
        }

        if (query.startsWith('SELECT id, user_id, student_number_snapshot, status FROM account_recovery_requests')) {
          const initial = findRequest(params[0]);
          if (!initial) return [[], []];
          await acquire(`request:${initial.id}`);
          const current = findRequest(params[0]);
          return [current ? [{
            id: current.id,
            user_id: current.user_id,
            student_number_snapshot: current.student_number_snapshot,
            status: current.status,
          }] : [], []];
        }

        if (query.startsWith('SELECT id, status FROM account_recovery_requests')) {
          const initial = findRequest(params[0]);
          if (!initial) return [[], []];
          await acquire(`request:${initial.id}`);
          const current = findRequest(params[0]);
          return [current ? [{ id: current.id, status: current.status }] : [], []];
        }

        if (query.startsWith('SELECT r.id, r.user_id, u.password_hash')) {
          const initial = state.requests.find((item) => item.authorization_hash === params[0]);
          if (!initial) return [[], []];
          await acquire(`request:${initial.id}`);
          await acquire(`user:${initial.user_id}`);
          const current = state.requests.find((item) => item.id === initial.id);
          const account = state.account;
          const valid = current
            && account
            && String(current.user_id) === String(account.id)
            && account.account_status === 'active'
            && current.status === 'approved'
            && current.authorization_used_at === null
            && current.authorization_expires_at > Date.now();
          return [valid ? [{
            id: current.id,
            user_id: current.user_id,
            password_hash: account.password_hash,
          }] : [], []];
        }

        if (query.startsWith('UPDATE account_recovery_requests SET user_id = ?')) {
          const [userId, method, verifiedBy, authorizationHash, issuedBy, reviewedBy, requestId] = params;
          const row = findRequest(requestId);
          if (row) Object.assign(row, {
            user_id: userId,
            status: 'approved',
            verification_method: method,
            verified_by_user_id: verifiedBy,
            verified_at: Date.now(),
            approved_at: row.approved_at || Date.now(),
            authorization_hash: authorizationHash,
            authorization_expires_at: Date.now() + 24 * 60 * 60 * 1000,
            authorization_used_at: null,
            issued_by_user_id: issuedBy,
            issued_at: Date.now(),
            reviewed_by_user_id: reviewedBy,
            reviewed_at: Date.now(),
            rejection_reason: null,
          });
          return [{ affectedRows: row ? 1 : 0 }, []];
        }

        if (query.startsWith("UPDATE account_recovery_requests SET status = 'rejected'")) {
          const [reason, reviewedBy, requestId] = params;
          const row = findRequest(requestId);
          if (row) Object.assign(row, {
            status: 'rejected',
            rejection_reason: reason,
            reviewed_by_user_id: reviewedBy,
            reviewed_at: Date.now(),
            authorization_hash: null,
            authorization_expires_at: null,
            authorization_used_at: null,
          });
          return [{ affectedRows: row ? 1 : 0 }, []];
        }

        if (query.startsWith('UPDATE users SET password_hash')) {
          if (state.failPasswordUpdate) return [{ affectedRows: 0 }, []];
          const [passwordHash, userId] = params;
          if (!state.account || String(state.account.id) !== String(userId) || state.account.account_status !== 'active') {
            return [{ affectedRows: 0 }, []];
          }
          state.account.password_hash = passwordHash;
          state.passwordUpdates += 1;
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith("UPDATE account_recovery_requests SET status = 'completed'")) {
          const [requestId] = params;
          const row = findRequest(requestId);
          if (!row || row.status !== 'approved' || row.authorization_used_at !== null) {
            return [{ affectedRows: 0 }, []];
          }
          Object.assign(row, {
            status: 'completed',
            authorization_used_at: Date.now(),
            completed_at: Date.now(),
          });
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('UPDATE password_reset_tokens SET used_at')) {
          state.passwordResetTokens.forEach((token) => {
            if (String(token.user_id) === String(params[0]) && token.used_at === null) token.used_at = Date.now();
          });
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('DELETE FROM sessions')) {
          const userId = String(params[0]);
          state.sessions = state.sessions.filter((storedSession) => String(storedSession.userId) !== userId);
          return [{ affectedRows: 1 }, []];
        }

        if (query.startsWith('INSERT INTO audit_logs')) {
          if (state.failAudit) throw new Error('Simulated audit failure');
          state.auditEntries.push(params);
          return [{ insertId: state.auditEntries.length, affectedRows: 1 }, []];
        }

        throw new Error(`Unexpected recovery SQL: ${query}`);
      },
    };
  }

  async function poolExecute(sql, params = []) {
    const query = sql.replace(/\s+/g, ' ').trim();
    if (query.startsWith('SELECT recovery_reference FROM account_recovery_requests')) {
      const row = state.requests.find((item) => (
        item.student_number_snapshot === params[0]
        && ['pending_verification', 'approved'].includes(item.status)
      ));
      return [row ? [{ recovery_reference: row.recovery_reference }] : [], []];
    }
    if (query.startsWith('SELECT CASE') && query.includes('FROM account_recovery_requests')) {
      const row = state.requests.find((item) => (
        item.student_number_snapshot === params[0]
        && item.recovery_reference === params[1]
      ));
      if (!row) return [[], []];
      return [[{
        status: row.status === 'approved' && row.authorization_expires_at <= Date.now()
          ? 'expired'
          : row.status,
      }], []];
    }
    if (query.startsWith('SELECT r.id') && query.includes('authorization_hash = ?')) {
      const row = state.requests.find((item) => item.authorization_hash === params[0]);
      const valid = row
        && state.account
        && String(row.user_id) === String(state.account.id)
        && state.account.account_status === 'active'
        && row.status === 'approved'
        && row.authorization_used_at === null
        && row.authorization_expires_at > Date.now();
      return [valid ? [{ id: row.id }] : [], []];
    }
    if (query.startsWith('SELECT r.id') && query.includes('WHERE r.id = ?')) {
      const row = state.requests.find((item) => String(item.id) === String(params[0]));
      if (!row) return [[], []];
      const account = state.account && String(state.account.id) === String(row.user_id) ? state.account : null;
      return [[{
        ...row,
        authorization_expires_at: row.authorization_expires_at,
        first_name: account?.first_name || null,
        middle_name: account?.middle_name || null,
        last_name: account?.last_name || null,
        account_user_id: account?.id || null,
        account_email: account?.email || null,
        account_status: account?.account_status || null,
      }], []];
    }
    if (query.startsWith('SELECT COUNT(*) AS total FROM account_recovery_requests')) {
      return [[{ total: state.requests.length }], []];
    }
    if (query.startsWith('SELECT r.id') && query.includes('ORDER BY')) {
      const start = params[1] || 0;
      const end = start + (params[0] || 50);
      return [state.requests.slice(start, end).map((row) => ({
        ...row,
        first_name: state.account?.id === row.user_id ? state.account.first_name : null,
        middle_name: state.account?.id === row.user_id ? state.account.middle_name : null,
        last_name: state.account?.id === row.user_id ? state.account.last_name : null,
        account_email: state.account?.id === row.user_id ? state.account.email : null,
        account_status: state.account?.id === row.user_id ? state.account.account_status : null,
      })), []];
    }
    if (query.startsWith('INSERT INTO audit_logs')) {
      if (state.failAudit) throw new Error('Simulated audit failure');
      state.auditEntries.push(params);
      return [{ insertId: state.auditEntries.length, affectedRows: 1 }, []];
    }
    throw new Error(`Unexpected recovery pool SQL: ${query}`);
  }

  t.mock.method(pool, 'getConnection', async () => createConnection());
  t.mock.method(pool, 'execute', poolExecute);
  return state;
}

function createApp(currentUser = null) {
  const app = express();
  app.set('trust proxy', 1);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'account-recovery-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, _res, next) => {
    if (currentUser) req.currentUser = currentUser;
    next();
  });
  app.use(renderPage);
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__csrf', (_req, res) => res.send('ready'));
  app.use(authRoutes);
  app.use('/admin', adminRoutes);
  app.use(handleCsrfError);
  app.use((error, _req, res, _next) => {
    res.status(500).send(error.message);
  });
  return app;
}

async function getCsrfToken(client, url, ip = '198.51.100.80') {
  const page = await client.get(url).set('X-Forwarded-For', ip).expect(200);
  const match = page.text.match(/name="_csrf" value="([^"]+)"/);
  assert.ok(match, `expected a CSRF token in ${url}`);
  return match[1];
}

async function createRequest(state) {
  return accountRecoveryService.createRecoveryRequest({
    studentNumber: state.account.student_id,
    requesterName: 'Avery Student',
    submittedEmail: 'avery-reachable@example.test',
    reason: 'I cannot access my registered email account.',
  });
}

async function approveRequest(state, requestId = 1) {
  return accountRecoveryService.approveRecoveryRequest({
    requestId,
    actorUserId: 9,
    verificationMethod: 'in_person_student_id',
    identityVerified: true,
    ipAddress: '198.51.100.81',
  });
}

test('forgot-password offers both recovery methods and new public pages render no-store forms', async () => {
  const app = createApp();
  const client = request.agent(app);
  const forgot = await client.get('/forgot-password').expect(200);
  assert.match(forgot.text, /1\. Reset using your registered Gmail/);
  assert.match(forgot.text, /2\. Request ICTU-assisted recovery/);
  assert.match(forgot.text, /action="\/forgot-password"/);
  assert.match(forgot.text, /href="\/account-recovery\/request"/);

  const recoveryRequest = await client.get('/account-recovery/request').expect(200);
  assert.match(recoveryRequest.text, /In-Person Verification Required/);
  assert.match(recoveryRequest.text, /name="studentNumber"/);
  assert.match(recoveryRequest.headers['cache-control'], /no-store/);

  const status = await client.get('/account-recovery/status').expect(200);
  assert.match(status.text, /name="reference"/);
  assert.match(status.headers['cache-control'], /no-store/);

  const reset = await client.get('/account-recovery/reset').expect(200);
  assert.match(reset.text, /name="authorizationCode"/);
  assert.match(reset.headers['referrer-policy'], /no-referrer/);
});

test('public request creates one pending record, returns a non-authorizing reference, and allows status lookup', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  const app = createApp();
  const client = request.agent(app);
  const csrfToken = await getCsrfToken(client, '/account-recovery/request');
  const submitted = await client
    .post('/account-recovery/request')
    .type('form')
    .send({
      _csrf: csrfToken,
      studentNumber: state.account.student_id,
      requesterName: 'Avery Student',
      email: 'Avery.Reachable@example.test',
      reason: 'I cannot access my registered email account.',
    })
    .expect(200);

  const reference = submitted.text.match(/<code>(ICTU-\d{4}-[A-F0-9]{32})<\/code>/)?.[1];
  assert.ok(reference);
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].status, 'pending_verification');
  assert.equal(state.requests[0].submitted_email, 'avery.reachable@example.test');
  assert.equal(state.requests[0].user_id, state.account.id);
  assert.equal(state.requests[0].authorization_hash, null);
  assert.doesNotMatch(JSON.stringify(state.auditEntries), /avery\.reachable|registered email account/);
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(reference), false);

  const duplicate = await client
    .post('/account-recovery/request')
    .type('form')
    .send({
      _csrf: csrfToken,
      studentNumber: state.account.student_id,
      requesterName: 'Avery Student',
      email: 'avery.reachable@example.test',
      reason: 'I cannot access my registered email account.',
    })
    .expect(200);
  assert.equal(state.requests.length, 1);
  assert.match(duplicate.text, new RegExp(reference));
  assert.doesNotMatch(duplicate.text, /An open request already exists/);

  const statusToken = await getCsrfToken(client, '/account-recovery/status');
  const status = await client
    .post('/account-recovery/status')
    .type('form')
    .send({ _csrf: statusToken, studentNumber: state.account.student_id, reference })
    .expect(200);
  assert.match(status.text, /Pending in-person identity verification/);
  assert.doesNotMatch(status.text, /authorizationCode/);

  const unknown = await client
    .post('/account-recovery/status')
    .type('form')
    .send({ _csrf: statusToken, studentNumber: state.account.student_id, reference: `ICTU-2026-${'F'.repeat(32)}` })
    .expect(200);
  assert.match(unknown.text, /If the student number and reference match a request/);
  assert.doesNotMatch(unknown.text, /Pending in-person identity verification/);
});

test('public recovery request validates fields and requires CSRF protection', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  const app = createApp();
  const client = request.agent(app);
  await client
    .post('/account-recovery/request')
    .type('form')
    .send({ studentNumber: state.account.student_id })
    .expect(403);

  const csrfToken = await getCsrfToken(client, '/account-recovery/request', '198.51.100.82');
  const invalid = await client
    .post('/account-recovery/request')
    .set('X-Forwarded-For', '198.51.100.82')
    .type('form')
    .send({ _csrf: csrfToken, studentNumber: '', requesterName: '', email: 'wrong', reason: '' })
    .expect(400);
  assert.match(invalid.text, /Enter a valid student number/);
  assert.match(invalid.text, /Enter a valid email address/);
  assert.equal(state.requests.length, 0);
});

test('only an authorized System Admin can review, verify, and issue a one-time authorization', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const studentApp = createApp({ id: 7, accountStatus: 'active', roles: ['student'] });
  await request(studentApp).get('/admin/account-recovery').expect(403);

  const adminApp = createApp({ id: 9, accountStatus: 'active', roles: ['system_admin'] });
  const client = request.agent(adminApp);
  const list = await client.get('/admin/account-recovery').expect(200);
  assert.match(list.text, /ICTU-Assisted Password Recovery/);
  assert.match(list.text, /Avery Student/);
  assert.match(list.text, /<th scope="col">Matched Account<\/th>[\s\S]*?<th scope="col">Status<\/th>/);
  assert.match(list.text, /Pending Verification/);
  assert.match(list.text, /data-copy-recovery-reference="[^"]+"/);
  assert.match(list.text, /Copy full reference/);
  assert.match(list.text, /Showing 1–1 of 1/);
  assert.match(list.text, /Rows per page/);
  assert.match(list.text, /<table class="data-table account-recovery__table" data-adaptive-pagination="off">/);
  assert.equal((list.text.match(/data-recovery-page-size-form/g) || []).length, 1);
  assert.equal((list.text.match(/class="account-recovery__page-navigation"/g) || []).length, 1);
  assert.equal((list.text.match(/aria-label="Previous page"/g) || []).length, 1);
  assert.equal((list.text.match(/aria-label="Next page"/g) || []).length, 1);
  assert.match(list.text, /class="account-recovery__actions-cell"/);
  assert.match(list.text, /\/css\/admin-account-recovery\.css/);
  assert.match(list.text, /\/js\/admin-account-recovery\.js/);
  assert.match(list.headers['cache-control'], /no-store/);
  const selectedSize = await client.get('/admin/account-recovery?pageSize=10').expect(200);
  assert.match(selectedSize.text, /<option value="10" selected>10<\/option>/);
  const detail = await client.get('/admin/account-recovery/1').expect(200);
  assert.match(detail.text, /Verify the requester in person/);
  assert.match(detail.text, /account-recovery-detail__metadata/);
  assert.doesNotMatch(detail.text, /Matched Active Account|No matching active student account/);
  assert.match(detail.text, /Requester Name[\s\S]*?Student Number[\s\S]*?Submitted Email[\s\S]*?Submitted[\s\S]*?Request Reason/);
  assert.match(detail.text, /Approve Verification/);
  assert.match(detail.text, /Reject Request/);
  assert.match(detail.text, /In-Person Verification Required/);
  assert.match(detail.text, /data-recovery-approve-submit disabled/);
  assert.match(detail.text, /name="rejectionReason" rows="3"/);
  assert.match(detail.text, /\/css\/admin-account-recovery\.css/);
  assert.match(detail.text, /\/js\/admin-account-recovery\.js/);
  const csrfToken = detail.text.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken);

  const unconfirmed = await client
    .post('/admin/account-recovery/1/approve')
    .type('form')
    .send({ _csrf: csrfToken, verificationMethod: 'in_person_student_id' })
    .expect(400);
  assert.match(unconfirmed.text, /Confirm that the requester was verified in person/);
  assert.equal(state.requests[0].authorization_hash, null);

  const issued = await client
    .post('/admin/account-recovery/1/approve')
    .type('form')
    .send({
      _csrf: csrfToken,
      confirmIdentity: 'yes',
      verificationMethod: 'in_person_student_id',
    })
    .expect(200);
  const code = issued.text.match(/class="auth-recovery__reference"><code>([a-f0-9]{64})<\/code>/)?.[1];
  assert.ok(code);
  assert.equal(state.requests[0].status, 'approved');
  assert.equal(state.requests[0].authorization_hash, accountRecoveryService.hashRecoveryCode(code));
  assert.notEqual(state.requests[0].authorization_hash, code);
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(code), true);
  assert.ok(state.auditEntries.some((entry) => entry[1] === 'auth.account_recovery.identity_verified'));
  assert.ok(state.auditEntries.some((entry) => entry[1] === 'auth.account_recovery.approved'));
  assert.doesNotMatch(JSON.stringify(state.auditEntries), new RegExp(code));

  const reissued = await client
    .post('/admin/account-recovery/1/approve')
    .type('form')
    .send({
      _csrf: csrfToken,
      confirmIdentity: 'yes',
      verificationMethod: 'in_person_student_id',
    })
    .expect(200);
  const replacementCode = reissued.text.match(/class="auth-recovery__reference"><code>([a-f0-9]{64})<\/code>/)?.[1];
  assert.ok(replacementCode);
  assert.notEqual(replacementCode, code);
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(code), false);
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(replacementCode), true);
  assert.ok(state.auditEntries.some((entry) => entry[1] === 'auth.account_recovery.authorization_reissued'));
});

test('table copy action copies the complete reference and reports success through OrbitAlerts', async () => {
  const script = fs.readFileSync(path.join(root, 'public', 'js', 'admin-account-recovery.js'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'admin-account-recovery.css'), 'utf8');
  assert.match(styles, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(styles, /\.account-recovery__status--pending_verification[\s\S]*?#fffbeb[\s\S]*?#b45309/);
  assert.match(styles, /table-layout: fixed/);
  assert.match(styles, /overflow-x: auto/);
  const listeners = {};
  const copied = [];
  const submitted = { count: 0 };
  const checkboxListeners = {};
  const elements = [];

  function makeElement(tagName) {
    const element = {
      tagName,
      className: '',
      attributes: {},
      children: [],
      textContent: '',
      style: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      append(child) {
        this.children.push(child);
      },
      replaceChildren(...children) {
        this.children = children;
      },
      addEventListener(name, callback) {
        this.listeners = this.listeners || {};
        this.listeners[name] = callback;
      },
      select() {},
      remove() {},
    };
    elements.push(element);
    return element;
  }

  const select = makeElement('select');
  const pageSizeForm = {
    querySelector: () => select,
    requestSubmit: () => { submitted.count += 1; },
  };
  const approveButton = { disabled: false };
  const checkbox = {
    checked: false,
    form: { querySelector: () => approveButton },
    addEventListener: (name, callback) => { checkboxListeners[name] = callback; },
  };
  const feedback = makeElement('feedback');
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-recovery-page-size-form]') return [pageSizeForm];
      if (selector === '[data-recovery-identity-confirmation]') return [checkbox];
      return [];
    },
    querySelector(selector) {
      return selector === '[data-recovery-copy-feedback]' ? feedback : null;
    },
    createElement: makeElement,
    addEventListener(name, callback) {
      listeners[name] = callback;
    },
    body: { append() {} },
  };
  const window = {
    OrbitAlerts: {
      enhance(element) {
        element.enhanced = true;
      },
    },
  };
  vm.runInNewContext(script, {
    document,
    navigator: {
      clipboard: {
        async writeText(value) {
          copied.push(value);
        },
      },
    },
    window,
  });

  assert.equal(approveButton.disabled, true);
  checkbox.checked = true;
  checkboxListeners.change();
  assert.equal(approveButton.disabled, false);
  select.listeners.change();
  assert.equal(submitted.count, 1);

  const fullReference = 'ICTU-2026-335BA277B2A62506B244968892136394';
  const button = { getAttribute: () => fullReference };
  await listeners.click({ target: { closest: () => button } });
  assert.deepEqual(copied, [fullReference]);
  assert.equal(feedback.children[0].children[0].textContent, 'Recovery reference copied.');
  assert.equal(feedback.children[0].enhanced, true);
});

test('a request without a matching account cannot be linked or used to reset an account', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  const requestedStudentNumber = 'CSPC-2026-UNKNOWN';
  const result = await accountRecoveryService.createRecoveryRequest({
    studentNumber: requestedStudentNumber,
    requesterName: 'Unmatched Person',
    submittedEmail: 'unmatched@example.test',
    reason: 'I cannot access my registered email account.',
  });
  assert.equal(state.requests.length, 1);
  assert.equal(state.requests[0].user_id, null);
  await assert.rejects(
    accountRecoveryService.approveRecoveryRequest({
      requestId: 1,
      actorUserId: 9,
      verificationMethod: 'in_person_student_id',
      identityVerified: true,
    }),
    (error) => error.code === 'STUDENT_ACCOUNT_UNAVAILABLE'
  );
  assert.equal(await accountRecoveryService.getPublicRequestStatus(requestedStudentNumber, result.reference).then((row) => row.status), 'pending_verification');
  assert.equal(state.requests[0].authorization_hash, null);
});

test('approval cannot link a missing, inactive, or non-student account', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  state.account.account_status = 'suspended';
  await assert.rejects(
    accountRecoveryService.approveRecoveryRequest({
      requestId: 1,
      actorUserId: 9,
      verificationMethod: 'in_person_student_id',
      identityVerified: true,
    }),
    (error) => error.code === 'STUDENT_ACCOUNT_UNAVAILABLE' && error.status === 409
  );
  assert.equal(state.requests[0].authorization_hash, null);
});

test('rejection invalidates an issued authorization and does not copy staff notes into audit details', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const { code } = await approveRequest(state);
  const reason = 'The requester could not verify the claimed account in person.';
  await accountRecoveryService.rejectRecoveryRequest({
    requestId: 1,
    actorUserId: 9,
    reason,
    ipAddress: '198.51.100.83',
  });
  assert.equal(state.requests[0].status, 'rejected');
  assert.equal(state.requests[0].authorization_hash, null);
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(code), false);
  assert.doesNotMatch(JSON.stringify(state.auditEntries), new RegExp(reason));
  assert.ok(state.auditEntries.some((entry) => entry[1] === 'auth.account_recovery.rejected'));
});

test('successful recovery is transactional, invalidates sessions and Gmail tokens, and consumes the code once', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const { code } = await approveRequest(state);

  await accountRecoveryService.completeAccountRecovery({
    code,
    newPassword: 'ChangedPass456',
    confirmPassword: 'ChangedPass456',
  }, { ipAddress: '198.51.100.84' });
  assert.equal(state.requests[0].status, 'completed');
  assert.notEqual(state.account.password_hash, await PASSWORD_HASH);
  assert.equal(await verifyPassword('ChangedPass456', state.account.password_hash), true);
  assert.equal(state.sessions.length, 0);
  assert.ok(state.passwordResetTokens.every((token) => token.used_at !== null));
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(code), false);
  assert.ok(state.auditEntries.some((entry) => entry[1] === 'auth.account_recovery.completed'));
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'AnotherPass789',
      confirmPassword: 'AnotherPass789',
    }),
    (error) => error.code === 'INVALID_AUTHORIZATION'
  );
});

test('expired, incorrect, unchanged, and invalid passwords cannot consume authorization', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const { code } = await approveRequest(state);

  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid('0'.repeat(64)), false);
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'short',
      confirmPassword: 'short',
    }),
    (error) => error.code === 'INVALID_PASSWORD'
  );
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'ValidPassword234',
      confirmPassword: 'DifferentPassword345',
    }),
    (error) => error.code === 'PASSWORD_MISMATCH'
  );
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'CurrentPass123',
      confirmPassword: 'CurrentPass123',
    }),
    (error) => error.code === 'PASSWORD_UNCHANGED'
  );
  assert.equal(state.requests[0].status, 'approved');

  state.requests[0].authorization_expires_at = Date.now() - 1;
  assert.equal(await accountRecoveryService.isRecoveryAuthorizationValid(code), false);
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'NewPassword234',
      confirmPassword: 'NewPassword234',
    }),
    (error) => error.code === 'INVALID_AUTHORIZATION'
  );
  assert.equal(state.requests[0].status, 'approved');
  assert.equal(state.passwordUpdates, 0);
});

test('concurrent reset attempts consume the authorization at most once', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const { code } = await approveRequest(state);
  const outcomes = await Promise.allSettled([
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'ConcurrentPass234',
      confirmPassword: 'ConcurrentPass234',
    }),
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'ConcurrentPass345',
      confirmPassword: 'ConcurrentPass345',
    }),
  ]);
  assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(state.passwordUpdates, 1);
  assert.equal(state.requests[0].status, 'completed');
  assert.equal(state.auditEntries.filter((entry) => entry[1] === 'auth.account_recovery.completed').length, 1);
});

test('audit failure rolls back the password, request status, sessions, and token invalidation', async (t) => {
  const state = createRecoveryFixture(t);
  state.account.password_hash = await PASSWORD_HASH;
  await createRequest(state);
  const { code } = await approveRequest(state);
  const oldPasswordHash = state.account.password_hash;
  state.failAudit = true;
  await assert.rejects(
    accountRecoveryService.completeAccountRecovery({
      code,
      newPassword: 'RollbackPass456',
      confirmPassword: 'RollbackPass456',
    }),
    /Simulated audit failure/
  );
  assert.equal(state.account.password_hash, oldPasswordHash);
  assert.equal(state.requests[0].status, 'approved');
  assert.equal(state.sessions.length, 1);
  assert.equal(state.passwordResetTokens[0].used_at, null);
  assert.equal(state.passwordUpdates, 0);
});

test('schema and audit sanitizer retain hashes only and migration has preserved account references', async () => {
  const migration = fs.readFileSync(path.join(root, 'database', 'migrations', '070_ictu_assisted_account_recovery.sql'), 'utf8');
  const schema = fs.readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8');
  const hostingerSchema = fs.readFileSync(path.join(root, 'database', 'hostinger-schema.sql'), 'utf8');
  for (const source of [migration, schema, hostingerSchema]) {
    assert.match(source, /authorization_hash/);
    assert.match(source, /authorization_expires_at/);
    assert.match(source, /ON DELETE SET NULL/);
    assert.match(source, /uq_account_recovery_open_student/);
  }
  assert.equal(auditService.sanitizeAuditDetails({
    authorizationCode: 'a'.repeat(64),
    recovery_code: 'b'.repeat(64),
    allowed: 'retained',
  }).allowed, 'retained');
  assert.deepEqual(Object.keys(auditService.sanitizeAuditDetails({
    authorizationCode: 'a'.repeat(64),
    recovery_code: 'b'.repeat(64),
    allowed: 'retained',
  })), ['allowed']);
});

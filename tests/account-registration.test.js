const assert = require('node:assert/strict');
const ejs = require('ejs');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const { createStudentUser } = require('../services/user.service');
const authController = require('../controllers/auth.controller');
const turnstileService = require('../services/turnstile.service');

test('password and Google student registrations are active and receive only the student role', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations') && sql.includes('is_college_department = 1')) {
        return [[{ id: 6, name: 'College of Computer Studies – Student Council' }], []];
      }
      if (sql.startsWith('INSERT INTO users')) return [{ insertId: 82 }, []];
      if (sql.includes("SELECT id FROM roles WHERE name = 'student'")) return [[{ id: 3 }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;

  try {
    const registrations = [
      { email: 'registrant@example.test', googleSubject: null },
      { email: 'google-registrant@example.test', googleSubject: 'verified-subject' },
    ];
    for (const registration of registrations) {
      const user = await createStudentUser({
        firstName: '  jUAN  pEDRO ',
        middleName: '  mARIA   sANTOS ',
        lastName: ' dELA   cRUZ ',
        email: registration.email,
        collegeDepartmentId: '6',
        passwordHash: 'test-hash',
        googleSubject: registration.googleSubject,
      });
      assert.equal(user.collegeDepartmentId, 6);
      assert.equal(user.accountStatus, 'active');
    }

    const inserts = statements.filter(({ sql }) => sql.startsWith('INSERT INTO users'));
    const roleAssignments = statements.filter(({ sql }) => sql.startsWith('INSERT INTO user_roles'));
    assert.equal(inserts.length, 2);
    for (const insert of inserts) {
      assert.match(insert.sql, /college_department_id,\s*google_subject,\s*google_profile_photo_url,\s*email_verified_at,\s*account_status\)\s*VALUES\s*\(\?,\s*\?,\s*\?,\s*\?,\s*\?,\s*\?,\s*\?,\s*\?,\s*\?,\s*IF\(\? IS NULL, NULL, CURRENT_TIMESTAMP\),\s*'active'\)/);
      assert.deepEqual(insert.params.slice(0, 3), ['Juan Pedro', 'Maria Santos', 'Dela Cruz']);
      assert.equal(insert.params[6], 6);
    }
    assert.equal(inserts[0].params[8], null);
    assert.equal(inserts[1].params[7], 'verified-subject');
    assert.deepEqual(roleAssignments.map(({ params }) => params), [[82, 3], [82, 3]]);
    assert.equal(committed, true);
    assert.equal(rolledBack, false);
    assert.equal(statements.some(({ sql }) => sql.startsWith('INSERT INTO user_permissions')), false);
    assert.equal(statements.some(({ sql }) => sql.startsWith('INSERT INTO organization_members')), false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('registration rolls back and creates no account when the selected College Department is inactive or missing', async () => {
  const originalGetConnection = pool.getConnection;
  const statements = [];
  let rolledBack = false;
  let committed = false;
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations') && sql.includes('is_college_department = 1')) {
        return [[], []];
      }
      throw new Error(`Unexpected query after empty department catalog: ${sql}`);
    },
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
  };
  pool.getConnection = async () => connection;

  try {
    await assert.rejects(
      createStudentUser({
        firstName: 'Test',
        lastName: 'Registrant',
        email: 'registrant@example.test',
        collegeDepartmentId: '6',
        passwordHash: 'test-hash',
      }),
      { code: 'INVALID_COLLEGE_DEPARTMENT' }
    );
    assert.equal(statements.some(({ sql }) => sql.startsWith('INSERT INTO users')), false);
    assert.equal(rolledBack, true);
    assert.equal(committed, false);
  } finally {
    pool.getConnection = originalGetConnection;
  }
});

test('registration submits the selected College Department ID through account creation', async (t) => {
  t.mock.method(turnstileService, 'verifyTurnstileToken', async () => true);
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations') && sql.includes('is_college_department = 1')) {
        return [[{ id: 6, name: 'College of Computer Studies – Student Council' }], []];
      }
      if (sql.startsWith('INSERT INTO users')) return [{ insertId: 83 }, []];
      if (sql.includes("SELECT id FROM roles WHERE name = 'student'")) return [[{ id: 3 }], []];
      return [{ affectedRows: 1 }, []];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  };
  pool.execute = async () => [[], []];
  pool.getConnection = async () => connection;

  try {
    let redirect;
    await authController.processRegister({
      body: {
        firstName: 'Jamie',
        middleName: '',
        lastName: 'Student',
        email: 'jamie@my.cspc.edu.ph',
        studentId: ' 2026-001 ',
        collegeDepartmentId: '6',
        password: 'StrongPass123',
        confirmPassword: 'StrongPass123',
        'cf-turnstile-response': 'test-token',
      },
      session: {},
      ip: '127.0.0.1',
    }, {
      redirect(location) {
        redirect = location;
      },
    }, (error) => { throw error; });

    const userInsert = statements.find(({ sql }) => sql.startsWith('INSERT INTO users'));
    assert.equal(redirect, '/login?registered=1');
    assert.equal(userInsert.params[1], null);
    assert.equal(userInsert.params[3], 'jamie@my.cspc.edu.ph');
    assert.equal(userInsert.params[4], '2026-001');
    assert.equal(userInsert.params[6], 6);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

test('registration rejects a missing or whitespace-only Student ID before account creation', async () => {
  for (const studentId of ['', '   \t ']) {
    let responseStatus;
    let rendered;
    await authController.processRegister({
      body: {
        firstName: 'Jamie',
        lastName: 'Student',
        email: 'jamie@my.cspc.edu.ph',
        studentId,
        collegeDepartmentId: '6',
        password: 'StrongPass123',
        confirmPassword: 'StrongPass123',
      },
      session: {},
    }, {
      status(code) { responseStatus = code; return this; },
      renderPage(view, locals) { rendered = { view, locals }; },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 400);
    assert.equal(rendered.view, 'pages/auth/register');
    assert.equal(rendered.locals.errors.studentId, 'Student ID is required.');
  }
});

test('registration rejects an already registered Student ID before account creation', async (t) => {
  t.mock.method(turnstileService, 'verifyTurnstileToken', async () => true);
  let connectionAttempts = 0;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.startsWith('SELECT * FROM users WHERE email = ?')) return [[], []];
    if (sql.startsWith('SELECT * FROM users WHERE student_id = ?')) {
      return [[{ id: 12, student_id: params[0] }], []];
    }
    return [[], []];
  });
  t.mock.method(pool, 'getConnection', async () => {
    connectionAttempts += 1;
    throw new Error('A duplicate Student ID must not create another account.');
  });

  let responseStatus;
  let rendered;
  await authController.processRegister({
    body: {
      firstName: 'Jamie',
      lastName: 'Student',
      email: 'jamie@my.cspc.edu.ph',
      studentId: '2026-001',
      collegeDepartmentId: '6',
      password: 'StrongPass123',
      confirmPassword: 'StrongPass123',
      'cf-turnstile-response': 'test-token',
    },
    session: {},
  }, {
    status(code) { responseStatus = code; return this; },
    renderPage(view, locals) { rendered = { view, locals }; },
  }, (error) => { throw error; });

  assert.equal(responseStatus, 409);
  assert.equal(rendered.view, 'pages/auth/register');
  assert.match(rendered.locals.errors.studentId, /already associated/);
  assert.equal(connectionAttempts, 0);
});

test('standard registration rejects non-CSPC email domains before account lookup', async (t) => {
  t.mock.method(pool, 'execute', async () => [[], []]);
  let connectionAttempts = 0;
  t.mock.method(pool, 'getConnection', async () => {
    connectionAttempts += 1;
    throw new Error('Invalid email submissions must not create an account.');
  });

  for (const email of ['jamie@example.com', 'jamie@cspc.edu.ph']) {
    let responseStatus;
    let rendered;
    await authController.processRegister({
      body: {
        firstName: 'Jamie',
        lastName: 'Student',
        email,
        collegeDepartmentId: '6',
        password: 'StrongPass123',
        confirmPassword: 'StrongPass123',
      },
      session: {},
    }, {
      status(code) { responseStatus = code; return this; },
      renderPage(view, locals) { rendered = { view, locals }; },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 400);
    assert.equal(rendered.view, 'pages/auth/register');
    assert.match(rendered.locals.errors.email, /my\.cspc\.edu\.ph/);
  }
  assert.equal(connectionAttempts, 0);
});

test('registration keeps duplicate-email protection for the fixed CSPC domain', async (t) => {
  t.mock.method(turnstileService, 'verifyTurnstileToken', async () => true);
  let connectionAttempts = 0;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.startsWith('SELECT * FROM users WHERE email = ?')) {
      assert.equal(params[0], 'jamie@my.cspc.edu.ph');
      return [[{ id: 12, email: params[0] }], []];
    }
    return [[], []];
  });
  t.mock.method(pool, 'getConnection', async () => {
    connectionAttempts += 1;
    throw new Error('A duplicate email must not create another account.');
  });

  let responseStatus;
  let rendered;
  await authController.processRegister({
    body: {
      firstName: 'Jamie',
      lastName: 'Student',
      email: 'jamie@my.cspc.edu.ph',
      studentId: '2026-001',
      collegeDepartmentId: '6',
      password: 'StrongPass123',
      confirmPassword: 'StrongPass123',
      'cf-turnstile-response': 'test-token',
    },
    session: {},
  }, {
    status(code) { responseStatus = code; return this; },
    renderPage(view, locals) { rendered = { view, locals }; },
  }, (error) => { throw error; });

  assert.equal(responseStatus, 409);
  assert.equal(rendered.view, 'pages/auth/register');
  assert.equal(rendered.locals.values.email, 'jamie@my.cspc.edu.ph');
  assert.match(rendered.locals.errors.email, /already registered/);
  assert.equal(connectionAttempts, 0);
});

test('registration email renders as a prefix and fixed suffix in one input container', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'pages', 'auth', 'register.ejs');
  const html = await ejs.renderFile(viewPath, {
    errors: {},
    values: { email: 'jamie@my.cspc.edu.ph' },
    googleRegistration: false,
    collegeDepartments: [],
    csrfToken: 'test-token',
    turnstileConfigured: false,
    turnstileSiteKey: '',
  });
  const authFormScript = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth-form.js'), 'utf8');
  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'pages.css'), 'utf8');

  assert.match(html, /class="auth-register__email-control form-input"/);
  assert.match(html, /id="studentId"[\s\S]*?name="studentId"[\s\S]*?required[\s\S]*?maxlength="50"[\s\S]*?pattern="\.\*\\S\.\*"/);
  assert.match(html, /id="email-prefix"[\s\S]*?placeholder="Enter email prefix"[\s\S]*?value="jamie"/);
  assert.match(html, /class="auth-register__email-suffix">@my\.cspc\.edu\.ph<\/span>/);
  assert.match(html, /type="hidden"[\s\S]*?name="email"[\s\S]*?value="jamie@my\.cspc\.edu\.ph"/);
  assert.ok(html.includes('pattern="[^@\\s]+"'));
  assert.equal((html.match(/name="email"/g) || []).length, 1);
  assert.match(authFormScript, /prefixInput\.addEventListener\('input', syncCompleteEmail\)/);
  assert.match(authFormScript, /form\.addEventListener\('submit', syncCompleteEmail\)/);
  assert.match(styles, /\.auth-register__form \.auth-register__email-control:focus-within/);
  assert.match(styles, /\.auth-register__form \.auth-register__email-suffix[\s\S]*?white-space:\s*nowrap/);
});

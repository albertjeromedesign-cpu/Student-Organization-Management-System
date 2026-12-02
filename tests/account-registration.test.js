const assert = require('node:assert/strict');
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
        firstName: 'Test',
        lastName: 'Registrant',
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
        email: 'jamie@example.test',
        studentId: '2026-001',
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
    assert.equal(userInsert.params[6], 6);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  }
});

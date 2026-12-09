const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const authController = require('../controllers/auth.controller');
const studentProfileController = require('../controllers/student-profile.controller');
const { updateStudentProfile } = require('../services/student-profile.service');

async function renderEjs(view, locals) {
  const filePath = view === 'pages/auth/register'
    ? path.join(__dirname, '..', 'views', 'pages', 'auth', 'register.ejs')
    : path.join(__dirname, '..', 'views', 'student', 'profile.ejs');
  return require('ejs').renderFile(filePath, locals);
}

test('registration renders active department names as a required database-backed dropdown', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    assert.match(sql, /is_college_department = 1/);
    assert.doesNotMatch(sql, /join_eligibility|join_department_id/);
    assert.match(sql, /organization_status = 'active'/);
    return [[
      { id: 6, name: 'College of Arts and Sciences – College Student Council' },
      { id: 7, name: 'College of Computer Studies – Student Council' },
      { id: 8, name: 'College of Engineering and Architecture – College Student Council' },
      { id: 9, name: 'College of Health Sciences – Student Council' },
      { id: 10, name: 'College of Technological and Developmental Education – College Student Council' },
      { id: 11, name: 'College of Tourism, Hospitality and Business Management – College Student Council' },
    ], []];
  });

  let locals;
  await authController.showRegister({}, {
    status(code) {
      assert.equal(code, 200);
      return this;
    },
    renderPage(view, pageLocals) {
      assert.equal(view, 'pages/auth/register');
      locals = pageLocals;
    },
  }, (error) => { throw error; });

  const html = await renderEjs('pages/auth/register', {
    ...locals,
    csrfToken: 'test-token',
    errors: {},
    values: { collegeDepartmentId: '7' },
  });
  assert.match(html, /College Department/);
  assert.match(html, /<select id="collegeDepartmentId" name="collegeDepartmentId" class="form-input" required>/);
  assert.match(html, /College of Arts and Sciences/);
  assert.match(html, /College of Computer Studies/);
  assert.match(html, /College of Engineering and Architecture/);
  assert.match(html, /College of Health Sciences/);
  assert.match(html, /College of Technological and Developmental Education/);
  assert.match(html, /College of Tourism, Hospitality and Business Management/);
  assert.match(html, /<option value="7" selected>College of Computer Studies/);
  assert.doesNotMatch(html, /\b[A-Z]{2,}(?:-[A-Z]{2,})+\b/);
});

test('registration explains when no active College Departments are available', async (t) => {
  t.mock.method(pool, 'execute', async () => [[], []]);

  let locals;
  await authController.showRegister({}, {
    status(code) {
      assert.equal(code, 200);
      return this;
    },
    renderPage(view, pageLocals) {
      assert.equal(view, 'pages/auth/register');
      locals = pageLocals;
    },
  }, (error) => { throw error; });

  const html = await renderEjs('pages/auth/register', {
    ...locals,
    csrfToken: 'test-token',
    errors: {},
    values: {},
  });
  assert.match(html, /No College Departments are currently available/);
  assert.match(html, /Registration requires a College Department/);
  assert.match(html, /<select id="collegeDepartmentId" name="collegeDepartmentId" class="form-input" required>/);
  assert.doesNotMatch(html, /<option value="\d+"/);
});

test('registration forwards department catalog database errors to the application error handler', async (t) => {
  const databaseError = new Error('department catalog unavailable');
  t.mock.method(pool, 'execute', async () => {
    throw databaseError;
  });

  let forwardedError;
  await authController.showRegister({}, {}, (error) => {
    forwardedError = error;
  });
  assert.equal(forwardedError, databaseError);
});

test('profile displays the assigned department name on repeated page loads without changing it', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async (sql, params) => {
    queryCount += 1;
    assert.match(sql, /LEFT JOIN organizations department/);
    assert.match(sql, /department\.name AS college_department_organization_name/);
    assert.deepEqual(params, [19]);
    return [[{
      id: 19,
      first_name: 'Jamie',
      middle_name: null,
      last_name: 'Student',
      student_id: '2026-001',
      email: 'jamie@example.test',
      college_department_id: 6,
      college_department_name: 'School of Education',
      college_department_organization_name: 'College of Arts and Sciences – College Student Council',
    }], []];
  });

  let renderedLocals;
  const req = { currentUser: { id: 19, roles: ['student'] } };
  for (let i = 0; i < 2; i += 1) {
    await studentProfileController.showProfile(req, {
      renderPage(view, locals) {
        assert.equal(view, 'student/profile');
        renderedLocals = locals;
      },
    }, (error) => { throw error; });

    const html = await renderEjs('student/profile', {
      ...renderedLocals,
      csrfToken: 'test-token',
      errors: {},
    });
    assert.match(html, /value="College of Arts and Sciences" readonly/);
  }
  assert.equal(queryCount, 2);
});

test('profile uses the explicit unassigned fallback and profile updates cannot modify department assignments', async (t) => {
  let updateSql;
  let updateParams;
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('LEFT JOIN organizations department')) {
      return [[{
        id: 20,
        first_name: 'Alex',
        last_name: 'User',
        email: 'alex@example.test',
        college_department_id: null,
        college_department_name: null,
      }], []];
    }
    if (sql.startsWith('SELECT id FROM users WHERE student_id = ?')) return [[], []];
    if (sql.includes('UPDATE users')) {
      updateSql = sql;
      updateParams = params;
    }
    return [{ affectedRows: 1 }, []];
  });

  let renderedLocals;
  await studentProfileController.showProfile({ currentUser: { id: 20 } }, {
    renderPage(view, locals) {
      renderedLocals = locals;
    },
  }, (error) => { throw error; });

  const html = await renderEjs('student/profile', {
    ...renderedLocals,
    csrfToken: 'test-token',
    errors: {},
  });
  assert.match(html, /College Department Not Assigned/);
  assert.match(html, /<label for="studentId">Student ID <span class="required-mark" aria-hidden="true">\*<\/span><\/label>/);
  assert.match(html, /<input\s+id="studentId"[\s\S]*?name="studentId"[\s\S]*?maxlength="50"[\s\S]*?pattern="\.\*\\S\.\*"[\s\S]*?required/);

  await updateStudentProfile(20, {
    firstName: 'Alex',
    lastName: 'User',
    studentId: ' 2026-001 ',
  });
  assert.match(updateSql, /UPDATE users/);
  assert.doesNotMatch(updateSql, /college_department_id/);
  assert.equal(updateParams[3], '2026-001');

  await assert.rejects(
    updateStudentProfile(20, {
      firstName: 'Alex',
      lastName: 'User',
      studentId: '   ',
    }),
    (error) => {
      assert.equal(error.errors.studentId, 'Student ID is required.');
      return true;
    }
  );
  assert.equal(updateParams[3], '2026-001');
  assert.doesNotMatch(html, /Student ID \(optional\)/);
});

test('profile preserves an existing Student ID when an update omits that field', async (t) => {
  let updateParams;
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql === 'SELECT student_id FROM users WHERE id = ? LIMIT 1') {
      return [[{ student_id: '2026-001' }], []];
    }
    if (sql.startsWith('SELECT id FROM users WHERE student_id = ?')) return [[], []];
    if (sql.includes('UPDATE users')) {
      updateParams = params;
      return [{ affectedRows: 1 }, []];
    }
    return [[], []];
  });

  await updateStudentProfile(20, {
    firstName: 'Alex',
    lastName: 'User',
  });

  assert.equal(updateParams[3], '2026-001');
});

test('profile updates keep the existing Student ID uniqueness check', async (t) => {
  let updateAttempted = false;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.startsWith('SELECT id FROM users WHERE student_id = ?')) {
      return [[{ id: 21 }], []];
    }
    if (sql.includes('UPDATE users')) updateAttempted = true;
    return [[], []];
  });

  await assert.rejects(
    updateStudentProfile(20, {
      firstName: 'Alex',
      lastName: 'User',
      studentId: '2026-002',
    }),
    (error) => {
      assert.equal(error.statusCode, 409);
      assert.match(error.errors.studentId, /already registered/);
      return true;
    }
  );
  assert.equal(updateAttempted, false);
});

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
  t.mock.method(pool, 'execute', async (sql) => {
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
    if (sql.includes('UPDATE users')) updateSql = sql;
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

  await updateStudentProfile(20, {
    firstName: 'Alex',
    lastName: 'User',
    studentId: '',
  });
  assert.match(updateSql, /UPDATE users/);
  assert.doesNotMatch(updateSql, /college_department_id/);
});

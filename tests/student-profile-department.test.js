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
    assert.match(sql, /organization_type = 'college_council'/);
    assert.match(sql, /organization_status = 'active'/);
    return [[
      { id: 6, name: 'College of Arts and Sciences – College Student Council (CAS-CSC)' },
      { id: 7, name: 'College of Computer Studies – Student Council (CCS-SC)' },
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
  assert.match(html, /<option value="7" selected>College of Computer Studies/);
});

test('profile displays the assigned department name on repeated page loads without changing it', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async (sql, params) => {
    queryCount += 1;
    assert.match(sql, /LEFT JOIN organizations department/);
    assert.match(sql, /department\.name AS college_department_name/);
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
    assert.match(html, /value="School of Education" readonly/);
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

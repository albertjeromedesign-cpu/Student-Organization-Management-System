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
      { id: 6, organization_code: 'CAS-CSC', name: 'College of Arts and Sciences – College Student Council (CAS-CSC)' },
      { id: 7, organization_code: 'CCS-SC', name: 'College of Computer Studies – Student Council (CCS-SC)' },
      { id: 8, organization_code: 'CEA-CSC', name: 'College of Engineering and Architecture – College Student Council (CEA-CSC)' },
      { id: 9, organization_code: 'CHS-SC', name: 'College of Health Sciences – Student Council (CHS-SC)' },
      { id: 10, organization_code: 'CTDE-CSC', name: 'College of Technological and Developmental Education – College Student Council (CTDE-CSC)' },
      { id: 11, organization_code: 'CTHBM-CSC', name: 'College of Tourism, Hospitality and Business Management – College Student Council (CTHBM-CSC)' },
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
  assert.doesNotMatch(html, /CAS-CSC|CCS-SC|College Student Council|Student Council/);
});

test('profile displays the assigned department name on repeated page loads without changing it', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async (sql, params) => {
    queryCount += 1;
    assert.match(sql, /LEFT JOIN organizations department/);
    assert.match(sql, /department\.organization_code AS college_department_organization_code/);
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
      college_department_organization_code: 'CAS-CSC',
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

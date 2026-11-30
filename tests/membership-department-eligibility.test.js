const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const { processApply } = require('../controllers/membership-applications.controller');
const { submitApplication } = require('../services/membership-application.service');

function createApplicationConnection({
  organizationId = 6,
  organizationType = 'college_council',
  organizationCode = 'CAS-CSC',
  departmentId = 6,
  joinEligibility = organizationType === 'college_council' ? 'department_only' : 'all_students',
  joinDepartmentId = organizationId,
  departments,
  applicationsOpen = 1,
} = {}) {
  const writes = [];
  let committed = false;
  let rolledBack = false;
  const departmentRows = departments || [
    { id: organizationId, organization_code: organizationCode, name: 'College of Arts and Sciences' },
    ...(departmentId && Number(departmentId) !== Number(organizationId)
      ? [{ id: departmentId, organization_code: 'CCS-SC', name: 'College of Computer Studies' }]
      : []),
  ];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('FROM organizations WHERE id = ? FOR UPDATE')) {
        return [[{
          id: organizationId,
          name: 'Test Organization',
          organization_code: organizationType === 'college_council' ? organizationCode : 'SSC',
          join_eligibility: joinEligibility,
          join_department_id: joinDepartmentId,
          organization_status: 'active',
          membership_applications_open: applicationsOpen,
        }], []];
      }
      if (sql.includes('FROM users WHERE id = ? FOR UPDATE')) {
        return [[{ college_department_id: departmentId }], []];
      }
      if (sql.includes("FROM organizations") && sql.includes("organization_status = 'active'") && sql.includes('ORDER BY name')) {
        return [departmentRows, []];
      }
      if (sql.includes('SELECT id, membership_status, membership_role FROM organization_members')) return [[], []];
      if (sql.includes('SELECT id FROM membership_applications')) return [[], []];
      if (sql.includes('SELECT DISTINCT u.id')) return [[], []];
      if (sql.startsWith('INSERT INTO membership_applications')) {
        writes.push({ sql, params });
        return [{ insertId: 201 }, []];
      }
      if (sql.includes('INSERT INTO audit_logs') || sql.includes('INSERT INTO notifications')) {
        writes.push({ sql, params });
        return [{ insertId: writes.length + 500 }, []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  return {
    connection,
    writes,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

test('student can apply to the College Council matching their department', async (t) => {
  const fake = createApplicationConnection({ organizationId: 6, departmentId: 6 });
  t.mock.method(pool, 'getConnection', async () => fake.connection);
  const result = await submitApplication(6, 88, 'Please consider my application.');
  assert.equal(result.status, 'pending');
  assert.equal(fake.writes.filter((entry) => entry.sql.startsWith('INSERT INTO membership_applications')).length, 1);
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
});

test('CCS students can apply to the CCS council and CAS students can apply to the CAS council', async (t) => {
  const ccs = createApplicationConnection({
    organizationId: 5,
    organizationCode: 'CCS-SC',
    departmentId: 5,
    departmentCode: 'CCS-SC',
  });
  t.mock.method(pool, 'getConnection', async () => ccs.connection);
  assert.equal((await submitApplication(5, 88)).status, 'pending');

  const cas = createApplicationConnection({
    organizationId: 3,
    organizationCode: 'CAS-CSC',
    departmentId: 3,
    departmentCode: 'CAS-CSC',
  });
  t.mock.method(pool, 'getConnection', async () => cas.connection);
  assert.equal((await submitApplication(3, 88)).status, 'pending');
});

test('mismatched students cannot bypass department eligibility through the direct application endpoint', async (t) => {
  let fake = createApplicationConnection({ organizationId: 6, departmentId: 7 });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  const session = {};
  app.use((req, res, next) => {
    req.currentUser = { id: 88, roles: ['student'] };
    req.session = session;
    next();
  });
  app.post('/student/organizations/:id/apply', processApply);

  const response = await request(app)
    .post('/student/organizations/6/apply')
    .type('form')
    .send({ message: 'Bypass UI', joinDepartmentId: '6' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/student/organizations/6');
  assert.match(session.flash.message, /Only students from College of Arts and Sciences/);
  assert.equal(fake.writes.some((entry) => entry.sql.startsWith('INSERT INTO membership_applications')), false);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);

  fake = createApplicationConnection({ organizationId: 6, departmentId: null });
  await assert.rejects(
    submitApplication(6, 88),
    { name: 'ApplicationError', statusCode: 403 }
  );
  assert.equal(fake.writes.some((entry) => entry.sql.startsWith('INSERT INTO membership_applications')), false);
});

test('students from all six departments can apply to SSC regardless of department', async (t) => {
  const applications = [];
  let currentFake;
  t.mock.method(pool, 'getConnection', async () => {
    currentFake = createApplicationConnection({
      organizationId: 1,
      organizationType: 'central_council',
      departmentId: applications.length + 10,
      joinEligibility: 'all_students',
      joinDepartmentId: null,
    });
    applications.push(currentFake);
    return currentFake.connection;
  });

  for (let index = 0; index < 6; index += 1) {
    const result = await submitApplication(1, 88);
    assert.equal(result.status, 'pending');
  }

  assert.equal(applications.length, 6);
  assert.ok(applications.every((application) =>
    application.writes.some((entry) => entry.sql.startsWith('INSERT INTO membership_applications')) &&
    application.committed
  ));
});

test('All Students organizations accept students from other departments', async (t) => {
  const fake = createApplicationConnection({
    organizationId: 21,
    organizationType: 'student_organization',
    departmentId: 9,
    joinEligibility: 'all_students',
    joinDepartmentId: null,
  });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  const result = await submitApplication(21, 88);
  assert.equal(result.status, 'pending');
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
});

test('organization cards open public pages while application eligibility remains on organization details', async () => {
  const ejs = require('ejs');
  const detailTemplate = path.join(__dirname, '..', 'views', 'student', 'organization-detail.ejs');
  const cardTemplate = path.join(__dirname, '..', 'views', 'student', 'partials', 'organization-card.ejs');
  const council = {
    id: 6,
    organization_code: 'CAS-CSC',
    organization_type: 'college_council',
    join_eligibility: 'department_only',
    join_department_id: 6,
    join_department_name: 'College of Arts and Sciences',
    name: 'CAS Council',
    description: 'Council',
    membership_applications_open: 1,
    user_college_department_id: 7,
    active_members_count: 0,
    upcomingEvents: [],
  };
  const publicDocumentLocals = { documentCategories: [], documents: [] };
  const detailHtml = await ejs.renderFile(detailTemplate, {
    csrfToken: 'test-token',
    ...publicDocumentLocals,
    organization: council,
    currentUser: { id: 17, roles: ['student'] },
  });
  const cardHtml = await ejs.renderFile(cardTemplate, { organization: council, featured: false });
  assert.match(detailHtml, /Only students whose saved College Department matches College of Arts and Sciences can apply to this organization\./);
  assert.doesNotMatch(detailHtml, /name="message"/);
  assert.match(cardHtml, /href="\/student\/organizations\/6">View Organization<\/a>/);
  assert.doesNotMatch(cardHtml, /apply|name="message"/i);

  const matchingCouncilHtml = await ejs.renderFile(detailTemplate, {
    csrfToken: 'test-token',
    ...publicDocumentLocals,
    organization: { ...council, user_college_department_id: 6 },
    currentUser: { id: 17, roles: ['student'] },
  });
  assert.match(matchingCouncilHtml, /name="message"/);
  assert.match(matchingCouncilHtml, /Join Organization/);

  const sscHtml = await ejs.renderFile(detailTemplate, {
    csrfToken: 'test-token',
    ...publicDocumentLocals,
    organization: {
      ...council,
      id: 1,
      organization_code: 'SSC',
      organization_type: 'central_council',
      join_eligibility: 'all_students',
      join_department_id: null,
      user_college_department_id: 7,
    },
    currentUser: { id: 17, roles: ['student'] },
  });
  assert.match(sscHtml, /name="message"/);
  assert.match(sscHtml, /Join Organization/);
});

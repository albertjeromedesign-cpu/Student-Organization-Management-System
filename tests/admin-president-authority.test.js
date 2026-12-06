const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const presidentAuthorityService = require('../services/organization-president-authority.service');
const adminRoutes = require('../routes/admin.routes');

const basePath = '/admin/organizations/7/academic-years/12/president-authority';

function createApp(user) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = user;
    req.session = {};
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ success: false, message: error.message });
  });
  return app;
}

function activeAdmin(id = 1) {
  return {
    id,
    accountStatus: 'active',
    roles: ['system_admin'],
    permissions: [],
  };
}

test('active System Admin can use all President Authority operations', async (t) => {
  const calls = [];
  t.mock.method(presidentAuthorityService, 'designatePresidentAuthority', async (input) => {
    calls.push({ operation: 'designate', input });
    return 71;
  });
  t.mock.method(presidentAuthorityService, 'replacePresidentAuthority', async (input) => {
    calls.push({ operation: 'replace', input });
    return 72;
  });
  t.mock.method(presidentAuthorityService, 'revokePresidentAuthority', async (input) => {
    calls.push({ operation: 'revoke', input });
    return 72;
  });
  t.mock.method(presidentAuthorityService, 'endPresidentAuthorityTerm', async (input) => {
    calls.push({ operation: 'end', input });
    return 72;
  });
  t.mock.method(presidentAuthorityService, 'getActivePresidentAuthority', async (input) => {
    calls.push({ operation: 'active', input });
    return { id: 71, user_id: 17 };
  });
  t.mock.method(presidentAuthorityService, 'listPresidentAuthorityHistory', async (input) => {
    calls.push({ operation: 'history', input });
    return [{ id: 70 }, { id: 71 }];
  });

  const app = createApp(activeAdmin(5));
  const designated = await request(app)
    .post(basePath)
    .set('Accept', 'application/json')
    .send({
      membershipId: '31',
      assignmentId: '41',
      userId: '17',
      actorId: 999,
    });
  assert.equal(designated.status, 201);
  assert.deepEqual(designated.body, { success: true, authorityId: 71 });
  assert.equal(calls[0].input.actorId, 5);
  assert.notEqual(calls[0].input.actorId, 999);

  const replaced = await request(app)
    .post(`${basePath}/71/replace`)
    .set('Accept', 'application/json')
    .send({
      membershipId: 32,
      assignmentId: 42,
      userId: 18,
      replacementReason: 'Election result',
    });
  assert.equal(replaced.status, 200);
  assert.equal(calls[1].input.currentAuthorityId, 71);
  assert.equal(calls[1].input.actorId, 5);
  assert.equal(calls[1].input.replacementReason, 'Election result');

  const revoked = await request(app)
    .post(`${basePath}/71/revoke`)
    .set('Accept', 'application/json')
    .send({ replacementReason: 'Early removal' });
  assert.equal(revoked.status, 200);
  assert.equal(calls[2].input.authorityId, 71);
  assert.equal(calls[2].input.actorId, 5);

  const ended = await request(app)
    .post(`${basePath}/71/end`)
    .set('Accept', 'application/json')
    .send({});
  assert.equal(ended.status, 200);
  assert.equal(calls[3].input.authorityId, 71);
  assert.equal(calls[3].input.actorId, 5);

  const active = await request(app)
    .get(basePath)
    .set('Accept', 'application/json');
  assert.equal(active.status, 200);
  assert.deepEqual(active.body, { success: true, designation: { id: 71, user_id: 17 } });

  const history = await request(app)
    .get(`${basePath}/history`)
    .set('Accept', 'application/json');
  assert.equal(history.status, 200);
  assert.deepEqual(history.body, { success: true, history: [{ id: 70 }, { id: 71 }] });
  assert.equal(calls.length, 6);
  for (const { input } of calls) {
    assert.equal(input.organizationId, 7);
    assert.equal(input.academicYearId, 12);
  }
});

test('requires authentication and an active System Admin for President Authority routes', async (t) => {
  t.mock.method(pool, 'execute', async () => [{ insertId: 1 }, []]);

  const unauthenticated = await request(createApp(null))
    .get(basePath)
    .set('Accept', 'application/json');
  assert.equal(unauthenticated.status, 401);

  const nonAdmin = await request(createApp({
    id: 8,
    accountStatus: 'active',
    roles: ['student'],
    permissions: [],
  }))
    .get(basePath)
    .set('Accept', 'application/json');
  assert.equal(nonAdmin.status, 403);

  const inactiveAdmin = await request(createApp({
    id: 9,
    accountStatus: 'pending',
    roles: ['system_admin'],
    permissions: [],
  }))
    .get(basePath)
    .set('Accept', 'application/json');
  assert.equal(inactiveAdmin.status, 403);

  const nonAdminDesignation = await request(createApp({
    id: 8,
    accountStatus: 'active',
    roles: ['student'],
    permissions: [],
  }))
    .post(basePath)
    .set('Accept', 'application/json')
    .send({ membershipId: 31, assignmentId: 41, userId: 17 });
  assert.equal(nonAdminDesignation.status, 403);

  const nonAdminReplacement = await request(createApp({
    id: 8,
    accountStatus: 'active',
    roles: ['student'],
    permissions: [],
  }))
    .post(`${basePath}/71/replace`)
    .set('Accept', 'application/json')
    .send({ membershipId: 31, assignmentId: 41, userId: 17 });
  assert.equal(nonAdminReplacement.status, 403);
});

test('validates route IDs and designation fields before calling the service', async (t) => {
  let serviceCalls = 0;
  t.mock.method(presidentAuthorityService, 'designatePresidentAuthority', async () => {
    serviceCalls += 1;
    return 71;
  });
  const app = createApp(activeAdmin());

  const invalidOrganization = await request(app)
    .post('/admin/organizations/7x/academic-years/12/president-authority')
    .set('Accept', 'application/json')
    .send({ membershipId: 31, assignmentId: 41, userId: 17 });
  assert.equal(invalidOrganization.status, 400);

  const invalidYear = await request(app)
    .get('/admin/organizations/7/academic-years/0/president-authority')
    .set('Accept', 'application/json');
  assert.equal(invalidYear.status, 400);

  const missingMembership = await request(app)
    .post(basePath)
    .set('Accept', 'application/json')
    .send({ assignmentId: 41, userId: 17 });
  assert.equal(missingMembership.status, 400);

  const malformedMember = await request(app)
    .post(basePath)
    .set('Accept', 'application/json')
    .send({ membershipId: 31, assignmentId: 41, userId: '17abc' });
  assert.equal(malformedMember.status, 400);

  const invalidReason = await request(app)
    .post(`${basePath}/71/replace`)
    .set('Accept', 'application/json')
    .send({
      membershipId: 31,
      assignmentId: 41,
      userId: 17,
      replacementReason: 123,
    });
  assert.equal(invalidReason.status, 400);
  assert.equal(serviceCalls, 0);
});

test('returns service errors and represents an unassigned year without fabricating a designation', async (t) => {
  t.mock.method(presidentAuthorityService, 'getActivePresidentAuthority', async () => null);
  t.mock.method(presidentAuthorityService, 'revokePresidentAuthority', async () => {
    throw new presidentAuthorityService.OrganizationPresidentAuthorityError(
      'Active President Authority not found.',
      404
    );
  });
  const app = createApp(activeAdmin());

  const active = await request(app)
    .get(basePath)
    .set('Accept', 'application/json');
  assert.equal(active.status, 200);
  assert.deepEqual(active.body, { success: true, designation: null });

  const missingRecord = await request(app)
    .post(`${basePath}/999/revoke`)
    .set('Accept', 'application/json')
    .send({});
  assert.equal(missingRecord.status, 404);
  assert.deepEqual(missingRecord.body, {
    success: false,
    message: 'Active President Authority not found.',
  });
});

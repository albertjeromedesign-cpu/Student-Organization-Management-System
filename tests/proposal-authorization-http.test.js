const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const test = require('node:test');
const { pool, closePool } = require('../config/database');
const proposalReviewRoutes = require('../routes/proposal-approval.routes');

function createHttpTestApp({ user, router, mountPath }) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = user;
    req.session = {};
    next();
  });
  app.use(mountPath, router);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function createUnassignedSscReviewerConnection({ assignedUserId = 88, eligibleRole = true } = {}) {
  const statements = [];
  const writes = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push(sql);
      if (/^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql)) writes.push(sql);
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          title: 'Scoped Student Forum',
          status: 'pending_ssc_review',
          current_review_stage: 'ssc',
          workflow_category: 'General',
          ssc_approval_required: 1,
          saso_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      if (sql.includes('FROM proposal_stage_assignments')) {
        return [[{
          assignment_scope: 'global:ssc',
          primary_user_id: assignedUserId,
          alternate_user_id: null,
        }]];
      }
      if (sql.includes('FROM users u')) return [[{ id: params[0] }]];
      if (sql.includes('FROM user_roles ur')) return [eligibleRole ? [{ id: 1 }] : []];
      if (sql.includes('FROM ssc_governance_scopes s')) return [[{ id: 1 }]];
      if (sql.includes('FROM user_permissions')) return [eligibleRole ? [{ id: 1 }] : []];
      if (sql.includes('FROM organization_members')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  return { connection, statements, writes };
}

test('direct proposal review HTTP actions reject a user without stage eligibility', async (t) => {
  const { connection, statements, writes } = createUnassignedSscReviewerConnection();
  t.mock.method(pool, 'getConnection', async () => connection);
  const app = createHttpTestApp({
    user: { id: 55, roles: ['student'], permissions: [] },
    router: proposalReviewRoutes,
    mountPath: '/proposal-review',
  });

  for (const action of ['approve', 'reject', 'request_revision']) {
    const response = await request(app)
      .post('/proposal-review/14/action')
      .type('form')
      .send({ action, reviewNote: 'Direct request without assigned-review eligibility', stage: 'saso' });

    assert.equal(response.status, 302, `${action} should be rejected by the review service`);
    assert.equal(response.headers.location, '/proposal-review/14');
  }

  assert.ok(statements.length > 0);
  assert.deepEqual(writes, []);
});

test('direct compliance-review HTTP requests reject an ineligible reviewer', async (t) => {
  const { connection, writes } = createUnassignedSscReviewerConnection();
  t.mock.method(pool, 'getConnection', async () => connection);
  const app = createHttpTestApp({
    user: { id: 55, roles: ['student'], permissions: [] },
    router: proposalReviewRoutes,
    mountPath: '/proposal-review',
  });

  const response = await request(app)
    .post('/proposal-review/14/compliance/5')
    .type('form')
    .send({ decision: 'accepted' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/proposal-review/14');
  assert.deepEqual(writes, []);
});

test('an SSC President cannot forge a later stage to bypass assigned SSC review', async (t) => {
  const { connection, writes } = createUnassignedSscReviewerConnection({
    assignedUserId: 33,
    eligibleRole: false,
  });
  t.mock.method(pool, 'getConnection', async () => connection);
  const app = createHttpTestApp({
    user: { id: 33, roles: ['supreme_student_council'], permissions: [] },
    router: proposalReviewRoutes,
    mountPath: '/proposal-review',
  });

  const response = await request(app)
    .post('/proposal-review/14/action')
    .type('form')
    .send({ action: 'approve', stage: 'saso' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/proposal-review/14');
  assert.ok(connection);
  assert.deepEqual(writes, []);
});

test.after(async () => {
  await closePool();
});

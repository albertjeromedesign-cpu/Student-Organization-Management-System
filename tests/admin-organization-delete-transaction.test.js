const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { deleteOrganization } = require('../controllers/admin.controller');

function createConnection({
  organizationId,
  joinDepartmentId = organizationId,
  memberRows = [],
  departmentUsers = [],
  dependentOrganizations = [],
  follows = [],
  proposalDocuments = [],
  deleteError = null,
}) {
  const steps = [];
  let transactionActive = false;
  let persistedJoinDepartmentId = joinDepartmentId;
  const connection = {
    async beginTransaction() {
      steps.push('begin');
      transactionActive = true;
    },
    async execute(sql, params = []) {
      steps.push({ sql, params });
      if (sql.startsWith('SELECT id, name, join_department_id FROM organizations')) {
        return [[{
          id: organizationId,
          name: `Organization ${organizationId}`,
          join_department_id: persistedJoinDepartmentId,
        }], []];
      }
      if (sql.startsWith('SELECT id FROM organization_members')) return [memberRows, []];
      if (sql.startsWith('SELECT id FROM users WHERE college_department_id')) return [departmentUsers, []];
      if (sql.startsWith('SELECT id FROM organizations WHERE join_department_id')) return [dependentOrganizations, []];
      if (sql.startsWith('SELECT user_id FROM organization_follows')) return [follows, []];
      if (sql.startsWith('SELECT event_id FROM event_approved_proposal_documents')) return [proposalDocuments, []];
      if (sql.startsWith('UPDATE organizations SET join_department_id = NULL')) {
        assert.equal(transactionActive, true);
        persistedJoinDepartmentId = null;
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('DELETE FROM organizations')) {
        assert.equal(transactionActive, true);
        if (deleteError) throw deleteError;
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('INSERT INTO audit_logs')) {
        assert.equal(transactionActive, true);
        return [{ insertId: 1 }, []];
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    async commit() {
      steps.push('commit');
      transactionActive = false;
    },
    async rollback() {
      steps.push('rollback');
      persistedJoinDepartmentId = joinDepartmentId;
      transactionActive = false;
    },
    release() {
      steps.push('release');
    },
    get persistedJoinDepartmentId() {
      return persistedJoinDepartmentId;
    },
  };
  return { connection, steps };
}

function makeRequest(organizationId) {
  return {
    params: { orgId: String(organizationId) },
    session: {},
    currentUser: { id: 5 },
  };
}

async function invokeDelete(organizationId) {
  const req = makeRequest(organizationId);
  const res = {
    redirectUrl: null,
    redirect(url) {
      this.redirectUrl = url;
      return this;
    },
  };
  let forwardedError;
  await deleteOrganization(req, res, (error) => {
    forwardedError = error;
  });
  return { req, res, forwardedError };
}

test('deletes an unreferenced organization with a self-department link in one transaction', async (t) => {
  const organizationId = 82;
  const { connection, steps } = createConnection({ organizationId });
  t.mock.method(pool, 'getConnection', async () => connection);

  const { req, res, forwardedError } = await invokeDelete(organizationId);
  const updateIndex = steps.findIndex((step) => typeof step === 'object'
    && step.sql.startsWith('UPDATE organizations SET join_department_id = NULL'));
  const deleteIndex = steps.findIndex((step) => typeof step === 'object'
    && step.sql.startsWith('DELETE FROM organizations'));
  const auditIndex = steps.findIndex((step) => typeof step === 'object'
    && step.sql.includes('INSERT INTO audit_logs'));

  assert.equal(forwardedError, undefined);
  assert.equal(res.redirectUrl, '/admin/organizations');
  assert.equal(req.session.flash.message, 'Organization deleted successfully.');
  assert.ok(steps.indexOf('begin') < updateIndex);
  assert.ok(updateIndex < deleteIndex);
  assert.ok(deleteIndex < auditIndex);
  assert.ok(auditIndex < steps.indexOf('commit'));
  assert.equal(steps.filter((step) => step === 'commit').length, 1);
  assert.equal(steps.includes('rollback'), false);
  assert.equal(steps[updateIndex].params[0], organizationId);
  assert.equal(steps[updateIndex].params[1], organizationId);
  assert.equal(steps.includes('release'), true);
});

test('rolls back the self-reference cleanup when the delete is blocked by another foreign key', async (t) => {
  const organizationId = 83;
  const deleteError = new Error('restricted by a dependent record');
  deleteError.code = 'ER_ROW_IS_REFERENCED_2';
  deleteError.sqlState = '23000';
  const { connection, steps } = createConnection({ organizationId, deleteError });
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(console, 'error', () => {});

  const { req, res, forwardedError } = await invokeDelete(organizationId);

  assert.equal(forwardedError, undefined);
  assert.equal(res.redirectUrl, `/admin/organizations/${organizationId}`);
  assert.match(req.session.flash.message, /Related organization records prevent deletion/);
  assert.equal(connection.persistedJoinDepartmentId, organizationId);
  assert.ok(steps.some((step) => typeof step === 'object'
    && step.sql.startsWith('UPDATE organizations SET join_department_id = NULL')));
  assert.ok(steps.includes('rollback'));
  assert.equal(steps.includes('commit'), false);
  assert.ok(steps.includes('release'));
});

test('does not clear a self-link when another organization legitimately depends on the department', async (t) => {
  const organizationId = 84;
  const { connection, steps } = createConnection({
    organizationId,
    dependentOrganizations: [{ id: 85 }],
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  const { req, res, forwardedError } = await invokeDelete(organizationId);

  assert.equal(forwardedError, undefined);
  assert.equal(res.redirectUrl, `/admin/organizations/${organizationId}`);
  assert.match(req.session.flash.message, /Reassign organizations that use this College Department/);
  assert.equal(steps.some((step) => typeof step === 'object'
    && (step.sql.startsWith('UPDATE organizations SET join_department_id = NULL')
      || step.sql.startsWith('DELETE FROM organizations'))), false);
  assert.ok(steps.includes('rollback'));
  assert.equal(connection.persistedJoinDepartmentId, organizationId);
});

test('does not alter canonical organization 3 when it has existing memberships and history', async (t) => {
  const organizationId = 3;
  const { connection, steps } = createConnection({
    organizationId,
    memberRows: [{ id: 1 }],
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  const { req, res, forwardedError } = await invokeDelete(organizationId);

  assert.equal(forwardedError, undefined);
  assert.equal(res.redirectUrl, `/admin/organizations/${organizationId}`);
  assert.match(req.session.flash.message, /Remove all organization memberships/);
  assert.equal(steps.some((step) => typeof step === 'object'
    && (step.sql.startsWith('UPDATE organizations SET join_department_id = NULL')
      || step.sql.startsWith('DELETE FROM organizations'))), false);
  assert.ok(steps.includes('rollback'));
  assert.equal(connection.persistedJoinDepartmentId, organizationId);
});

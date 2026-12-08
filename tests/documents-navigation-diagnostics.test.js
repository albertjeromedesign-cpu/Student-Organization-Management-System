const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { pool } = require('../config/database');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const {
  loadWorkspaceContext,
  showDocuments,
} = require('../controllers/organization-workspace.controller');
const requestPerformance = require('../middleware/request-performance');

const diagnosticPrefix = '[documents-navigation-diagnostic] ';

function createRequest(overrides = {}) {
  const req = {
    method: 'GET',
    originalUrl: '/organizations/7/documents',
    path: '/7/documents',
    params: { organizationId: '7' },
    query: {},
    currentUser: { id: 42, accountStatus: 'active', roles: [] },
    currentOrganization: { id: 7, name: 'Test Organization' },
    currentMembership: { position_title: 'Officer' },
    currentOrganizationPermissions: ['organization.document_view', 'organization.event_view'],
    session: {},
    ...overrides,
  };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.locals = {};
  requestPerformance.beginRequest(req, res, () => {});
  requestPerformance.trackRequest(req, res, () => {});
  return { req, res };
}

function readDiagnostics(lines) {
  return lines
    .filter((line) => line.startsWith(diagnosticPrefix))
    .map((line) => JSON.parse(line.slice(diagnosticPrefix.length)));
}

function assertDiagnosticAndCorrelation(lines, res, operation, outcome) {
  res.emit('finish');
  const diagnostic = readDiagnostics(lines).find((entry) => entry.operation === operation);
  const requestLine = lines.find((line) => line.startsWith('[request-performance] '));
  assert.ok(diagnostic, `expected ${operation} diagnostic`);
  assert.deepEqual(Object.keys(diagnostic), ['operation', 'request_id', 'duration_ms', 'outcome']);
  assert.equal(typeof diagnostic.request_id, 'string');
  assert.equal(typeof diagnostic.duration_ms, 'number');
  assert.equal(diagnostic.outcome, outcome);
  assert.ok(requestLine);
  assert.equal(
    diagnostic.request_id,
    JSON.parse(requestLine.slice('[request-performance] '.length)).request_id
  );
}

test('organization authorization diagnostics cover successful membership validation', async (t) => {
  const lines = [];
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organizations WHERE id')) {
      return [[{ id: 7, organization_status: 'active' }]];
    }
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('FROM organization_members om') && sql.includes('INNER JOIN users u')) {
      return [[{ id: 3 }]];
    }
    if (sql.includes('FROM organization_members om') && sql.includes('INNER JOIN organizations o')) {
      return [[{
        id: 3,
        organization_id: 7,
        user_id: 42,
        membership_status: 'active',
      }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [[{ id: 2026 }]];
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 4,
        academic_year_id: 2026,
        position_id: 5,
        position_title: 'Officer',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_president_authorities')) return [[]];
    if (sql.includes('FROM organization_permission_grants')) return [[]];
    if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
    throw new Error(`Unexpected authorization query: ${sql}`);
  });
  const { req, res } = createRequest();
  let nextCalled = false;

  await requireOrganizationMembership({
    paramName: 'organizationId',
    allowSystemAdmin: true,
  })(req, res, (error) => {
    assert.equal(error, undefined);
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assertDiagnosticAndCorrelation(lines, res, 'organization_authorization', 'success');
});

test('organization authorization diagnostic completes with error when a query rejects', async (t) => {
  const lines = [];
  const queryError = new Error('database unavailable');
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async () => { throw queryError; });
  const { req, res } = createRequest();
  let nextError;

  await requireOrganizationMembership({
    paramName: 'organizationId',
    allowSystemAdmin: true,
  })(req, res, (error) => { nextError = error; });

  assert.equal(nextError, queryError);
  assertDiagnosticAndCorrelation(lines, res, 'organization_authorization', 'error');
  assert.equal(lines.join(' ').includes('database unavailable'), false);
});

test('workspace context diagnostic covers successful loading and rejected queries', async (t) => {
  const lines = [];
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async () => [[]]);
  const { req, res } = createRequest();
  let nextCalled = false;

  await loadWorkspaceContext(req, res, (error) => {
    assert.equal(error, undefined);
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assertDiagnosticAndCorrelation(lines, res, 'workspace_context', 'success');
});

test('workspace context diagnostic completes when its database query rejects', async (t) => {
  const lines = [];
  const queryError = new Error('context query failed');
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async () => { throw queryError; });
  const { req, res } = createRequest();
  let nextError;

  await loadWorkspaceContext(req, res, (error) => { nextError = error; });

  assert.equal(nextError, queryError);
  assertDiagnosticAndCorrelation(lines, res, 'workspace_context', 'error');
  assert.equal(lines.join(' ').includes('context query failed'), false);
});

test('document metadata diagnostic covers success and query failure', async (t) => {
  const lines = [];
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async () => [[]]);
  const { req, res } = createRequest();
  res.renderPage = (view) => { res.renderedView = view; };

  await showDocuments(req, res, (error) => { throw error; });

  assert.equal(res.renderedView, 'organization/documents');
  assertDiagnosticAndCorrelation(lines, res, 'document_metadata_query', 'success');
});

test('document metadata diagnostic completes and forwards rejected queries', async (t) => {
  const lines = [];
  const queryError = new Error('document query failed');
  t.mock.method(console, 'info', (...args) => lines.push(args.join(' ')));
  t.mock.method(pool, 'execute', async () => { throw queryError; });
  const { req, res } = createRequest();
  let nextError;

  await showDocuments(req, res, (error) => { nextError = error; });

  assert.equal(nextError, queryError);
  assertDiagnosticAndCorrelation(lines, res, 'document_metadata_query', 'error');
  assert.equal(lines.join(' ').includes('document query failed'), false);
});

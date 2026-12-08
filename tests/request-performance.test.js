const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const requestPerformance = require('../middleware/request-performance');
const renderPage = require('../middleware/render-page');

function createRequest(overrides = {}) {
  return {
    method: 'GET',
    path: '/organizations/42/events',
    query: { search: 'query-secret' },
    headers: { cookie: 'cookie-secret', authorization: 'authorization-secret' },
    body: { password: 'body-secret' },
    session: { userId: 731 },
    currentUser: { id: 731 },
    route: { path: '/:organizationId/events' },
    ...overrides,
  };
}

function createResponse() {
  const response = new EventEmitter();
  response.statusCode = 200;
  response.locals = {};
  return response;
}

test('logs authenticated request timings without request or session data', (t) => {
  const logLines = [];
  t.mock.method(console, 'info', (...args) => logLines.push(args.join(' ')));

  const req = createRequest();
  const res = createResponse();
  const next = () => {};

  requestPerformance.beginRequest(req, res, next);
  requestPerformance.trackRequest(req, res, next);
  requestPerformance.startRoute(req, res, next);

  requestPerformance.measureMiddleware('session', (_req, _res, middlewareNext) => {
    middlewareNext();
  })(req, res, next);
  const renderStartedAt = process.hrtime.bigint();
  requestPerformance.recordStage(req, 'render', renderStartedAt);
  res.emit('finish');

  assert.equal(logLines.length, 1);
  const prefix = '[request-performance] ';
  assert.ok(logLines[0].startsWith(prefix));
  const log = JSON.parse(logLines[0].slice(prefix.length));
  assert.equal(log.method, 'GET');
  assert.equal(log.route, '/:organizationId/events');
  assert.equal(log.status, 200);
  assert.equal(typeof log.request_id, 'string');
  assert.equal(typeof log.total_ms, 'number');
  assert.equal(typeof log.stages_ms.session, 'number');
  assert.equal(typeof log.stages_ms.route, 'number');
  assert.equal(typeof log.stages_ms.render, 'number');

  for (const secret of [
    'query-secret',
    'cookie-secret',
    'authorization-secret',
    'body-secret',
    '731',
  ]) {
    assert.equal(logLines[0].includes(secret), false);
  }
});

test('includes page template rendering in the render stage', (t) => {
  const logLines = [];
  t.mock.method(console, 'info', (...args) => logLines.push(args.join(' ')));

  const req = createRequest();
  const res = createResponse();
  const renderedViews = [];
  res.render = (view, locals, callback) => {
    renderedViews.push(view);
    callback(null, view === 'layouts/main' ? 'page html' : 'page body');
  };
  res.send = (html) => {
    res.sent = html;
  };

  requestPerformance.beginRequest(req, res, () => {});
  requestPerformance.trackRequest(req, res, () => {});
  requestPerformance.startRoute(req, res, () => {});
  renderPage(req, res, () => {});
  res.renderPage('student/dashboard');
  res.emit('finish');

  assert.deepEqual(renderedViews, ['student/dashboard', 'layouts/main']);
  assert.equal(res.sent, 'page html');
  const prefix = '[request-performance] ';
  const log = JSON.parse(logLines[0].slice(prefix.length));
  assert.equal(typeof log.stages_ms.render, 'number');
});

test('documents EJS rendering emits a correlated success diagnostic', (t) => {
  const logLines = [];
  t.mock.method(console, 'info', (...args) => logLines.push(args.join(' ')));

  const req = createRequest({
    path: '/organizations/42/documents',
    originalUrl: '/organizations/42/documents',
  });
  const res = createResponse();
  res.render = (_view, _locals, callback) => callback(null, 'rendered');
  res.send = () => {};

  requestPerformance.beginRequest(req, res, () => {});
  requestPerformance.trackRequest(req, res, () => {});
  renderPage(req, res, () => {});
  res.renderPage('organization/documents');
  res.emit('finish');

  const diagnosticPrefix = '[documents-navigation-diagnostic] ';
  const diagnosticLine = logLines.find((line) => line.startsWith(diagnosticPrefix));
  const requestPrefix = '[request-performance] ';
  const requestLine = logLines.find((line) => line.startsWith(requestPrefix));
  assert.ok(diagnosticLine);
  assert.ok(requestLine);
  const diagnostic = JSON.parse(diagnosticLine.slice(diagnosticPrefix.length));
  const requestLog = JSON.parse(requestLine.slice(requestPrefix.length));
  assert.deepEqual(Object.keys(diagnostic), ['operation', 'request_id', 'duration_ms', 'outcome']);
  assert.equal(diagnostic.operation, 'ejs_render');
  assert.equal(diagnostic.request_id, requestLog.request_id);
  assert.equal(typeof diagnostic.duration_ms, 'number');
  assert.equal(diagnostic.outcome, 'success');
});

test('documents EJS rendering emits an error diagnostic when a template fails', (t) => {
  const logLines = [];
  const renderError = new Error('template failed');
  t.mock.method(console, 'info', (...args) => logLines.push(args.join(' ')));

  const req = createRequest({
    path: '/organizations/42/documents',
    originalUrl: '/organizations/42/documents',
  });
  const res = createResponse();
  res.render = (_view, _locals, callback) => callback(renderError);
  let forwardedError;

  requestPerformance.beginRequest(req, res, () => {});
  requestPerformance.trackRequest(req, res, () => {});
  renderPage(req, res, () => {});
  res.renderPage('organization/documents', {}, (error) => { forwardedError = error; });

  assert.equal(forwardedError, renderError);
  const diagnosticPrefix = '[documents-navigation-diagnostic] ';
  const diagnosticLine = logLines.find((line) => line.startsWith(diagnosticPrefix));
  assert.ok(diagnosticLine);
  const diagnostic = JSON.parse(diagnosticLine.slice(diagnosticPrefix.length));
  assert.equal(diagnostic.operation, 'ejs_render');
  assert.equal(diagnostic.outcome, 'error');
  assert.equal(logLines.join(' ').includes('template failed'), false);
});

test('does not log unauthenticated requests', (t) => {
  const logLines = [];
  t.mock.method(console, 'info', (...args) => logLines.push(args.join(' ')));
  const req = createRequest({
    session: {},
    currentUser: null,
  });
  const res = createResponse();
  requestPerformance.beginRequest(req, res, () => {});
  requestPerformance.trackRequest(req, res, () => {});
  res.emit('finish');
  assert.equal(logLines.length, 0);
});

const assert = require('node:assert/strict');
const express = require('express');
const path = require('node:path');
const request = require('supertest');
const test = require('node:test');
const renderPage = require('../middleware/render-page');
const { showLogin } = require('../controllers/auth.controller');

const root = path.join(__dirname, '..');

function createFlashRenderingApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(renderPage);

  app.get('/login', showLogin);
  app.get('/login-validation', (req, res) => res.renderPage('pages/auth/login', {
    hideChrome: true,
    pageTitle: 'Sign In',
    flash: null,
    errors: { general: 'Invalid email address or password.' },
    values: { email: 'student@example.test' },
    extraStyles: [],
    extraScripts: [],
  }));
  app.get('/organizations/7/events/24', (req, res) => res.renderPage('organization/event-detail', {
    hideChrome: true,
    organization: { id: 7, name: 'Test Organization' },
    event: {
      id: 24,
      organization_id: 7,
      title: 'Test Event',
      status: req.query.status || 'published',
      category: 'Academic',
      description: 'Event description',
      location: 'CSPC',
      event_organization_name: 'Test Organization',
      start_at: new Date('2026-12-10T09:00:00Z'),
      end_at: new Date('2026-12-10T10:00:00Z'),
      registration_opens_at: null,
      registration_closes_at: null,
      capacity: null,
      waitlist_enabled: false,
      approved_proposal_document_id: null,
      publication_document_available: 1,
      creator_name: 'Test User',
    },
    collaborators: [],
    csrfToken: 'test-token',
    flash: {
      type: req.query.type || 'success',
      message: req.query.message || 'Event published.',
    },
    canEditEvent: false,
    canSubmitEvent: false,
    canDeleteEvent: false,
    canCancelEvent: false,
    canViewDocuments: false,
    extraStyles: [],
    extraScripts: [],
  }));
  app.get('/organizations/7/documents', (req, res) => res.renderPage('organization/documents', {
    hideChrome: true,
    organization: { id: 7, name: 'Test Organization' },
    documents: [],
    documentUploadCategories: [],
    documentCategories: [],
    canUploadDocuments: false,
    canManageDocuments: false,
    maxFileBytes: 10485760,
    csrfToken: 'test-token',
    flash: {
      type: req.query.type || 'success',
      message: req.query.message || 'Document uploaded.',
    },
    extraStyles: [],
    extraScripts: [],
  }));

  return app;
}

function countFlashMessages(html, type) {
  return (html.match(new RegExp(`class="flash flash--${type}"`, 'g')) || []).length;
}

test('login query flashes render once and login validation and registration guidance remain visible', async () => {
  const app = createFlashRenderingApp();

  for (const [query, type, message] of [
    ['registered=1', 'success', 'Registration successful. Your account is active, and you can sign in now.'],
    ['google=failed', 'error', 'Google sign-in could not be completed. Please try again.'],
  ]) {
    const response = await request(app).get(`/login?${query}`);
    assert.equal(response.status, 200);
    assert.equal(countFlashMessages(response.text, type), 1);
    assert.equal(response.text.split(message).length - 1, 1);
  }

  const validationResponse = await request(app).get('/login-validation');
  assert.equal(validationResponse.status, 200);
  assert.equal(countFlashMessages(validationResponse.text, 'error'), 0);
  assert.match(validationResponse.text, /Invalid email address or password\./);
  assert.match(validationResponse.text, /Don't have an account\?/);
});

test('organization event flashes render once without removing permanent status badges', async () => {
  const app = createFlashRenderingApp();

  for (const [status, badge, type, message] of [
    ['published', 'pill pill--success">Published', 'success', 'Event published.'],
    ['draft', 'pill">Draft', 'error', 'Event management error'],
    ['cancelled', 'pill pill--danger">Cancelled', 'success', 'Event cancelled. Registrants have been notified.'],
  ]) {
    const response = await request(app)
      .get(`/organizations/7/events/24?status=${status}&type=${type}&message=${encodeURIComponent(message)}`);
    assert.equal(response.status, 200);
    assert.equal(countFlashMessages(response.text, type), 1);
    assert.equal(response.text.split(message).length - 1, 1);
    assert.ok(response.text.includes(badge));
  }
});

test('organization document success and upload errors render once through the shared layout', async () => {
  const app = createFlashRenderingApp();

  for (const [type, message] of [
    ['success', 'Document uploaded.'],
    ['error', 'File exceeds the upload limit.'],
  ]) {
    const response = await request(app)
      .get(`/organizations/7/documents?type=${type}&message=${encodeURIComponent(message)}`);
    assert.equal(response.status, 200);
    assert.equal(countFlashMessages(response.text, type), 1);
    assert.equal(response.text.split(message).length - 1, 1);
  }
});

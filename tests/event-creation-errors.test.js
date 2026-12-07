const assert = require('node:assert/strict');
const ejs = require('ejs');
const path = require('node:path');
const test = require('node:test');
const eventService = require('../services/organization-events.service');
const organizationService = require('../services/organization.service');

test('create publication failures show their exact cause and preserve entered values', async (t) => {
  let failure = new eventService.EventManagementError(
    'The selected organization document is missing from storage.',
    400
  );
  t.mock.method(eventService, 'saveOrganizationEvent', async () => {
    throw failure;
  });
  t.mock.method(eventService, 'getEligibleEventDocuments', async () => [{
    id: 52,
    original_filename: 'approved-event-document.pdf',
    mime_type: 'application/pdf',
    created_at: new Date('2026-01-01T00:00:00Z'),
  }]);
  t.mock.method(organizationService, 'listActiveOrganizations', async () => []);
  const { persistEvent } = require('../controllers/organization-events.controller');
  const request = {
    body: {
      eventAction: 'publish',
      title: 'Student Forum',
      description: 'A detailed forum description.',
      proposedLocation: 'Academic Hall',
      category: 'Academic',
      proposedStartAt: '2026-11-10T09:00',
      proposedEndAt: '2026-11-10T10:00',
      approvedEventDocumentId: '52',
      attendanceEnabled: '1',
      attendanceFrequency: 'once_per_event',
    },
    currentOrganization: { id: 7, name: 'Council' },
    currentMembership: { position_title: 'Officer' },
    currentUser: { id: 33, permissions: [] },
    method: 'POST',
    params: {},
    session: {},
    isSystemAdminForOrganization: false,
  };
  let lastResponse;

  for (const [status, message] of [
    [400, 'The selected organization document is missing from storage.'],
    [403, 'A current academic-year assignment is required.'],
    [404, 'Academic year is not available for this organization.'],
    [409, 'Attendance settings cannot be changed after sessions are created.'],
  ]) {
    failure = new eventService.EventManagementError(message, status);
    const response = {
      statusCode: null,
      view: null,
      locals: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      renderPage(view, locals) {
        this.view = view;
        this.locals = locals;
        return this;
      },
    };

    await persistEvent(request, response, (error) => {
      throw error;
    });

    lastResponse = response;
    assert.equal(response.statusCode, status);
    assert.equal(response.view, 'organization/event-form');
    assert.equal(response.locals.errors.form, message);
    assert.equal(response.locals.values.title, 'Student Forum');
    assert.equal(response.locals.values.approvedEventDocumentId, '52');
    assert.equal(response.locals.values.attendanceEnabled, '1');
  }

  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'event-form.ejs'),
    {
      ...lastResponse.locals,
      organization: request.currentOrganization,
      event: null,
      csrfToken: 'csrf-token',
      maxPosterBytes: 5 * 1024 * 1024,
      eligibleEventDocuments: [{
        id: 52,
        original_filename: 'approved-event-document.pdf',
        mime_type: 'application/pdf',
        created_at: new Date('2026-01-01T00:00:00Z'),
      }],
      eventCategories: ['Academic', 'Others'],
      activeOrganizations: [],
      collaboratorOrganizationIds: [],
    }
  );
  assert.match(html, /Attendance settings cannot be changed after sessions are created\./);
  assert.match(html, /name="title"[^>]*value="Student Forum"/);
  assert.match(html, /<option value="52"[^>]*selected>approved-event-document\.pdf<\/option>/);
});

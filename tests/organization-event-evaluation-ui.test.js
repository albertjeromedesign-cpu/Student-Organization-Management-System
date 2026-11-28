const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { canManageEvaluationResponses } = require('../controllers/organization-events.controller');

const view = path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs');
const eventsView = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');

function eventDetailLocals(status = 'completed') {
  return {
    organization: { id: 8, name: 'CSPC Organization' },
    event: {
      id: 24,
      title: 'Completed Activity',
      summary: 'Event summary',
      description: 'Event description',
      location: 'Main Hall',
      category: 'General',
      status,
      start_at: null,
      end_at: null,
      registration_opens_at: null,
      registration_closes_at: null,
      capacity: null,
      waitlist_enabled: false,
      poster_path: null,
    },
    history: [],
    canViewDocuments: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canDeleteEvent: false,
  };
}

test('completed event exposes evaluation responses only to authorized event managers', async () => {
  const authorized = await ejs.renderFile(view, {
    ...eventDetailLocals(),
    canManageEvaluationResponses: true,
  });
  assert.match(authorized, /data-open-evaluation-responses/);
  assert.match(authorized, /\/organizations\/8\/events\/24\/evaluation\/responses/);
  assert.match(authorized, /data-evaluation-responses-dialog/);
  assert.match(authorized, /data-export-evaluation-responses disabled/);

  const unauthorized = await ejs.renderFile(view, {
    ...eventDetailLocals(),
    canManageEvaluationResponses: false,
  });
  assert.doesNotMatch(unauthorized, /data-open-evaluation-responses/);
  assert.doesNotMatch(unauthorized, /data-evaluation-responses-dialog/);
});

test('evaluation response access is not shown before an event is completed', async () => {
  const html = await ejs.renderFile(view, {
    ...eventDetailLocals('published'),
    canManageEvaluationResponses: true,
  });
  assert.doesNotMatch(html, /data-open-evaluation-responses/);
  assert.doesNotMatch(html, /data-evaluation-responses-dialog/);
});

function eventListLocals(status = 'completed') {
  return {
    organization: { id: 8, name: 'CSPC Organization' },
    eventPage: 'all',
    events: [{
      id: 24,
      title: 'Completed Activity',
      summary: 'Event summary',
      description: 'Event description',
      location: 'Main Hall',
      category: 'General',
      status,
      start_at: null,
      publication_approved_at: null,
      publication_document_available: 1,
      poster_path: null,
    }],
    canCreateEvent: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canDeleteEvent: false,
    canManageRegistrations: false,
  };
}

test('completed events expose the existing responses viewer from All Events only to PROs with event-edit permission', async () => {
  const cases = [
    { title: 'Public Relations Officer', permissions: ['organization.event_edit'], visible: true },
    { title: 'PRO', permissions: ['organization.event_edit'], visible: true },
    { title: 'Treasurer', permissions: ['organization.event_edit'], visible: false },
    { title: 'Public Relations Officer', permissions: [], visible: false },
  ];

  for (const scenario of cases) {
    const canManage = canManageEvaluationResponses({
      currentMembership: { position_title: scenario.title },
      currentUser: { permissions: scenario.permissions },
    });
    const html = await ejs.renderFile(eventsView, {
      ...eventListLocals(),
      canManageEvaluationResponses: canManage,
    });
    assert.equal(
      /View Evaluation Responses/.test(html),
      scenario.visible,
      `${scenario.title} with ${scenario.permissions.join(', ') || 'no permissions'}`
    );
    if (scenario.visible) {
      assert.match(html, /\/organizations\/8\/events\/24#evaluation-responses/);
    }
  }
});

test('All Events does not expose evaluation responses for incomplete events', async () => {
  const html = await ejs.renderFile(eventsView, {
    ...eventListLocals('published'),
    canManageEvaluationResponses: true,
  });
  assert.doesNotMatch(html, /View Evaluation Responses/);
});

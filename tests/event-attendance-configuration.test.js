const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const {
  hasCreateEventInput,
  validatedDraftEvent,
  validatedEvent,
} = require('../controllers/organization-events.controller');

const eventInput = {
  title: 'Multi-day event',
  proposedLocation: 'Main Hall',
  category: 'Academic',
  proposedStartAt: '2026-03-07T09:00',
  proposedEndAt: '2026-03-09T12:00',
  registrationOpensAt: '',
  registrationClosesAt: '',
  capacity: '',
  attendanceEnabled: '1',
  attendanceFrequency: 'once_per_day',
};

test('publishing validates the derived attendance schedule before persistence', () => {
  const result = validatedEvent({
    ...eventInput,
    proposedStartAt: '2026-03-07T09:00',
    proposedEndAt: '2036-04-01T12:00',
  });
  assert.match(result.errors.attendanceFrequency, /no more than ten years/);
});

test('incomplete drafts can save enabled attendance settings before event dates are entered', () => {
  const result = validatedDraftEvent({
    attendanceEnabled: '1',
    attendanceFrequency: 'multiple_per_day',
  });
  assert.equal(result.isValid, true);
  assert.equal(result.values.attendanceEnabled, true);
  assert.equal(result.values.attendanceFrequency, 'multiple_per_day');
});

test('attendance form explicitly submits false without conflicting with the enabled checkbox', () => {
  const enabled = validatedEvent({
    ...eventInput,
    attendanceEnabled: '1',
    attendanceEnabledDefault: '0',
  });
  const disabled = validatedEvent({
    ...eventInput,
    attendanceEnabled: undefined,
    attendanceEnabledDefault: '0',
  });

  assert.equal(enabled.values.attendanceEnabled, true);
  assert.equal(disabled.values.attendanceEnabled, false);
});

test('event form restores the persisted attendance state and renders an explicit disabled value', async () => {
  const template = path.join(__dirname, '..', 'views', 'organization', 'partials', 'event-form-fields.ejs');
  const render = (values) => ejs.renderFile(template, {
    organization: { id: 7, name: 'Test Organization' },
    event: { collaborators: [] },
    values: { attendanceFrequency: 'once_per_event', ...values },
    errors: {},
    maxPosterBytes: 5 * 1024 * 1024,
    eligibleEventDocuments: [],
    activeOrganizations: [],
    collaboratorOrganizationIds: [],
  });

  const enabledHtml = await render({ attendanceEnabled: true });
  const disabledAfterInvalidSubmissionHtml = await render({
    attendanceEnabled: true,
    attendanceEnabledDefault: '0',
  });

  assert.match(enabledHtml, /name="attendanceEnabledDefault" value="0"/);
  assert.match(enabledHtml, /name="attendanceEnabled" value="1" checked/);
  assert.match(disabledAfterInvalidSubmissionHtml, /name="attendanceEnabled" value="1"\s*>/);
  assert.doesNotMatch(disabledAfterInvalidSubmissionHtml, /name="attendanceEnabled" value="1" checked/);
});

test('default attendance settings do not mark a blank event as modified', () => {
  assert.equal(hasCreateEventInput({
    category: '',
    attendanceEnabled: false,
    attendanceFrequency: 'once_per_event',
  }), false);
  assert.equal(hasCreateEventInput({
    attendanceEnabled: true,
    attendanceFrequency: 'once_per_event',
  }), true);
  assert.equal(hasCreateEventInput({
    attendanceEnabled: false,
    attendanceFrequency: 'once_per_day',
  }), true);
});

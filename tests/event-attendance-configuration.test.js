const test = require('node:test');
const assert = require('node:assert/strict');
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

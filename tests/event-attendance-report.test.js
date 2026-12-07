const test = require('node:test');
const assert = require('node:assert/strict');
const { reportColumns, safeCsvCell } = require('../controllers/event-attendance.controller');

test('AM/PM session exports use one-session status columns', () => {
  const columns = reportColumns({
    event: { attendance_frequency: 'multiple_per_day' },
    report: 'session',
  });
  const keys = columns.map(([key]) => key);
  assert.ok(keys.includes('attendance_status'));
  assert.ok(keys.includes('checked_in_at'));
  assert.ok(!keys.includes('morning_status'));
  assert.ok(!keys.includes('afternoon_status'));
});

test('AM/PM day and overall exports include both session columns', () => {
  for (const report of ['day', 'overall']) {
    const keys = reportColumns({
      event: { attendance_frequency: 'multiple_per_day' },
      report,
    }).map(([key]) => key);
    assert.ok(keys.includes('morning_status'));
    assert.ok(keys.includes('afternoon_status'));
  }
});

test('CSV and XLSX report columns disclose registration state when required', () => {
  const requiredKeys = reportColumns({
    event: { attendance_frequency: 'multiple_per_day' },
    report: 'overall',
    registrationRequired: true,
  }).map(([key]) => key);
  assert.ok(requiredKeys.includes('registration_status'));

  const sessionKeys = reportColumns({
    event: { attendance_frequency: 'multiple_per_day' },
    report: 'session',
    registrationRequired: true,
  }).map(([key]) => key);
  assert.ok(sessionKeys.includes('registration_status'));

  const optionalKeys = reportColumns({
    event: { attendance_frequency: 'once_per_event' },
    report: 'event',
    registrationRequired: false,
  }).map(([key]) => key);
  assert.ok(!optionalKeys.includes('registration_status'));
});

test('CSV export neutralizes formula-leading values and quotes delimiters', () => {
  assert.equal(safeCsvCell('=HYPERLINK("https://example.test")'), `"'=HYPERLINK(""https://example.test"")"`);
  assert.equal(safeCsvCell('Doe, Jane'), '"Doe, Jane"');
  assert.equal(safeCsvCell(null), '""');
});

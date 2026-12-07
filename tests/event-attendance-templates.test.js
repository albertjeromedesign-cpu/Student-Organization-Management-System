const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');

test('attendance manager shows a zero-record paginator and empty state', async () => {
  const template = path.join(__dirname, '..', 'views', 'organization', 'event-attendance.ejs');
  const html = await ejs.renderFile(template, {
    organization: { id: 8, name: 'Test Organization' },
    event: {
      id: 12,
      title: 'Test Event',
      start_at: '2026-06-03 09:00:00',
      attendance_frequency: 'once_per_event',
      status: 'published',
    },
    eventSummary: { uniqueAttendees: 0, totalCheckins: 0, registeredCount: 0 },
    registrationRequired: false,
    sessions: [],
    selectedSession: null,
    summary: {},
    dailyBreakdown: [],
    rows: [],
    totalRows: 0,
    page: 1,
    totalPages: 0,
    pageSize: 25,
    pageSizeOptions: [10, 25, 50, 100],
    search: '',
    status: '',
    tableDay: 'event',
    sessionLogs: [],
    qrActive: false,
    csrfToken: 'test-token',
  });

  assert.match(html, /No attendance sessions available/);
  assert.match(html, /No attendance records yet/);
  assert.match(html, /Showing 0-0 of 0/);
  assert.match(html, /aria-label="Previous page" disabled/);
  assert.match(html, /aria-label="Next page" disabled/);
});

test('QR check-in confirmation uses a CSRF-protected POST form', async () => {
  const template = path.join(__dirname, '..', 'views', 'student', 'attendance-check-in-result.ejs');
  const html = await ejs.renderFile(template, {
    result: {
      status: 'confirmation',
      token: 'A'.repeat(43),
      eventId: '12',
      eventTitle: 'Test Event',
    },
    csrfToken: 'test-token',
  });

  assert.match(html, /method="POST"/);
  assert.match(html, /name="_csrf" value="test-token"/);
  assert.match(html, /Confirm attendance/);
});

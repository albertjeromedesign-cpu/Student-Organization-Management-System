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

test('attendance manager groups controls, exports, filters, and page sizing without changing report scopes', async () => {
  const template = path.join(__dirname, '..', 'views', 'organization', 'event-attendance.ejs');
  const html = await ejs.renderFile(template, {
    organization: { id: 8, name: 'Test Organization' },
    event: {
      id: 12,
      title: 'Test Event',
      start_at: '2026-06-03 09:00:00',
      attendance_frequency: 'multiple_per_day',
      status: 'published',
    },
    eventSummary: { uniqueAttendees: 1, totalCheckins: 1, registeredCount: 0 },
    registrationRequired: false,
    sessions: [
      { id: 11, session_date: '2026-06-03', session_type: 'am', status: 'open', is_legacy_import: false },
      { id: 12, session_date: '2026-06-03', session_type: 'pm', status: 'not_started', is_legacy_import: false },
    ],
    selectedSession: { id: 11, session_date: '2026-06-03', session_type: 'am', status: 'open', is_legacy_import: false },
    summary: { presentCount: 1 },
    dailyBreakdown: [{
      date: '2026-06-03',
      morningCount: 1,
      afternoonCount: 0,
      bothCount: 0,
      morningOnlyCount: 1,
      afternoonOnlyCount: 0,
    }],
    rows: [],
    totalRows: 0,
    page: 1,
    totalPages: 0,
    pageSize: 25,
    pageSizeOptions: [10, 25, 50, 100],
    search: '',
    status: '',
    tableDay: '2026-06-03',
    sessionLogs: [],
    qrActive: false,
    qrDataUrl: 'data:image/png;base64,test',
    csrfToken: 'test-token',
  });

  const sessionControls = html.match(/<article class="bento-card event-attendance-panel">([\s\S]*?)<\/article>/)[1];
  const studentDetails = html.match(/<section class="bento-card event-attendance-panel" aria-labelledby="attendance-records-title">([\s\S]*?)<form id="attendance-filters"/)[1];
  const exportDropdown = studentDetails.match(/<details class="event-attendance-export-dropdown">([\s\S]*?)<\/details>/)[1];

  assert.equal((html.match(/data-attendance-session-picker/g) || []).length, 1);
  assert.match(html, /<span>Unique attendees<\/span>/);
  assert.match(sessionControls, /name="sessionId"/);
  assert.match(sessionControls, /value="11" selected/);
  assert.match(sessionControls, /View session/);
  assert.match(sessionControls, /<dt>Absences<\/dt>/);
  assert.doesNotMatch(sessionControls, /Unique attendees/);
  assert.match(sessionControls, /event-attendance-session-actions[\s\S]*?data-attendance-qr-form[\s\S]*?End session/);

  assert.match(html, /event-attendance-table-wrap event-attendance-table-wrap--plain/);
  assert.match(html, /Daily AM \/ PM breakdown/);
  assert.match(exportDropdown, /Current Session/);
  assert.match(exportDropdown, /Selected Day/);
  assert.match(exportDropdown, /Overall Event/);
  assert.equal((exportDropdown.match(/attendance\/export\.(?:csv|xlsx)/g) || []).length, 6);
  assert.match(exportDropdown, /export\.csv\?report=session&amp;sessionId=11/);
  assert.match(exportDropdown, /export\.xlsx\?report=session&amp;sessionId=11/);
  assert.match(exportDropdown, /export\.csv\?report=day&amp;sessionId=11/);
  assert.match(exportDropdown, /export\.xlsx\?report=day&amp;sessionId=11/);
  assert.match(exportDropdown, /export\.csv\?report=overall/);
  assert.match(exportDropdown, /export\.xlsx\?report=overall/);

  assert.match(html, /<span>Show records for<\/span>/);
  assert.match(html, /<span>Search<\/span>[\s\S]*?placeholder="Search name, ID, email, or department"/);
  assert.match(html, /<span>Attendance status<\/span>/);
  assert.match(html, /<button class="button button--primary button--small" type="submit">Apply<\/button>/);
  assert.equal((html.match(/id="attendance-page-size"/g) || []).length, 1);
  assert.match(html, /name="pageSize" form="attendance-filters"/);
  assert.match(html, /Showing 0-0 of 0/);
  assert.match(html, /href="\?sessionId=11&amp;tableDay=2026-06-03&amp;search=&amp;status=&amp;pageSize=25&amp;page=1"/);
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

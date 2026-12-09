const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const { pool, closePool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const {
  assembleStudentMyEvents,
  countRegisteredOrInterestedEvents,
  formatMyEventTime,
  getStudentMyEvents,
  getStudentMyEventsCount,
  getUpcomingStudentMyEvents,
} = require('../services/student-my-events.service');
const {
  applyStudentMyEventsFilter,
  selectStudentMyEventsDay,
  toggleStudentMyEventsAttendancePanel,
} = require('../public/js/student-my-events');

function event(overrides = {}) {
  return {
    id: '1',
    title: 'Campus Forum',
    organization_name: 'CSPC Student Council',
    poster_path: null,
    location: 'Main Hall',
    start_at: '2026-05-01 09:00:00',
    end_at: '2026-05-01 12:00:00',
    attendance_enabled: 0,
    attendance_frequency: 'once_per_event',
    is_registered: 0,
    is_interested: 0,
    ...overrides,
  };
}

test('standalone My Events uses a user-scoped read-only query and includes each event relationship', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('FROM events e')) {
      return [[event({
        is_registered: 1,
        attendance_enabled: 1,
        attendance_frequency: 'once_per_event',
      })]];
    }
    return [[{
      event_id: '1',
      session_type: 'event',
      session_date: null,
      record_id: '55',
      attendance_status: 'present',
    }]];
  });

  const result = await getStudentMyEvents(42);

  assert.equal(result.summary.totalEvents, 1);
  assert.equal(result.summary.registered, 1);
  assert.equal(result.summary.attended, 1);
  assert.equal(result.events[0].statusLabel, 'Attended');
  assert.equal(statements.length, 2);
  assert.deepEqual(statements[0].params, [42, 42, 42, 42, 42]);
  assert.deepEqual(statements[1].params, [42, '1']);
  assert.match(statements[0].sql, /event_registrations er[\s\S]*er\.user_id = \? AND er\.status = 'registered'/);
  assert.match(statements[0].sql, /event_interests ei[\s\S]*ei\.user_id = \?/);
  assert.match(statements[0].sql, /event_attendance_records r[\s\S]*r\.user_id = \?[\s\S]*r\.attendance_status IN \('present', 'absent', 'excused'\)/);
  assert.match(statements[1].sql, /r\.user_id = \?/);
  assert.doesNotMatch(statements.map((statement) => statement.sql).join('\n'), /\b(?:INSERT|UPDATE|DELETE)\b/i);
});

test('My Events rejects invalid student IDs before querying', async (t) => {
  t.mock.method(pool, 'execute', async () => {
    throw new Error('Database should not be queried for an invalid student ID.');
  });

  await assert.rejects(getStudentMyEvents('not-a-student'), TypeError);
});

test('My Events KPI counts registered and interested events once and excludes unrelated events', async (t) => {
  let executedSql;
  let queryParameters;
  t.mock.method(pool, 'execute', async (sql, params) => {
    executedSql = sql;
    queryParameters = params;
    return [[
      { id: 10, is_registered: 1, is_interested: 0 },
      { id: 11, is_registered: 0, is_interested: 1 },
      { id: 12, is_registered: 1, is_interested: 1 },
      { id: 12, is_registered: 1, is_interested: 1 },
      { id: 13, is_registered: 0, is_interested: 0 },
    ]];
  });

  assert.equal(await getStudentMyEventsCount(42), 3);
  assert.deepEqual(queryParameters, [42, 42, 42, 42]);
  assert.match(executedSql, /e\.status IN \('published', 'completed', 'cancelled'\)/);
  assert.match(executedSql, /e\.deleted_at IS NULL/);
  assert.match(executedSql, /e\.status = 'cancelled' OR/);
  assert.match(executedSql, /INNER JOIN organizations o ON o\.id = e\.organization_id/);
  assert.match(executedSql, /event_registrations er[\s\S]*er\.status = 'registered'/);
  assert.match(executedSql, /event_interests ei[\s\S]*ei\.user_id = \?/);
  assert.doesNotMatch(executedSql, /event_attendance_records/);
});

test('My Events KPI rejects invalid student IDs before querying', async (t) => {
  t.mock.method(pool, 'execute', async () => {
    throw new Error('Database should not be queried for an invalid student ID.');
  });

  await assert.rejects(getStudentMyEventsCount(0), TypeError);
});

test('upcoming My Events include registered or interested events, sorted and capped at three', async (t) => {
  let executedSql;
  let queryParameters;
  t.mock.method(pool, 'execute', async (sql, params) => {
    executedSql = sql;
    queryParameters = params;
    return [[
      { id: 10, start_at: '2026-12-10 09:00:00', is_registered: 1, is_interested: 1 },
      { id: 11, start_at: '2026-12-11 09:00:00', is_registered: 0, is_interested: 1 },
      { id: 12, start_at: '2026-12-12 09:00:00', is_registered: 1, is_interested: 0 },
      { id: 13, start_at: '2026-12-13 09:00:00', is_registered: 0, is_interested: 1 },
    ]];
  });

  const events = await getUpcomingStudentMyEvents(42, { limit: 9 });

  assert.equal(events.length, 3);
  assert.deepEqual(events.map((eventRow) => eventRow.id), [10, 11, 12]);
  assert.deepEqual(events.map((eventRow) => eventRow.participationStatus), [
    'Registered',
    'Interested',
    'Registered',
  ]);
  assert.deepEqual(queryParameters, [42, 42, 42, 42, 3]);
  assert.match(executedSql, /SELECT DISTINCT/);
  assert.match(executedSql, /e\.status = 'published'/);
  assert.match(executedSql, /e\.deleted_at IS NULL/);
  assert.match(executedSql, /e\.start_at >= CURRENT_TIMESTAMP/);
  assert.ok(executedSql.includes(EVENT_PUBLICATION_VISIBILITY_CONDITION));
  assert.match(executedSql, /event_registrations er[\s\S]*er\.status = 'registered'/);
  assert.match(executedSql, /event_interests ei[\s\S]*ei\.user_id = \?/);
  assert.match(executedSql, /ORDER BY e\.start_at ASC, e\.id ASC/);
  assert.match(executedSql, /LIMIT \?/);
  assert.doesNotMatch(executedSql, /e\.status = 'cancelled'/);
});

test('standalone event relationships are deduplicated and interested-only events contribute to total', () => {
  const result = assembleStudentMyEvents([
    event({
      id: '1',
      is_registered: 1,
      is_interested: 1,
      attendance_enabled: 1,
    }),
    event({ id: '1', is_registered: 1, is_interested: 1, attendance_enabled: 1 }),
    event({ id: '2', is_interested: 1 }),
    event({ id: '3', is_registered: 1 }),
    event({ id: '4' }),
  ], [
    {
      event_id: '1',
      session_type: 'event',
      session_date: null,
      record_id: '51',
      attendance_status: 'present',
    },
    {
      event_id: '4',
      session_type: 'event',
      session_date: null,
      record_id: '54',
      attendance_status: 'present',
    },
  ]);

  assert.deepEqual(result.summary, { totalEvents: 4, registered: 2, attended: 2 });
  assert.deepEqual(result.events.map((item) => item.id), ['1', '2', '3', '4']);
  assert.equal(result.events[0].statusLabel, 'Attended');
  assert.equal(result.events[0].isInterested, true);
  assert.equal(result.events[1].statusLabel, 'Interested');
  assert.equal(result.events[2].statusLabel, 'Registered');
  assert.equal(result.events[3].statusLabel, 'Attended');
  assert.equal(countRegisteredOrInterestedEvents([
    event({ id: 1, is_registered: 1 }),
    event({ id: 2, is_interested: 1 }),
    event({ id: 3, is_registered: 1, is_interested: 1 }),
    event({ id: 3, is_registered: 1, is_interested: 1 }),
    event({ id: 4 }),
  ]), 3);
});

test('a saved attendance-only event is included without treating an absent record as attended', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('FROM events e')) {
      return [[event({
        id: '12',
        attendance_enabled: 1,
        attendance_frequency: 'once_per_event',
      })]];
    }
    return [[{
      event_id: '12',
      session_type: 'event',
      session_date: null,
      record_id: '120',
      attendance_status: 'absent',
    }]];
  });

  const result = await getStudentMyEvents(42);

  assert.equal(result.summary.totalEvents, 1);
  assert.equal(result.summary.attended, 0);
  assert.equal(result.events[0].statusLabel, 'Attendance Recorded');
  assert.equal(result.events[0].attendance.days[0].sessions[0].statusLabel, 'Absent');
  assert.match(statements[0].sql, /attendance_status IN \('present', 'absent', 'excused'\)/);
});

test('once-per-day attendance shows actual dates and leaves missing records Pending', () => {
  const result = assembleStudentMyEvents([
    event({
      id: '10',
      attendance_enabled: 1,
      attendance_frequency: 'once_per_day',
      start_at: '2026-05-01 09:00:00',
      end_at: '2026-05-02 17:00:00',
      is_registered: 1,
    }),
  ], [{
    event_id: '10',
    session_type: 'day',
    session_date: '2026-05-01',
    record_id: '101',
    attendance_status: 'present',
  }]);

  const [item] = result.events;
  assert.equal(item.statusLabel, 'Partially Attended');
  assert.equal(item.attendance.expectedSessionCount, 2);
  assert.equal(item.attendance.presentSessionCount, 1);
  assert.equal(result.summary.attended, 1);
  assert.deepEqual(item.attendance.days.map((day) => day.dateLabel), ['May 1, 2026', 'May 2, 2026']);
  assert.equal(item.attendance.days[0].sessions[0].statusLabel, 'Present');
  assert.equal(item.attendance.days[1].sessions[0].statusLabel, 'Pending');
});

test('multiple-per-day progress counts only matching saved records, not missing or invalid sessions', () => {
  const result = assembleStudentMyEvents([
    event({
      id: '11',
      attendance_enabled: 1,
      attendance_frequency: 'multiple_per_day',
      start_at: '2026-05-01 09:00:00',
      end_at: '2026-05-02 15:00:00',
      is_registered: 1,
    }),
  ], [
    {
      event_id: '11',
      session_type: 'am',
      session_date: '2026-05-01',
      record_id: '111',
      attendance_status: 'present',
    },
    {
      event_id: '11',
      session_type: 'pm',
      session_date: '2026-05-01',
      record_id: '112',
      attendance_status: 'absent',
    },
    {
      event_id: '11',
      session_type: 'am',
      session_date: '2026-05-02',
      record_id: null,
      attendance_status: 'present',
    },
  ]);

  const [item] = result.events;
  assert.equal(item.attendance.expectedSessionCount, 4);
  assert.equal(item.attendance.presentSessionCount, 1);
  assert.equal(item.attendance.days[0].sessions[1].statusLabel, 'Absent');
  assert.equal(item.attendance.days[1].sessions[0].statusLabel, 'Pending');
  assert.equal(item.attendance.days[1].sessions[1].statusLabel, 'Pending');
});

test('12-hour event time formatting includes midnight, noon, AM, and PM', () => {
  assert.equal(formatMyEventTime(new Date('2026-04-04T16:00:00.000Z')), '12:00 AM');
  assert.equal(formatMyEventTime(new Date('2026-04-04T04:00:00.000Z')), '12:00 PM');
  assert.equal(formatMyEventTime(new Date('2026-04-04T01:05:00.000Z')), '9:05 AM');
  assert.equal(formatMyEventTime(new Date('2026-04-04T07:05:00.000Z')), '3:05 PM');
});

test('standalone filters, attendance disclosure, and day selection remain repeatable', () => {
  const items = [
    { dataset: { eventRegistered: 'true', eventInterested: 'false', eventAttended: 'false' }, hidden: false },
    { dataset: { eventRegistered: 'false', eventInterested: 'true', eventAttended: 'true' }, hidden: false },
  ];
  const emptyMessage = { hidden: true };

  assert.equal(applyStudentMyEventsFilter(items, 'registered', emptyMessage), 1);
  assert.equal(items[0].hidden, false);
  assert.equal(items[1].hidden, true);
  assert.equal(emptyMessage.hidden, true);
  assert.equal(applyStudentMyEventsFilter(items, 'attended', emptyMessage), 1);
  assert.equal(items[0].hidden, true);
  assert.equal(items[1].hidden, false);
  assert.equal(applyStudentMyEventsFilter(items, 'interested', emptyMessage), 1);
  assert.equal(applyStudentMyEventsFilter(items, 'all', emptyMessage), 2);

  const attributes = new Map([['aria-expanded', 'false']]);
  const toggle = {
    getAttribute: (name) => attributes.get(name),
    setAttribute: (name, value) => attributes.set(name, value),
  };
  const panel = { hidden: true };
  assert.equal(toggleStudentMyEventsAttendancePanel(toggle, panel), true);
  assert.equal(attributes.get('aria-expanded'), 'true');
  assert.equal(panel.hidden, false);
  assert.equal(toggleStudentMyEventsAttendancePanel(toggle, panel), false);
  assert.equal(attributes.get('aria-expanded'), 'false');
  assert.equal(panel.hidden, true);

  const buttons = [
    { dataset: { dayIndex: '0', dateLabel: 'May 1, 2026', dateKey: '2026-05-01' }, attributes: new Map() },
    { dataset: { dayIndex: '1', dateLabel: 'May 2, 2026', dateKey: '2026-05-02' }, attributes: new Map() },
  ].map((button) => ({
    ...button,
    setAttribute: (name, value) => button.attributes.set(name, value),
  }));
  const panels = [
    { dataset: { dayIndex: '0' }, hidden: false },
    { dataset: { dayIndex: '1' }, hidden: true },
  ];
  const selectedDateAttributes = new Map([['datetime', '2026-05-01']]);
  const selectedDate = {
    textContent: 'May 1, 2026',
    setAttribute: (name, value) => selectedDateAttributes.set(name, value),
  };
  selectStudentMyEventsDay(buttons, panels, selectedDate, buttons[1]);
  assert.equal(buttons[0].attributes.get('aria-pressed'), 'false');
  assert.equal(buttons[1].attributes.get('aria-pressed'), 'true');
  assert.equal(panels[0].hidden, true);
  assert.equal(panels[1].hidden, false);
  assert.equal(selectedDate.textContent, 'May 2, 2026');
  assert.equal(selectedDateAttributes.get('datetime'), '2026-05-02');
});

test('standalone My Events renders compact event details, filters, and collapsed attendance controls', async () => {
  const myEventsData = assembleStudentMyEvents([
    event({
      id: '20',
      is_registered: 1,
      is_interested: 1,
      attendance_enabled: 1,
      attendance_frequency: 'once_per_day',
      start_at: '2026-05-01 09:00:00',
      end_at: '2026-05-02 17:00:00',
    }),
    event({
      id: '21',
      is_interested: 1,
      title: 'Research Workshop',
    }),
  ], [{
    event_id: '20',
    session_type: 'day',
    session_date: '2026-05-01',
    record_id: '201',
    attendance_status: 'present',
  }]);
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'student', 'participation.ejs'), {
    myEventsData,
  });

  assert.match(html, /Total Events[\s\S]*Registered[\s\S]*Attended/);
  assert.match(html, /data-my-events-filter="all"/);
  assert.match(html, /data-my-events-filter="registered"/);
  assert.match(html, /data-my-events-filter="interested"/);
  assert.match(html, /data-my-events-filter="attended"/);
  assert.match(html, /Partially Attended/);
  assert.equal((html.match(/class="student-my-events__status student-my-events__status--interested">Interested<\/span>/g) || []).length, 1);
  assert.doesNotMatch(html, /student-my-events__relationships/);
  assert.match(html, /aria-expanded="false"[\s\S]*aria-controls="student-my-events-attendance-20"/);
  assert.match(html, /Selected date: <time datetime="2026-05-01" data-my-event-attendance-selected-date>May 1, 2026<\/time>/);
  assert.match(html, /Pending/);
  assert.match(html, /href="\/student\/activities\/20\?returnTo=%2Fstudent%2Fparticipation"/);
  assert.match(html, /student-my-events__poster/);
  assert.match(html, /student-my-events__action/);
  assert.match(html, /<div class="student-my-events__event-heading">[\s\S]*?<h2 class="student-my-events__title">Campus Forum<\/h2>[\s\S]*?<a class="student-my-events__action"/);
  assert.ok(html.indexOf('student-my-events__action') < html.indexOf('student-my-events__details'));
  assert.ok(html.indexOf('student-my-events__details') < html.indexOf('student-my-events__attendance'));
  assert.match(html, /student-my-events__badges">[\s\S]*?student-my-events__organization-badge"[^>]*>CSC<\/span>\s*<span class="student-my-events__status student-my-events__status--interested">Interested<\/span>/);

  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'student-my-events.css'), 'utf8');
  assert.match(styles, /\.student-my-events__heading\s*\{[^}]*display:\s*grid;[^}]*justify-items:\s*start;/);
  assert.match(styles, /\.student-my-events__card\s*\{[^}]*grid-template-columns:\s*128px minmax\(0,\s*1fr\);/);
  assert.match(styles, /\.student-my-events__poster\s*\{[^}]*aspect-ratio:\s*3 \/ 4;[^}]*object-fit:\s*contain;/);
  assert.doesNotMatch(styles, /\.student-my-events__poster\s*\{[^}]*object-fit:\s*cover;/);
  assert.match(styles, /\.student-my-events__attendance\s*\{[^}]*grid-column:\s*1 \/ -1;[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.doesNotMatch(styles, /\.student-my-events__attendance\s*\{[^}]*border:\s*1px solid/);
  assert.match(styles, /\.student-my-events__filters\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;[^}]*width:\s*fit-content;/);
  assert.doesNotMatch(html, /data-dashboard-my-events|Recent Updates|Published Campus Opportunities/);
  assert.doesNotMatch(html, /No upcoming event registrations/);
});

test.after(async () => {
  await closePool();
});

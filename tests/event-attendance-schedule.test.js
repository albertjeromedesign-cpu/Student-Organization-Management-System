const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildEventAttendanceSessionSchedule,
  EventAttendanceScheduleError,
  sqlDateTime,
} = require('../utils/event-attendance-schedule');

test('SQL datetime formatter is exported for event services', () => {
  assert.equal(typeof sqlDateTime, 'function');
  assert.equal(sqlDateTime(new Date(2026, 5, 3, 9, 30, 0)), '2026-06-03 09:30:00');
});

test('once-per-event attendance creates one session spanning the event', () => {
  assert.deepEqual(
    buildEventAttendanceSessionSchedule({
      startAt: '2026-06-03 09:30:00',
      endAt: '2026-06-05 16:00:00',
      frequency: 'once_per_event',
    }),
    [{
      key: 'event',
      type: 'event',
      date: null,
      startAt: '2026-06-03 09:30:00',
      endAt: '2026-06-05 16:00:00',
    }],
  );
});

test('once-per-day sessions include each calendar day intersecting the event', () => {
  const sessions = buildEventAttendanceSessionSchedule({
    startAt: '2026-06-03 22:00:00',
    endAt: '2026-06-05 00:00:00',
    frequency: 'once_per_day',
  });

  assert.deepEqual(sessions.map(({ key, startAt, endAt }) => ({ key, startAt, endAt })), [
    { key: 'day-2026-06-03', startAt: '2026-06-03 22:00:00', endAt: '2026-06-04 00:00:00' },
    { key: 'day-2026-06-04', startAt: '2026-06-04 00:00:00', endAt: '2026-06-05 00:00:00' },
  ]);
});

test('multiple-per-day sessions use noon as the AM/PM boundary and omit non-overlapping periods', () => {
  const sessions = buildEventAttendanceSessionSchedule({
    startAt: '2026-06-03 11:00:00',
    endAt: '2026-06-04 13:00:00',
    frequency: 'multiple_per_day',
  });

  assert.deepEqual(sessions.map(({ key, startAt, endAt }) => ({ key, startAt, endAt })), [
    { key: 'am-2026-06-03', startAt: '2026-06-03 11:00:00', endAt: '2026-06-03 12:00:00' },
    { key: 'pm-2026-06-03', startAt: '2026-06-03 12:00:00', endAt: '2026-06-04 00:00:00' },
    { key: 'am-2026-06-04', startAt: '2026-06-04 00:00:00', endAt: '2026-06-04 12:00:00' },
    { key: 'pm-2026-06-04', startAt: '2026-06-04 12:00:00', endAt: '2026-06-04 13:00:00' },
  ]);
});

test('daily session date counts remain correct across daylight-saving transitions', () => {
  const previousTimeZone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const sessions = buildEventAttendanceSessionSchedule({
      startAt: '2026-03-07 23:00:00',
      endAt: '2026-03-09 00:00:00',
      frequency: 'once_per_day',
    });
    assert.deepEqual(sessions.map(({ key }) => key), [
      'day-2026-03-07',
      'day-2026-03-08',
    ]);
  } finally {
    if (previousTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimeZone;
  }
});

test('invalid attendance frequencies and invalid event ranges are rejected', () => {
  assert.throws(
    () => buildEventAttendanceSessionSchedule({
      startAt: '2026-06-03 09:00:00',
      endAt: '2026-06-03 10:00:00',
      frequency: 'weekly',
    }),
    EventAttendanceScheduleError,
  );
  assert.throws(
    () => buildEventAttendanceSessionSchedule({
      startAt: '2026-06-03 10:00:00',
      endAt: '2026-06-03 10:00:00',
      frequency: 'once_per_day',
    }),
    EventAttendanceScheduleError,
  );
});

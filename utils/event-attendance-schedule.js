const ATTENDANCE_FREQUENCIES = Object.freeze([
  'once_per_event',
  'once_per_day',
  'multiple_per_day',
]);

const MAX_ATTENDANCE_SCHEDULE_DAYS = 3660;

class EventAttendanceScheduleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EventAttendanceScheduleError';
    this.status = 400;
  }
}

function localDate(value) {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return new Date(
      value.getFullYear(),
      value.getMonth(),
      value.getDate(),
      value.getHours(),
      value.getMinutes(),
      value.getSeconds(),
      value.getMilliseconds(),
    );
  }

  if (typeof value !== 'string') return null;
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/);
  if (match) {
    const [, year, month, day, hour = '0', minute = '0', second = '0', millisecond = '0'] = match;
    const date = new Date(0);
    date.setFullYear(Number(year), Number(month) - 1, Number(day));
    date.setHours(Number(hour), Number(minute), Number(second), Number(millisecond.padEnd(3, '0')));
    if (
      date.getFullYear() !== Number(year)
      || date.getMonth() !== Number(month) - 1
      || date.getDate() !== Number(day)
      || date.getHours() !== Number(hour)
      || date.getMinutes() !== Number(minute)
      || date.getSeconds() !== Number(second)
    ) return null;
    return date;
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function dateKey(value) {
  const pad = (part) => String(part).padStart(2, '0');
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}

function sqlDateTime(value) {
  const pad = (part) => String(part).padStart(2, '0');
  return `${dateKey(value)} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`;
}

function buildEventAttendanceSessionSchedule({ startAt, endAt, frequency }) {
  if (!ATTENDANCE_FREQUENCIES.includes(frequency)) {
    throw new EventAttendanceScheduleError('Choose a valid attendance frequency.');
  }

  const start = localDate(startAt);
  const end = localDate(endAt);
  if (!start || !end || end <= start) {
    throw new EventAttendanceScheduleError('A valid event start and end time are required to create attendance sessions.');
  }

  if (frequency === 'once_per_event') {
    return [{
      key: 'event',
      type: 'event',
      date: null,
      startAt: sqlDateTime(start),
      endAt: sqlDateTime(end),
    }];
  }

  const sessions = [];
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const lastDayExclusive = new Date(end.getFullYear(), end.getMonth(), end.getDate());
  if (
    end.getHours() !== 0
    || end.getMinutes() !== 0
    || end.getSeconds() !== 0
    || end.getMilliseconds() !== 0
  ) {
    lastDayExclusive.setDate(lastDayExclusive.getDate() + 1);
  }
  const dateOrdinal = (value) => Date.UTC(
    value.getFullYear(),
    value.getMonth(),
    value.getDate(),
  ) / 86400000;
  const dayCount = dateOrdinal(lastDayExclusive) - dateOrdinal(day);
  if (dayCount < 1 || dayCount > MAX_ATTENDANCE_SCHEDULE_DAYS) {
    throw new EventAttendanceScheduleError('The event attendance schedule must cover no more than ten years.');
  }

  for (let dayIndex = 0; dayIndex < dayCount; dayIndex += 1) {
    const dayStart = new Date(day.getTime());
    dayStart.setDate(dayStart.getDate() + dayIndex);
    const nextDay = new Date(dayStart.getTime());
    nextDay.setDate(nextDay.getDate() + 1);
    const dayKey = dateKey(dayStart);
    const eventDayStart = new Date(Math.max(start.getTime(), dayStart.getTime()));
    const eventDayEnd = new Date(Math.min(end.getTime(), nextDay.getTime()));
    if (eventDayEnd <= eventDayStart) continue;

    if (frequency === 'once_per_day') {
      sessions.push({
        key: `day-${dayKey}`,
        type: 'day',
        date: dayKey,
        startAt: sqlDateTime(eventDayStart),
        endAt: sqlDateTime(eventDayEnd),
      });
      continue;
    }

    const noon = new Date(dayStart.getTime());
    noon.setHours(12, 0, 0, 0);
    const periods = [
      { type: 'am', start: dayStart, end: noon },
      { type: 'pm', start: noon, end: nextDay },
    ];
    for (const period of periods) {
      const sessionStart = new Date(Math.max(eventDayStart.getTime(), period.start.getTime()));
      const sessionEnd = new Date(Math.min(eventDayEnd.getTime(), period.end.getTime()));
      if (sessionEnd <= sessionStart) continue;
      sessions.push({
        key: `${period.type}-${dayKey}`,
        type: period.type,
        date: dayKey,
        startAt: sqlDateTime(sessionStart),
        endAt: sqlDateTime(sessionEnd),
      });
    }
  }

  if (!sessions.length) {
    throw new EventAttendanceScheduleError('The event time range does not produce any attendance sessions.');
  }
  return sessions;
}

module.exports = {
  ATTENDANCE_FREQUENCIES,
  EventAttendanceScheduleError,
  buildEventAttendanceSessionSchedule,
  dateKey,
  localDate,
  sqlDateTime,
};

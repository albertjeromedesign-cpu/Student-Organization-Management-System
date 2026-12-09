const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const {
  buildEventAttendanceSessionSchedule,
  dateKey,
} = require('../utils/event-attendance-schedule');

const STUDENT_MY_EVENTS_EVENT_CONDITION = `
  e.status IN ('published', 'completed', 'cancelled')
  AND e.deleted_at IS NULL
  AND (e.status = 'cancelled' OR ${EVENT_PUBLICATION_VISIBILITY_CONDITION})
`;

const STUDENT_REGISTERED_EVENT_CONDITION = `
  EXISTS (
    SELECT 1 FROM event_registrations er
    WHERE er.event_id = e.id AND er.user_id = ? AND er.status = 'registered'
  )
`;

const STUDENT_INTERESTED_EVENT_CONDITION = `
  EXISTS (
    SELECT 1 FROM event_interests ei
    WHERE ei.event_id = e.id AND ei.user_id = ?
  )
`;

function isEnabled(value) {
  return value === true || Number(value) === 1;
}

function countRegisteredOrInterestedEvents(eventRows) {
  const eventIds = new Set();
  for (const row of eventRows) {
    if (!isEnabled(row.is_registered) && !isEnabled(row.is_interested)) continue;
    if (row.id !== null && row.id !== undefined) eventIds.add(String(row.id));
  }
  return eventIds.size;
}

function normalizeSessionDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return dateKey(value);
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function formatMyEventTime(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function formatMyEventDate(value) {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

function formatMyEventAttendanceDate(value) {
  const date = normalizeSessionDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(new Date(`${date}T12:00:00.000Z`));
}

function formatOrganizationAbbreviation(name) {
  const words = String(name || '').match(/[A-Za-z0-9]+/g) || [];
  const abbreviation = words
    .filter((word) => word.length > 1)
    .slice(0, 4)
    .map((word) => word[0])
    .join('')
    .toUpperCase();
  return abbreviation || String(name || '').trim().slice(0, 3).toUpperCase();
}

function getSessionIdentity(session) {
  const type = String(session.session_type || '');
  if (type === 'event') return 'event';
  const sessionDate = normalizeSessionDate(session.session_date);
  if (!['day', 'am', 'pm'].includes(type) || !sessionDate) return null;
  return `${type}-${sessionDate}`;
}

function getSessionStatusLabel(status) {
  if (status === 'present') return 'Present';
  if (status === 'absent') return 'Absent';
  if (status === 'excused') return 'Excused';
  return 'Pending';
}

function getSessionLabel(type) {
  if (type === 'event') return 'Event Attendance';
  if (type === 'day') return 'Daily Attendance';
  if (type === 'am') return 'AM Attendance';
  return 'PM Attendance';
}

function buildAttendanceProgress(event, rows) {
  const schedule = buildEventAttendanceSessionSchedule({
    startAt: event.start_at,
    endAt: event.end_at,
    frequency: event.attendance_frequency || 'once_per_event',
  });
  const scheduleByKey = new Map(schedule.map((session) => [session.key, session]));
  const statusByKey = new Map();
  const statusPriority = { absent: 1, excused: 2, present: 3 };

  for (const row of rows) {
    const key = getSessionIdentity(row);
    if (!key || !scheduleByKey.has(key) || !row.record_id) continue;
    const status = ['present', 'absent', 'excused'].includes(row.attendance_status)
      ? row.attendance_status
      : null;
    if (!status) continue;
    const existing = statusByKey.get(key);
    if (!existing || statusPriority[status] > statusPriority[existing]) {
      statusByKey.set(key, status);
    }
  }

  const daysByDate = new Map();
  for (const session of schedule) {
    const dayKey = session.date || 'event';
    if (!daysByDate.has(dayKey)) {
      daysByDate.set(dayKey, {
        date: session.date,
        dateLabel: session.date ? formatMyEventAttendanceDate(session.date) : '',
        sessions: [],
      });
    }
    const status = statusByKey.get(session.key) || 'pending';
    daysByDate.get(dayKey).sessions.push({
      key: session.key,
      type: session.type,
      label: getSessionLabel(session.type),
      status,
      statusLabel: getSessionStatusLabel(status),
    });
  }

  const days = [...daysByDate.values()].map((day, index) => ({
    ...day,
    label: `Day ${index + 1}`,
  }));
  const expectedSessionCount = schedule.length;
  const presentSessionCount = [...statusByKey.values()].filter((status) => status === 'present').length;
  return {
    expectedSessionCount,
    presentSessionCount,
    isAttended: presentSessionCount > 0,
    isComplete: expectedSessionCount > 0 && presentSessionCount === expectedSessionCount,
    days,
  };
}

function assembleStudentMyEvents(eventRows, sessionRows) {
  const sessionsByEvent = new Map();
  for (const row of sessionRows) {
    const eventId = String(row.event_id);
    if (!sessionsByEvent.has(eventId)) sessionsByEvent.set(eventId, []);
    sessionsByEvent.get(eventId).push(row);
  }

  const uniqueEvents = new Map();
  for (const row of eventRows) {
    const eventId = String(row.id);
    if (!uniqueEvents.has(eventId)) {
      uniqueEvents.set(eventId, { ...row });
      continue;
    }
    const existing = uniqueEvents.get(eventId);
    existing.is_registered = isEnabled(existing.is_registered) || isEnabled(row.is_registered) ? 1 : 0;
    existing.is_interested = isEnabled(existing.is_interested) || isEnabled(row.is_interested) ? 1 : 0;
  }

  const events = [];
  for (const row of uniqueEvents.values()) {
    const eventSessions = sessionsByEvent.get(String(row.id)) || [];
    const hasSavedAttendance = eventSessions.some((session) => Boolean(session.record_id));
    const attendance = isEnabled(row.attendance_enabled) || hasSavedAttendance
      ? buildAttendanceProgress(row, eventSessions)
      : null;
    const isRegistered = isEnabled(row.is_registered);
    const isInterested = isEnabled(row.is_interested);
    const isAttended = Boolean(attendance && attendance.isAttended);

    if (!isRegistered && !isInterested && !hasSavedAttendance) continue;

    const statusLabel = isAttended
      ? (attendance.isComplete ? 'Attended' : 'Partially Attended')
      : (isRegistered ? 'Registered' : (isInterested ? 'Interested' : 'Attendance Recorded'));

    const startTime = formatMyEventTime(row.start_at);
    const endTime = formatMyEventTime(row.end_at);
    const startDate = formatMyEventDate(row.start_at);
    const endDate = formatMyEventDate(row.end_at);
    const sameDate = startDate && endDate && startDate === endDate;

    events.push({
      ...row,
      id: String(row.id),
      organization_abbreviation: formatOrganizationAbbreviation(row.organization_name),
      isRegistered,
      isInterested,
      isAttended,
      statusLabel,
      statusType: isAttended
        ? (attendance.isComplete ? 'attended' : 'partial')
        : (isRegistered ? 'registered' : (isInterested ? 'interested' : 'recorded')),
      dateLabel: !startDate
        ? 'Date to be announced'
        : (sameDate ? startDate : `${startDate} - ${endDate || startDate}`),
      timeLabel: startTime && endTime
        ? `${startTime} - ${endTime}`
        : (startTime || endTime || 'Time to be announced'),
      attendance,
    });
  }

  return {
    events,
    summary: {
      totalEvents: events.length,
      registered: events.filter((event) => event.isRegistered).length,
      attended: events.filter((event) => event.isAttended).length,
    },
  };
}

async function getStudentMyEventsCount(userId) {
  const studentId = Number(userId);
  if (!Number.isSafeInteger(studentId) || studentId <= 0) {
    throw new TypeError('A valid student ID is required to count My Events.');
  }

  const [eventRows] = await pool.execute(
    `SELECT e.id,
            ${STUDENT_REGISTERED_EVENT_CONDITION} AS is_registered,
            ${STUDENT_INTERESTED_EVENT_CONDITION} AS is_interested
     FROM events e
     INNER JOIN organizations o ON o.id = e.organization_id
     WHERE ${STUDENT_MY_EVENTS_EVENT_CONDITION}
       AND (${STUDENT_REGISTERED_EVENT_CONDITION}
            OR ${STUDENT_INTERESTED_EVENT_CONDITION})`,
    [studentId, studentId, studentId, studentId],
  );
  return countRegisteredOrInterestedEvents(eventRows);
}

async function getUpcomingStudentMyEvents(userId, { limit = 3 } = {}) {
  const studentId = Number(userId);
  if (!Number.isSafeInteger(studentId) || studentId <= 0) {
    throw new TypeError('A valid student ID is required to load upcoming My Events.');
  }
  const parsedLimit = Number.parseInt(limit, 10);
  const safeLimit = Number.isFinite(parsedLimit)
    ? Math.min(3, Math.max(1, parsedLimit))
    : 3;

  const [eventRows] = await pool.execute(
    `SELECT DISTINCT
       e.id, e.title, e.slug, e.start_at, e.end_at,
       o.name AS organization_name,
       ${STUDENT_REGISTERED_EVENT_CONDITION} AS is_registered,
       ${STUDENT_INTERESTED_EVENT_CONDITION} AS is_interested
     FROM events e
     INNER JOIN organizations o ON o.id = e.organization_id
     WHERE e.status = 'published'
       AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       AND e.start_at >= CURRENT_TIMESTAMP
       AND (${STUDENT_REGISTERED_EVENT_CONDITION}
            OR ${STUDENT_INTERESTED_EVENT_CONDITION})
     ORDER BY e.start_at ASC, e.id ASC
     LIMIT ?`,
    [studentId, studentId, studentId, studentId, safeLimit],
  );

  return eventRows.slice(0, safeLimit).map((row) => ({
    ...row,
    participationStatus: isEnabled(row.is_registered) ? 'Registered' : 'Interested',
  }));
}

async function getStudentMyEvents(userId) {
  const studentId = Number(userId);
  if (!Number.isSafeInteger(studentId) || studentId <= 0) {
    throw new TypeError('A valid student ID is required to load My Events.');
  }

  const eventSql = `
    SELECT
      e.id, e.organization_id, e.title, e.poster_path, e.location,
      e.start_at, e.end_at, e.attendance_enabled, e.attendance_frequency,
      o.name AS organization_name,
      EXISTS (
        SELECT 1 FROM event_registrations er
        WHERE er.event_id = e.id AND er.user_id = ? AND er.status = 'registered'
      ) AS is_registered,
      EXISTS (
        SELECT 1 FROM event_interests ei
        WHERE ei.event_id = e.id AND ei.user_id = ?
      ) AS is_interested
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE ${STUDENT_MY_EVENTS_EVENT_CONDITION}
      AND (
        ${STUDENT_REGISTERED_EVENT_CONDITION}
        OR ${STUDENT_INTERESTED_EVENT_CONDITION}
        OR EXISTS (
          SELECT 1
          FROM event_attendance_sessions s
          INNER JOIN event_attendance_records r ON r.session_id = s.id
          WHERE s.event_id = e.id
            AND r.user_id = ?
            AND r.attendance_status IN ('present', 'absent', 'excused')
        )
      )
    ORDER BY
      (COALESCE(e.end_at, e.start_at) < CURRENT_TIMESTAMP) ASC,
      CASE WHEN COALESCE(e.end_at, e.start_at) >= CURRENT_TIMESTAMP THEN e.start_at END ASC,
      CASE WHEN COALESCE(e.end_at, e.start_at) < CURRENT_TIMESTAMP THEN e.start_at END DESC,
      e.id DESC
  `;
  const [eventRows] = await pool.execute(eventSql, [
    studentId,
    studentId,
    studentId,
    studentId,
    studentId,
  ]);
  if (!eventRows.length) return assembleStudentMyEvents([], []);

  const eventIds = eventRows.map((event) => event.id);
  const placeholders = eventIds.map(() => '?').join(', ');
  const [sessionRows] = await pool.execute(
    `SELECT s.event_id, s.session_type, s.session_date,
            r.id AS record_id, r.attendance_status
     FROM event_attendance_sessions s
     LEFT JOIN event_attendance_records r
       ON r.session_id = s.id AND r.user_id = ?
     WHERE s.event_id IN (${placeholders})
     ORDER BY s.event_id ASC, s.session_date ASC,
              FIELD(s.session_type, 'event', 'day', 'am', 'pm'), s.id ASC`,
    [studentId, ...eventIds],
  );

  return assembleStudentMyEvents(eventRows, sessionRows);
}

module.exports = {
  assembleStudentMyEvents,
  buildAttendanceProgress,
  countRegisteredOrInterestedEvents,
  formatMyEventAttendanceDate,
  formatMyEventDate,
  formatMyEventTime,
  formatOrganizationAbbreviation,
  getStudentMyEvents,
  getStudentMyEventsCount,
  getUpcomingStudentMyEvents,
};

const {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} = require('crypto');
const QRCode = require('qrcode');
const { pool } = require('../config/database');
const { loadConfig } = require('../config/env');
const { logAuditEvent } = require('./audit.service');
const {
  hasOrganizationPermission,
  isActiveSystemAdministrator,
} = require('./organization-authorization-policy');
const { getCurrentOrganizationYearAssignment } = require('./organization-academic-year.service');
const { assertOrganizationResourceMutationAllowed } = require('./organization-resource-year.service');
const { isRegistrationRequired } = require('../utils/event-registration-policy');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const {
  buildEventAttendanceSessionSchedule,
  dateKey,
} = require('../utils/event-attendance-schedule');

const ATTENDANCE_PERMISSION = 'organization.event_attendance_manage';
const PAGE_SIZE_OPTIONS = Object.freeze([10, 25, 50, 100]);
const QR_DATA_CIPHER_VERSION = 1;
const QR_DATA_IV_LENGTH = 12;
const QR_DATA_TAG_LENGTH = 16;
const QR_DATA_KEY = Buffer.from(hkdfSync(
  'sha256',
  loadConfig().session.secret,
  Buffer.from('cspc-orbit-attendance-qr-v1'),
  Buffer.from('qr-data'),
  32,
));

class EventAttendanceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'EventAttendanceError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new EventAttendanceError(`Choose a valid ${label}.`);
  }
  return id;
}

function normalizedSearch(value) {
  return typeof value === 'string' ? value.trim().slice(0, 100) : '';
}

function normalizeSessionDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return dateKey(value);
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function normalizePage(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 1;
}

function normalizePageSize(value) {
  const parsed = Number(value);
  return PAGE_SIZE_OPTIONS.includes(parsed) ? parsed : 25;
}

function normalizeSinceId(value) {
  return typeof value === 'string' && /^\d{1,20}$/.test(value) ? value : '0';
}

function tokenHash(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function encryptQrDataUrl(dataUrl) {
  const iv = randomBytes(QR_DATA_IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', QR_DATA_KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(dataUrl, 'utf8'), cipher.final()]);
  return Buffer.concat([
    Buffer.from([QR_DATA_CIPHER_VERSION]),
    iv,
    cipher.getAuthTag(),
    ciphertext,
  ]);
}

function decryptQrDataUrl(encryptedData) {
  const payload = Buffer.isBuffer(encryptedData) ? encryptedData : Buffer.from(encryptedData);
  const headerLength = 1 + QR_DATA_IV_LENGTH + QR_DATA_TAG_LENGTH;
  if (payload.length <= headerLength || payload[0] !== QR_DATA_CIPHER_VERSION) {
    throw new Error('Stored attendance QR data is invalid.');
  }

  const iv = payload.subarray(1, 1 + QR_DATA_IV_LENGTH);
  const tag = payload.subarray(1 + QR_DATA_IV_LENGTH, headerLength);
  const ciphertext = payload.subarray(headerLength);
  const decipher = createDecipheriv('aes-256-gcm', QR_DATA_KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function isStudentAccount(user) {
  return Boolean(
    user
    && user.account_status === 'active'
    && Array.isArray(user.roles)
    && user.roles.includes('student')
  );
}

async function requireAttendancePermission(connection, organizationId, actorId) {
  const isSystemAdmin = await isActiveSystemAdministrator(connection, actorId);
  if (!isSystemAdmin) {
    const [memberships] = await connection.execute(
      `SELECT om.id
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.organization_id = ? AND om.user_id = ?
         AND om.membership_status = 'active'
         AND u.account_status = 'active'
         AND o.organization_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [organizationId, actorId],
    );
    if (!memberships.length) {
      throw new EventAttendanceError('Active organization membership is required.', 403);
    }
    if (!await getCurrentOrganizationYearAssignment(organizationId, actorId, connection)) {
      throw new EventAttendanceError('A current academic-year assignment is required.', 403);
    }
  } else {
    const [organizations] = await connection.execute(
      `SELECT id FROM organizations
       WHERE id = ? AND organization_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [organizationId],
    );
    if (!organizations.length) throw new EventAttendanceError('Organization not found.', 404);
  }

  if (!await hasOrganizationPermission(connection, {
    userId: actorId,
    organizationId,
    permissionKey: ATTENDANCE_PERMISSION,
    lock: true,
  })) {
    throw new EventAttendanceError('You do not have permission to manage event attendance.', 403);
  }
}

async function lockManagedEvent(connection, organizationId, eventId, actorId) {
  await requireAttendancePermission(connection, organizationId, actorId);
  const [rows] = await connection.execute(
    `SELECT e.id, e.organization_id, e.academic_year_id, e.title, e.status,
            e.start_at, e.end_at, e.registration_opens_at, e.registration_closes_at,
            e.attendance_enabled, e.attendance_frequency, o.name AS organization_name
     FROM events e
     INNER JOIN organizations o ON o.id = e.organization_id
     WHERE e.id = ? AND e.organization_id = ? AND e.deleted_at IS NULL
     LIMIT 1 FOR UPDATE`,
    [eventId, organizationId],
  );
  if (!rows.length) throw new EventAttendanceError('Event not found.', 404);
  const event = rows[0];
  if (!Number(event.attendance_enabled)) {
    throw new EventAttendanceError('Attendance is not enabled for this event.', 404);
  }
  if (!['published', 'cancelled', 'completed'].includes(event.status)) {
    throw new EventAttendanceError('Attendance is available only for published events.', 409);
  }
  return event;
}

async function lockAttendanceSession(connection, eventId, sessionId) {
  const [rows] = await connection.execute(
    `SELECT id, event_id, session_key, session_type, session_date,
            scheduled_start_at, scheduled_end_at, status, is_legacy_import
     FROM event_attendance_sessions
     WHERE id = ? AND event_id = ?
     LIMIT 1 FOR UPDATE`,
    [sessionId, eventId],
  );
  if (!rows.length) throw new EventAttendanceError('Attendance session not found.', 404);
  return rows[0];
}

function mapSession(session) {
  return {
    ...session,
    id: String(session.id),
    session_date: normalizeSessionDate(session.session_date),
    is_legacy_import: Boolean(Number(session.is_legacy_import)),
  };
}

async function listOrCreateEventSessions(connection, event) {
  let [sessions] = await connection.execute(
    `SELECT id, event_id, session_key, session_type, session_date,
            scheduled_start_at, scheduled_end_at, status, is_legacy_import,
            opened_at, opened_by_user_id, closed_at, closed_by_user_id,
            (SELECT MAX(qr.created_at)
             FROM event_attendance_qr_tokens qr
             WHERE qr.session_id = event_attendance_sessions.id
               AND event_attendance_sessions.status = 'open'
               AND qr.revoked_at IS NULL
               AND (qr.expires_at IS NULL OR qr.expires_at > CURRENT_TIMESTAMP)
            ) AS active_qr_created_at
     FROM event_attendance_sessions
     WHERE event_id = ?
     ORDER BY session_date IS NULL DESC, session_date ASC,
              FIELD(session_type, 'event', 'am', 'pm', 'day'), id ASC`,
    [event.id],
  );

  if (!sessions.length && ['published', 'cancelled', 'completed'].includes(event.status)) {
    const schedule = buildEventAttendanceSessionSchedule({
      startAt: event.start_at,
      endAt: event.end_at,
      frequency: event.attendance_frequency || 'once_per_event',
    });
    for (const session of schedule) {
      await connection.execute(
        `INSERT IGNORE INTO event_attendance_sessions
           (event_id, session_key, session_type, session_date,
            scheduled_start_at, scheduled_end_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [event.id, session.key, session.type, session.date, session.startAt, session.endAt],
      );
    }
    [sessions] = await connection.execute(
      `SELECT id, event_id, session_key, session_type, session_date,
              scheduled_start_at, scheduled_end_at, status, is_legacy_import,
              opened_at, opened_by_user_id, closed_at, closed_by_user_id,
              (SELECT MAX(qr.created_at)
               FROM event_attendance_qr_tokens qr
               WHERE qr.session_id = event_attendance_sessions.id
                 AND event_attendance_sessions.status = 'open'
                 AND qr.revoked_at IS NULL
                 AND (qr.expires_at IS NULL OR qr.expires_at > CURRENT_TIMESTAMP)
              ) AS active_qr_created_at
       FROM event_attendance_sessions
       WHERE event_id = ?
       ORDER BY session_date IS NULL DESC, session_date ASC,
                FIELD(session_type, 'event', 'am', 'pm', 'day'), id ASC`,
      [event.id],
    );
  }

  if (sessions.some((session) => !Number(session.is_legacy_import))) {
    const expected = buildEventAttendanceSessionSchedule({
      startAt: event.start_at,
      endAt: event.end_at,
      frequency: event.attendance_frequency || 'once_per_event',
    });
    const expectedKeys = expected.map((session) => session.key).sort();
    const storedKeys = sessions
      .filter((session) => !Number(session.is_legacy_import))
      .map((session) => session.session_key)
      .sort();
    if (
      expectedKeys.length !== storedKeys.length
      || expectedKeys.some((key, index) => key !== storedKeys[index])
    ) {
      throw new EventAttendanceError(
        'The saved attendance sessions do not match the event schedule. Contact a System Administrator.',
        409,
      );
    }
  }
  return sessions.map(mapSession);
}

async function getRegistrationCount(eventId) {
  const [rows] = await pool.execute(
    `SELECT COUNT(DISTINCT u.id) AS registered_count
     FROM event_registrations r
     INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
     WHERE r.event_id = ? AND r.status = 'registered'
       AND EXISTS (
         SELECT 1 FROM user_roles ur
         INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
         WHERE ur.user_id = u.id
       )`,
    [eventId],
  );
  return Number(rows[0]?.registered_count || 0);
}

async function getEventAttendanceSummary(eventId, registrationRequired, registeredCount, executor = pool) {
  const [summaryRows] = await executor.execute(
    `SELECT COUNT(*) AS total_checkins,
            COUNT(DISTINCT COALESCE(r.user_id, -r.id)) AS unique_attendees,
            COUNT(DISTINCT CASE
              WHEN NOT EXISTS (
                SELECT 1
                FROM event_registrations er
                INNER JOIN users eu ON eu.id = er.user_id AND eu.account_status = 'active'
                WHERE er.event_id = s.event_id AND er.user_id = r.user_id
                  AND er.status = 'registered'
                  AND EXISTS (
                    SELECT 1 FROM user_roles eur
                    INNER JOIN roles erole ON erole.id = eur.role_id AND erole.name = 'student'
                    WHERE eur.user_id = er.user_id
                  )
              ) THEN COALESCE(r.user_id, -r.id)
            END) AS historical_unique_attendees
     FROM event_attendance_records r
     INNER JOIN event_attendance_sessions s ON s.id = r.session_id
     WHERE s.event_id = ? AND r.attendance_status = 'present'`,
    [eventId],
  );
  return {
    totalCheckins: Number(summaryRows[0]?.total_checkins || 0),
    uniqueAttendees: Number(summaryRows[0]?.unique_attendees || 0),
    historicalUniqueAttendees: registrationRequired
      ? Number(summaryRows[0]?.historical_unique_attendees || 0)
      : 0,
    registeredCount: registrationRequired ? Number(registeredCount || 0) : 0,
  };
}

async function getSessionSummary(session, registrationRequired, _registeredCount, executor = pool) {
  if (!session) {
    return {
      registeredCount: 0,
      presentCount: 0,
      excusedCount: 0,
      absentCount: null,
      attendanceRate: null,
      historicalCheckInCount: 0,
    };
  }
  const [summaryRows] = await executor.execute(
    `SELECT s.event_id,
            (SELECT COUNT(DISTINCT r.user_id)
             FROM event_registrations r
             INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
             WHERE r.event_id = s.event_id AND r.status = 'registered'
               AND EXISTS (
                 SELECT 1 FROM user_roles ur
                 INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
                 WHERE ur.user_id = r.user_id
               )) AS registered_count,
            (SELECT COUNT(DISTINCT r.user_id)
             FROM event_registrations r
             INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
             INNER JOIN event_attendance_records ar
               ON ar.session_id = s.id AND ar.user_id = r.user_id
             WHERE r.event_id = s.event_id AND r.status = 'registered'
               AND ar.attendance_status = 'present'
               AND EXISTS (
                 SELECT 1 FROM user_roles ur
                 INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
                 WHERE ur.user_id = r.user_id
               )) AS present_count,
            (SELECT COUNT(DISTINCT r.user_id)
             FROM event_registrations r
             INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
             INNER JOIN event_attendance_records ar
               ON ar.session_id = s.id AND ar.user_id = r.user_id
             WHERE r.event_id = s.event_id AND r.status = 'registered'
               AND ar.attendance_status = 'excused'
               AND EXISTS (
                 SELECT 1 FROM user_roles ur
                 INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
                 WHERE ur.user_id = r.user_id
               )) AS excused_count,
            (SELECT COUNT(DISTINCT COALESCE(ar.user_id, -ar.id))
             FROM event_attendance_records ar
             WHERE ar.session_id = s.id AND ar.attendance_status = 'present'
               AND NOT EXISTS (
                 SELECT 1
                 FROM event_registrations r
                 INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
                 WHERE r.event_id = s.event_id AND r.user_id = ar.user_id
                   AND r.status = 'registered'
                   AND EXISTS (
                     SELECT 1 FROM user_roles ur
                     INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
                     WHERE ur.user_id = r.user_id
                   )
               )) AS historical_checkin_count
     FROM event_attendance_sessions s
     WHERE s.id = ?`,
    [session.id],
  );
  const summary = summaryRows[0] || {};
  const activeRegisteredCount = registrationRequired ? Number(summary.registered_count || 0) : 0;
  const presentCount = registrationRequired
    ? Number(summary.present_count || 0)
    : Number(summary.historical_checkin_count || 0) + Number(summary.present_count || 0);
  const excusedCount = registrationRequired ? Number(summary.excused_count || 0) : 0;
  const historicalCheckInCount = registrationRequired
    ? Number(summary.historical_checkin_count || 0)
    : 0;
  const unexcusedRegisteredCount = Math.max(0, activeRegisteredCount - excusedCount);
  const absentCount = registrationRequired
    ? Math.max(0, activeRegisteredCount - presentCount - excusedCount)
    : null;
  return {
    registeredCount: activeRegisteredCount,
    presentCount,
    excusedCount,
    absentCount,
    historicalCheckInCount,
    attendanceRate: registrationRequired && unexcusedRegisteredCount
      ? Math.round((presentCount / unexcusedRegisteredCount) * 100)
      : null,
  };
}

async function getDailyBreakdown(eventId, sessions, registrationRequired, registeredCount, executor = pool) {
  if (!sessions.some((session) => ['day', 'am', 'pm'].includes(session.session_type))) return [];
  const days = [...new Set(
    sessions.map((session) => session.session_date).filter(Boolean),
  )].sort();
  if (!days.length) return [];

  const [rows] = await executor.execute(
    `SELECT s.session_date, s.session_type, r.id, r.user_id, r.attendance_status,
            EXISTS (
              SELECT 1
              FROM event_registrations er
              INNER JOIN users u ON u.id = er.user_id AND u.account_status = 'active'
              WHERE er.event_id = s.event_id AND er.user_id = r.user_id
                AND er.status = 'registered'
                AND EXISTS (
                  SELECT 1 FROM user_roles ur
                  INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
                  WHERE ur.user_id = er.user_id
                )
            ) AS is_eligible
     FROM event_attendance_sessions s
     INNER JOIN event_attendance_records r ON r.session_id = s.id
     WHERE s.event_id = ? AND s.session_date IS NOT NULL
       AND r.attendance_status IN ('present', 'excused')`,
    [eventId],
  );
  const breakdown = new Map(days.map((day) => [day, {
    date: day,
    morningAttendees: new Set(),
    afternoonAttendees: new Set(),
    dailyAttendees: new Set(),
    eligiblePresent: new Set(),
    eligibleExcused: new Set(),
    historicalAttendees: new Set(),
  }]));
  for (const row of rows) {
    const day = normalizeSessionDate(row.session_date);
    const entry = breakdown.get(day);
    if (!entry) continue;
    const identity = row.user_id === null ? `record-${row.id}` : `user-${row.user_id}`;
    if (row.attendance_status === 'present') {
      entry.dailyAttendees.add(identity);
      if (row.session_type === 'am') entry.morningAttendees.add(identity);
      if (row.session_type === 'pm') entry.afternoonAttendees.add(identity);
      if (registrationRequired && !Number(row.is_eligible)) entry.historicalAttendees.add(identity);
      if (Number(row.is_eligible)) entry.eligiblePresent.add(identity);
    } else if (row.attendance_status === 'excused' && Number(row.is_eligible)) {
      entry.eligibleExcused.add(identity);
    }
  }

  return [...breakdown.values()].map((entry) => {
    const both = [...entry.morningAttendees].filter((identity) => entry.afternoonAttendees.has(identity)).length;
    const morningOnly = entry.morningAttendees.size - both;
    const afternoonOnly = entry.afternoonAttendees.size - both;
    return {
      date: entry.date,
      registeredCount: registrationRequired ? registeredCount : null,
      morningCount: entry.morningAttendees.size,
      afternoonCount: entry.afternoonAttendees.size,
      bothCount: both,
      morningOnlyCount: morningOnly,
      afternoonOnlyCount: afternoonOnly,
      historicalUniqueCount: entry.historicalAttendees.size,
      absentCount: registrationRequired
        ? Math.max(
          0,
          registeredCount - entry.eligiblePresent.size
            - [...entry.eligibleExcused].filter((identity) => !entry.eligiblePresent.has(identity)).length,
        )
        : null,
      dailyUniqueCount: entry.dailyAttendees.size,
    };
  });
}

function normalizedStatusFilter(value, frequency, report = null) {
  const shared = ['', 'present', 'absent', 'excused'];
  const multiple = ['both', 'am_only', 'pm_only'];
  const allowed = frequency === 'multiple_per_day' && report !== 'session'
    ? [...shared, ...multiple]
    : shared;
  return allowed.includes(value) ? value : '';
}

function buildRowFilter(search, status, frequency) {
  const clauses = [];
  const params = [];
  if (search) {
    clauses.push(`(
      student_id LIKE ? ESCAPE '!' OR student_name LIKE ? ESCAPE '!'
      OR email LIKE ? ESCAPE '!' OR department_name LIKE ? ESCAPE '!'
    )`);
    const term = `%${search.replace(/[!%_]/g, '!$&')}%`;
    params.push(term, term, term, term);
  }
  if (status) {
    clauses.push('attendance_status = ?');
    params.push(status);
  }
  return {
    sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
  };
}

function buildSingleSessionRowsQuery(sessions, registrationRequired, eventId) {
  const sessionIds = sessions.map((session) => session.id);
  if (!sessionIds.length) return { sql: '', params: [] };
  const placeholders = sessionIds.map(() => '?').join(', ');
  if (registrationRequired) {
    return {
      sql: `SELECT *
        FROM (
          SELECT
          r.user_id,
          s.session_date AS event_day,
          s.session_type,
          COALESCE(ar.student_id_snapshot, u.student_id) AS student_id,
          TRIM(CONCAT_WS(' ',
            NULLIF(COALESCE(ar.first_name_snapshot, u.first_name), ''),
            NULLIF(COALESCE(ar.middle_name_snapshot, u.middle_name), ''),
            NULLIF(COALESCE(ar.last_name_snapshot, u.last_name), '')
          )) AS student_name,
          COALESCE(ar.email_snapshot, u.email) AS email,
          COALESCE(ar.department_name_snapshot, department.name) AS department_name,
          CASE WHEN ar.id IS NULL THEN 'absent' ELSE ar.attendance_status END AS attendance_status,
          ar.checked_in_at,
          NULL AS morning_status,
          NULL AS morning_checked_in_at,
          NULL AS afternoon_status,
          NULL AS afternoon_checked_in_at,
          'registered' AS registration_status,
          1 AS is_eligible
          FROM event_attendance_sessions s
          INNER JOIN event_registrations r
            ON r.event_id = s.event_id AND r.status = 'registered'
          INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
          INNER JOIN user_roles student_role ON student_role.user_id = u.id
          INNER JOIN roles student_role_name
            ON student_role_name.id = student_role.role_id AND student_role_name.name = 'student'
          LEFT JOIN organizations department ON department.id = u.college_department_id
          LEFT JOIN event_attendance_records ar
            ON ar.session_id = s.id AND ar.user_id = r.user_id
          WHERE s.id IN (${placeholders}) AND s.event_id = ?

          UNION ALL

          SELECT
            ar.user_id,
            s.session_date AS event_day,
            s.session_type,
            COALESCE(ar.student_id_snapshot, u.student_id) AS student_id,
            TRIM(CONCAT_WS(' ',
              NULLIF(COALESCE(ar.first_name_snapshot, u.first_name), ''),
              NULLIF(COALESCE(ar.middle_name_snapshot, u.middle_name), ''),
              NULLIF(COALESCE(ar.last_name_snapshot, u.last_name), '')
            )) AS student_name,
            COALESCE(ar.email_snapshot, u.email) AS email,
            COALESCE(ar.department_name_snapshot, department.name) AS department_name,
            ar.attendance_status,
            ar.checked_in_at,
            NULL AS morning_status,
            NULL AS morning_checked_in_at,
            NULL AS afternoon_status,
            NULL AS afternoon_checked_in_at,
            CASE
              WHEN registration.status = 'cancelled' THEN 'cancelled'
              WHEN registration.status = 'registered' THEN 'ineligible'
              ELSE 'not_registered'
            END AS registration_status,
            0 AS is_eligible
          FROM event_attendance_records ar
          INNER JOIN event_attendance_sessions s ON s.id = ar.session_id
          LEFT JOIN event_registrations registration
            ON registration.event_id = s.event_id AND registration.user_id = ar.user_id
          LEFT JOIN users u ON u.id = ar.user_id
          LEFT JOIN organizations department ON department.id = u.college_department_id
          WHERE s.id IN (${placeholders}) AND s.event_id = ?
            AND NOT EXISTS (
              SELECT 1
              FROM event_registrations current_registration
              INNER JOIN users active_user
                ON active_user.id = current_registration.user_id
               AND active_user.account_status = 'active'
              WHERE current_registration.event_id = s.event_id
                AND current_registration.user_id = ar.user_id
                AND current_registration.status = 'registered'
                AND EXISTS (
                  SELECT 1 FROM user_roles candidate_role
                  INNER JOIN roles candidate_role_name
                    ON candidate_role_name.id = candidate_role.role_id
                   AND candidate_role_name.name = 'student'
                  WHERE candidate_role.user_id = current_registration.user_id
                )
            )
        ) attendance_rows`,
      params: [...sessionIds, eventId, ...sessionIds, eventId],
    };
  }

  return {
    sql: `SELECT
        ar.user_id,
        s.session_date AS event_day,
        s.session_type,
        COALESCE(ar.student_id_snapshot, u.student_id) AS student_id,
        TRIM(CONCAT_WS(' ',
          NULLIF(COALESCE(ar.first_name_snapshot, u.first_name), ''),
          NULLIF(COALESCE(ar.middle_name_snapshot, u.middle_name), ''),
          NULLIF(COALESCE(ar.last_name_snapshot, u.last_name), '')
        )) AS student_name,
        COALESCE(ar.email_snapshot, u.email) AS email,
        COALESCE(ar.department_name_snapshot, department.name) AS department_name,
        ar.attendance_status,
        ar.checked_in_at,
        NULL AS morning_status,
        NULL AS morning_checked_in_at,
        NULL AS afternoon_status,
        NULL AS afternoon_checked_in_at,
        'not_required' AS registration_status,
        0 AS is_eligible
      FROM event_attendance_records ar
      INNER JOIN event_attendance_sessions s ON s.id = ar.session_id
      LEFT JOIN users u ON u.id = ar.user_id
      LEFT JOIN organizations department ON department.id = u.college_department_id
      WHERE s.id IN (${placeholders}) AND s.event_id = ?`,
    params: [...sessionIds, eventId],
  };
}

function buildMultipleSessionRowsQuery(sessions, registrationRequired, eventId) {
  const sessionIds = sessions.map((session) => session.id);
  if (!sessionIds.length) return { sql: '', params: [] };
  const placeholders = sessionIds.map(() => '?').join(', ');

  if (registrationRequired) {
    return {
      sql: `SELECT *
        FROM (
          SELECT
          r.user_id,
          dates.session_date AS event_day,
          COALESCE(am.student_id_snapshot, pm.student_id_snapshot, u.student_id) AS student_id,
          TRIM(CONCAT_WS(' ',
            NULLIF(COALESCE(am.first_name_snapshot, pm.first_name_snapshot, u.first_name), ''),
            NULLIF(COALESCE(am.middle_name_snapshot, pm.middle_name_snapshot, u.middle_name), ''),
            NULLIF(COALESCE(am.last_name_snapshot, pm.last_name_snapshot, u.last_name), '')
          )) AS student_name,
          COALESCE(am.email_snapshot, pm.email_snapshot, u.email) AS email,
          COALESCE(am.department_name_snapshot, pm.department_name_snapshot, department.name) AS department_name,
          CASE
            WHEN am.attendance_status = 'present' AND pm.attendance_status = 'present' THEN 'both'
            WHEN am.attendance_status = 'present' THEN 'am_only'
            WHEN pm.attendance_status = 'present' THEN 'pm_only'
            WHEN am.attendance_status = 'excused' OR pm.attendance_status = 'excused' THEN 'excused'
            ELSE 'absent'
          END AS attendance_status,
          NULL AS checked_in_at,
          am.attendance_status AS morning_status,
          am.checked_in_at AS morning_checked_in_at,
          pm.attendance_status AS afternoon_status,
          pm.checked_in_at AS afternoon_checked_in_at,
          'registered' AS registration_status,
          1 AS is_eligible
          FROM (
            SELECT DISTINCT event_id, session_date
            FROM event_attendance_sessions
            WHERE id IN (${placeholders}) AND session_date IS NOT NULL
          ) dates
          INNER JOIN event_registrations r
            ON r.event_id = dates.event_id AND r.status = 'registered'
          INNER JOIN users u ON u.id = r.user_id AND u.account_status = 'active'
          INNER JOIN user_roles student_role ON student_role.user_id = u.id
          INNER JOIN roles student_role_name
            ON student_role_name.id = student_role.role_id AND student_role_name.name = 'student'
          LEFT JOIN organizations department ON department.id = u.college_department_id
          LEFT JOIN event_attendance_sessions am_session
            ON am_session.event_id = dates.event_id AND am_session.session_date = dates.session_date
            AND am_session.session_type = 'am'
          LEFT JOIN event_attendance_records am
            ON am.session_id = am_session.id AND am.user_id = r.user_id
          LEFT JOIN event_attendance_sessions pm_session
            ON pm_session.event_id = dates.event_id AND pm_session.session_date = dates.session_date
            AND pm_session.session_type = 'pm'
          LEFT JOIN event_attendance_records pm
            ON pm.session_id = pm_session.id AND pm.user_id = r.user_id

          UNION ALL

          SELECT
            history.user_id,
            history.event_day,
            COALESCE(am.student_id_snapshot, pm.student_id_snapshot, history.student_id_snapshot, u.student_id) AS student_id,
            TRIM(CONCAT_WS(' ',
              NULLIF(COALESCE(am.first_name_snapshot, pm.first_name_snapshot, history.first_name_snapshot, u.first_name), ''),
              NULLIF(COALESCE(am.middle_name_snapshot, pm.middle_name_snapshot, history.middle_name_snapshot, u.middle_name), ''),
              NULLIF(COALESCE(am.last_name_snapshot, pm.last_name_snapshot, history.last_name_snapshot, u.last_name), '')
            )) AS student_name,
            COALESCE(am.email_snapshot, pm.email_snapshot, history.email_snapshot, u.email) AS email,
            COALESCE(am.department_name_snapshot, pm.department_name_snapshot, history.department_name_snapshot, department.name) AS department_name,
            CASE
              WHEN am.attendance_status = 'present' AND pm.attendance_status = 'present' THEN 'both'
              WHEN am.attendance_status = 'present' THEN 'am_only'
              WHEN pm.attendance_status = 'present' THEN 'pm_only'
              WHEN am.attendance_status = 'excused' OR pm.attendance_status = 'excused' THEN 'excused'
              ELSE 'absent'
            END AS attendance_status,
            NULL AS checked_in_at,
            am.attendance_status AS morning_status,
            am.checked_in_at AS morning_checked_in_at,
            pm.attendance_status AS afternoon_status,
            pm.checked_in_at AS afternoon_checked_in_at,
            CASE
              WHEN history.registration_state = 'cancelled' THEN 'cancelled'
              WHEN history.registration_state = 'registered' THEN 'ineligible'
              ELSE 'not_registered'
            END AS registration_status,
            0 AS is_eligible
          FROM (
            SELECT
              s.event_id,
              s.session_date AS event_day,
              COALESCE(ar.user_id, -ar.id) AS attendee_key,
              MAX(ar.user_id) AS user_id,
              MAX(ar.student_id_snapshot) AS student_id_snapshot,
              MAX(ar.first_name_snapshot) AS first_name_snapshot,
              MAX(ar.middle_name_snapshot) AS middle_name_snapshot,
              MAX(ar.last_name_snapshot) AS last_name_snapshot,
              MAX(ar.email_snapshot) AS email_snapshot,
              MAX(ar.department_name_snapshot) AS department_name_snapshot,
              MAX(registration.status) AS registration_state,
              MAX(CASE WHEN s.session_type = 'am' THEN ar.id END) AS morning_record_id,
              MAX(CASE WHEN s.session_type = 'pm' THEN ar.id END) AS afternoon_record_id
            FROM event_attendance_records ar
            INNER JOIN event_attendance_sessions s ON s.id = ar.session_id
            LEFT JOIN event_registrations registration
              ON registration.event_id = s.event_id AND registration.user_id = ar.user_id
            WHERE s.id IN (${placeholders}) AND s.event_id = ? AND s.session_date IS NOT NULL
              AND NOT EXISTS (
                SELECT 1
                FROM event_registrations current_registration
                INNER JOIN users active_user
                  ON active_user.id = current_registration.user_id
                 AND active_user.account_status = 'active'
                WHERE current_registration.event_id = s.event_id
                  AND current_registration.user_id = ar.user_id
                  AND current_registration.status = 'registered'
                  AND EXISTS (
                    SELECT 1 FROM user_roles candidate_role
                    INNER JOIN roles candidate_role_name
                      ON candidate_role_name.id = candidate_role.role_id
                     AND candidate_role_name.name = 'student'
                    WHERE candidate_role.user_id = current_registration.user_id
                  )
              )
            GROUP BY s.event_id, s.session_date, COALESCE(ar.user_id, -ar.id)
          ) history
          LEFT JOIN event_attendance_records am ON am.id = history.morning_record_id
          LEFT JOIN event_attendance_records pm ON pm.id = history.afternoon_record_id
          LEFT JOIN users u ON u.id = history.user_id
          LEFT JOIN organizations department ON department.id = u.college_department_id
        ) attendance_rows`,
      params: [...sessionIds, ...sessionIds, eventId],
    };
  }

  return {
    sql: `SELECT
        combined.user_id,
        combined.event_day,
        COALESCE(am.student_id_snapshot, pm.student_id_snapshot, u.student_id) AS student_id,
        TRIM(CONCAT_WS(' ',
          NULLIF(COALESCE(am.first_name_snapshot, pm.first_name_snapshot, u.first_name), ''),
          NULLIF(COALESCE(am.middle_name_snapshot, pm.middle_name_snapshot, u.middle_name), ''),
          NULLIF(COALESCE(am.last_name_snapshot, pm.last_name_snapshot, u.last_name), '')
        )) AS student_name,
        COALESCE(am.email_snapshot, pm.email_snapshot, u.email) AS email,
        COALESCE(am.department_name_snapshot, pm.department_name_snapshot, department.name) AS department_name,
        CASE
          WHEN am.attendance_status = 'present' AND pm.attendance_status = 'present' THEN 'both'
          WHEN am.attendance_status = 'present' THEN 'am_only'
          WHEN pm.attendance_status = 'present' THEN 'pm_only'
          WHEN am.attendance_status = 'excused' OR pm.attendance_status = 'excused' THEN 'excused'
          ELSE 'absent'
        END AS attendance_status,
        NULL AS checked_in_at,
        am.attendance_status AS morning_status,
        am.checked_in_at AS morning_checked_in_at,
        pm.attendance_status AS afternoon_status,
        pm.checked_in_at AS afternoon_checked_in_at,
        'not_required' AS registration_status,
        0 AS is_eligible
      FROM (
        SELECT
          s.session_date AS event_day,
          COALESCE(ar.user_id, -ar.id) AS attendee_key,
          MAX(ar.user_id) AS user_id,
          MAX(CASE WHEN s.session_type = 'am' THEN ar.id END) AS morning_record_id,
          MAX(CASE WHEN s.session_type = 'pm' THEN ar.id END) AS afternoon_record_id
        FROM event_attendance_records ar
        INNER JOIN event_attendance_sessions s ON s.id = ar.session_id
        WHERE s.id IN (${placeholders}) AND s.event_id = ?
        GROUP BY s.session_date, COALESCE(ar.user_id, -ar.id)
      ) combined
      LEFT JOIN event_attendance_records am ON am.id = combined.morning_record_id
      LEFT JOIN event_attendance_records pm ON pm.id = combined.afternoon_record_id
      LEFT JOIN users u ON u.id = combined.user_id
      LEFT JOIN organizations department ON department.id = u.college_department_id`,
    params: [...sessionIds, eventId],
  };
}

async function fetchAttendanceRows({
  eventId,
  event,
  sessions,
  registrationRequired,
  search,
  status,
  mode = null,
  page = null,
  pageSize = null,
}) {
  const query = mode === 'single'
    ? buildSingleSessionRowsQuery(sessions, registrationRequired, eventId)
    : event.attendance_frequency === 'multiple_per_day'
    ? buildMultipleSessionRowsQuery(sessions, registrationRequired, eventId)
    : buildSingleSessionRowsQuery(sessions, registrationRequired, eventId);
  if (!query.sql) return { rows: [], totalRows: 0, page: 1, totalPages: 0, pageSize: pageSize || 25 };

  const filter = buildRowFilter(search, status, event.attendance_frequency);
  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total_rows
     FROM (${query.sql}) attendance_rows
     ${filter.sql}`,
    [...query.params, ...filter.params],
  );
  const totalRows = Number(countRows[0]?.total_rows || 0);
  const safePageSize = pageSize ? normalizePageSize(pageSize) : null;
  const totalPages = safePageSize ? Math.ceil(totalRows / safePageSize) : 0;
  const currentPage = safePageSize
    ? Math.min(normalizePage(page), Math.max(1, totalPages))
    : 1;
  const limitClause = safePageSize ? ' LIMIT ? OFFSET ?' : '';
  const paginationParams = safePageSize
    ? [safePageSize, (currentPage - 1) * safePageSize]
    : [];
  const [rows] = await pool.execute(
    `SELECT *
     FROM (${query.sql}) attendance_rows
     ${filter.sql}
     ORDER BY event_day ASC, checked_in_at IS NULL ASC, checked_in_at DESC, student_name ASC
     ${limitClause}`,
    [...query.params, ...filter.params, ...paginationParams],
  );
  return {
    rows,
    totalRows,
    page: currentPage,
    totalPages,
    pageSize: safePageSize || null,
  };
}

function sessionSelection(sessions, requestedId) {
  const requested = typeof requestedId === 'string' && /^\d+$/.test(requestedId)
    ? requestedId
    : '';
  return sessions.find((session) => session.id === requested) || sessions[0] || null;
}

function attendancePageSessionSelection(sessions, requestedId) {
  const requestedSession = typeof requestedId === 'string' && /^\d+$/.test(requestedId)
    ? sessions.find((session) => session.id === requestedId)
    : null;
  if (requestedSession) return requestedSession;

  const activeQrSessions = sessions.filter((session) => session.active_qr_created_at);
  if (!activeQrSessions.length) return sessions[0] || null;
  return activeQrSessions.reduce((latest, candidate) => {
    const latestCreatedAt = new Date(latest.active_qr_created_at).getTime();
    const candidateCreatedAt = new Date(candidate.active_qr_created_at).getTime();
    return candidateCreatedAt > latestCreatedAt ? candidate : latest;
  });
}

function normalizeTableDay(query, event, selectedSession, sessions) {
  if (event.attendance_frequency === 'once_per_event') return 'event';
  const requested = typeof query.tableDay === 'string' ? query.tableDay : '';
  if (requested === 'all') return 'all';
  if (/^\d{4}-\d{2}-\d{2}$/.test(requested)
    && sessions.some((session) => session.session_date === requested)) {
    return requested;
  }
  return selectedSession?.session_date || sessions.find((session) => session.session_date)?.session_date || '';
}

function sessionsForTable(sessions, event, tableDay) {
  if (event.attendance_frequency === 'once_per_event') return sessions.slice(0, 1);
  if (tableDay === 'all') return sessions.filter((session) => !session.is_legacy_import);
  return sessions.filter((session) => session.session_date === tableDay);
}

async function getSessionLogs(sessionId, sinceId = '0', limit = 20) {
  const [rows] = await pool.execute(
    `SELECT r.id, r.student_id_snapshot, r.first_name_snapshot,
            r.middle_name_snapshot, r.last_name_snapshot,
            r.department_name_snapshot, r.checked_in_at
     FROM event_attendance_records r
     WHERE r.session_id = ? AND r.attendance_status = 'present' AND r.id > ?
     ORDER BY r.id DESC
     LIMIT ?`,
    [sessionId, sinceId, limit],
  );
  return rows.reverse().map((row) => ({
    id: String(row.id),
    studentId: row.student_id_snapshot || null,
    studentName: [row.first_name_snapshot, row.middle_name_snapshot, row.last_name_snapshot]
      .filter(Boolean)
      .join(' '),
    department: row.department_name_snapshot || null,
    checkedInAt: row.checked_in_at,
  }));
}

async function getAttendanceManagementPageData(organizationId, eventId, actorId, query = {}) {
  const organization = positiveId(organizationId, 'organization');
  const event = positiveId(eventId, 'event');
  const actor = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  let eventData;
  let sessions;
  try {
    await connection.beginTransaction();
    eventData = await lockManagedEvent(connection, organization, event, actor);
    sessions = await listOrCreateEventSessions(connection, eventData);
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back attendance page preparation.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  const selectedSession = attendancePageSessionSelection(sessions, query.sessionId);
  const registrationRequired = isRegistrationRequired(eventData);
  const tableDay = normalizeTableDay(query, eventData, selectedSession, sessions);
  const tableSessions = sessionsForTable(sessions, eventData, tableDay);
  const search = normalizedSearch(query.search);
  const status = normalizedStatusFilter(query.status || '', eventData.attendance_frequency);
  const pageSize = normalizePageSize(query.pageSize);
  const page = normalizePage(query.page);
  const registeredCount = registrationRequired ? await getRegistrationCount(event) : 0;
  const canRestoreQr = selectedSession
    && selectedSession.status === 'open'
    && !selectedSession.is_legacy_import
    && eventData.status === 'published';
  const [eventSummary, summary, dailyBreakdown, table, sessionLogs, activeQrRows] = await Promise.all([
    getEventAttendanceSummary(event, registrationRequired, registeredCount),
    getSessionSummary(selectedSession, registrationRequired, registeredCount),
    getDailyBreakdown(event, sessions, registrationRequired, registeredCount),
    fetchAttendanceRows({
      eventId: event,
      event: eventData,
      sessions: tableSessions,
      registrationRequired,
      search,
      status,
      page,
      pageSize,
    }),
    selectedSession ? getSessionLogs(selectedSession.id, '0', 20) : Promise.resolve([]),
    canRestoreQr
      ? pool.execute(
        `SELECT qr_data_ciphertext FROM event_attendance_qr_tokens
         WHERE session_id = ? AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
         LIMIT 1`,
        [selectedSession.id],
      )
      : Promise.resolve([[]]),
  ]);
  const activeQr = activeQrRows[0]?.[0] || null;
  const qrDataUrl = activeQr?.qr_data_ciphertext
    ? decryptQrDataUrl(activeQr.qr_data_ciphertext)
    : null;

  return {
    event: eventData,
    sessions,
    selectedSession,
    registrationRequired,
    eventSummary,
    summary,
    dailyBreakdown,
    rows: table.rows,
    totalRows: table.totalRows,
    page: table.page,
    totalPages: table.totalPages,
    pageSize,
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    search,
    status,
    tableDay,
    sessionLogs,
    qrActive: Boolean(activeQr),
    qrDataUrl,
  };
}

async function updateSessionState({
  organizationId,
  eventId,
  sessionId,
  actorId,
  action,
  ipAddress,
}) {
  const organization = positiveId(organizationId, 'organization');
  const event = positiveId(eventId, 'event');
  const session = positiveId(sessionId, 'session');
  const actor = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const eventData = await lockManagedEvent(connection, organization, event, actor);
    if (eventData.status !== 'published') {
      throw new EventAttendanceError('Attendance sessions can be changed only while the event is published.', 409);
    }
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId: organization,
      academicYearId: eventData.academic_year_id,
      actorId: actor,
    });
    const sessionData = await lockAttendanceSession(connection, event, session);
    if (sessionData.is_legacy_import) {
      throw new EventAttendanceError('Imported legacy sessions are read-only.', 409);
    }

    if (action === 'open') {
      if (sessionData.status !== 'not_started') {
        throw new EventAttendanceError('Only a session that has not started can be opened.', 409);
      }
      await connection.execute(
        `UPDATE event_attendance_sessions
         SET status = 'open', opened_at = CURRENT_TIMESTAMP, opened_by_user_id = ?
         WHERE id = ? AND event_id = ? AND status = 'not_started'`,
        [actor, session, event],
      );
    } else if (action === 'close') {
      if (sessionData.status !== 'open') {
        throw new EventAttendanceError('Only an open session can be ended.', 409);
      }
      await connection.execute(
        `UPDATE event_attendance_sessions
         SET status = 'closed', closed_at = CURRENT_TIMESTAMP, closed_by_user_id = ?
         WHERE id = ? AND event_id = ? AND status = 'open'`,
        [actor, session, event],
      );
      await connection.execute(
        `UPDATE event_attendance_qr_tokens
         SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP),
             revoked_by_user_id = COALESCE(revoked_by_user_id, ?)
         WHERE session_id = ? AND revoked_at IS NULL`,
        [actor, session],
      );
    } else {
      throw new EventAttendanceError('Choose a valid session action.');
    }

    await logAuditEvent({
      actorUserId: actor,
      action: action === 'open' ? 'organization.event.attendance_session_opened' : 'organization.event.attendance_session_closed',
      targetType: 'event_attendance_session',
      targetId: session,
      details: { organizationId: organization, eventId: event, sessionId: session },
      ipAddress,
      connection,
    });
    await connection.commit();
    return { sessionId: String(session), status: action === 'open' ? 'open' : 'closed' };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back session state change.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function openAttendanceSession(input) {
  return updateSessionState({ ...input, action: 'open' });
}

async function closeAttendanceSession(input) {
  return updateSessionState({ ...input, action: 'close' });
}

async function generateAttendanceQr({
  organizationId,
  eventId,
  sessionId,
  actorId,
  checkInOrigin,
  ipAddress,
}) {
  const organization = positiveId(organizationId, 'organization');
  const event = positiveId(eventId, 'event');
  const session = positiveId(sessionId, 'session');
  const actor = positiveId(actorId, 'user');
  let token;
  let dataUrl;
  let tokenId;
  let wasRegenerated = false;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const eventData = await lockManagedEvent(connection, organization, event, actor);
    if (eventData.status !== 'published') {
      throw new EventAttendanceError('Attendance QR codes can be generated only for published events.', 409);
    }
    await assertOrganizationResourceMutationAllowed(connection, {
      organizationId: organization,
      academicYearId: eventData.academic_year_id,
      actorId: actor,
    });
    const sessionData = await lockAttendanceSession(connection, event, session);
    if (sessionData.status !== 'open' || sessionData.is_legacy_import) {
      throw new EventAttendanceError('Open the attendance session before generating its QR code.', 409);
    }

    const [activeTokens] = await connection.execute(
      `SELECT id FROM event_attendance_qr_tokens
       WHERE session_id = ? AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
       FOR UPDATE`,
      [session],
    );
    wasRegenerated = activeTokens.length > 0;
    if (wasRegenerated) {
      await connection.execute(
        `UPDATE event_attendance_qr_tokens
         SET revoked_at = CURRENT_TIMESTAMP, revoked_by_user_id = ?
         WHERE session_id = ? AND revoked_at IS NULL`,
        [actor, session],
      );
    }

    token = randomBytes(32).toString('base64url');
    const checkInUrl = new URL(`/student/attendance/check-in/${token}`, checkInOrigin).toString();
    dataUrl = await QRCode.toDataURL(checkInUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      scale: 6,
    });
    const [result] = await connection.execute(
      `INSERT INTO event_attendance_qr_tokens
         (session_id, token_hash, qr_data_ciphertext, created_by_user_id)
       VALUES (?, ?, ?, ?)`,
      [session, tokenHash(token), encryptQrDataUrl(dataUrl), actor],
    );
    tokenId = String(result.insertId);
    await logAuditEvent({
      actorUserId: actor,
      action: wasRegenerated
        ? 'organization.event.attendance_qr_regenerated'
        : 'organization.event.attendance_qr_generated',
      targetType: 'event_attendance_session',
      targetId: session,
      details: {
        organizationId: organization,
        eventId: event,
        sessionId: session,
        tokenId,
      },
      ipAddress,
      connection,
    });
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back QR generation.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  return { dataUrl, sessionId: String(session), tokenId };
}

async function getSessionAttendanceLogs(organizationId, eventId, sessionId, actorId, sinceId) {
  const organization = positiveId(organizationId, 'organization');
  const event = positiveId(eventId, 'event');
  const session = positiveId(sessionId, 'session');
  const actor = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await lockManagedEvent(connection, organization, event, actor);
    await lockAttendanceSession(connection, event, session);
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back live-log authorization.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  const logs = await getSessionLogs(session, normalizeSinceId(sinceId), 50);
  return { logs, lastId: logs.length ? logs[logs.length - 1].id : normalizeSinceId(sinceId) };
}

async function getAttendanceExportData(organizationId, eventId, actorId, query = {}) {
  const organization = positiveId(organizationId, 'organization');
  const eventIdValue = positiveId(eventId, 'event');
  const actor = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  let event;
  let sessions;
  try {
    await connection.beginTransaction();
    event = await lockManagedEvent(connection, organization, eventIdValue, actor);
    sessions = await listOrCreateEventSessions(connection, event);
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back attendance export preparation.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  const selectedSession = sessionSelection(sessions, query.sessionId);
  if (!selectedSession) throw new EventAttendanceError('No attendance sessions are available for this event.', 409);
  const registrationRequired = isRegistrationRequired(event);
  const allowedReports = event.attendance_frequency === 'multiple_per_day'
    ? ['session', 'day', 'overall']
    : event.attendance_frequency === 'once_per_day'
      ? ['day', 'overall']
      : ['event'];
  const report = allowedReports.includes(query.report)
    ? query.report
    : allowedReports[0];
  let includedSessions;
  let mode = null;
  if (report === 'event') {
    includedSessions = sessions.slice(0, 1);
  } else if (report === 'session') {
    includedSessions = [selectedSession];
    mode = 'single';
  } else if (report === 'day') {
    includedSessions = sessions.filter((session) => session.session_date === selectedSession.session_date);
  } else {
    includedSessions = sessions.filter((session) => !session.is_legacy_import);
  }

  const rows = await fetchAttendanceRows({
    eventId: eventIdValue,
    event,
    sessions: includedSessions,
    registrationRequired,
    search: normalizedSearch(query.search),
    status: normalizedStatusFilter(
      query.status || '',
      event.attendance_frequency,
      report === 'session' ? 'session' : report,
    ),
    mode,
  });
  return {
    event,
    sessions,
    selectedSession,
    registrationRequired,
    report,
    reportLabel: report === 'event'
      ? 'Full event'
      : report === 'session'
        ? `${selectedSession.session_date || 'Event'} ${selectedSession.session_type.toUpperCase()} session`
        : report === 'day'
          ? selectedSession.session_date || 'Selected day'
          : 'Overall event',
    rows: rows.rows,
    generatedAt: new Date(),
  };
}

async function loadCheckInUser(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT u.id, u.account_status, u.student_id, u.first_name, u.middle_name,
            u.last_name, u.email, department.name AS department_name,
            EXISTS (
              SELECT 1 FROM user_roles ur
              INNER JOIN roles role ON role.id = ur.role_id AND role.name = 'student'
              WHERE ur.user_id = u.id
            ) AS has_student_role
     FROM users u
     LEFT JOIN organizations department ON department.id = u.college_department_id
     WHERE u.id = ?
     LIMIT 1 FOR UPDATE`,
    [userId],
  );
  const user = rows[0];
  if (!user || user.account_status !== 'active' || !Number(user.has_student_role)) {
    throw new EventAttendanceError('Only active student accounts can check in to event attendance.', 403);
  }
  return user;
}

async function getCheckInConfirmation(token, userId) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new EventAttendanceError('This attendance QR code is not valid.', 404);
  }
  const actor = positiveId(userId, 'user');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tokenRows] = await connection.execute(
      `SELECT qr.session_id, qr.expires_at,
              s.event_id, s.status AS session_status,
              e.title, e.status AS event_status, e.attendance_enabled,
              e.registration_opens_at, e.registration_closes_at,
              ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
       FROM event_attendance_qr_tokens qr
       INNER JOIN event_attendance_sessions s ON s.id = qr.session_id
       INNER JOIN events e ON e.id = s.event_id
       WHERE qr.token_hash = ? AND qr.revoked_at IS NULL
         AND (qr.expires_at IS NULL OR qr.expires_at > CURRENT_TIMESTAMP)
         AND e.deleted_at IS NULL
       LIMIT 1`,
      [tokenHash(token)],
    );
    if (!tokenRows.length) {
      throw new EventAttendanceError('This attendance QR code is no longer valid.', 404);
    }
    const attendance = tokenRows[0];
    if (
      attendance.session_status !== 'open'
      || attendance.event_status !== 'published'
      || !Number(attendance.attendance_enabled)
      || !Number(attendance.publication_document_available)
    ) {
      throw new EventAttendanceError('This attendance session is not open for check-in.', 409);
    }

    await loadCheckInUser(connection, actor);
    if (isRegistrationRequired(attendance)) {
      const [registrationRows] = await connection.execute(
        `SELECT id FROM event_registrations
         WHERE event_id = ? AND user_id = ? AND status = 'registered'
         LIMIT 1 FOR UPDATE`,
        [attendance.event_id, actor],
      );
      if (!registrationRows.length) {
        throw new EventAttendanceError('You must have an active registration for this event to check in.', 403);
      }
    }

    const [existingRows] = await connection.execute(
      `SELECT attendance_status, checked_in_at
       FROM event_attendance_records
       WHERE session_id = ? AND user_id = ?
       LIMIT 1`,
      [attendance.session_id, actor],
    );
    await connection.commit();
    const alreadyCheckedIn = existingRows[0]?.attendance_status === 'present';
    return {
      status: alreadyCheckedIn ? 'already_checked_in' : 'confirmation',
      token,
      eventId: String(attendance.event_id),
      eventTitle: attendance.title,
      checkedInAt: alreadyCheckedIn ? existingRows[0].checked_in_at : null,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back QR check-in confirmation.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function checkInWithQr(token, userId, ipAddress = null) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new EventAttendanceError('This attendance QR code is not valid.', 404);
  }
  const actor = positiveId(userId, 'user');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tokenRows] = await connection.execute(
      `SELECT qr.id AS token_id, qr.session_id, qr.expires_at,
              s.event_id, s.status AS session_status,
              e.organization_id, e.title, e.status AS event_status,
              e.attendance_enabled, e.registration_opens_at, e.registration_closes_at,
              ${EVENT_PUBLICATION_VISIBILITY_CONDITION} AS publication_document_available
       FROM event_attendance_qr_tokens qr
       INNER JOIN event_attendance_sessions s ON s.id = qr.session_id
       INNER JOIN events e ON e.id = s.event_id
       WHERE qr.token_hash = ? AND qr.revoked_at IS NULL
         AND (qr.expires_at IS NULL OR qr.expires_at > CURRENT_TIMESTAMP)
         AND e.deleted_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [tokenHash(token)],
    );
    if (!tokenRows.length) {
      throw new EventAttendanceError('This attendance QR code is no longer valid.', 404);
    }
    const attendance = tokenRows[0];
    if (
      attendance.session_status !== 'open'
      || attendance.event_status !== 'published'
      || !Number(attendance.attendance_enabled)
      || !Number(attendance.publication_document_available)
    ) {
      throw new EventAttendanceError('This attendance session is not open for check-in.', 409);
    }

    const user = await loadCheckInUser(connection, actor);
    if (isRegistrationRequired(attendance)) {
      const [registrationRows] = await connection.execute(
        `SELECT id FROM event_registrations
         WHERE event_id = ? AND user_id = ? AND status = 'registered'
         LIMIT 1 FOR UPDATE`,
        [attendance.event_id, actor],
      );
      if (!registrationRows.length) {
        throw new EventAttendanceError('You must have an active registration for this event to check in.', 403);
      }
    }

    const [existingRows] = await connection.execute(
      `SELECT id, attendance_status, checked_in_at
       FROM event_attendance_records
       WHERE session_id = ? AND user_id = ?
       LIMIT 1 FOR UPDATE`,
      [attendance.session_id, actor],
    );
    if (existingRows[0]?.attendance_status === 'present') {
      await connection.commit();
      return {
        status: 'already_checked_in',
        eventId: String(attendance.event_id),
        eventTitle: attendance.title,
        checkedInAt: existingRows[0].checked_in_at,
      };
    }

    if (existingRows.length) {
      await connection.execute(
        `UPDATE event_attendance_records
         SET attendance_status = 'present',
             checked_in_at = CURRENT_TIMESTAMP,
             checked_in_by_user_id = ?,
             check_in_method = 'self_qr',
             student_id_snapshot = ?,
             first_name_snapshot = ?,
             middle_name_snapshot = ?,
             last_name_snapshot = ?,
             email_snapshot = ?,
             department_name_snapshot = ?
         WHERE id = ?`,
        [
          actor, user.student_id, user.first_name, user.middle_name, user.last_name,
          user.email, user.department_name, existingRows[0].id,
        ],
      );
    } else {
      await connection.execute(
        `INSERT INTO event_attendance_records
           (session_id, user_id, attendance_status, checked_in_at,
            checked_in_by_user_id, check_in_method, student_id_snapshot,
            first_name_snapshot, middle_name_snapshot, last_name_snapshot,
            email_snapshot, department_name_snapshot)
         VALUES (?, ?, 'present', CURRENT_TIMESTAMP, ?, 'self_qr', ?, ?, ?, ?, ?, ?)`,
        [
          attendance.session_id, actor, actor, user.student_id,
          user.first_name, user.middle_name, user.last_name,
          user.email, user.department_name,
        ],
      );
    }

    const [checkedInRows] = await connection.execute(
      `SELECT checked_in_at FROM event_attendance_records
       WHERE session_id = ? AND user_id = ? LIMIT 1`,
      [attendance.session_id, actor],
    );
    await logAuditEvent({
      actorUserId: actor,
      action: 'organization.event.attendance_checked_in',
      targetType: 'event_attendance_session',
      targetId: attendance.session_id,
      details: {
        eventId: String(attendance.event_id),
        sessionId: String(attendance.session_id),
        checkInMethod: 'self_qr',
      },
      ipAddress,
      connection,
    });
    await connection.commit();
    return {
      status: 'checked_in',
      eventId: String(attendance.event_id),
      eventTitle: attendance.title,
      checkedInAt: checkedInRows[0]?.checked_in_at || null,
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-attendance] Failed to roll back QR check-in.', rollbackError);
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new EventAttendanceError('Your attendance has already been recorded for this session.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  ATTENDANCE_PERMISSION,
  EventAttendanceError,
  buildMultipleSessionRowsQuery,
  buildSingleSessionRowsQuery,
  checkInWithQr,
  closeAttendanceSession,
  fetchAttendanceRows,
  getAttendanceExportData,
  getDailyBreakdown,
  getEventAttendanceSummary,
  generateAttendanceQr,
  getCheckInConfirmation,
  getAttendanceManagementPageData,
  getSessionSummary,
  getSessionAttendanceLogs,
  listOrCreateEventSessions,
  openAttendanceSession,
  positiveId,
  requireAttendancePermission,
};

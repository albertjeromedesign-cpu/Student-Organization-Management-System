const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  buildMultipleSessionRowsQuery,
  buildSingleSessionRowsQuery,
  getDailyBreakdown,
  getEventAttendanceSummary,
  getSessionSummary,
} = require('../services/event-attendance.service');

async function withTemporaryAttendanceTables(t, callback) {
  let connection;
  try {
    connection = await pool.getConnection();
  } catch (error) {
    t.skip(`MariaDB is unavailable for isolated report tests (${error.code || 'connection error'}).`);
    return;
  }

  try {
    const definitions = [
      `CREATE TEMPORARY TABLE roles (
        id BIGINT PRIMARY KEY,
        name VARCHAR(50) NOT NULL
      )`,
      `CREATE TEMPORARY TABLE users (
        id BIGINT PRIMARY KEY,
        account_status VARCHAR(30) NOT NULL,
        student_id VARCHAR(50),
        first_name VARCHAR(100),
        middle_name VARCHAR(100),
        last_name VARCHAR(100),
        email VARCHAR(255),
        college_department_id BIGINT
      )`,
      `CREATE TEMPORARY TABLE user_roles (
        user_id BIGINT NOT NULL,
        role_id BIGINT NOT NULL
      )`,
      `CREATE TEMPORARY TABLE organizations (
        id BIGINT PRIMARY KEY,
        name VARCHAR(255)
      )`,
      `CREATE TEMPORARY TABLE event_registrations (
        id BIGINT PRIMARY KEY,
        event_id BIGINT NOT NULL,
        user_id BIGINT NOT NULL,
        status VARCHAR(30) NOT NULL,
        UNIQUE KEY uq_test_registration (event_id, user_id)
      )`,
      `CREATE TEMPORARY TABLE event_attendance_sessions (
        id BIGINT PRIMARY KEY,
        event_id BIGINT NOT NULL,
        session_date DATE,
        session_type VARCHAR(10) NOT NULL
      )`,
      `CREATE TEMPORARY TABLE event_attendance_records (
        id BIGINT PRIMARY KEY,
        session_id BIGINT NOT NULL,
        user_id BIGINT,
        attendance_status VARCHAR(20) NOT NULL,
        checked_in_at DATETIME,
        student_id_snapshot VARCHAR(50),
        first_name_snapshot VARCHAR(100),
        middle_name_snapshot VARCHAR(100),
        last_name_snapshot VARCHAR(100),
        email_snapshot VARCHAR(255),
        department_name_snapshot VARCHAR(255),
        UNIQUE KEY uq_test_attendance (session_id, user_id)
      )`,
    ];
    for (const definition of definitions) await connection.execute(definition);
    await connection.execute("INSERT INTO roles (id, name) VALUES (1, 'student')");
    await callback(connection);
  } finally {
    connection.destroy();
  }
}

async function addStudent(connection, id, registrationStatus = null) {
  await connection.execute(
    `INSERT INTO users
       (id, account_status, student_id, first_name, last_name, email, college_department_id)
     VALUES (?, 'active', ?, ?, ?, ?, 9)`,
    [id, `S-${id}`, `Student${id}`, 'Example', `student${id}@example.test`],
  );
  await connection.execute('INSERT INTO user_roles (user_id, role_id) VALUES (?, 1)', [id]);
  if (registrationStatus) {
    await connection.execute(
      'INSERT INTO event_registrations (id, event_id, user_id, status) VALUES (?, 9, ?, ?)',
      [id + 100, id, registrationStatus],
    );
  }
}

async function addSession(connection, id, type = 'event', date = null) {
  await connection.execute(
    'INSERT INTO event_attendance_sessions (id, event_id, session_date, session_type) VALUES (?, 9, ?, ?)',
    [id, date, type],
  );
}

async function addAttendance(connection, id, sessionId, userId, status = 'present') {
  await connection.execute(
    `INSERT INTO event_attendance_records
       (id, session_id, user_id, attendance_status, checked_in_at,
        student_id_snapshot, first_name_snapshot, last_name_snapshot,
        email_snapshot, department_name_snapshot)
     VALUES (?, ?, ?, ?, '2026-10-24 09:00:00', ?, ?, 'Example', ?, 'Engineering')`,
    [id, sessionId, userId, status, `S-${userId}`, `Student${userId}`, `student${userId}@example.test`],
  );
}

test('registered attendee check-in remains eligible and present in reports', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 1, 'registered');
    await addSession(connection, 101);
    await addAttendance(connection, 201, 101, 1);
    const query = buildSingleSessionRowsQuery([{ id: '101' }], true, 9);
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].attendance_status, 'present');
    assert.equal(rows[0].registration_status, 'registered');
    assert.equal(Number(rows[0].is_eligible), 1);

    const summary = await getSessionSummary({ id: 101 }, true, 1, connection);
    assert.deepEqual(
      [summary.registeredCount, summary.presentCount, summary.absentCount, summary.attendanceRate],
      [1, 1, 0, 100],
    );
  });
});

test('canceled registration keeps its check-in, timestamp, and separate historical counts', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 2, 'cancelled');
    await addSession(connection, 102, 'day', '2026-10-24');
    await addAttendance(connection, 202, 102, 2);
    const query = buildSingleSessionRowsQuery([{ id: '102' }], true, 9);
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].attendance_status, 'present');
    assert.equal(rows[0].registration_status, 'cancelled');
    assert.equal(Number(rows[0].is_eligible), 0);
    assert.equal(
      `${rows[0].checked_in_at.getFullYear()}-${String(rows[0].checked_in_at.getMonth() + 1).padStart(2, '0')}-${String(rows[0].checked_in_at.getDate()).padStart(2, '0')} ${String(rows[0].checked_in_at.getHours()).padStart(2, '0')}:${String(rows[0].checked_in_at.getMinutes()).padStart(2, '0')}:${String(rows[0].checked_in_at.getSeconds()).padStart(2, '0')}`,
      '2026-10-24 09:00:00',
    );

    const summary = await getSessionSummary({ id: 102 }, true, 0, connection);
    assert.deepEqual(
      [summary.registeredCount, summary.presentCount, summary.absentCount, summary.historicalCheckInCount],
      [0, 0, 0, 1],
    );
    const daily = await getDailyBreakdown(
      9,
      [{ session_type: 'day', session_date: '2026-10-24' }],
      true,
      0,
      connection,
    );
    assert.deepEqual(
      [daily[0].dailyUniqueCount, daily[0].historicalUniqueCount, daily[0].absentCount],
      [1, 1, 0],
    );
  });
});

test('canceled registration without a check-in is not listed or counted as absent', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 3, 'cancelled');
    await addSession(connection, 103);
    const query = buildSingleSessionRowsQuery([{ id: '103' }], true, 9);
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 0);
    const summary = await getSessionSummary({ id: 103 }, true, 0, connection);
    assert.deepEqual([summary.registeredCount, summary.presentCount, summary.absentCount], [0, 0, 0]);
  });
});

test('non-registration attendance reports include a check-in without registration', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 4);
    await addSession(connection, 104);
    await addAttendance(connection, 204, 104, 4);
    const query = buildSingleSessionRowsQuery([{ id: '104' }], false, 9);
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].attendance_status, 'present');
    assert.equal(rows[0].registration_status, 'not_required');
    const summary = await getSessionSummary({ id: 104 }, false, 0, connection);
    assert.equal(summary.presentCount, 1);
    assert.equal(summary.absentCount, null);
  });
});

test('multiple sessions combine one attendee into one row per day', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 5, 'registered');
    await addSession(connection, 105, 'am', '2026-10-24');
    await addSession(connection, 106, 'pm', '2026-10-24');
    await addAttendance(connection, 205, 105, 5);
    await addAttendance(connection, 206, 106, 5);
    const query = buildMultipleSessionRowsQuery(
      [{ id: '105' }, { id: '106' }],
      true,
      9,
    );
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].attendance_status, 'both');
    assert.equal(rows[0].registration_status, 'registered');
    assert.equal(rows[0].morning_status, 'present');
    assert.equal(rows[0].afternoon_status, 'present');
  });
});

test('event-wide counts deduplicate attendees across sessions and retain canceled check-ins', async (t) => {
  await withTemporaryAttendanceTables(t, async (connection) => {
    await addStudent(connection, 6, 'registered');
    await addStudent(connection, 7, 'cancelled');
    await addSession(connection, 107, 'am', '2026-10-24');
    await addSession(connection, 108, 'pm', '2026-10-24');
    await addAttendance(connection, 207, 107, 6);
    await addAttendance(connection, 208, 108, 6);
    await addAttendance(connection, 209, 107, 7);
    await addAttendance(connection, 210, 108, 7);
    const summary = await getEventAttendanceSummary(9, true, 1, connection);
    assert.deepEqual(
      [summary.totalCheckins, summary.uniqueAttendees, summary.historicalUniqueAttendees],
      [4, 2, 1],
    );
    const query = buildMultipleSessionRowsQuery(
      [{ id: '107' }, { id: '108' }],
      true,
      9,
    );
    const [rows] = await connection.execute(query.sql, query.params);
    assert.equal(rows.length, 2);
    assert.equal(rows.find((row) => row.user_id === 7).registration_status, 'cancelled');
  });
});

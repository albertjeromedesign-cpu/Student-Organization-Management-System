const { pool } = require('../config/database');

/**
 * Retrieves official verified participation and attendance records for the student.
 * Note: Only authorized attendance sources populate event_attendance.
 * Unattended registrations or waitlist entries are NEVER counted as verified participation.
 */
async function getUserVerifiedParticipation(userId) {
  const sql = `
    SELECT
      ea.id,
      ea.attendance_status,
      ea.checked_in_at,
      ea.created_at AS verified_at,
      e.id AS event_id,
      e.title AS event_title,
      e.slug AS event_slug,
      e.start_at,
      e.end_at,
      e.location,
      e.category,
      o.name AS organization_name,
      o.organization_code
    FROM event_attendance ea
    INNER JOIN events e ON e.id = ea.event_id
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE ea.user_id = ?
    ORDER BY e.start_at DESC
  `;

  const [rows] = await pool.execute(sql, [userId]);
  return rows;
}

/**
 * Counts verified participation records (status: 'present') for the student.
 * Used on the Student Dashboard summary card.
 */
async function getCompletedParticipationCount(userId) {
  const [rows] = await pool.execute(
    "SELECT COUNT(*) AS count FROM event_attendance WHERE user_id = ? AND attendance_status = 'present'",
    [userId]
  );
  return rows[0].count;
}

module.exports = {
  getUserVerifiedParticipation,
  getCompletedParticipationCount,
};


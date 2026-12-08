const { pool } = require('../config/database');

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
  getCompletedParticipationCount,
};


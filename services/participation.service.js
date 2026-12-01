const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { REGISTRATION_REQUIRED_SQL } = require('../utils/event-registration-policy');

/**
 * Retrieves events for which the student has the valid participation action.
 */
async function getUserParticipation(userId) {
  const safeUserId = Number.parseInt(userId, 10);
  if (!Number.isInteger(safeUserId) || safeUserId <= 0) {
    throw new TypeError('A valid authenticated user identifier is required.');
  }

  const sql = `
    SELECT
      e.id AS event_id,
      e.title AS event_title,
      e.slug AS event_slug,
      e.start_at,
      e.end_at,
      e.location,
      e.category,
      o.name AS organization_name,
      CASE
        WHEN er.id IS NOT NULL THEN 'Registered'
        ELSE 'Interested'
      END AS participation_status
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    LEFT JOIN event_registrations er
      ON er.event_id = e.id AND er.user_id = ? AND er.status = 'registered'
    LEFT JOIN event_interests ei
      ON ei.event_id = e.id AND ei.user_id = ?
    WHERE e.deleted_at IS NULL
      AND e.status IN ('published', 'completed')
      AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
      AND (
        er.id IS NOT NULL
        OR (NOT ${REGISTRATION_REQUIRED_SQL} AND ei.id IS NOT NULL)
      )
    ORDER BY e.start_at DESC, e.id DESC
  `;

  const [rows] = await pool.execute(sql, [safeUserId, safeUserId]);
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
  getUserParticipation,
  getCompletedParticipationCount,
};


const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

class EventInterestError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'EventInterestError';
    this.statusCode = statusCode;
  }
}

async function setEventInterest(eventId, userId, interested) {
  const safeEventId = Number.parseInt(eventId, 10);
  const safeUserId = Number.parseInt(userId, 10);
  if (!Number.isInteger(safeEventId) || safeEventId <= 0) {
    throw new EventInterestError('Invalid event identifier.', 400);
  }
  if (!Number.isInteger(safeUserId) || safeUserId <= 0) {
    throw new EventInterestError('Invalid user identifier.', 400);
  }
  if (typeof interested !== 'boolean') {
    throw new EventInterestError('Choose whether to mark this activity as interested.', 400);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [eventRows] = await connection.execute(
      `SELECT e.id, e.title, e.status, e.end_at,
              (${EVENT_PUBLICATION_VISIBILITY_CONDITION}) AS is_publicly_visible
       FROM events e
       WHERE e.id = ? AND e.deleted_at IS NULL
       FOR UPDATE`,
      [safeEventId]
    );
    if (!eventRows.length) {
      throw new EventInterestError('Activity not found.', 404);
    }

    const event = eventRows[0];
    if (interested) {
      if (
        event.status !== 'published' ||
        Number(event.is_publicly_visible) !== 1 ||
        (event.end_at && new Date(event.end_at).getTime() < Date.now())
      ) {
        throw new EventInterestError('This activity is no longer available to mark as interested.', 409);
      }

      await connection.execute(
        `INSERT INTO event_interests (event_id, user_id)
         VALUES (?, ?)
         ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
        [safeEventId, safeUserId]
      );
    } else {
      await connection.execute(
        'DELETE FROM event_interests WHERE event_id = ? AND user_id = ?',
        [safeEventId, safeUserId]
      );
    }

    await connection.commit();
    return { interested, eventTitle: event.title };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  EventInterestError,
  setEventInterest,
};

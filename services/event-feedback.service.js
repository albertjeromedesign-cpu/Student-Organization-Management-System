const { pool } = require('../config/database');

const MAX_REVIEW_LENGTH = 2000;

class EventFeedbackError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'EventFeedbackError';
    this.statusCode = statusCode;
  }
}

function parsePositiveId(value) {
  const normalized = String(value);
  if (!/^[1-9]\d*$/.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseRating(value) {
  const normalized = typeof value === 'number' ? String(value) : value;
  if (typeof normalized !== 'string' || !/^[1-5]$/.test(normalized)) return null;
  return Number(normalized);
}

async function listEventFeedback(eventId, currentUserId = null) {
  const safeEventId = parsePositiveId(eventId);
  if (!safeEventId) {
    throw new EventFeedbackError('Invalid event identifier.', 400);
  }

  const safeUserId = currentUserId === null || currentUserId === undefined
    ? null
    : parsePositiveId(currentUserId);
  const [rows] = await pool.execute(
    `SELECT
       feedback.id, feedback.user_id, feedback.rating, feedback.review_text, feedback.created_at,
       COALESCE(
         NULLIF(TRIM(CONCAT_WS(' ',
           NULLIF(TRIM(u.first_name), ''),
           NULLIF(TRIM(u.middle_name), ''),
           NULLIF(TRIM(u.last_name), '')
         )), ''),
         'Participant'
       ) AS participant_name
     FROM event_feedback feedback
     INNER JOIN users u ON u.id = feedback.user_id
     WHERE feedback.event_id = ?
     ORDER BY feedback.created_at DESC, feedback.id DESC`,
    [safeEventId]
  );

  return rows.map((row) => ({
    rating: Number(row.rating),
    reviewText: row.review_text,
    createdAt: row.created_at,
    participantName: row.participant_name || 'Participant',
    isOwnFeedback: safeUserId !== null && String(row.user_id) === String(safeUserId),
  }));
}

async function submitEventFeedback({ eventId, userId, rating, reviewText }) {
  const safeEventId = parsePositiveId(eventId);
  const safeUserId = parsePositiveId(userId);
  if (!safeEventId) {
    throw new EventFeedbackError('Invalid event identifier.', 400);
  }
  if (!safeUserId) {
    throw new EventFeedbackError('Authentication is required to submit feedback.', 401);
  }

  const safeRating = parseRating(rating);
  if (safeRating === null) {
    throw new EventFeedbackError('Select a rating from 1 to 5 stars.', 400);
  }
  if (typeof reviewText !== 'string' || !reviewText.trim()) {
    throw new EventFeedbackError('Write a review before submitting.', 400);
  }
  const safeReviewText = reviewText.trim();
  if (safeReviewText.length > MAX_REVIEW_LENGTH) {
    throw new EventFeedbackError(`Keep your review to ${MAX_REVIEW_LENGTH} characters or fewer.`, 400);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [eventRows] = await connection.execute(
      'SELECT id, status FROM events WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [safeEventId]
    );
    if (eventRows.length === 0) {
      throw new EventFeedbackError('Activity not found.', 404);
    }

    const [registrationRows] = await connection.execute(
      `SELECT id
       FROM event_registrations
       WHERE event_id = ? AND user_id = ? AND status = 'registered'
       FOR UPDATE`,
      [safeEventId, safeUserId]
    );
    if (registrationRows.length === 0) {
      throw new EventFeedbackError('Only registered participants can rate and review this event.', 403);
    }

    if (eventRows[0].status === 'cancelled') {
      throw new EventFeedbackError('Feedback is unavailable because this event was cancelled.', 409);
    }
    if (eventRows[0].status !== 'completed') {
      throw new EventFeedbackError('Feedback will be available after the event is completed.', 409);
    }

    const [existingRows] = await connection.execute(
      'SELECT id FROM event_feedback WHERE event_id = ? AND user_id = ? FOR UPDATE',
      [safeEventId, safeUserId]
    );
    if (existingRows.length > 0) {
      throw new EventFeedbackError('You have already submitted feedback for this event.', 409);
    }

    const [result] = await connection.execute(
      `INSERT INTO event_feedback (event_id, user_id, rating, review_text)
       VALUES (?, ?, ?, ?)`,
      [safeEventId, safeUserId, safeRating, safeReviewText]
    );

    await connection.commit();
    return { id: result.insertId };
  } catch (error) {
    await connection.rollback();
    if (error && error.code === 'ER_DUP_ENTRY') {
      throw new EventFeedbackError('You have already submitted feedback for this event.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  EventFeedbackError,
  listEventFeedback,
  submitEventFeedback,
};

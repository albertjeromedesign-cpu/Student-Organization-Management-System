const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { isRegistrationRequired } = require('../utils/event-registration-policy');
const { logAuditEvent } = require('./audit.service');
const { createNotification } = require('./notification.service');

class RegistrationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'RegistrationError';
    this.statusCode = statusCode;
  }
}

async function notifyEventManagers(connection, event, actorId, type, title, message) {
  const [managers] = await connection.execute(
    `SELECT DISTINCT u.id
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     WHERE om.organization_id = ? AND om.membership_status = 'active'
       AND om.membership_role IN ('officer', 'president', 'adviser')
       AND u.account_status = 'active' AND u.id <> ?
       AND EXISTS (
         SELECT 1 FROM organization_permission_grants allow_grant
         WHERE allow_grant.organization_id = om.organization_id
           AND allow_grant.permission_key = 'organization.event_view'
           AND allow_grant.effect = 'allow'
           AND (allow_grant.expires_at IS NULL OR allow_grant.expires_at > CURRENT_TIMESTAMP)
       )
       AND NOT EXISTS (
         SELECT 1 FROM organization_permission_grants deny_grant
         WHERE deny_grant.organization_id = om.organization_id
           AND deny_grant.permission_key = 'organization.event_view'
           AND deny_grant.effect = 'deny'
           AND (deny_grant.expires_at IS NULL OR deny_grant.expires_at > CURRENT_TIMESTAMP)
       )`,
    [event.organization_id, actorId]
  );

  for (const manager of managers) {
    await createNotification({
      userId: manager.id,
      type,
      title,
      message,
      targetType: 'event',
      targetId: String(event.id),
      destinationPath: `/organizations/${event.organization_id}/events/${event.id}`,
      connection,
    });
  }
}

/**
 * Registers a student for an activity with row-level locking (SELECT ... FOR UPDATE).
 * Enforces registration timeframes and finite capacity limits.
 */
async function registerForEvent(eventId, userId, { ipAddress = null } = {}) {
  const safeEventId = parseInt(eventId, 10);
  if (!Number.isInteger(safeEventId) || safeEventId <= 0) {
    throw new RegistrationError('Invalid event identifier.', 400);
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 1. Lock event row to guarantee accurate capacity checks under concurrent requests
    const [eventRows] = await connection.execute(
      `SELECT id, organization_id, title, capacity,
              status, start_at, end_at,
              registration_opens_at, registration_closes_at
       FROM events e
       WHERE e.id = ? AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       FOR UPDATE`,
      [safeEventId]
    );

    if (eventRows.length === 0 || eventRows[0].status !== 'published') {
      throw new RegistrationError('Activity not found or is not currently open for registration.', 404);
    }

    const event = eventRows[0];
    const now = new Date();

    if (!isRegistrationRequired(event)) {
      throw new RegistrationError('Registration is not required for this activity.', 409);
    }

    // 2. Validate timing windows
    if (event.end_at && new Date(event.end_at) < now) {
      throw new RegistrationError('This activity has already concluded.', 400);
    }

    if (event.start_at && new Date(event.start_at) < now) {
      throw new RegistrationError('Registration is closed because the activity has already started.', 400);
    }

    if (event.registration_opens_at && new Date(event.registration_opens_at) > now) {
      throw new RegistrationError('Registration has not opened yet for this activity.', 400);
    }

    if (event.registration_closes_at && new Date(event.registration_closes_at) < now) {
      throw new RegistrationError('Registration has closed for this activity.', 400);
    }

    // 3. Lock user's existing registration for this event if present
    const [existingRows] = await connection.execute(
      'SELECT id, status FROM event_registrations WHERE event_id = ? AND user_id = ? FOR UPDATE',
      [safeEventId, userId]
    );

    const existingReg = existingRows[0] || null;

    if (existingReg && existingReg.status === 'registered') {
      throw new RegistrationError('You are already registered for this activity.', 409);
    }

    if (existingReg && existingReg.status === 'waitlisted') {
      throw new RegistrationError('A previous registration record cannot be changed online. Contact the organization for assistance.', 409);
    }

    // 4. Count current active registrations
    const [countRows] = await connection.execute(
      "SELECT COUNT(*) AS active_count FROM event_registrations WHERE event_id = ? AND status = 'registered' FOR UPDATE",
      [safeEventId]
    );
    const activeCount = parseInt(countRows[0].active_count, 10);
    const capacity = event.capacity !== null && event.capacity !== undefined ? parseInt(event.capacity, 10) : null;

    if (capacity !== null && activeCount >= capacity) {
      throw new RegistrationError('This activity is fully booked.', 409);
    }

    if (existingReg) {
      await connection.execute(
        `UPDATE event_registrations
         SET status = 'registered', registered_at = CURRENT_TIMESTAMP, cancelled_at = NULL, waitlist_position = NULL
         WHERE id = ?`,
        [existingReg.id]
      );
    } else {
      await connection.execute(
        `INSERT INTO event_registrations (event_id, user_id, status, registered_at)
         VALUES (?, ?, 'registered', CURRENT_TIMESTAMP)`,
        [safeEventId, userId]
      );
    }

    await logAuditEvent({
      actorUserId: userId,
      action: 'event.registered',
      targetType: 'event',
      targetId: safeEventId,
      details: { eventTitle: event.title },
      ipAddress,
      connection,
    });

    await createNotification({
      userId,
      type: 'event_registration',
      title: `Registration Confirmed: ${event.title}`,
      message: `Your registration for "${event.title}" is confirmed. Check the event details for venue and schedule information.`,
      targetType: 'event',
      targetId: String(safeEventId),
      destinationPath: `/student/activities/${safeEventId}`,
      connection,
    });
    await notifyEventManagers(
      connection,
      event,
      userId,
      'event_registration_activity',
      'New event registration',
      `A student registered for "${event.title}".`
    );

    await connection.commit();

    return {
      status: 'registered',
      eventTitle: event.title,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Cancels a student's confirmed event registration.
 */
async function cancelRegistration(eventId, userId, { ipAddress = null } = {}) {
  const safeEventId = parseInt(eventId, 10);
  if (!Number.isInteger(safeEventId) || safeEventId <= 0) {
    throw new RegistrationError('Invalid event identifier.', 400);
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 1. Lock event row
    const [eventRows] = await connection.execute(
      'SELECT id, organization_id, title, start_at FROM events WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [safeEventId]
    );

    if (eventRows.length === 0) {
      throw new RegistrationError('Activity not found.', 404);
    }

    const event = eventRows[0];
    const now = new Date();

    if (event.start_at && new Date(event.start_at) < now) {
      throw new RegistrationError('Cannot cancel registration for an activity that has already started.', 400);
    }

    // 2. Lock user's registration record
    const [regRows] = await connection.execute(
      'SELECT id, status FROM event_registrations WHERE event_id = ? AND user_id = ? FOR UPDATE',
      [safeEventId, userId]
    );

    if (regRows.length === 0 || regRows[0].status === 'cancelled') {
      throw new RegistrationError('No active registration found for this activity.', 404);
    }

    const userReg = regRows[0];
    if (userReg.status !== 'registered') {
      throw new RegistrationError('This previous registration record cannot be changed online. Contact the organization for assistance.', 409);
    }

    // 3. Mark user registration as cancelled
    await connection.execute(
      `UPDATE event_registrations
       SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [userReg.id]
    );

    await logAuditEvent({
      actorUserId: userId,
      action: 'event.cancelled',
      targetType: 'event',
      targetId: safeEventId,
      details: { previousStatus: userReg.status, eventTitle: event.title },
      ipAddress,
      connection,
    });

    await createNotification({
      userId,
      type: 'event_cancellation',
      title: `Registration Cancelled: ${event.title}`,
      message: `Your registration for "${event.title}" has been successfully cancelled.`,
      targetType: 'event',
      targetId: String(safeEventId),
      destinationPath: `/student/activities/${safeEventId}`,
      connection,
    });
    await notifyEventManagers(
      connection,
      event,
      userId,
      'event_registration_activity',
      'Event registration changed',
      `A student cancelled their registration for "${event.title}".`
    );

    await connection.commit();

    return {
      success: true,
      previousStatus: userReg.status,
      eventTitle: event.title,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  RegistrationError,
  registerForEvent,
  cancelRegistration,
};

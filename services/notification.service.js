const { pool } = require('../config/database');

const NOTIFICATION_PAGE_SIZE = 10;
const MAX_NOTIFICATION_ID = 9223372036854775807n;
const SLOW_NAVIGATION_DIAGNOSTIC_MS = 3;

class InvalidNotificationCursorError extends TypeError {}

function elapsedMilliseconds(startedAt) {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
}

function roundedDuration(milliseconds) {
  return Number.isFinite(milliseconds) ? Number(milliseconds.toFixed(2)) : null;
}

function validateNotificationDestinationAndDedupeKey(destinationPath, dedupeKey) {
  if (destinationPath !== null &&
    (typeof destinationPath !== 'string' || !destinationPath.startsWith('/') ||
      destinationPath.startsWith('//') || destinationPath.includes('\\') ||
      /[\u0000-\u001f\u007f]/.test(destinationPath))) {
    throw new TypeError('Notification destination must be a safe local path.');
  }
  if (dedupeKey !== null &&
    (typeof dedupeKey !== 'string' || !dedupeKey.trim() || dedupeKey.length > 191)) {
    throw new TypeError('Notification deduplication key must be a non-empty string of at most 191 characters.');
  }
}

/**
 * Creates a notification for a specific user.
 * If a database connection is provided (e.g. inside an active transaction), uses it.
 */
async function createNotification({
  userId,
  type,
  title,
  message,
  targetType = null,
  targetId = null,
  destinationPath = null,
  dedupeKey = null,
  connection = null,
}) {
  validateNotificationDestinationAndDedupeKey(destinationPath, dedupeKey);

  const sql = `INSERT INTO notifications
    (user_id, type, title, message, target_type, target_id, destination_path, dedupe_key)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
  const params = [
    userId,
    type,
    title,
    message,
    targetType,
    targetId ? String(targetId) : null,
    destinationPath,
    dedupeKey,
  ];

  const executor = connection || pool;
  try {
    const [result] = await executor.execute(sql, params);
    return result.insertId;
  } catch (error) {
    if (dedupeKey && error.code === 'ER_DUP_ENTRY') return null;
    throw error;
  }
}

async function createNotifications(notifications, { connection = null } = {}) {
  if (!Array.isArray(notifications)) {
    throw new TypeError('Notifications must be provided as an array.');
  }
  if (!notifications.length) return 0;

  const params = [];
  notifications.forEach((notification) => {
    const {
      userId,
      type,
      title,
      message,
      targetType = null,
      targetId = null,
      destinationPath = null,
      dedupeKey = null,
    } = notification;
    validateNotificationDestinationAndDedupeKey(destinationPath, dedupeKey);
    params.push(
      userId,
      type,
      title,
      message,
      targetType,
      targetId ? String(targetId) : null,
      destinationPath,
      dedupeKey
    );
  });

  const values = notifications.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
  const executor = connection || pool;
  const [result] = await executor.execute(
    `INSERT INTO notifications
      (user_id, type, title, message, target_type, target_id, destination_path, dedupe_key)
     VALUES ${values}
     ON DUPLICATE KEY UPDATE dedupe_key = VALUES(dedupe_key)`,
    params
  );
  return Number(result.affectedRows || 0);
}

async function getNotificationNavigationData(userId, { limit = 5 } = {}) {
  const safeLimit = Math.min(10, Math.max(1, parseInt(limit, 10) || 5));
  const totalStartedAt = process.hrtime.bigint();
  let connection;
  let acquisitionMs;
  let queryMs;
  let resultProcessingMs;
  let outcome = 'success';

  try {
    const acquisitionStartedAt = process.hrtime.bigint();
    try {
      connection = await pool.getConnection();
    } finally {
      acquisitionMs = elapsedMilliseconds(acquisitionStartedAt);
    }

    const queryStartedAt = process.hrtime.bigint();
    let rows;
    try {
      [rows] = await connection.execute(
        `SELECT recent.id, recent.type, recent.title, recent.message, recent.target_type,
                recent.target_id, recent.destination_path, recent.read_at, recent.created_at,
                unread.unread_count
         FROM (
           SELECT COUNT(*) AS unread_count
           FROM notifications
           WHERE user_id = ? AND read_at IS NULL
         ) unread
         LEFT JOIN (
           SELECT id, type, title, message, target_type, target_id, destination_path, read_at, created_at
           FROM notifications
           WHERE user_id = ?
           ORDER BY created_at DESC, id DESC
           LIMIT ?
         ) recent ON 1 = 1
         ORDER BY recent.created_at DESC, recent.id DESC`,
        [userId, userId, safeLimit]
      );
    } finally {
      queryMs = elapsedMilliseconds(queryStartedAt);
    }

    const processingStartedAt = process.hrtime.bigint();
    try {
      const notifications = rows
        .filter((row) => row.id !== null)
        .map(({ unread_count: _unreadCount, ...notification }) => notification);
      return {
        notifications,
        unreadCount: Number(rows[0]?.unread_count || 0),
      };
    } finally {
      resultProcessingMs = elapsedMilliseconds(processingStartedAt);
    }
  } catch (error) {
    outcome = 'error';
    throw error;
  } finally {
    if (connection) connection.release();

    const totalMs = elapsedMilliseconds(totalStartedAt);
    if (totalMs >= SLOW_NAVIGATION_DIAGNOSTIC_MS) {
      console.warn('[notification-navigation-diagnostic]', {
        connection_acquisition_ms: roundedDuration(acquisitionMs),
        query_execution_ms: roundedDuration(queryMs),
        result_processing_ms: roundedDuration(resultProcessingMs),
        total_ms: roundedDuration(totalMs),
        outcome,
      });
    }
  }
}

function validateNotificationCursor(cursor) {
  if (cursor === undefined || cursor === null) return null;
  if (typeof cursor !== 'object' || Array.isArray(cursor)) {
    throw new InvalidNotificationCursorError('Notification cursor must include a timestamp and ID.');
  }

  const { createdAt, id } = cursor;
  if (typeof createdAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt)) {
    throw new InvalidNotificationCursorError('Notification cursor timestamp is invalid.');
  }
  const timestamp = new Date(createdAt);
  if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString() !== createdAt) {
    throw new InvalidNotificationCursorError('Notification cursor timestamp is invalid.');
  }
  if (typeof id !== 'string' || !/^[1-9]\d*$/.test(id) || BigInt(id) > MAX_NOTIFICATION_ID) {
    throw new InvalidNotificationCursorError('Notification cursor ID is invalid.');
  }

  return { createdAt: timestamp, id };
}

/**
 * Retrieves one cursor-based batch for the authenticated user's notification page.
 */
async function getUserNotificationBatch(userId, { cursor = null } = {}) {
  const safeCursor = validateNotificationCursor(cursor);
  const cursorCondition = safeCursor
    ? ' AND (created_at < ? OR (created_at = ? AND id < ?))'
    : '';
  const params = safeCursor
    ? [userId, safeCursor.createdAt, safeCursor.createdAt, safeCursor.id, NOTIFICATION_PAGE_SIZE]
    : [userId, NOTIFICATION_PAGE_SIZE];
  const [rows] = await pool.execute(
    `SELECT CAST(id AS CHAR) AS id, type, title, message, target_type, target_id,
            destination_path, read_at, created_at
     FROM notifications
     WHERE user_id = ?${cursorCondition}
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    params
  );

  const notifications = rows;
  const lastNotification = notifications[notifications.length - 1];
  let hasMore = false;
  if (lastNotification) {
    const [moreRows] = await pool.execute(
      `SELECT EXISTS (
         SELECT 1
         FROM notifications
         WHERE user_id = ?
           AND (created_at < ? OR (created_at = ? AND id < ?))
       ) AS has_more`,
      [userId, lastNotification.created_at, lastNotification.created_at, lastNotification.id]
    );
    hasMore = Number(moreRows[0]?.has_more || 0) === 1;
  }

  let unreadCount = null;
  if (!safeCursor) {
    const [unreadRows] = await pool.execute(
      'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND read_at IS NULL',
      [userId]
    );
    unreadCount = Number(unreadRows[0]?.unread || 0);
  }

  return {
    notifications,
    hasMore,
    unreadCount,
    nextCursor: hasMore && lastNotification
      ? {
        createdAt: new Date(lastNotification.created_at).toISOString(),
        id: String(lastNotification.id),
      }
      : null,
  };
}

function getNotificationDateGroupKey(createdAt, now = new Date()) {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return 'earlier';

  const notificationDay = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (notificationDay === today.getTime()) return 'today';

  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (notificationDay === yesterday.getTime()) return 'yesterday';

  const startOfWeek = new Date(today);
  startOfWeek.setDate(startOfWeek.getDate() - ((startOfWeek.getDay() + 6) % 7));
  if (notificationDay >= startOfWeek.getTime()) return 'this-week';

  return 'earlier';
}

function groupNotificationsByDate(notifications, now = new Date()) {
  const groups = [
    { key: 'today', label: 'Today', notifications: [] },
    { key: 'yesterday', label: 'Yesterday', notifications: [] },
    { key: 'this-week', label: 'This Week', notifications: [] },
    { key: 'earlier', label: 'Earlier', notifications: [] },
  ];
  const groupsByKey = new Map(groups.map((group) => [group.key, group]));

  notifications.forEach((notification) => {
    const key = getNotificationDateGroupKey(notification.created_at, now);
    groupsByKey.get(key).notifications.push(notification);
  });

  return groups.filter((group) => group.notifications.length > 0);
}

/**
 * Retrieves paginated notifications for a specific user.
 */
async function getUserNotifications(userId, { page = 1, limit = 15 } = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(50, Math.max(1, parseInt(limit, 10) || 15));
  const offset = (safePage - 1) * safeLimit;

  const [countRows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM notifications WHERE user_id = ?',
    [userId]
  );
  const totalCount = countRows[0].total;

  const [unreadRows] = await pool.execute(
    'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId]
  );
  const unreadCount = unreadRows[0].unread;

  const [rows] = await pool.execute(
    `SELECT id, type, title, message, target_type, target_id, destination_path, read_at, created_at
     FROM notifications
     WHERE user_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
    [userId, safeLimit, offset]
  );

  return {
    notifications: rows,
    totalCount,
    unreadCount,
    page: safePage,
    totalPages: Math.ceil(totalCount / safeLimit) || 1,
  };
}

async function getUserNotificationById(notificationId, userId) {
  const [rows] = await pool.execute(
    `SELECT id, target_type, target_id, destination_path
     FROM notifications
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
    [notificationId, userId]
  );
  return rows[0] || null;
}

/**
 * Counts unread notifications for the given user.
 */
async function getUnreadNotificationCount(userId) {
  const [rows] = await pool.execute(
    'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId]
  );
  return rows[0].unread;
}

/**
 * Marks an individual notification as read.
 * Scoped strictly to the authenticated user's ID to prevent horizontal privilege escalation.
 */
async function markNotificationAsRead(notificationId, userId) {
  const [result] = await pool.execute(
    'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND read_at IS NULL',
    [notificationId, userId]
  );
  return result.affectedRows > 0;
}

/**
 * Marks all unread notifications as read for the authenticated user.
 */
async function markAllNotificationsAsRead(userId) {
  const [result] = await pool.execute(
    'UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND read_at IS NULL',
    [userId]
  );
  return result.affectedRows;
}

module.exports = {
  createNotification,
  createNotifications,
  InvalidNotificationCursorError,
  getNotificationNavigationData,
  getUserNotificationBatch,
  getNotificationDateGroupKey,
  groupNotificationsByDate,
  getUserNotifications,
  getUserNotificationById,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
};

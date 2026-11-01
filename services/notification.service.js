const { pool } = require('../config/database');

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
  if (destinationPath !== null &&
    (typeof destinationPath !== 'string' || !destinationPath.startsWith('/') ||
      destinationPath.startsWith('//') || destinationPath.includes('\\') ||
      /[\u0000-\u001f\u007f]/.test(destinationPath))) {
    throw new TypeError('Notification destination must be a safe local path.');
  }
  if (dedupeKey !== null && (typeof dedupeKey !== 'string' || !dedupeKey.trim() || dedupeKey.length > 191)) {
    throw new TypeError('Notification deduplication key must be a non-empty string of at most 191 characters.');
  }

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

async function getNotificationNavigationData(userId, { limit = 5 } = {}) {
  const safeLimit = Math.min(10, Math.max(1, parseInt(limit, 10) || 5));
  const [rows] = await pool.execute(
    `SELECT id, type, title, message, target_type, target_id, destination_path, read_at, created_at
     FROM notifications
     WHERE user_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [userId, safeLimit]
  );
  const [countRows] = await pool.execute(
    'SELECT COUNT(*) AS unread FROM notifications WHERE user_id = ? AND read_at IS NULL',
    [userId]
  );
  return {
    notifications: rows,
    unreadCount: Number(countRows[0].unread),
  };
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
  getNotificationNavigationData,
  getUserNotifications,
  getUserNotificationById,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
};

const { pool } = require('../config/database');
const { createNotifications } = require('./notification.service');

const FOLLOW_NOTIFICATION_TYPES = Object.freeze({
  event: 'organization_event_published',
  post: 'organization_post_published',
  announcement: 'organization_announcement_published',
  poll: 'organization_poll_published',
});

class OrganizationFollowError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrganizationFollowError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new OrganizationFollowError(`Invalid ${label} identifier.`);
  }
  return id;
}

async function isOrganizationFollowedByUser(organizationId, userId) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeUserId = positiveId(userId, 'user');
  const [rows] = await pool.execute(
    `SELECT 1
     FROM organization_follows
     WHERE organization_id = ? AND user_id = ?
     LIMIT 1`,
    [safeOrganizationId, safeUserId]
  );
  return rows.length > 0;
}

async function followOrganization(organizationId, userId) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeUserId = positiveId(userId, 'user');
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      `SELECT id
       FROM organizations
       WHERE id = ? AND organization_status = 'active'
       FOR UPDATE`,
      [safeOrganizationId]
    );
    if (!organizations.length) {
      throw new OrganizationFollowError('Organization not found.', 404);
    }

    await connection.execute(
      `INSERT INTO organization_follows (organization_id, user_id)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE user_id = VALUES(user_id)`,
      [safeOrganizationId, safeUserId]
    );
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-follows] Failed to roll back follow update.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function unfollowOrganization(organizationId, userId) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeUserId = positiveId(userId, 'user');
  const [result] = await pool.execute(
    `DELETE FROM organization_follows
     WHERE organization_id = ? AND user_id = ?`,
    [safeOrganizationId, safeUserId]
  );
  return result.affectedRows > 0;
}

async function notifyOrganizationFollowers({
  organizationId,
  contentType,
  contentId,
  contentTitle,
  destinationPath,
  excludeUserId = null,
  connection = null,
}) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeExcludedUserId = excludeUserId === null
    ? null
    : positiveId(excludeUserId, 'user');
  const notificationType = Object.prototype.hasOwnProperty.call(FOLLOW_NOTIFICATION_TYPES, contentType)
    ? FOLLOW_NOTIFICATION_TYPES[contentType]
    : null;
  const safeContentId = String(contentId || '').trim();
  const safeContentTitle = typeof contentTitle === 'string' ? contentTitle.trim() : '';
  if (!notificationType || !safeContentId || safeContentId.length > 50 || !safeContentTitle) {
    throw new TypeError('A supported published organization item is required for follower notifications.');
  }

  const executor = connection || pool;
  const excludeAuthorClause = safeExcludedUserId === null ? '' : ' AND f.user_id <> ?';
  const followerParameters = safeExcludedUserId === null
    ? [safeOrganizationId]
    : [safeOrganizationId, safeExcludedUserId];
  const lockFollowersClause = connection && safeExcludedUserId !== null ? ' FOR UPDATE' : '';
  const [followers] = await executor.execute(
    `SELECT f.user_id, o.name AS organization_name
     FROM organization_follows f
     INNER JOIN organizations o ON o.id = f.organization_id
     INNER JOIN users u ON u.id = f.user_id
     WHERE f.organization_id = ?
       AND o.organization_status = 'active'
       AND u.account_status = 'active'${excludeAuthorClause}
     ORDER BY f.user_id${lockFollowersClause}`,
    followerParameters
  );

  const contentLabel = contentType === 'event' ? 'event' : contentType;
  const notifications = followers.map((follower) => ({
    userId: follower.user_id,
    type: notificationType,
    title: `New ${contentLabel} from ${follower.organization_name}`.slice(0, 255),
    message: contentType === 'post'
      ? `${follower.organization_name} published a new post.`
      : `${follower.organization_name} published “${safeContentTitle}”.`,
    targetType: contentType,
    targetId: safeContentId,
    destinationPath,
    dedupeKey: `organization-follow:${contentType}:${safeOrganizationId}:${safeContentId}:${follower.user_id}`,
  }));
  return createNotifications(notifications, { connection });
}

module.exports = {
  OrganizationFollowError,
  isOrganizationFollowedByUser,
  followOrganization,
  unfollowOrganization,
  notifyOrganizationFollowers,
};

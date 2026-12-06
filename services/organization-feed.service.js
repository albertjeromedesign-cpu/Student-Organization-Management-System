const { pool } = require('../config/database');
const authorizationPolicy = require('./organization-authorization-policy');
const academicYearService = require('./organization-academic-year.service');
const resourceYearService = require('./organization-resource-year.service');
const auditService = require('./audit.service');

const ORGANIZATION_POST_PAGE_SIZE = 10;
const MAX_POST_CONTENT_LENGTH = 5000;
const ORGANIZATION_IMAGE_PATH_PATTERN = /^\/uploads\/organizations\/[0-9a-f-]{36}\.(?:jpg|png|webp)$/i;

class OrganizationFeedError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrganizationFeedError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new OrganizationFeedError(`Invalid ${label}.`);
  }
  return id;
}

function normalizePostContent(value) {
  if (typeof value !== 'string') {
    throw new OrganizationFeedError('Write something before publishing.');
  }
  const content = value.replace(/\r\n?/g, '\n').trim();
  if (!content) throw new OrganizationFeedError('Write something before publishing.');
  if (content.length > MAX_POST_CONTENT_LENGTH) {
    throw new OrganizationFeedError(`Posts must be ${MAX_POST_CONTENT_LENGTH} characters or fewer.`);
  }
  return content;
}

function validateImagePath(imagePath) {
  if (imagePath === null || imagePath === undefined) return null;
  if (typeof imagePath !== 'string' || !ORGANIZATION_IMAGE_PATH_PATTERN.test(imagePath)) {
    throw new OrganizationFeedError('The uploaded image is invalid.');
  }
  return imagePath;
}

async function assertActiveOrganization(connection, organizationId) {
  const [rows] = await connection.execute(
    `SELECT id FROM organizations
     WHERE id = ? AND organization_status = 'active'
     LIMIT 1 FOR UPDATE`,
    [organizationId]
  );
  if (!rows.length) throw new OrganizationFeedError('Organization not found or inactive.', 404);
}

async function authorizePostManagement(connection, organizationId, actorId) {
  if (await authorizationPolicy.isActiveSystemAdministrator(connection, actorId)) {
    return { isSystemAdmin: true };
  }

  const membershipId = await authorizationPolicy.getActiveOrganizationMembershipId(
    connection,
    actorId,
    organizationId,
    true
  );
  if (!membershipId) {
    throw new OrganizationFeedError('Active organization membership is required.', 403);
  }

  const assignment = await academicYearService.getCurrentOrganizationYearAssignment(
    organizationId,
    actorId,
    connection
  );
  if (!assignment) {
    throw new OrganizationFeedError('A current academic-year assignment is required.', 403);
  }
  return {
    isSystemAdmin: false,
    academicYearId: Number(assignment.academic_year_id),
  };
}

async function withTransaction(work) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-feed] Failed to roll back a feed operation.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function listPublishedOrganizationPosts(organizationIdValue, {
  page: requestedPage = 1,
  currentUserId = null,
  executor = pool,
} = {}) {
  const organizationId = positiveId(organizationIdValue, 'organization');
  const requested = Number(requestedPage);
  const validRequestedPage = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const userId = Number.isSafeInteger(Number(currentUserId)) && Number(currentUserId) > 0
    ? Number(currentUserId)
    : null;

  const [countRows] = await executor.execute(
    `SELECT COUNT(*) AS total
     FROM organization_posts p
     INNER JOIN organizations o
       ON o.id = p.organization_id AND o.organization_status = 'active'
     WHERE p.organization_id = ? AND p.deleted_at IS NULL`,
    [organizationId]
  );
  const totalCount = Number(countRows[0]?.total || 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / ORGANIZATION_POST_PAGE_SIZE));
  const page = Math.min(validRequestedPage, totalPages);
  const offset = (page - 1) * ORGANIZATION_POST_PAGE_SIZE;
  const [rows] = await executor.execute(
    `SELECT p.id, p.academic_year_id, p.content, p.image_path, p.created_at, p.updated_at,
            (SELECT COUNT(*) FROM organization_post_likes l WHERE l.post_id = p.id) AS like_count,
            CASE WHEN ? IS NOT NULL AND EXISTS (
              SELECT 1 FROM organization_post_likes mine
              WHERE mine.post_id = p.id AND mine.user_id = ?
            ) THEN 1 ELSE 0 END AS liked_by_current_user
     FROM organization_posts p
     INNER JOIN organizations o
       ON o.id = p.organization_id AND o.organization_status = 'active'
     WHERE p.organization_id = ? AND p.deleted_at IS NULL
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT ? OFFSET ?`,
    [userId, userId, organizationId, ORGANIZATION_POST_PAGE_SIZE, offset]
  );

  return {
    posts: rows.map((row) => ({
      id: Number(row.id),
      academic_year_id: Number(row.academic_year_id),
      content: row.content,
      image_path: row.image_path,
      created_at: row.created_at,
      updated_at: row.updated_at,
      like_count: Number(row.like_count || 0),
      liked_by_current_user: Number(row.liked_by_current_user) === 1,
    })),
    totalCount,
    page,
    totalPages,
    pageSize: ORGANIZATION_POST_PAGE_SIZE,
  };
}

async function createOrganizationPost({
  organizationId: organizationIdValue,
  actorId: actorIdValue,
  content: contentValue,
  imagePath: imagePathValue = null,
  requestedAcademicYearId = null,
  ipAddress = null,
}) {
  const organizationId = positiveId(organizationIdValue, 'organization');
  const actorId = positiveId(actorIdValue, 'user');
  const content = normalizePostContent(contentValue);
  const imagePath = validateImagePath(imagePathValue);

  return withTransaction(async (connection) => {
    await assertActiveOrganization(connection, organizationId);
    await authorizePostManagement(connection, organizationId, actorId);
    const academicYearId = await resourceYearService.getOrganizationYearIdForResource({
      executor: connection,
      organizationId,
      actorId,
      requestedAcademicYearId,
    });
    const [result] = await connection.execute(
      `INSERT INTO organization_posts
       (organization_id, academic_year_id, author_user_id, content, image_path)
       VALUES (?, ?, ?, ?, ?)`,
      [organizationId, academicYearId, actorId, content, imagePath]
    );
    await auditService.logAuditEvent({
      actorUserId: actorId,
      action: 'organization.feed.post_published',
      targetType: 'organization_post',
      targetId: result.insertId,
      details: { organizationId, academicYearId },
      ipAddress,
      connection,
    });
    return { id: Number(result.insertId), academicYearId: Number(academicYearId) };
  });
}

async function updateOrganizationPost({
  organizationId: organizationIdValue,
  postId: postIdValue,
  actorId: actorIdValue,
  content: contentValue,
  imagePath: imagePathValue,
  removeImage = false,
  ipAddress = null,
}) {
  const organizationId = positiveId(organizationIdValue, 'organization');
  const postId = positiveId(postIdValue, 'post');
  const actorId = positiveId(actorIdValue, 'user');
  const content = normalizePostContent(contentValue);
  const imagePath = imagePathValue === undefined ? undefined : validateImagePath(imagePathValue);

  return withTransaction(async (connection) => {
    await assertActiveOrganization(connection, organizationId);
    const authorization = await authorizePostManagement(connection, organizationId, actorId);
    const [rows] = await connection.execute(
      `SELECT id, academic_year_id, image_path
       FROM organization_posts
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [postId, organizationId]
    );
    const post = rows[0];
    if (!post) throw new OrganizationFeedError('Post not found.', 404);
    if (!authorization.isSystemAdmin) {
      await resourceYearService.assertOrganizationResourceMutationAllowed(connection, {
        organizationId,
        academicYearId: post.academic_year_id,
        actorId,
      });
    }

    let updatedImagePath = post.image_path;
    if (imagePath !== undefined) updatedImagePath = imagePath;
    else if (removeImage) updatedImagePath = null;

    await connection.execute(
      `UPDATE organization_posts
       SET content = ?, image_path = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [content, updatedImagePath, postId, organizationId]
    );
    await auditService.logAuditEvent({
      actorUserId: actorId,
      action: 'organization.feed.post_updated',
      targetType: 'organization_post',
      targetId: postId,
      details: { organizationId, academicYearId: Number(post.academic_year_id) },
      ipAddress,
      connection,
    });
    return {
      previousImagePath: post.image_path,
      imagePath: updatedImagePath,
      academicYearId: Number(post.academic_year_id),
      content,
    };
  });
}

async function deleteOrganizationPost({
  organizationId: organizationIdValue,
  postId: postIdValue,
  actorId: actorIdValue,
  ipAddress = null,
}) {
  const organizationId = positiveId(organizationIdValue, 'organization');
  const postId = positiveId(postIdValue, 'post');
  const actorId = positiveId(actorIdValue, 'user');

  return withTransaction(async (connection) => {
    await assertActiveOrganization(connection, organizationId);
    const authorization = await authorizePostManagement(connection, organizationId, actorId);
    const [rows] = await connection.execute(
      `SELECT id, academic_year_id, image_path
       FROM organization_posts
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [postId, organizationId]
    );
    const post = rows[0];
    if (!post) throw new OrganizationFeedError('Post not found.', 404);
    if (!authorization.isSystemAdmin) {
      await resourceYearService.assertOrganizationResourceMutationAllowed(connection, {
        organizationId,
        academicYearId: post.academic_year_id,
        actorId,
      });
    }

    await connection.execute(
      `UPDATE organization_posts
       SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND organization_id = ? AND deleted_at IS NULL`,
      [postId, organizationId]
    );
    await auditService.logAuditEvent({
      actorUserId: actorId,
      action: 'organization.feed.post_deleted',
      targetType: 'organization_post',
      targetId: postId,
      details: { organizationId, academicYearId: Number(post.academic_year_id) },
      ipAddress,
      connection,
    });
    return { imagePath: post.image_path };
  });
}

async function toggleOrganizationPostLike({
  organizationId: organizationIdValue,
  postId: postIdValue,
  actorId: actorIdValue,
}) {
  const organizationId = positiveId(organizationIdValue, 'organization');
  const postId = positiveId(postIdValue, 'post');
  const actorId = positiveId(actorIdValue, 'user');

  return withTransaction(async (connection) => {
    const [students] = await connection.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'student'
       WHERE u.id = ? AND u.account_status = 'active'
       LIMIT 1`,
      [actorId]
    );
    if (!students.length) {
      throw new OrganizationFeedError('An active student account is required to like posts.', 403);
    }

    const [posts] = await connection.execute(
      `SELECT p.id
       FROM organization_posts p
       INNER JOIN organizations o
         ON o.id = p.organization_id AND o.organization_status = 'active'
       WHERE p.id = ? AND p.organization_id = ? AND p.deleted_at IS NULL
       LIMIT 1 FOR UPDATE`,
      [postId, organizationId]
    );
    if (!posts.length) throw new OrganizationFeedError('Post not found.', 404);

    const [existingLikes] = await connection.execute(
      `SELECT post_id FROM organization_post_likes
       WHERE post_id = ? AND user_id = ?
       LIMIT 1 FOR UPDATE`,
      [postId, actorId]
    );
    const liked = existingLikes.length === 0;
    if (liked) {
      await connection.execute(
        `INSERT INTO organization_post_likes (post_id, user_id)
         VALUES (?, ?)`,
        [postId, actorId]
      );
    } else {
      await connection.execute(
        `DELETE FROM organization_post_likes
         WHERE post_id = ? AND user_id = ?`,
        [postId, actorId]
      );
    }

    const [counts] = await connection.execute(
      'SELECT COUNT(*) AS total FROM organization_post_likes WHERE post_id = ?',
      [postId]
    );
    return { liked, likeCount: Number(counts[0]?.total || 0) };
  });
}

module.exports = {
  MAX_POST_CONTENT_LENGTH,
  ORGANIZATION_POST_PAGE_SIZE,
  OrganizationFeedError,
  createOrganizationPost,
  deleteOrganizationPost,
  listPublishedOrganizationPosts,
  normalizePostContent,
  toggleOrganizationPostLike,
  updateOrganizationPost,
};

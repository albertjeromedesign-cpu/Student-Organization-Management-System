const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

const ORGANIZATION_DIRECTORY_PAGE_SIZE = 6;

const ORGANIZATION_COLUMNS = `
  id, name, description, contact_email, contact_phone,
  website_url, address, logo_path, cover_path, membership_applications_open,
  join_eligibility, join_department_id, organization_status, created_at, updated_at
`;

/**
 * Finds an organization by its ID.
 */
async function findOrganizationById(id) {
  const [rows] = await pool.execute(
    `SELECT ${ORGANIZATION_COLUMNS} FROM organizations WHERE id = ? LIMIT 1`,
    [id]
  );
  return rows[0] || null;
}

/**
 * Retrieves the specific membership record of a user in an organization.
 */
async function getUserOrganizationMembership(orgId, userId) {
  const [rows] = await pool.execute(
    `SELECT om.*, o.name AS organization_name, o.organization_status
     FROM organization_members om
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.organization_id = ? AND om.user_id = ?
     LIMIT 1`,
    [orgId, userId]
  );
  return rows[0] || null;
}

/**
 * Lists all active organizations.
 */
async function listActiveOrganizations() {
  const [rows] = await pool.execute(
    "SELECT id, name, description, logo_path, cover_path, organization_status FROM organizations WHERE organization_status = 'active' ORDER BY name ASC"
  );
  return rows;
}

/**
 * Retrieves a paginated directory of active student organizations with search,
 * active member count, and the current student's membership/application status.
 */
async function getOrganizationsDirectory({
  keyword = '',
  applications = '',
  sort = 'name_asc',
  page = 1,
  currentUserId = null,
} = {}) {
  const pageValue = typeof page === 'number' ? String(page) : page;
  const parsedPage = typeof pageValue === 'string' && /^[1-9]\d*$/.test(pageValue)
    ? Number(pageValue)
    : 1;
  const requestedPage = Number.isSafeInteger(parsedPage) ? parsedPage : 1;
  const normalizedApplications = ['open', 'closed'].includes(applications)
    ? applications
    : '';
  const normalizedSort = ['name_asc', 'name_desc', 'newest', 'oldest'].includes(sort)
    ? sort
    : 'name_asc';

  const conditions = ["o.organization_status = 'active'"];
  const params = [];

  if (keyword && typeof keyword === 'string' && keyword.trim()) {
    conditions.push('(o.name LIKE ? OR o.description LIKE ?)');
    const searchTerm = `%${keyword.trim()}%`;
    params.push(searchTerm, searchTerm);
  }

  if (normalizedApplications === 'open') {
    conditions.push('o.membership_applications_open = 1');
  } else if (normalizedApplications === 'closed') {
    conditions.push('o.membership_applications_open = 0');
  }

  const whereClause = conditions.join(' AND ');

  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM organizations o WHERE ${whereClause}`,
    params
  );
  const totalCount = Number(countRows[0]?.total || 0);
  const totalPages = Math.ceil(totalCount / ORGANIZATION_DIRECTORY_PAGE_SIZE);
  const safePage = totalPages > 0 ? Math.min(requestedPage, totalPages) : 1;
  const offset = (safePage - 1) * ORGANIZATION_DIRECTORY_PAGE_SIZE;
  const rangeStart = totalCount > 0 ? offset + 1 : 0;
  const rangeEnd = Math.min(offset + ORGANIZATION_DIRECTORY_PAGE_SIZE, totalCount);

  let userSelect = 'NULL AS user_membership_role, NULL AS user_membership_status, NULL AS user_has_pending_app, NULL AS user_college_department_id';
  const queryParams = [...params];

  if (currentUserId) {
    userSelect = `
      (SELECT om.membership_role FROM organization_members om WHERE om.organization_id = o.id AND om.user_id = ? AND om.membership_status = 'active' LIMIT 1) AS user_membership_role,
      (SELECT om.membership_status FROM organization_members om WHERE om.organization_id = o.id AND om.user_id = ? LIMIT 1) AS user_membership_status,
      (SELECT ma.status FROM membership_applications ma WHERE ma.organization_id = o.id AND ma.user_id = ? AND ma.status = 'pending' LIMIT 1) AS user_has_pending_app,
      (SELECT u.college_department_id FROM users u WHERE u.id = ? LIMIT 1) AS user_college_department_id
    `;
    queryParams.unshift(currentUserId, currentUserId, currentUserId, currentUserId);
  }

  const selectSql = `
    SELECT
      o.id, o.name, o.description, o.logo_path, o.cover_path,
      o.membership_applications_open, o.organization_status, o.created_at,
      (SELECT COUNT(*) FROM organization_members om WHERE om.organization_id = o.id AND om.membership_status = 'active') AS active_members_count,
      ${userSelect}
    FROM organizations o
  `;

  const orderBy = {
    name_asc: 'o.name ASC, o.id ASC',
    name_desc: 'o.name DESC, o.id DESC',
    newest: 'o.created_at DESC, o.id DESC',
    oldest: 'o.created_at ASC, o.id ASC',
  }[normalizedSort];
  const directoryParams = [...queryParams, ORGANIZATION_DIRECTORY_PAGE_SIZE, offset];
  const [rows] = await pool.execute(
    `${selectSql}
     WHERE ${whereClause}
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?`,
    directoryParams
  );

  return {
    organizations: rows,
    totalCount,
    page: safePage,
    totalPages,
    rangeStart,
    rangeEnd,
    applications: normalizedApplications,
    sort: normalizedSort,
  };
}

/**
 * Retrieves detailed information for an organization including its active events
 * and the current user's membership and application states.
 */
async function getOrganizationDetailsById(orgId, { currentUserId = null } = {}) {
  const safeId = parseInt(orgId, 10);
  if (!Number.isInteger(safeId) || safeId <= 0) return null;

  let userSelect = 'NULL AS user_membership_role, NULL AS user_membership_status, NULL AS user_has_pending_app, NULL AS user_college_department_id';
  let joinEligibilitySelect = 'NULL AS join_eligibility, NULL AS join_department_id, NULL AS join_department_name';
  const params = [safeId];

  if (currentUserId) {
    joinEligibilitySelect = `
      o.join_eligibility, o.join_department_id,
      (SELECT d.name FROM organizations d WHERE d.id = o.join_department_id LIMIT 1) AS join_department_name
    `;
    userSelect = `
      (SELECT om.membership_role FROM organization_members om WHERE om.organization_id = o.id AND om.user_id = ? AND om.membership_status = 'active' LIMIT 1) AS user_membership_role,
      (SELECT om.membership_status FROM organization_members om WHERE om.organization_id = o.id AND om.user_id = ? LIMIT 1) AS user_membership_status,
      (SELECT om.position_title FROM organization_members om WHERE om.organization_id = o.id AND om.user_id = ? AND om.membership_status = 'active' LIMIT 1) AS user_position_title,
      (SELECT ma.status FROM membership_applications ma WHERE ma.organization_id = o.id AND ma.user_id = ? AND ma.status = 'pending' LIMIT 1) AS user_has_pending_app,
      (SELECT u.college_department_id FROM users u WHERE u.id = ? LIMIT 1) AS user_college_department_id
    `;
    params.unshift(currentUserId, currentUserId, currentUserId, currentUserId, currentUserId);
  }

  const sql = `
    SELECT
      o.id, o.name, o.description, o.logo_path, o.cover_path,
      o.membership_applications_open, ${joinEligibilitySelect},
      o.organization_status, o.created_at,
      (SELECT COUNT(*) FROM organization_members om WHERE om.organization_id = o.id AND om.membership_status = 'active') AS active_members_count,
      ${userSelect}
    FROM organizations o
    WHERE o.id = ? AND o.organization_status = 'active'
    LIMIT 1
  `;

  const [rows] = await pool.execute(sql, params);
  if (rows.length === 0) return null;

  const organization = rows[0];

  // Fetch upcoming published activities hosted by this organization
  const [eventRows] = await pool.execute(
    `SELECT e.id, e.title, e.slug, e.poster_path,
            COALESCE(NULLIF(e.description, ''), e.summary) AS description,
            e.location, e.category, e.start_at, e.end_at, e.capacity
     FROM events e
     WHERE (e.organization_id = ? OR EXISTS (
         SELECT 1 FROM event_collaborators ec
         WHERE ec.event_id = e.id AND ec.organization_id = ?
       ))
       AND e.status = 'published' AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       AND e.end_at >= CURRENT_TIMESTAMP
     ORDER BY e.start_at ASC
       LIMIT 3`,
    [safeId, safeId]
  );

  organization.upcomingEvents = eventRows;
  return organization;
}

module.exports = {
  findOrganizationById,
  getUserOrganizationMembership,
  listActiveOrganizations,
  getOrganizationsDirectory,
  getOrganizationDetailsById,
};

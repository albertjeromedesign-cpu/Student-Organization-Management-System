const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

/**
 * Finds an organization by its ID.
 */
async function findOrganizationById(id) {
  const [rows] = await pool.execute(
    'SELECT * FROM organizations WHERE id = ? LIMIT 1',
    [id]
  );
  return rows[0] || null;
}

/**
 * Finds an organization by its unique code (e.g. "DEMO_CSPS").
 */
async function findOrganizationByCode(code) {
  const [rows] = await pool.execute(
    'SELECT * FROM organizations WHERE organization_code = ? LIMIT 1',
    [code]
  );
  return rows[0] || null;
}

/**
 * Retrieves the specific membership record of a user in an organization.
 */
async function getUserOrganizationMembership(orgId, userId) {
  const [rows] = await pool.execute(
    `SELECT om.*, o.name AS organization_name, o.organization_code, o.organization_status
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
    "SELECT id, organization_code, organization_type, name, description, logo_path, cover_path, organization_status FROM organizations WHERE organization_status = 'active' ORDER BY name ASC"
  );
  return rows;
}

/**
 * Retrieves a paginated directory of active student organizations with search,
 * active member count, and the current student's membership/application status.
 */
async function getOrganizationsDirectory({
  keyword = '',
  organizationType = '',
  page = 1,
  limit = 9,
  currentUserId = null,
} = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(30, Math.max(1, parseInt(limit, 10) || 9));
  const offset = (safePage - 1) * safeLimit;

  const conditions = ["o.organization_status = 'active'"];
  const params = [];
  const [typeRows] = await pool.execute(
    "SELECT DISTINCT organization_type FROM organizations WHERE organization_status = 'active' AND organization_type IS NOT NULL ORDER BY organization_type ASC"
  );
  const organizationTypes = typeRows.map((row) => row.organization_type);
  const typeFilter = organizationTypes.includes(organizationType) ? organizationType : '';

  if (keyword && typeof keyword === 'string' && keyword.trim()) {
    conditions.push('(o.name LIKE ? OR o.organization_code LIKE ? OR o.description LIKE ?)');
    const searchTerm = `%${keyword.trim()}%`;
    params.push(searchTerm, searchTerm, searchTerm);
  }
  if (typeFilter) {
    conditions.push('o.organization_type = ?');
    params.push(typeFilter);
  }

  const whereClause = conditions.join(' AND ');

  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM organizations o WHERE ${whereClause}`,
    params
  );
  const totalCount = countRows[0].total;
  const [directoryCountRows] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM organizations o
     WHERE ${whereClause} AND o.organization_code <> 'SSC'`,
    params
  );
  const directoryCount = directoryCountRows[0].total;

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
      o.id, o.organization_code, o.name, o.organization_type, o.description, o.logo_path, o.cover_path,
      o.membership_applications_open, o.organization_status, o.created_at,
      (SELECT COUNT(*) FROM organization_members om WHERE om.organization_id = o.id AND om.membership_status = 'active') AS active_members_count,
      ${userSelect}
    FROM organizations o
  `;

  const directoryParams = [...queryParams, safeLimit, offset];
  const [rows] = await pool.execute(
    `${selectSql}
     WHERE ${whereClause} AND o.organization_code <> 'SSC'
     ORDER BY o.name ASC
     LIMIT ? OFFSET ?`,
    directoryParams
  );
  const [sscRows] = await pool.execute(
    `${selectSql}
     WHERE ${whereClause} AND o.organization_code = 'SSC'
     LIMIT 1`,
    queryParams
  );

  return {
    organizations: rows,
    sscOrganization: sscRows[0] || null,
    totalCount,
    page: safePage,
    totalPages: Math.ceil(directoryCount / safeLimit) || 1,
    organizationTypes,
    filters: { organizationType: typeFilter },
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
  const params = [safeId];

  if (currentUserId) {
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
      o.id, o.organization_code, o.name, o.organization_type, o.description, o.logo_path, o.cover_path,
      o.membership_applications_open, o.organization_status, o.created_at,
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
    `SELECT e.id, e.title, e.slug, e.poster_path, e.summary, e.location, e.category, e.start_at, e.end_at, e.capacity, e.waitlist_enabled
     FROM events e
     WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       AND e.end_at >= CURRENT_TIMESTAMP
     ORDER BY e.start_at ASC
     LIMIT 5`,
    [safeId]
  );

  organization.upcomingEvents = eventRows;
  return organization;
}

module.exports = {
  findOrganizationById,
  findOrganizationByCode,
  getUserOrganizationMembership,
  listActiveOrganizations,
  getOrganizationsDirectory,
  getOrganizationDetailsById,
};

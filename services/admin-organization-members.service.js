const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { syncOrganizationMemberRole } = require('./system-role.service');
const {
  DirectoryError,
  getCurrentOrganizationYear,
  insertNewOrganizationYearMemberAssignment,
  validateNewOrganizationYearMemberAssignment,
} = require('./organization-academic-year.service');

const ACCOUNT_SEARCH_LIMIT = 10;

class MembershipWorkflowError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'MembershipWorkflowError';
    this.status = status;
  }
}

function parseOrganizationId(value) {
  const text = typeof value === 'string' ? value : String(value);
  return /^[1-9]\d*$/.test(text) && Number.isSafeInteger(Number(text))
    ? Number(text)
    : null;
}

function parseDatabaseId(value) {
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  return /^[1-9]\d{0,18}$/.test(text) && Number.isSafeInteger(Number(text)) ? text : null;
}

async function searchOrganizationAccounts({ organizationId, query }) {
  const orgId = parseOrganizationId(organizationId);
  if (!orgId) throw new MembershipWorkflowError('Organization not found.', 404);
  if (typeof query !== 'string') throw new MembershipWorkflowError('Enter an account name or email to search.');
  const search = query.trim();
  if (search.length > 100) throw new MembershipWorkflowError('Search text cannot exceed 100 characters.');

  const [organizations] = await pool.execute(
    'SELECT id FROM organizations WHERE id = ? LIMIT 1',
    [orgId]
  );
  if (!organizations.length) throw new MembershipWorkflowError('Organization not found.', 404);
  if (search.length < 2) return [];

  const likeSearch = `%${search}%`;
  const [rows] = await pool.execute(
    `SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name) AS full_name, u.email
     FROM users u
     WHERE u.account_status = 'active'
       AND (
         CONCAT_WS(' ', u.first_name, u.last_name) LIKE ?
         OR u.email LIKE ?
       )
       AND NOT EXISTS (
         SELECT 1 FROM organization_members om
         WHERE om.organization_id = ? AND om.user_id = u.id
       )
     ORDER BY u.last_name, u.first_name, u.id
     LIMIT ${ACCOUNT_SEARCH_LIMIT}`,
    [likeSearch, likeSearch, orgId]
  );
  return rows.map((row) => ({
    id: String(row.id),
    fullName: row.full_name,
    email: row.email,
  }));
}

async function createOrganizationMembership({ organizationId, userId, positionId, actorId }) {
  const orgId = parseOrganizationId(organizationId);
  const user = parseDatabaseId(userId);
  const position = parseDatabaseId(positionId);
  const actor = parseDatabaseId(actorId);
  if (!orgId || !user || !position || !actor) {
    throw new MembershipWorkflowError('Choose an account and an available organization position.');
  }

  const connection = await pool.getConnection();
  let academicYear;
  let positionTitle;
  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizations.length) throw new MembershipWorkflowError('Organization not found.', 404);

    const [users] = await connection.execute(
      `SELECT u.id FROM users u
       WHERE u.id = ? AND u.account_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [user]
    );
    if (!users.length) throw new MembershipWorkflowError('Select an existing active account.', 404);

    academicYear = await getCurrentOrganizationYear(orgId, connection, true);
    if (!academicYear) {
      throw new MembershipWorkflowError('This organization has no active school year. Configure one before adding members.', 409);
    }

    const [memberships] = await connection.execute(
      `SELECT id FROM organization_members
       WHERE organization_id = ? AND user_id = ?
       LIMIT 1 FOR UPDATE`,
      [orgId, user]
    );
    if (memberships.length) {
      throw new MembershipWorkflowError('This account already has a membership in the organization.', 409);
    }

    const positionRow = await validateNewOrganizationYearMemberAssignment(connection, {
      organizationId: orgId,
      academicYearId: academicYear.id,
      userId: user,
      positionId: position,
    });
    positionTitle = positionRow.title;

    const [membershipResult] = await connection.execute(
      `INSERT INTO organization_members
         (organization_id, user_id, membership_role, membership_status, joined_at)
       VALUES (?, ?, 'member', 'active', CURRENT_TIMESTAMP)`,
      [orgId, user]
    );
    const assignmentId = await insertNewOrganizationYearMemberAssignment(connection, {
      organizationId: orgId,
      academicYearId: academicYear.id,
      userId: user,
      positionId: position,
      actorId: actor,
    });

    await syncOrganizationMemberRole(connection, user);
    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.membership.added',
      targetType: 'membership',
      targetId: membershipResult.insertId,
      details: {
        organizationId: orgId,
        userId: user,
        role: 'member',
        status: 'active',
        membershipId: String(membershipResult.insertId),
        positionId: position,
        academicYearId: String(academicYear.id),
        positionTitle,
      },
      connection,
    });
    await logAuditEvent({
      actorUserId: actor,
      action: 'organization.directory.member_assigned',
      targetType: 'organization_year_member',
      targetId: assignmentId,
      details: {
        organizationId: orgId,
        academicYearId: String(academicYear.id),
        userId: user,
        positionId: position,
      },
      connection,
    });
    await connection.commit();
    return { userId: user, academicYearId: String(academicYear.id), positionTitle };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[admin-membership] Failed to roll back member creation.', rollbackError);
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new MembershipWorkflowError('This account or position was assigned while you were submitting. Refresh and try again.', 409);
    }
    if (error instanceof DirectoryError) {
      throw new MembershipWorkflowError(error.message, error.status);
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  MembershipWorkflowError,
  searchOrganizationAccounts,
  createOrganizationMembership,
};

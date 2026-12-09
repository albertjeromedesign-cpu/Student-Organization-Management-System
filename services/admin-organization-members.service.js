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
    `SELECT u.id, u.student_id,
            CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) AS full_name,
            u.email, department.name AS department_name
     FROM users u
     LEFT JOIN organizations department ON department.id = u.college_department_id
     WHERE u.account_status = 'active'
       AND (
         CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) LIKE ?
         OR u.email LIKE ?
         OR u.student_id LIKE ?
       )
         AND EXISTS (
           SELECT 1
           FROM user_roles ur
           INNER JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id AND r.name = 'student'
         )
       AND NOT EXISTS (
         SELECT 1 FROM organization_members om
         WHERE om.organization_id = ? AND om.user_id = u.id
           AND om.membership_status = 'active'
       )
     ORDER BY LOWER(u.last_name), LOWER(u.first_name), u.id
     LIMIT ${ACCOUNT_SEARCH_LIMIT}`,
    [likeSearch, likeSearch, likeSearch, orgId]
  );
  return rows.map((row) => ({
    id: String(row.id),
    fullName: row.full_name,
    email: row.email,
    ...(row.student_id ? { studentNumber: row.student_id } : {}),
    ...(row.department_name ? { departmentName: row.department_name } : {}),
  }));
}

async function createOrganizationMembership({
  organizationId,
  academicYearId = null,
  userId,
  positionId = null,
  actorId,
}) {
  const orgId = parseOrganizationId(organizationId);
  const user = parseDatabaseId(userId);
  const position = positionId === null || positionId === undefined || positionId === ''
    ? null
    : parseDatabaseId(positionId);
  const selectedAcademicYear = academicYearId === null || academicYearId === undefined || academicYearId === ''
    ? null
    : parseDatabaseId(academicYearId);
  const actor = parseDatabaseId(actorId);
  if (!orgId || !user || (positionId && !position) || (academicYearId && !selectedAcademicYear) || !actor) {
    throw new MembershipWorkflowError('Choose an account and a valid student before adding the organization member.');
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

    if (selectedAcademicYear) {
      const [selectedYears] = await connection.execute(
        `SELECT y.id, COALESCE(oy.display_name, y.name) AS name,
                y.start_year, y.end_year, oy.is_active
         FROM organization_year_catalog oy
         INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
         WHERE oy.organization_id = ? AND oy.academic_year_id = ?
         LIMIT 1 FOR UPDATE`,
        [orgId, selectedAcademicYear]
      );
      academicYear = selectedYears.length ? selectedYears[0] : null;
    } else {
      academicYear = await getCurrentOrganizationYear(orgId, connection, true);
    }
    if (!academicYear) {
      throw new MembershipWorkflowError('This organization has no active school year. Configure one before adding members.', 409);
    }

    const [memberships] = await connection.execute(
      `SELECT id, membership_status FROM organization_members
       WHERE organization_id = ? AND user_id = ?
       LIMIT 1 FOR UPDATE`,
      [orgId, user]
    );
    if (memberships.length && (memberships[0].membership_status || 'active') === 'active') {
      throw new MembershipWorkflowError('This account already has a membership in the organization.', 409);
    }

    const [yearMembers] = await connection.execute(
      `SELECT id, position_id FROM organization_year_members
       WHERE organization_id = ? AND academic_year_id = ? AND user_id = ?
       LIMIT 1 FOR UPDATE`,
      [orgId, academicYear.id, user]
    );
    const existingYearMember = yearMembers[0] || null;

    let positionTitle = null;
    let positionRow = null;
    if (position) {
      if (
        existingYearMember
        && existingYearMember.position_id !== null
        && existingYearMember.position_id !== undefined
        && Number(existingYearMember.position_id) !== Number(position)
      ) {
        throw new MembershipWorkflowError(
          'This person already has a position assignment for the selected academic year. Change it from the position actions instead.',
          409
        );
      }
      positionRow = await validateNewOrganizationYearMemberAssignment(connection, {
        organizationId: orgId,
        academicYearId: academicYear.id,
        userId: user,
        positionId: position,
        existingAssignmentId: existingYearMember ? existingYearMember.id : null,
      });
      positionTitle = positionRow.title;
    }

    let membershipResult;
    let membershipId;
    if (memberships.length) {
      const [reactivation] = await connection.execute(
        `UPDATE organization_members
         SET membership_status = 'active', academic_year_deactivated_id = NULL,
             joined_at = COALESCE(joined_at, CURRENT_TIMESTAMP)
         WHERE id = ? AND organization_id = ? AND membership_status <> 'active'`,
        [memberships[0].id, orgId]
      );
      if (Number(reactivation.affectedRows) !== 1) {
        throw new MembershipWorkflowError('This student membership changed while submitting. Refresh and try again.', 409);
      }
      membershipId = memberships[0].id;
      membershipResult = { insertId: membershipId };
    } else {
      [membershipResult] = await connection.execute(
        `INSERT INTO organization_members
           (organization_id, user_id, membership_status, joined_at)
         VALUES (?, ?, 'active', CURRENT_TIMESTAMP)`,
        [orgId, user]
      );
      membershipId = membershipResult.insertId;
    }

    let assignmentId = existingYearMember ? Number(existingYearMember.id) : null;
    if (position && existingYearMember && !existingYearMember.position_id) {
      await connection.execute(
        `UPDATE organization_year_members
         SET position_id = ?, is_listed = 1, updated_by = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?
           AND user_id = ? AND position_id IS NULL`,
        [position, actor, existingYearMember.id, orgId, academicYear.id, user]
      );
    } else if (!existingYearMember) {
      assignmentId = await insertNewOrganizationYearMemberAssignment(connection, {
        organizationId: orgId,
        academicYearId: academicYear.id,
        userId: user,
        positionId: position,
        actorId: actor,
      });
    }

    await syncOrganizationMemberRole(connection, user);
    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.membership.added',
      targetType: 'membership',
      targetId: membershipId,
      details: {
        organizationId: orgId,
        userId: user,
        role: 'member',
        status: 'active',
        membershipId: String(membershipId),
        positionId: position || null,
        academicYearId: String(academicYear.id),
        positionTitle: positionTitle || null,
      },
      connection,
    });
    if (assignmentId && position) {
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
    }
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

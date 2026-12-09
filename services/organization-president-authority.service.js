const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { isActiveSystemAdministrator } = require('./organization-authorization-policy');

class OrganizationPresidentAuthorityError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrganizationPresidentAuthorityError';
    this.status = status;
  }
}

function parseId(value, label) {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : value;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new OrganizationPresidentAuthorityError(`Choose a valid ${label}.`);
  }
  return parsed;
}

function normalizeReplacementReason(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 255) {
    throw new OrganizationPresidentAuthorityError('Replacement reason cannot exceed 255 characters.');
  }
  return value.trim() || null;
}

async function withAuthorityTransaction(operation) {
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const result = await operation(connection);
    await connection.commit();
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'President Authority operation failed and could not be rolled back.'
        );
      }
    }
    if (error instanceof OrganizationPresidentAuthorityError) throw error;
    if (error.code === 'ER_DUP_ENTRY') {
      throw new OrganizationPresidentAuthorityError(
        'An active President Authority already exists for this organization and academic year.',
        409
      );
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function requireActiveAdmin(connection, actorId) {
  if (!await isActiveSystemAdministrator(connection, actorId)) {
    throw new OrganizationPresidentAuthorityError(
      'Only an active System Admin can manage President Authority.',
      403
    );
  }
}

async function lockActiveOrganization(connection, organizationId) {
  const [rows] = await connection.execute(
    `SELECT id
     FROM organizations
     WHERE id = ? AND organization_status = 'active'
     LIMIT 1
     FOR UPDATE`,
    [organizationId]
  );
  if (!rows.length) {
    throw new OrganizationPresidentAuthorityError('Organization not found or inactive.', 404);
  }
}

async function requireAcademicYear(connection, organizationId, academicYearId) {
  const [rows] = await connection.execute(
    `SELECT ay.id
     FROM organization_year_catalog yc
     INNER JOIN organization_academic_years ay ON ay.id = yc.academic_year_id
     WHERE yc.organization_id = ? AND yc.academic_year_id = ?
     LIMIT 1
     FOR UPDATE`,
    [organizationId, academicYearId]
  );
  if (!rows.length) {
    throw new OrganizationPresidentAuthorityError(
      'Academic year is not available for this organization.',
      404
    );
  }
}

async function validateParticipant(connection, {
  organizationId,
  academicYearId,
  membershipId,
  assignmentId,
  userId,
}) {
  const [memberships] = await connection.execute(
    `SELECT om.id
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id AND u.account_status = 'active'
     WHERE om.id = ? AND om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active'
     LIMIT 1
     FOR UPDATE`,
    [membershipId, organizationId, userId]
  );
  if (!memberships.length) {
    throw new OrganizationPresidentAuthorityError(
      'Select an active organization member with an active account.',
      404
    );
  }

  const [assignments] = await connection.execute(
    `SELECT id, position_id
     FROM organization_year_members
     WHERE id = ? AND organization_id = ? AND academic_year_id = ? AND user_id = ?
       AND position_id IS NOT NULL
     LIMIT 1
     FOR UPDATE`,
    [assignmentId, organizationId, academicYearId, userId]
  );
  if (!assignments.length) {
    throw new OrganizationPresidentAuthorityError(
      'Select a valid academic-year assignment for this member.',
      409
    );
  }

  const [positions] = await connection.execute(
    `SELECT id
     FROM organization_year_positions
     WHERE id = ? AND organization_id = ? AND academic_year_id = ? AND is_active = 1
     LIMIT 1
     FOR UPDATE`,
    [assignments[0].position_id, organizationId, academicYearId]
  );
  if (!positions.length) {
    throw new OrganizationPresidentAuthorityError(
      'The member must have an active position in this academic year.',
      409
    );
  }
}

async function findActiveAuthority(connection, organizationId, academicYearId) {
  const [rows] = await connection.execute(
    `SELECT id, organization_id, academic_year_id, membership_id, assignment_id, user_id,
            designated_by, designated_at
     FROM organization_president_authorities
     WHERE organization_id = ? AND academic_year_id = ?
       AND ended_at IS NULL AND revoked_at IS NULL
     LIMIT 1
     FOR UPDATE`,
    [organizationId, academicYearId]
  );
  return rows[0] || null;
}

async function insertDesignation(connection, {
  organizationId,
  academicYearId,
  membershipId,
  assignmentId,
  userId,
  actorId,
}) {
  const [result] = await connection.execute(
    `INSERT INTO organization_president_authorities
       (organization_id, academic_year_id, membership_id, assignment_id, user_id, designated_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [organizationId, academicYearId, membershipId, assignmentId, userId, actorId]
  );
  return result.insertId;
}

async function getActivePresidentAuthority({ organizationId, academicYearId }) {
  const organization = parseId(organizationId, 'organization');
  const year = parseId(academicYearId, 'academic year');
  const [rows] = await pool.execute(
    `SELECT a.id, a.organization_id, a.academic_year_id, a.membership_id,
            a.assignment_id, a.user_id, a.designated_by, a.designated_at,
            u.first_name, u.middle_name, u.last_name
     FROM organization_president_authorities a
     INNER JOIN users u ON u.id = a.user_id
     WHERE a.organization_id = ? AND a.academic_year_id = ?
       AND a.ended_at IS NULL AND a.revoked_at IS NULL
     LIMIT 1`,
    [organization, year]
  );
  return rows[0] || null;
}

async function designatePresidentAuthority({
  organizationId,
  academicYearId,
  membershipId,
  assignmentId,
  userId,
  actorId,
  ipAddress = null,
}) {
  const organization = parseId(organizationId, 'organization');
  const year = parseId(academicYearId, 'academic year');
  const membership = parseId(membershipId, 'organization membership');
  const assignment = parseId(assignmentId, 'academic-year assignment');
  const user = parseId(userId, 'member');
  const actor = parseId(actorId, 'acting System Admin');

  return withAuthorityTransaction(async (connection) => {
    await requireActiveAdmin(connection, actor);
    await lockActiveOrganization(connection, organization);
    await requireAcademicYear(connection, organization, year);
    await validateParticipant(connection, {
      organizationId: organization,
      academicYearId: year,
      membershipId: membership,
      assignmentId: assignment,
      userId: user,
    });
    if (await findActiveAuthority(connection, organization, year)) {
      throw new OrganizationPresidentAuthorityError(
        'An active President Authority already exists for this organization and academic year.',
        409
      );
    }

    const authorityId = await insertDesignation(connection, {
      organizationId: organization,
      academicYearId: year,
      membershipId: membership,
      assignmentId: assignment,
      userId: user,
      actorId: actor,
    });
    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.organization_president_authority_designated',
      targetType: 'organization_president_authority',
      targetId: authorityId,
      details: {
        organizationId: organization,
        academicYearId: year,
        membershipId: membership,
        assignmentId: assignment,
        userId: user,
      },
      ipAddress,
      connection,
    });
    return authorityId;
  });
}

async function replacePresidentAuthority({
  organizationId,
  academicYearId,
  currentAuthorityId,
  membershipId,
  assignmentId,
  userId,
  actorId,
  replacementReason = null,
  ipAddress = null,
}) {
  const organization = parseId(organizationId, 'organization');
  const year = parseId(academicYearId, 'academic year');
  const currentId = parseId(currentAuthorityId, 'current President Authority');
  const membership = parseId(membershipId, 'organization membership');
  const assignment = parseId(assignmentId, 'academic-year assignment');
  const user = parseId(userId, 'member');
  const actor = parseId(actorId, 'acting System Admin');
  const reason = normalizeReplacementReason(replacementReason);

  return withAuthorityTransaction(async (connection) => {
    await requireActiveAdmin(connection, actor);
    await lockActiveOrganization(connection, organization);
    await requireAcademicYear(connection, organization, year);
    const current = await findActiveAuthority(connection, organization, year);
    if (!current || Number(current.id) !== currentId) {
      throw new OrganizationPresidentAuthorityError(
        'The current President Authority changed. Refresh and try again.',
        409
      );
    }
    await validateParticipant(connection, {
      organizationId: organization,
      academicYearId: year,
      membershipId: membership,
      assignmentId: assignment,
      userId: user,
    });

    const [revocation] = await connection.execute(
      `UPDATE organization_president_authorities
       SET revoked_at = CURRENT_TIMESTAMP, revoked_by = ?, replacement_reason = ?
       WHERE id = ? AND organization_id = ? AND academic_year_id = ?
         AND ended_at IS NULL AND revoked_at IS NULL`,
      [actor, reason, currentId, organization, year]
    );
    if (Number(revocation.affectedRows) !== 1) {
      throw new OrganizationPresidentAuthorityError(
        'The current President Authority could not be replaced.',
        409
      );
    }

    const authorityId = await insertDesignation(connection, {
      organizationId: organization,
      academicYearId: year,
      membershipId: membership,
      assignmentId: assignment,
      userId: user,
      actorId: actor,
    });
    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.organization_president_authority_replaced',
      targetType: 'organization_president_authority',
      targetId: authorityId,
      details: {
        organizationId: organization,
        academicYearId: year,
        previousAuthorityId: currentId,
        replacementAuthorityId: authorityId,
        previousUserId: current.user_id,
        replacementUserId: user,
        replacementReason: reason,
      },
      ipAddress,
      connection,
    });
    return authorityId;
  });
}

async function finalizeActiveAuthority({
  organizationId,
  academicYearId,
  authorityId,
  actorId,
  timestampColumn,
  action,
  replacementReason = null,
  ipAddress = null,
}) {
  const organization = parseId(organizationId, 'organization');
  const year = parseId(academicYearId, 'academic year');
  const authority = parseId(authorityId, 'President Authority');
  const actor = parseId(actorId, 'acting System Admin');
  const reason = timestampColumn === 'revoked_at'
    ? normalizeReplacementReason(replacementReason)
    : null;

  return withAuthorityTransaction(async (connection) => {
    await requireActiveAdmin(connection, actor);
    await lockActiveOrganization(connection, organization);
    const current = await findActiveAuthority(connection, organization, year);
    if (!current || Number(current.id) !== authority) {
      throw new OrganizationPresidentAuthorityError(
        'Active President Authority not found for this organization and academic year.',
        404
      );
    }

    const updateSql = timestampColumn === 'revoked_at'
      ? `UPDATE organization_president_authorities
         SET revoked_at = CURRENT_TIMESTAMP, revoked_by = ?, replacement_reason = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?
           AND ended_at IS NULL AND revoked_at IS NULL`
      : `UPDATE organization_president_authorities
         SET ended_at = CURRENT_TIMESTAMP
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?
           AND ended_at IS NULL AND revoked_at IS NULL`;
    const updateParams = timestampColumn === 'revoked_at'
      ? [actor, reason, authority, organization, year]
      : [authority, organization, year];
    const [result] = await connection.execute(updateSql, updateParams);
    if (Number(result.affectedRows) !== 1) {
      throw new OrganizationPresidentAuthorityError(
        'President Authority is no longer active.',
        409
      );
    }

    await logAuditEvent({
      actorUserId: actor,
      action,
      targetType: 'organization_president_authority',
      targetId: authority,
      details: {
        organizationId: organization,
        academicYearId: year,
        authorityId: authority,
        userId: current.user_id,
        ...(timestampColumn === 'revoked_at' ? { replacementReason: reason } : {}),
      },
      ipAddress,
      connection,
    });
    return authority;
  });
}

async function revokePresidentAuthority(input) {
  return finalizeActiveAuthority({
    ...input,
    timestampColumn: 'revoked_at',
    action: 'admin.organization_president_authority_revoked',
  });
}

async function revokeActiveAuthoritiesForMembership({
  connection,
  organizationId,
  membershipId,
  userId,
  actorId,
  reason = 'Organization membership removed',
  ipAddress = null,
}) {
  if (!connection || typeof connection.execute !== 'function') {
    throw new TypeError('An active transaction connection is required to revoke President Authority.');
  }

  const organization = parseId(organizationId, 'organization');
  const membership = parseId(membershipId, 'organization membership');
  const user = parseId(userId, 'member');
  const actor = parseId(actorId, 'acting System Admin');
  const revocationReason = normalizeReplacementReason(reason);

  await requireActiveAdmin(connection, actor);
  const [organizations] = await connection.execute(
    `SELECT id
     FROM organizations
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [organization]
  );
  if (!organizations.length) {
    throw new OrganizationPresidentAuthorityError('Organization not found.', 404);
  }

  const [authorities] = await connection.execute(
    `SELECT id, academic_year_id, user_id
     FROM organization_president_authorities
     WHERE organization_id = ? AND membership_id = ? AND user_id = ?
       AND ended_at IS NULL AND revoked_at IS NULL
     ORDER BY academic_year_id, id
     FOR UPDATE`,
    [organization, membership, user]
  );
  const revokedAuthorityIds = [];
  for (const authority of authorities) {
    const [result] = await connection.execute(
      `UPDATE organization_president_authorities
       SET revoked_at = CURRENT_TIMESTAMP, revoked_by = ?, replacement_reason = ?
       WHERE id = ? AND organization_id = ? AND academic_year_id = ?
         AND ended_at IS NULL AND revoked_at IS NULL`,
      [actor, revocationReason, authority.id, organization, authority.academic_year_id]
    );
    if (Number(result.affectedRows) !== 1) {
      throw new OrganizationPresidentAuthorityError(
        'An active President Authority could not be revoked.',
        409
      );
    }

    await logAuditEvent({
      actorUserId: actor,
      action: 'admin.organization_president_authority_revoked',
      targetType: 'organization_president_authority',
      targetId: authority.id,
      details: {
        organizationId: organization,
        academicYearId: authority.academic_year_id,
        authorityId: authority.id,
        userId: user,
        replacementReason: revocationReason,
      },
      ipAddress,
      connection,
    });
    revokedAuthorityIds.push(Number(authority.id));
  }
  return revokedAuthorityIds;
}

async function endPresidentAuthorityTerm(input) {
  return finalizeActiveAuthority({
    ...input,
    timestampColumn: 'ended_at',
    action: 'admin.organization_president_authority_ended',
  });
}

async function listPresidentAuthorityHistory({ organizationId, academicYearId }) {
  const organization = parseId(organizationId, 'organization');
  const year = academicYearId === undefined || academicYearId === null
    ? null
    : parseId(academicYearId, 'academic year');
  const [rows] = await pool.execute(
    `SELECT a.id, a.organization_id, a.academic_year_id, a.membership_id,
            a.assignment_id, a.user_id, a.designated_by, a.designated_at,
            a.ended_at, a.revoked_at, a.revoked_by, a.replacement_reason,
            member.first_name AS member_first_name,
            member.middle_name AS member_middle_name,
            member.last_name AS member_last_name,
            designatedBy.first_name AS designated_by_first_name,
            designatedBy.last_name AS designated_by_last_name,
            revokedBy.first_name AS revoked_by_first_name,
            revokedBy.last_name AS revoked_by_last_name
     FROM organization_president_authorities a
     INNER JOIN users member ON member.id = a.user_id
     INNER JOIN users designatedBy ON designatedBy.id = a.designated_by
     LEFT JOIN users revokedBy ON revokedBy.id = a.revoked_by
     WHERE a.organization_id = ?
       ${year === null ? '' : 'AND a.academic_year_id = ?'}
     ORDER BY a.academic_year_id DESC, a.designated_at DESC, a.id DESC`,
    year === null ? [organization] : [organization, year]
  );
  return rows;
}

module.exports = {
  OrganizationPresidentAuthorityError,
  designatePresidentAuthority,
  endPresidentAuthorityTerm,
  getActivePresidentAuthority,
  listPresidentAuthorityHistory,
  revokeActiveAuthoritiesForMembership,
  replacePresidentAuthority,
  revokePresidentAuthority,
};

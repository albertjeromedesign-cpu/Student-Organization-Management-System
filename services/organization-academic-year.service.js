const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { syncOrganizationMemberRole } = require('./system-role.service');
const { normalizeGoogleProfilePhotoUrl } = require('../utils/google-profile-photo');

class DirectoryError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'DirectoryError';
    this.status = status;
  }
}

function parseId(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function parseYearRange(startYear, endYear) {
  const start = Number(startYear);
  const end = Number(endYear);
  if (
    !Number.isInteger(start) || !Number.isInteger(end)
    || start < 1900 || start > 2200 || end !== start + 1
  ) {
    throw new DirectoryError('Enter a valid consecutive school-year range.');
  }
  return { start, end, name: `${start}-${end}` };
}

function normalizePosition({ title, sortOrder }) {
  const normalizedTitle = typeof title === 'string' ? title.trim() : '';
  const normalizedOrder = sortOrder === undefined || sortOrder === null || sortOrder === ''
    ? null
    : Number(sortOrder);
  if (!normalizedTitle || normalizedTitle.length > 100) {
    throw new DirectoryError('Position names must contain between 1 and 100 characters.');
  }
  if (
    normalizedOrder !== null
    && (!Number.isSafeInteger(normalizedOrder) || normalizedOrder < 1 || normalizedOrder > 1000)
  ) {
    throw new DirectoryError('Position order must be a number between 1 and 1000.');
  }
  return { title: normalizedTitle, sortOrder: normalizedOrder };
}

async function listOrganizationPositionTemplates(organizationId) {
  const orgId = parseId(organizationId);
  if (!orgId) return [];
  const [rows] = await pool.execute(
    `SELECT id, title, sort_order, is_active
     FROM organization_position_templates
     WHERE organization_id = ?
     ORDER BY sort_order, id`,
    [orgId]
  );
  return rows;
}

async function saveOrganizationPositionTemplate({
  organizationId, templateId = null, title, sortOrder, actorId,
}) {
  const orgId = parseId(organizationId);
  const id = templateId === null ? null : parseId(templateId);
  const actor = parseId(actorId);
  if (!orgId || (templateId !== null && !id) || !actor) {
    throw new DirectoryError('Organization, template, or administrator is invalid.');
  }
  const position = normalizePosition({ title, sortOrder });
  try {
    const [organizations] = await pool.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1',
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);
    if (id) {
      const [existing] = await pool.execute(
        'SELECT id, sort_order FROM organization_position_templates WHERE id = ? AND organization_id = ? LIMIT 1',
        [id, orgId]
      );
      if (!existing.length) throw new DirectoryError('Position template item not found.', 404);
      const order = position.sortOrder === null ? Number(existing[0].sort_order) : position.sortOrder;
      await pool.execute(
        `UPDATE organization_position_templates
         SET title = ?, sort_order = ?
         WHERE id = ? AND organization_id = ?`,
        [position.title, order, id, orgId]
      );
      position.sortOrder = order;
    } else {
      let order = position.sortOrder;
      if (order === null) {
        const [rows] = await pool.execute(
          `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order
           FROM organization_position_templates
           WHERE organization_id = ?`,
          [orgId]
        );
        order = Number(rows[0].next_order);
      }
      if (!Number.isSafeInteger(order) || order < 1 || order > 1000) {
        throw new DirectoryError('Position order must be a number between 1 and 1000.');
      }
      const [result] = await pool.execute(
        `INSERT INTO organization_position_templates (organization_id, title, sort_order)
         VALUES (?, ?, ?)`,
        [orgId, position.title, order]
      );
      templateId = result.insertId;
      position.sortOrder = order;
    }
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      throw new DirectoryError('That template position name already exists for this organization.', 409);
    }
    throw error;
  }
  await logAuditEvent({
    actorUserId: actor,
    action: id ? 'organization.directory.position_template_updated' : 'organization.directory.position_template_created',
    targetType: 'organization_position_template',
    targetId: id || templateId,
    details: { organizationId: orgId, title: position.title, sortOrder: position.sortOrder },
  });
}

async function reorderOrganizationPositionTemplates({ organizationId, templateIds, actorId }) {
  const orgId = parseId(organizationId);
  const actor = parseId(actorId);
  if (!orgId || !actor || !Array.isArray(templateIds) || !templateIds.length || templateIds.length > 1000) {
    throw new DirectoryError('Template position order is invalid.');
  }
  const orderedIds = templateIds.map(parseId);
  if (orderedIds.some((id) => !id) || new Set(orderedIds).size !== orderedIds.length) {
    throw new DirectoryError('Template position order contains invalid or duplicate positions.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);

    const [templates] = await connection.execute(
      `SELECT id FROM organization_position_templates
       WHERE organization_id = ?
       ORDER BY sort_order, id FOR UPDATE`,
      [orgId]
    );
    const existingIds = new Set(templates.map((template) => Number(template.id)));
    if (
      templates.length !== orderedIds.length
      || orderedIds.some((id) => !existingIds.has(id))
    ) {
      throw new DirectoryError('The template list changed. Refresh the page and try again.', 409);
    }

    for (const [index, templateId] of orderedIds.entries()) {
      await connection.execute(
        `UPDATE organization_position_templates SET sort_order = ?
         WHERE id = ? AND organization_id = ?`,
        [index + 1, templateId, orgId]
      );
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back position-template reordering.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.position_templates_reordered',
    targetType: 'organization',
    targetId: orgId,
    details: { organizationId: orgId, templateIds: orderedIds },
  });
}

async function deleteOrganizationPositionTemplate({ organizationId, templateId, actorId }) {
  const orgId = parseId(organizationId);
  const id = parseId(templateId);
  const actor = parseId(actorId);
  if (!orgId || !id || !actor) {
    throw new DirectoryError('Organization, template, or administrator is invalid.');
  }

  const connection = await pool.getConnection();
  let title;
  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);

    const [templates] = await connection.execute(
      `SELECT id, title FROM organization_position_templates
       WHERE id = ? AND organization_id = ? LIMIT 1 FOR UPDATE`,
      [id, orgId]
    );
    if (!templates.length) throw new DirectoryError('Position template item not found.', 404);
    title = templates[0].title;

    await connection.execute(
      'DELETE FROM organization_position_templates WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    const [remaining] = await connection.execute(
      `SELECT id FROM organization_position_templates
       WHERE organization_id = ? ORDER BY sort_order, id FOR UPDATE`,
      [orgId]
    );
    for (const [index, template] of remaining.entries()) {
      await connection.execute(
        `UPDATE organization_position_templates SET sort_order = ?
         WHERE id = ? AND organization_id = ?`,
        [index + 1, template.id, orgId]
      );
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back position-template deletion.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.position_template_deleted',
    targetType: 'organization_position_template',
    targetId: id,
    details: { organizationId: orgId, title },
  });
  return { title };
}

async function setOrganizationPositionTemplateActive({ organizationId, templateId, isActive, actorId }) {
  const orgId = parseId(organizationId);
  const id = parseId(templateId);
  const actor = parseId(actorId);
  if (!orgId || !id || !actor || typeof isActive !== 'boolean') {
    throw new DirectoryError('Position template details are invalid.');
  }
  const [existing] = await pool.execute(
    'SELECT id FROM organization_position_templates WHERE id = ? AND organization_id = ? LIMIT 1',
    [id, orgId]
  );
  if (!existing.length) throw new DirectoryError('Position template item not found.', 404);
  await pool.execute(
    `UPDATE organization_position_templates SET is_active = ?
     WHERE id = ? AND organization_id = ?`,
    [isActive ? 1 : 0, id, orgId]
  );
  await logAuditEvent({
    actorUserId: actor,
    action: isActive ? 'organization.directory.position_template_restored' : 'organization.directory.position_template_archived',
    targetType: 'organization_position_template',
    targetId: id,
    details: { organizationId: orgId },
  });
}

async function listAcademicYears(organizationId) {
  const orgId = parseId(organizationId);
  if (!orgId) return [];
  const [rows] = await pool.execute(
    `SELECT y.id, COALESCE(oy.display_name, y.name) AS name,
            y.start_year, y.end_year, y.created_at, oy.is_active,
            COUNT(DISTINCT p.id) AS position_count,
            COUNT(DISTINCT m.id) AS assignment_count
     FROM organization_year_catalog oy
     INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
     LEFT JOIN organization_year_positions p
       ON p.organization_id = oy.organization_id AND p.academic_year_id = oy.academic_year_id
     LEFT JOIN organization_year_members m
       ON m.organization_id = oy.organization_id AND m.academic_year_id = oy.academic_year_id
     WHERE oy.organization_id = ?
     GROUP BY y.id, oy.display_name, oy.is_active
     ORDER BY y.start_year DESC, y.id DESC`,
    [orgId]
  );
  return rows;
}

async function listOrganizationAcademicYears(organizationId) {
  const orgId = parseId(organizationId);
  if (!orgId) return [];
  const [rows] = await pool.execute(
    `SELECT y.id, COALESCE(oy.display_name, y.name) AS name, y.start_year, y.end_year, oy.is_active
     FROM organization_year_catalog oy
     INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
     WHERE oy.organization_id = ?
     ORDER BY y.start_year DESC, y.id DESC`,
    [orgId]
  );
  return rows;
}

async function getCurrentOrganizationYear(organizationId, executor = pool, lock = false) {
  const orgId = parseId(organizationId);
  if (!orgId) throw new DirectoryError('Organization not found.', 404);
  const [rows] = await executor.execute(
    `SELECT y.id, COALESCE(oy.display_name, y.name) AS name, y.start_year, y.end_year, oy.is_active
     FROM organization_year_catalog oy
     INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
     WHERE oy.organization_id = ? AND oy.is_active = 1
     ORDER BY y.start_year DESC, y.id DESC
     LIMIT 2${lock ? ' FOR UPDATE' : ''}`,
    [orgId]
  );
  return rows.length === 1 ? rows[0] : null;
}

async function getCurrentOrganizationYearAssignment(organizationId, userId, executor = pool) {
  const orgId = parseId(organizationId);
  const user = parseId(userId);
  if (!orgId || !user) return null;

  const academicYear = await getCurrentOrganizationYear(orgId, executor);
  if (!academicYear) return null;

  const [rows] = await executor.execute(
    `SELECT m.id, m.academic_year_id, m.position_id, p.title AS position_title,
            p.is_active AS position_is_active
     FROM organization_year_members m
     LEFT JOIN organization_year_positions p
       ON p.id = m.position_id
       AND p.organization_id = m.organization_id
       AND p.academic_year_id = m.academic_year_id
     WHERE m.organization_id = ? AND m.academic_year_id = ? AND m.user_id = ?
     LIMIT 1`,
    [orgId, academicYear.id, user]
  );
  const assignment = rows[0] || null;
  if (
    !assignment
    || assignment.position_id === null
    || assignment.position_id === undefined
    || Number(assignment.position_is_active) !== 1
  ) {
    return null;
  }
  return assignment;
}

async function getCurrentOrganizationYearAssignments(organizationIds, userId, executor = pool) {
  const user = parseId(userId);
  const orgIds = [...new Set((organizationIds || []).map(parseId).filter(Boolean))];
  if (!user || !orgIds.length) return [];

  const placeholders = orgIds.map(() => '?').join(', ');
  const [rows] = await executor.execute(
    `SELECT m.organization_id, m.id, m.academic_year_id, m.position_id,
            p.title AS position_title, p.is_active AS position_is_active
     FROM (
       SELECT oy.organization_id, MAX(oy.academic_year_id) AS academic_year_id
       FROM organization_year_catalog oy
       INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
       WHERE oy.is_active = 1 AND oy.organization_id IN (${placeholders})
       GROUP BY oy.organization_id
       HAVING COUNT(*) = 1
     ) current_year
     INNER JOIN organization_year_members m
       ON m.organization_id = current_year.organization_id
       AND m.academic_year_id = current_year.academic_year_id
       AND m.user_id = ?
       AND m.position_id IS NOT NULL
     INNER JOIN organization_year_positions p
       ON p.id = m.position_id
       AND p.organization_id = m.organization_id
       AND p.academic_year_id = m.academic_year_id
       AND p.is_active = 1`,
    [...orgIds, user]
  );
  return rows;
}

async function listCurrentOrganizationYearPositions(organizationId) {
  const orgId = parseId(organizationId);
  if (!orgId) throw new DirectoryError('Organization not found.', 404);
  const academicYear = await getCurrentOrganizationYear(orgId);
  if (!academicYear) return { academicYear: null, positions: [] };
  const [positions] = await pool.execute(
    `SELECT p.id, p.title, p.sort_order
     FROM organization_year_positions p
     WHERE p.organization_id = ? AND p.academic_year_id = ? AND p.is_active = 1
       AND NOT EXISTS (
         SELECT 1
         FROM organization_year_members assignedMember
         WHERE assignedMember.organization_id = p.organization_id
           AND assignedMember.academic_year_id = p.academic_year_id
           AND assignedMember.position_id = p.id
       )
     ORDER BY p.sort_order, p.id`,
    [orgId, academicYear.id]
  );
  return { academicYear, positions };
}

async function assertActiveOrganizationYearPositionAvailable(
  connection,
  { organizationId, academicYearId, positionId, ignoreAssignmentId = null }
) {
  const [positions] = await connection.execute(
    `SELECT id, title, membership_role FROM organization_year_positions
     WHERE id = ? AND organization_id = ? AND academic_year_id = ? AND is_active = 1
     LIMIT 1 FOR UPDATE`,
    [positionId, organizationId, academicYearId]
  );
  if (!positions.length) {
    throw new DirectoryError('Select an active position for this organization and school year.');
  }

  const assignmentQuery = ignoreAssignmentId
    ? `SELECT id FROM organization_year_members
       WHERE organization_id = ? AND academic_year_id = ? AND position_id = ? AND id <> ?
       LIMIT 1 FOR UPDATE`
    : `SELECT id FROM organization_year_members
       WHERE organization_id = ? AND academic_year_id = ? AND position_id = ?
       LIMIT 1 FOR UPDATE`;
  const assignmentParams = ignoreAssignmentId
    ? [organizationId, academicYearId, positionId, ignoreAssignmentId]
    : [organizationId, academicYearId, positionId];
  const [occupiedPositions] = await connection.execute(assignmentQuery, assignmentParams);
  if (occupiedPositions.length) {
    throw new DirectoryError('This position already has an assigned student for the selected school year.', 409);
  }
  return positions[0];
}

async function validateNewOrganizationYearMemberAssignment(
  connection,
  { organizationId, academicYearId, userId, positionId, existingAssignmentId = null }
) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const user = parseId(userId);
  const position = parseId(positionId);
  if (!orgId || !yearId || !user || !position) {
    throw new DirectoryError('Member assignment details are invalid.');
  }

  const [organizationYears] = await connection.execute(
    `SELECT id FROM organization_year_catalog
     WHERE organization_id = ? AND academic_year_id = ? AND is_active = 1
     LIMIT 1 FOR UPDATE`,
    [orgId, yearId]
  );
  if (!organizationYears.length) {
    throw new DirectoryError('The active school year is no longer available. Refresh and try again.', 409);
  }

  const [existingAssignments] = await connection.execute(
    `SELECT id FROM organization_year_members
     WHERE organization_id = ? AND academic_year_id = ? AND user_id = ?
     LIMIT 1 FOR UPDATE`,
    [orgId, yearId, user]
  );
  if (
    existingAssignments.length
    && !(existingAssignmentId && existingAssignments.length === 1
      && Number(existingAssignments[0].id) === Number(existingAssignmentId))
  ) {
    throw new DirectoryError('This person already has a position assignment for the current school year.', 409);
  }

  try {
    return await assertActiveOrganizationYearPositionAvailable(connection, {
      organizationId: orgId,
      academicYearId: yearId,
      positionId: position,
      ignoreAssignmentId: existingAssignmentId,
    });
  } catch (error) {
    if (!(error instanceof DirectoryError)) throw error;
    const message = error.status === 409
      ? 'This position is no longer available. Choose another available position.'
      : 'Select an available position for this organization and school year.';
    throw new DirectoryError(message, 409);
  }
}

async function insertNewOrganizationYearMemberAssignment(
  connection,
  { organizationId, academicYearId, userId, positionId, actorId }
) {
  const [orderRows] = await connection.execute(
    `SELECT COALESCE(MAX(display_order), -1) AS max_order
     FROM organization_year_members
     WHERE organization_id = ? AND academic_year_id = ?`,
    [organizationId, academicYearId]
  );
  const maxOrder = Number(orderRows[0]?.max_order);
  const displayOrder = Number.isSafeInteger(maxOrder) && maxOrder >= -1 ? maxOrder + 1 : 0;
  const [result] = await connection.execute(
    `INSERT INTO organization_year_members
       (organization_id, academic_year_id, user_id, position_id,
        display_order, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [organizationId, academicYearId, userId, positionId, displayOrder, actorId, actorId]
  );
  return result.insertId;
}

async function createAcademicYear({ organizationId, startYear, endYear, previousAcademicYearId = null, actorId }) {
  const orgId = parseId(organizationId);
  const range = parseYearRange(startYear, endYear);
  const previousYearId = previousAcademicYearId === '' || previousAcademicYearId === null
    ? null
    : parseId(previousAcademicYearId);
  const safeActorId = parseId(actorId);
  if (!orgId || (previousAcademicYearId && !previousYearId)) {
    throw new DirectoryError('Choose a valid organization and previous academic year.');
  }
  if (!safeActorId) throw new DirectoryError('A valid administrator account is required.', 403);

  const connection = await pool.getConnection();
  let academicYearId;
  let organizationYearId;
  let copiedPositionCount = 0;
  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);

    const [existingYears] = await connection.execute(
      `SELECT id FROM organization_academic_years WHERE start_year = ? AND end_year = ? LIMIT 1 FOR UPDATE`,
      [range.start, range.end]
    );
    if (existingYears.length) {
      academicYearId = Number(existingYears[0].id);
      const [existingScope] = await connection.execute(
        `SELECT id FROM organization_year_catalog WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
        [orgId, academicYearId]
      );
      if (existingScope.length) {
        throw new DirectoryError('That academic year already exists for this organization.', 409);
      }
    } else {
      const [insertResult] = await connection.execute(
        `INSERT INTO organization_academic_years (name, start_year, end_year, created_by)
         VALUES (?, ?, ?, ?)`,
        [range.name, range.start, range.end, safeActorId]
      );
      academicYearId = Number(insertResult.insertId);
    }
    const [catalogResult] = await connection.execute(
      `INSERT INTO organization_year_catalog
         (organization_id, academic_year_id, is_active, created_by, updated_by)
       VALUES (?, ?, 0, ?, ?)`,
      [orgId, academicYearId, safeActorId, safeActorId]
    );
    organizationYearId = Number(catalogResult.insertId);

    if (previousYearId) {
      const [previousYears] = await connection.execute(
        `SELECT oy.academic_year_id, y.end_year
         FROM organization_year_catalog oy
         INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
         WHERE oy.organization_id = ? AND oy.academic_year_id = ? AND y.end_year <= ?
         LIMIT 1 FOR UPDATE`,
        [orgId, previousYearId, range.start]
      );
      if (!previousYears.length) {
        throw new DirectoryError('Choose a previous academic year for this organization.');
      }
      const [copyResult] = await connection.execute(
        `INSERT INTO organization_year_positions
           (organization_id, academic_year_id, title, sort_order, is_active)
         SELECT organization_id, ?, title, sort_order, 1
         FROM organization_year_positions
         WHERE organization_id = ? AND academic_year_id = ? AND is_active = 1
         ORDER BY sort_order, id`,
        [academicYearId, orgId, previousYearId]
      );
      copiedPositionCount = copyResult.affectedRows;
    } else {
      const [copyResult] = await connection.execute(
        `INSERT INTO organization_year_positions
           (organization_id, academic_year_id, title, sort_order, is_active)
         SELECT organization_id, ?, title, sort_order, 1
         FROM organization_position_templates
         WHERE organization_id = ? AND is_active = 1
         ORDER BY sort_order, id`,
        [academicYearId, orgId]
      );
      copiedPositionCount = copyResult.affectedRows;
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back academic-year creation.', rollbackError);
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new DirectoryError('That academic year already exists for this organization.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: safeActorId,
    action: 'organization.directory.academic_year_created',
    targetType: 'organization_year_catalog',
    targetId: organizationYearId,
    details: { organizationId: orgId, name: range.name, copiedPositionCount, assignmentsCopied: 0 },
  });
  return { id: academicYearId, organizationId: orgId, name: range.name, copiedPositionCount };
}

async function synchronizeAcademicYearMemberships(
  connection,
  organizationId,
  previousAcademicYearIds,
  activeAcademicYearId,
) {
  const listAssignedUsers = async (academicYearIds) => {
    if (!academicYearIds.length) return [];
    const placeholders = academicYearIds.map(() => '?').join(', ');
    const [rows] = await connection.execute(
      `SELECT m.user_id, m.academic_year_id
       FROM organization_year_members m
       LEFT JOIN organization_year_positions p
         ON p.id = m.position_id
         AND p.organization_id = m.organization_id
         AND p.academic_year_id = m.academic_year_id
       WHERE m.organization_id = ?
         AND m.academic_year_id IN (${placeholders})
         AND m.user_id IS NOT NULL
         AND m.position_id IS NOT NULL
         AND p.is_active = 1
       ORDER BY m.user_id, m.academic_year_id DESC
       FOR UPDATE`,
      [organizationId, ...academicYearIds],
    );
    return rows;
  };

  const previousAssignments = await listAssignedUsers(previousAcademicYearIds);
  const activeAssignments = await listAssignedUsers([activeAcademicYearId]);
  const previousYearByUser = new Map();
  for (const assignment of previousAssignments) {
    const userId = Number(assignment.user_id);
    if (!previousYearByUser.has(userId)) {
      previousYearByUser.set(userId, Number(assignment.academic_year_id));
    }
  }
  const activeUserIds = new Set(activeAssignments.map((assignment) => Number(assignment.user_id)));
  const affectedUserIds = [...new Set([
    ...previousYearByUser.keys(),
    ...activeUserIds,
  ])].sort((a, b) => a - b);

  if (!affectedUserIds.length) {
    return { deactivatedUserIds: [], restoredUserIds: [] };
  }

  const placeholders = affectedUserIds.map(() => '?').join(', ');
  await connection.execute(
    `SELECT id FROM users
     WHERE id IN (${placeholders})
     ORDER BY id
     FOR UPDATE`,
    affectedUserIds,
  );
  const [memberships] = await connection.execute(
    `SELECT id, user_id, membership_status, academic_year_deactivated_id
     FROM organization_members
     WHERE organization_id = ? AND user_id IN (${placeholders})
     ORDER BY user_id
     FOR UPDATE`,
    [organizationId, ...affectedUserIds],
  );
  const membershipByUser = new Map(
    memberships.map((membership) => [Number(membership.user_id), membership]),
  );
  const deactivatedUserIds = [];
  const restoredUserIds = [];

  for (const [userId, previousYearId] of previousYearByUser) {
    if (activeUserIds.has(userId)) continue;
    const membership = membershipByUser.get(userId);
    if (!membership || membership.membership_status !== 'active') continue;

    await connection.execute(
      `UPDATE organization_members
       SET membership_status = 'inactive', academic_year_deactivated_id = ?
       WHERE id = ? AND membership_status = 'active'`,
      [previousYearId, membership.id],
    );
    membership.membership_status = 'inactive';
    membership.academic_year_deactivated_id = previousYearId;
    deactivatedUserIds.push(userId);
  }

  for (const userId of activeUserIds) {
    const membership = membershipByUser.get(userId);
    if (!membership) continue;

    if (
      membership.membership_status === 'inactive'
      && Number(membership.academic_year_deactivated_id) === activeAcademicYearId
    ) {
      await connection.execute(
        `UPDATE organization_members
         SET membership_status = 'active', academic_year_deactivated_id = NULL
         WHERE id = ? AND membership_status = 'inactive'
           AND academic_year_deactivated_id = ?`,
        [membership.id, activeAcademicYearId],
      );
      membership.membership_status = 'active';
      membership.academic_year_deactivated_id = null;
      restoredUserIds.push(userId);
    } else if (
      membership.membership_status === 'active'
      && membership.academic_year_deactivated_id !== null
    ) {
      await connection.execute(
        `UPDATE organization_members
         SET academic_year_deactivated_id = NULL
         WHERE id = ? AND membership_status = 'active'`,
        [membership.id],
      );
      membership.academic_year_deactivated_id = null;
    }
  }

  for (const userId of affectedUserIds) {
    await syncOrganizationMemberRole(connection, userId);
  }

  return { deactivatedUserIds, restoredUserIds };
}

async function activateOrganizationAcademicYear({
  organizationId, academicYearId, actorId, ipAddress = null,
}) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || !actor) {
    throw new DirectoryError('Organization, academic year, or administrator is invalid.');
  }

  const connection = await pool.getConnection();
  let activation;
  try {
    await connection.beginTransaction();

    const [organizations] = await connection.execute(
      `SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE`,
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);

    const [targetYears] = await connection.execute(
      `SELECT oy.id AS organization_year_id, oy.academic_year_id, oy.is_active,
              COALESCE(oy.display_name, y.name) AS name
       FROM organization_year_catalog oy
       INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
       WHERE oy.organization_id = ? AND oy.academic_year_id = ?
       LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!targetYears.length) {
      throw new DirectoryError('Academic year not found for this organization.', 404);
    }

    const [previousYears] = await connection.execute(
      `SELECT oy.academic_year_id, COALESCE(oy.display_name, y.name) AS name
       FROM organization_year_catalog oy
       INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
       WHERE oy.organization_id = ? AND oy.is_active = 1
       ORDER BY y.start_year DESC, y.id DESC
       FOR UPDATE`,
      [orgId]
    );
    const previousActiveAcademicYears = previousYears.map((year) => ({
      id: Number(year.academic_year_id),
      name: year.name,
    }));
    const targetYear = targetYears[0];
    if (
      previousActiveAcademicYears.length === 1
      && previousActiveAcademicYears[0].id === yearId
    ) {
      await connection.commit();
      activation = {
        organizationId: orgId,
        academicYearId: yearId,
        academicYearName: targetYear.name,
        previousActiveAcademicYears,
        changed: false,
      };
    } else {
      await connection.execute(
        `UPDATE organization_year_catalog
         SET is_active = 0, updated_by = ?
         WHERE organization_id = ? AND is_active = 1`,
        [actor, orgId]
      );
      const [updateResult] = await connection.execute(
        `UPDATE organization_year_catalog
         SET is_active = 1, updated_by = ?
         WHERE organization_id = ? AND academic_year_id = ?`,
        [actor, orgId, yearId]
      );
      if (updateResult.affectedRows !== 1) {
        throw new DirectoryError('The selected academic year could not be activated. Refresh and try again.', 409);
      }

      const [activeYears] = await connection.execute(
        `SELECT academic_year_id
         FROM organization_year_catalog
         WHERE organization_id = ? AND is_active = 1
         FOR UPDATE`,
        [orgId]
      );
      if (activeYears.length !== 1 || Number(activeYears[0].academic_year_id) !== yearId) {
        throw new DirectoryError('The active academic year could not be verified. No changes were saved.', 409);
      }

      const membershipChanges = await synchronizeAcademicYearMemberships(
        connection,
        orgId,
        previousActiveAcademicYears.map((year) => Number(year.id)),
        yearId,
      );
      await logAuditEvent({
        actorUserId: actor,
        action: 'organization.academic_year_activated',
        targetType: 'organization_year_catalog',
        targetId: targetYear.organization_year_id,
        details: {
          organizationId: orgId,
          previousActiveAcademicYears,
          academicYearId: yearId,
          academicYearName: targetYear.name,
          membershipChanges,
        },
        ipAddress,
        connection,
      });
      await connection.commit();
      activation = {
        organizationId: orgId,
        academicYearId: yearId,
        academicYearName: targetYear.name,
        previousActiveAcademicYears,
        changed: true,
      };
    }
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back academic-year activation.', rollbackError);
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new DirectoryError('Another active-year change was applied. Refresh and try again.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }
  return activation;
}

async function updateOrganizationAcademicYear({ organizationId, academicYearId, displayName, isActive, actorId }) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const actor = parseId(actorId);
  const name = typeof displayName === 'string' ? displayName.trim() : '';
  if (!orgId || !yearId || !actor || typeof isActive !== 'boolean') {
    throw new DirectoryError('Academic year details are invalid.');
  }
  if (name.length > 20) throw new DirectoryError('Academic year display names cannot exceed 20 characters.');
  const [existing] = await pool.execute(
    `SELECT id FROM organization_year_catalog
     WHERE organization_id = ? AND academic_year_id = ? LIMIT 1`,
    [orgId, yearId]
  );
  if (!existing.length) throw new DirectoryError('Academic year not found for this organization.', 404);
  await pool.execute(
    `UPDATE organization_year_catalog
     SET display_name = ?, is_active = ?, updated_by = ?
     WHERE organization_id = ? AND academic_year_id = ?`,
    [name || null, isActive ? 1 : 0, actor, orgId, yearId]
  );
  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.academic_year_updated',
    targetType: 'organization_year_catalog',
    targetId: Number(existing[0].id),
    details: { organizationId: orgId, displayName: name || null, isActive },
  });
}

async function deleteOrganizationAcademicYear({ organizationId, academicYearId, actorId }) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || !actor) {
    throw new DirectoryError('Organization, academic year, or administrator is invalid.');
  }

  const connection = await pool.getConnection();
  let organizationYearId;
  let name;
  let deletedSharedYear = false;
  try {
    await connection.beginTransaction();
    const [organizations] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizations.length) throw new DirectoryError('Organization not found.', 404);

    const [years] = await connection.execute(
      `SELECT oy.id AS organization_year_id, COALESCE(oy.display_name, y.name) AS name, oy.is_active
       FROM organization_year_catalog oy
       INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
       WHERE oy.organization_id = ? AND oy.academic_year_id = ?
       LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!years.length) {
      throw new DirectoryError('Academic year not found for this organization.', 404);
    }
    organizationYearId = Number(years[0].organization_year_id);
    name = years[0].name;
    if (Number(years[0].is_active) === 1) {
      throw new DirectoryError(`Academic year ${name} is active and cannot be deleted. Archive it first.`, 409);
    }

    const [positions] = await connection.execute(
      `SELECT id FROM organization_year_positions
       WHERE organization_id = ? AND academic_year_id = ? FOR UPDATE`,
      [orgId, yearId]
    );
    const [members] = await connection.execute(
      `SELECT id FROM organization_year_members
       WHERE organization_id = ? AND academic_year_id = ? FOR UPDATE`,
      [orgId, yearId]
    );
    const [assignmentHistory] = await connection.execute(
      `SELECT id FROM organization_year_member_assignment_history
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (positions.length || members.length || assignmentHistory.length) {
      const relatedRecords = [];
      if (positions.length) {
        relatedRecords.push(`${positions.length} position definition${positions.length === 1 ? '' : 's'}`);
      }
      if (members.length) {
        relatedRecords.push(`${members.length} member assignment${members.length === 1 ? '' : 's'}`);
      }
      if (assignmentHistory.length) relatedRecords.push('historical officer assignment records');
      throw new DirectoryError(
        `School year ${name} cannot be deleted because it has ${relatedRecords.join(' and ')}. Archive it to preserve its records.`,
        409
      );
    }

    await connection.execute(
      `DELETE FROM organization_year_catalog
       WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
      [organizationYearId, orgId, yearId]
    );

    const [remainingScopes] = await connection.execute(
      `SELECT id FROM organization_year_catalog
       WHERE academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [yearId]
    );
    if (!remainingScopes.length) {
      const [remainingPositions] = await connection.execute(
        'SELECT id FROM organization_year_positions WHERE academic_year_id = ? FOR UPDATE',
        [yearId]
      );
      const [remainingMembers] = await connection.execute(
        'SELECT id FROM organization_year_members WHERE academic_year_id = ? FOR UPDATE',
        [yearId]
      );
      if (!remainingPositions.length && !remainingMembers.length) {
        await connection.execute(
          'DELETE FROM organization_academic_years WHERE id = ?',
          [yearId]
        );
        deletedSharedYear = true;
      }
    }

    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back academic-year deletion.', rollbackError);
    }
    if (error.code === 'ER_ROW_IS_REFERENCED_2' || error.code === 'ER_ROW_IS_REFERENCED') {
      throw new DirectoryError('This academic year is still referenced by related records. Archive it to preserve its history.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.academic_year_deleted',
    targetType: 'organization_year_catalog',
    targetId: organizationYearId,
    details: { organizationId: orgId, academicYearId: yearId, name, deletedSharedYear },
  });
  return { organizationId: orgId, academicYearId: yearId, name, deletedSharedYear };
}

async function listDirectoryOrganizations() {
  const [rows] = await pool.execute(
    `SELECT id, name, logo_path, organization_status
     FROM organizations ORDER BY name`
  );
  return rows;
}

async function getOrganizationYearAdminData(organizationId, academicYearId) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  if (!orgId || !yearId) throw new DirectoryError('Organization or school year not found.', 404);

  const [[organizations], [years], [positions], [candidates]] = await Promise.all([
    pool.execute('SELECT id, name, logo_path FROM organizations WHERE id = ? LIMIT 1', [orgId]),
    pool.execute(
      `SELECT y.id, COALESCE(oy.display_name, y.name) AS name, y.start_year, y.end_year, oy.is_active
       FROM organization_year_catalog oy
       INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
       WHERE oy.organization_id = ? AND oy.academic_year_id = ? LIMIT 1`,
      [orgId, yearId]
    ),
    pool.execute(
      `SELECT p.id, p.title, p.sort_order, p.is_active,
              m.id AS assignment_id, m.user_id AS assigned_user_id, m.is_listed,
              m.display_order AS member_display_order,
              m.profile_image_path,
              u.google_subject AS assigned_google_subject,
              u.google_profile_photo_url AS assigned_google_profile_photo_url,
              u.first_name AS assigned_first_name, u.middle_name AS assigned_middle_name,
              u.last_name AS assigned_last_name,
              assignedMembership.id AS assigned_membership_id
       FROM organization_year_positions p
       LEFT JOIN organization_year_members m
         ON m.position_id = p.id AND m.organization_id = p.organization_id
           AND m.academic_year_id = p.academic_year_id
       LEFT JOIN users u ON u.id = m.user_id
       LEFT JOIN organization_members assignedMembership
         ON assignedMembership.organization_id = p.organization_id
           AND assignedMembership.user_id = m.user_id
           AND assignedMembership.membership_status = 'active'
           AND u.account_status = 'active'
       WHERE p.organization_id = ? AND p.academic_year_id = ?
       ORDER BY CASE WHEN m.user_id IS NULL THEN 1 ELSE 0 END,
                m.display_order, p.sort_order, p.id`,
      [orgId, yearId]
    ),
    pool.execute(
      `SELECT u.id, u.first_name, u.middle_name, u.last_name
       FROM users u
       WHERE u.account_status = 'active'
         AND (
           EXISTS (
             SELECT 1
             FROM user_roles ur
             INNER JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.name = 'student'
           )
           OR EXISTS (
             SELECT 1
             FROM organization_members om
             WHERE om.user_id = u.id
               AND om.organization_id = ?
               AND om.membership_status = 'active'
           )
         )
       ORDER BY LOWER(u.last_name), LOWER(u.first_name), u.id`,
      [orgId]
    ),
  ]);
  if (!organizations.length || !years.length) throw new DirectoryError('Organization or school year not found.', 404);
  return {
    organization: organizations[0],
    academicYear: years[0],
    positions: positions.map((position) => ({
      ...position,
      assigned_google_profile_photo_url: position.assigned_google_subject
        ? normalizeGoogleProfilePhotoUrl(position.assigned_google_profile_photo_url)
        : null,
    })),
    candidates,
  };
}

async function listOrganizationMembersForAdmin(organizationId, academicYearId = null) {
  const orgId = parseId(organizationId);
  const yearId = academicYearId === null ? null : parseId(academicYearId);
  if (!orgId || (academicYearId !== null && !yearId)) {
    throw new DirectoryError('Organization or school year not found.', 404);
  }

  const [members] = await pool.execute(
    `SELECT om.id AS membership_id, om.user_id,
            u.first_name, u.middle_name, u.last_name, u.email,
            om.membership_status,
            p.title AS position_title, ym.id AS assignment_id, ym.position_id,
            ym.display_order
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     LEFT JOIN organization_year_members ym
       ON ym.organization_id = om.organization_id
         AND ym.academic_year_id = ?
         AND ym.user_id = om.user_id
     LEFT JOIN organization_year_positions p
       ON p.id = ym.position_id
         AND p.organization_id = ym.organization_id
         AND p.academic_year_id = ym.academic_year_id
     WHERE om.organization_id = ?
       AND om.membership_status = 'active'
     ORDER BY CASE WHEN ym.position_id IS NULL THEN 1 ELSE 0 END,
              ym.display_order, p.sort_order,
              LOWER(u.last_name), LOWER(u.first_name), u.id`,
    [yearId, orgId]
  );
  return members;
}

async function listOrganizationDirectoryYears(organizationId) {
  const orgId = parseId(organizationId);
  if (!orgId) return [];
  const [rows] = await pool.execute(
    `SELECT y.id, COALESCE(oy.display_name, y.name) AS name, y.start_year, y.end_year, oy.is_active
     FROM organization_year_catalog oy
     INNER JOIN organization_academic_years y ON y.id = oy.academic_year_id
     WHERE oy.organization_id = ?
     ORDER BY y.start_year DESC, y.id DESC`,
    [orgId]
  );
  return rows;
}

async function getPublicOrganizationYearMembers(organizationId, academicYearId) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  if (!orgId || !yearId) return [];
  const [rows] = await pool.execute(
    `SELECT u.id AS user_id, u.profile_photo_path, u.google_subject,
            u.google_profile_photo_url,
            u.first_name, u.middle_name, u.last_name,
            p.title AS position_title
     FROM organization_year_members m
     INNER JOIN users u ON u.id = m.user_id
     LEFT JOIN organization_year_positions p
       ON p.id = m.position_id AND p.organization_id = m.organization_id
         AND p.academic_year_id = m.academic_year_id
     WHERE m.organization_id = ? AND m.academic_year_id = ? AND m.is_listed = 1
       AND u.account_status = 'active'
              AND m.position_id IS NOT NULL
              AND p.is_active = 1
              AND p.title IS NOT NULL
            ORDER BY p.sort_order, LOWER(u.last_name), LOWER(u.first_name), u.id, m.id`,
    [orgId, yearId]
  );
  return rows.map((member) => ({
    ...member,
    google_profile_photo_url: member.google_subject
      ? normalizeGoogleProfilePhotoUrl(member.google_profile_photo_url)
      : null,
  }));
}

async function saveOrganizationYearPosition({
  organizationId, academicYearId, positionId = null, title, sortOrder, actorId,
}) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const id = positionId === null ? null : parseId(positionId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || (positionId !== null && !id) || !actor) {
    throw new DirectoryError('Organization, school year, position, or administrator is invalid.');
  }
  const position = normalizePosition({ title, sortOrder });
  let savedPositionId = id;
  try {
    const [organizationYear] = await pool.execute(
      `SELECT id FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1`,
      [orgId, yearId]
    );
    if (!organizationYear.length) throw new DirectoryError('Academic year is not available for this organization.', 404);
    if (id) {
      const [existing] = await pool.execute(
        `SELECT id, sort_order FROM organization_year_positions
         WHERE id = ? AND organization_id = ? AND academic_year_id = ? LIMIT 1`,
        [id, orgId, yearId]
      );
      if (!existing.length) throw new DirectoryError('Position not found.', 404);
      const sortOrder = position.sortOrder === null ? Number(existing[0].sort_order) : position.sortOrder;
      await pool.execute(
        `UPDATE organization_year_positions
         SET title = ?, sort_order = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
        [position.title, sortOrder, id, orgId, yearId]
      );
      position.sortOrder = sortOrder;
    } else {
      let sortOrder = position.sortOrder;
      if (sortOrder === null) {
        const [rows] = await pool.execute(
          `SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order
           FROM organization_year_positions
           WHERE organization_id = ? AND academic_year_id = ?`,
          [orgId, yearId]
        );
        sortOrder = Number(rows[0].next_order);
      }
      if (!Number.isSafeInteger(sortOrder) || sortOrder < 1 || sortOrder > 1000) {
        throw new DirectoryError('Position order must be a number between 1 and 1000.');
      }
      const [result] = await pool.execute(
        `INSERT INTO organization_year_positions
           (organization_id, academic_year_id, title, sort_order)
         VALUES (?, ?, ?, ?)`,
        [orgId, yearId, position.title, sortOrder]
      );
      savedPositionId = result.insertId;
      position.sortOrder = sortOrder;
    }
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw new DirectoryError('That position name already exists for this organization and year.', 409);
    throw error;
  }
  await logAuditEvent({
    actorUserId: actor,
    action: id ? 'organization.directory.position_updated' : 'organization.directory.position_created',
    targetType: 'organization_year_position',
    targetId: savedPositionId,
    details: {
      organizationId: orgId,
      academicYearId: yearId,
      title: position.title,
      sortOrder: position.sortOrder,
    },
  });
}

async function reorderOrganizationYearPositions({ organizationId, academicYearId, positionIds, actorId }) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || !actor || !Array.isArray(positionIds) || !positionIds.length || positionIds.length > 1000) {
    throw new DirectoryError('Position order is invalid.');
  }
  const orderedIds = positionIds.map(parseId);
  if (orderedIds.some((id) => !id) || new Set(orderedIds).size !== orderedIds.length) {
    throw new DirectoryError('Position order contains invalid or duplicate positions.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [organizationYears] = await connection.execute(
      `SELECT id FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!organizationYears.length) {
      throw new DirectoryError('Academic year is not available for this organization.', 404);
    }

    const [positions] = await connection.execute(
      `SELECT id FROM organization_year_positions
       WHERE organization_id = ? AND academic_year_id = ?
       ORDER BY sort_order, id FOR UPDATE`,
      [orgId, yearId]
    );
    const existingIds = positions.map((position) => Number(position.id));
    const existingIdSet = new Set(existingIds);
    if (
      existingIds.length !== orderedIds.length
      || orderedIds.some((id) => !existingIdSet.has(id))
    ) {
      throw new DirectoryError('The position list changed. Refresh the page and try again.', 409);
    }

    for (const [index, positionId] of orderedIds.entries()) {
      await connection.execute(
        `UPDATE organization_year_positions SET sort_order = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
        [index + 1, positionId, orgId, yearId]
      );
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back position reordering.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.positions_reordered',
    targetType: 'organization_year_catalog',
    details: { organizationId: orgId, academicYearId: yearId, positionIds: orderedIds },
  });
}

async function reorderOrganizationYearMembers({
  organizationId,
  academicYearId,
  assignedUserIds,
  unassignedUserIds,
  actorId,
}) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const actor = parseId(actorId);
  if (
    !orgId || !yearId || !actor
    || !Array.isArray(assignedUserIds) || !Array.isArray(unassignedUserIds)
    || assignedUserIds.length > 1000 || unassignedUserIds.length > 1000
  ) {
    throw new DirectoryError('Member order is invalid.');
  }
  const orderedAssignedIds = assignedUserIds.map(parseId);
  const orderedUnassignedIds = unassignedUserIds.map(parseId);
  const allOrderedIds = [...orderedAssignedIds, ...orderedUnassignedIds];
  if (
    allOrderedIds.some((id) => !id)
    || new Set(allOrderedIds).size !== allOrderedIds.length
  ) {
    throw new DirectoryError('Member order contains invalid or duplicate members.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [organizationYears] = await connection.execute(
      `SELECT id FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!organizationYears.length) {
      throw new DirectoryError('Academic year is not available for this organization.', 404);
    }

    const [members] = await connection.execute(
      `SELECT om.user_id, ym.id AS year_member_id, ym.position_id
       FROM organization_members om
       LEFT JOIN organization_year_members ym
         ON ym.organization_id = om.organization_id
          AND ym.academic_year_id = ? AND ym.user_id = om.user_id
       WHERE om.organization_id = ? AND om.membership_status = 'active'
       ORDER BY om.user_id
       FOR UPDATE`,
      [yearId, orgId]
    );
    const assignedIds = members
      .filter((member) => member.position_id !== null && member.position_id !== undefined)
      .map((member) => Number(member.user_id));
    const unassignedIds = members
      .filter((member) => member.position_id === null || member.position_id === undefined)
      .map((member) => Number(member.user_id));
    const sameIds = (submitted, current) => (
      submitted.length === current.length
      && submitted.every((id) => current.includes(id))
    );
    if (
      !sameIds(orderedAssignedIds, assignedIds)
      || !sameIds(orderedUnassignedIds, unassignedIds)
    ) {
      throw new DirectoryError('The member list changed. Refresh the page and try again.', 409);
    }

    const memberByUserId = new Map(
      members.map((member) => [Number(member.user_id), member])
    );
    for (const [index, userId] of orderedAssignedIds.entries()) {
      const member = memberByUserId.get(userId);
      await connection.execute(
        `UPDATE organization_year_members
         SET display_order = ?, updated_by = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?
           AND user_id = ? AND position_id IS NOT NULL`,
        [index, actor, member.year_member_id, orgId, yearId, userId]
      );
    }
    for (const [index, userId] of orderedUnassignedIds.entries()) {
      const member = memberByUserId.get(userId);
      if (member.year_member_id) {
        await connection.execute(
          `UPDATE organization_year_members
           SET display_order = ?, updated_by = ?
           WHERE id = ? AND organization_id = ? AND academic_year_id = ?
             AND user_id = ? AND position_id IS NULL`,
          [index, actor, member.year_member_id, orgId, yearId, userId]
        );
      } else {
        await connection.execute(
          `INSERT INTO organization_year_members
             (organization_id, academic_year_id, user_id, position_id,
              display_order, created_by, updated_by)
           VALUES (?, ?, ?, NULL, ?, ?, ?)`,
          [orgId, yearId, userId, index, actor, actor]
        );
      }
    }

    await logAuditEvent({
      actorUserId: actor,
      action: 'organization.directory.members_reordered',
      targetType: 'organization_year_catalog',
      details: {
        organizationId: orgId,
        academicYearId: yearId,
        assignedUserIds: orderedAssignedIds,
        unassignedUserIds: orderedUnassignedIds,
      },
      connection,
    });
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back member reordering.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function deleteOrganizationYearPosition({ organizationId, academicYearId, positionId, actorId }) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const id = parseId(positionId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || !id || !actor) {
    throw new DirectoryError('Organization, school year, position, or administrator is invalid.');
  }

  const connection = await pool.getConnection();
  let title;
  try {
    await connection.beginTransaction();
    const [organizationYears] = await connection.execute(
      `SELECT id FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!organizationYears.length) {
      throw new DirectoryError('Academic year is not available for this organization.', 404);
    }

    const [positions] = await connection.execute(
      `SELECT id, title FROM organization_year_positions
       WHERE id = ? AND organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [id, orgId, yearId]
    );
    if (!positions.length) throw new DirectoryError('Position not found.', 404);
    title = positions[0].title;

    const [assignments] = await connection.execute(
      `SELECT id FROM organization_year_members
       WHERE position_id = ? AND organization_id = ? AND academic_year_id = ?
       LIMIT 1 FOR UPDATE`,
      [id, orgId, yearId]
    );
    if (assignments.length) {
      throw new DirectoryError(
        'This position has a member or officer assignment. Remove or reassign that assignment, or archive the position instead.',
        409
      );
    }

    await connection.execute(
      `DELETE FROM organization_year_positions
       WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
      [id, orgId, yearId]
    );
    const [remaining] = await connection.execute(
      `SELECT id FROM organization_year_positions
       WHERE organization_id = ? AND academic_year_id = ?
       ORDER BY sort_order, id FOR UPDATE`,
      [orgId, yearId]
    );
    for (const [index, position] of remaining.entries()) {
      await connection.execute(
        `UPDATE organization_year_positions SET sort_order = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
        [index + 1, position.id, orgId, yearId]
      );
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back position deletion.', rollbackError);
    }
    if (error.code === 'ER_ROW_IS_REFERENCED_2') {
      throw new DirectoryError(
        'This position is still referenced by a member or officer assignment. Remove or reassign that assignment, or archive the position instead.',
        409
      );
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actor,
    action: 'organization.directory.position_deleted',
    targetType: 'organization_year_position',
    targetId: id,
    details: { organizationId: orgId, academicYearId: yearId, title },
  });
  return { title };
}

async function setOrganizationYearPositionActive({ organizationId, academicYearId, positionId, isActive, actorId }) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  const id = parseId(positionId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || !id || !actor) throw new DirectoryError('Position details are invalid.');
  const [organizationYear] = await pool.execute(
    `SELECT id FROM organization_year_catalog
     WHERE organization_id = ? AND academic_year_id = ? LIMIT 1`,
    [orgId, yearId]
  );
  if (!organizationYear.length) throw new DirectoryError('Academic year is not available for this organization.', 404);
  const [existingPosition] = await pool.execute(
    `SELECT id FROM organization_year_positions
     WHERE id = ? AND organization_id = ? AND academic_year_id = ? LIMIT 1`,
    [id, orgId, yearId]
  );
  if (!existingPosition.length) throw new DirectoryError('Position not found.', 404);
  await pool.execute(
    `UPDATE organization_year_positions SET is_active = ?
     WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
    [isActive ? 1 : 0, id, orgId, yearId]
  );
  await logAuditEvent({
    actorUserId: actor,
    action: isActive ? 'organization.directory.position_restored' : 'organization.directory.position_archived',
    targetType: 'organization_year_position',
    targetId: id,
    details: { organizationId: orgId, academicYearId: yearId },
  });
}

async function saveOrganizationYearMember({
  organizationId, academicYearId, assignmentId = null, userId, positionId = null, actorId,
}) {
  const orgId = parseId(organizationId);
  const yearId = parseId(academicYearId);
  let assignment = assignmentId === null ? null : parseId(assignmentId);
  const user = parseId(userId);
  const position = positionId === '' || positionId === null ? null : parseId(positionId);
  const actor = parseId(actorId);
  if (!orgId || !yearId || (assignmentId !== null && !assignment) || !user || (positionId && !position) || !actor) {
    throw new DirectoryError('Member assignment details are invalid.');
  }
  const connection = await pool.getConnection();
  let previousPhoto = null;
  let priorAssignment = null;
  let savedAssignmentId = assignment;
  let isExistingAssignment = Boolean(assignment);
  try {
    await connection.beginTransaction();
    const [organizationYear] = await connection.execute(
      `SELECT id, is_active FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ? LIMIT 1 FOR UPDATE`,
      [orgId, yearId]
    );
    if (!organizationYear.length) throw new DirectoryError('Academic year is not available for this organization.', 404);
    const [eligibleAccounts] = await connection.execute(
      `SELECT u.id FROM users u
       WHERE u.id = ? AND u.account_status = 'active'
         AND (
           EXISTS (
             SELECT 1
             FROM user_roles ur
             INNER JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.name = 'student'
           )
           OR EXISTS (
             SELECT 1
             FROM organization_members om
             WHERE om.user_id = u.id
               AND om.organization_id = ?
               AND om.membership_status = 'active'
           )
         )
       LIMIT 1`,
      [user, orgId]
    );
    if (!eligibleAccounts.length) {
      const [existingUnassignment] = assignment && !position
        ? await connection.execute(
          `SELECT id FROM organization_year_members
           WHERE id = ? AND organization_id = ? AND academic_year_id = ? AND user_id = ?
           LIMIT 1 FOR UPDATE`,
          [assignment, orgId, yearId, user]
        )
        : [[]];
      if (!existingUnassignment.length) {
        throw new DirectoryError('Select an active student or organization member account.', 403);
      }
    }
    let existingMember = null;
    if (!assignment) {
      const [existing] = await connection.execute(
        `SELECT m.id, m.user_id, m.position_id, m.profile_image_path,
                p.title AS position_title,
                CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) AS member_name
         FROM organization_year_members m
         LEFT JOIN organization_year_positions p
           ON p.id = m.position_id AND p.organization_id = m.organization_id
             AND p.academic_year_id = m.academic_year_id
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.organization_id = ? AND m.academic_year_id = ? AND m.user_id = ? FOR UPDATE`,
        [orgId, yearId, user]
      );
      existingMember = existing[0] || null;
      if (existingMember) {
        assignment = Number(existingMember.id);
        savedAssignmentId = assignment;
        isExistingAssignment = true;
        if (
          existingMember.position_id !== null
          && existingMember.position_id !== undefined
          && Number(existingMember.position_id) !== position
        ) {
          throw new DirectoryError('This member already holds another position for this academic year.', 409);
        }
      }
    }
    if (position) {
      await assertActiveOrganizationYearPositionAvailable(connection, {
        organizationId: orgId,
        academicYearId: yearId,
        positionId: position,
        ignoreAssignmentId: assignment,
      });
      if (Number(organizationYear[0].is_active) === 1) {
        const [memberships] = await connection.execute(
          `SELECT id, membership_status FROM organization_members
           WHERE organization_id = ? AND user_id = ?
           LIMIT 1 FOR UPDATE`,
          [orgId, user]
        );
        if (memberships.length && memberships[0].membership_status !== 'active') {
          throw new DirectoryError(
            'This account has a non-active organization membership. Activate it before assigning the officer.',
            409
          );
        }
        if (!memberships.length) {
          let membershipResult;
          try {
            [membershipResult] = await connection.execute(
              `INSERT INTO organization_members
                 (organization_id, user_id, membership_status, joined_at)
               VALUES (?, ?, 'active', CURRENT_TIMESTAMP)`,
              [orgId, user]
            );
          } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') {
              throw new DirectoryError(
                'This account received an organization membership while you were assigning the officer. Refresh and try again.',
                409
              );
            }
            throw error;
          }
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
              academicYearId: String(yearId),
              positionId: position,
              source: 'academic_year_position_assignment',
            },
            connection,
          });
        }
      }
    }
    if (assignment) {
      const [existing] = await connection.execute(
        `SELECT m.user_id, m.position_id, m.profile_image_path,
                p.title AS position_title,
                CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) AS member_name
         FROM organization_year_members m
         LEFT JOIN organization_year_positions p
           ON p.id = m.position_id AND p.organization_id = m.organization_id
             AND p.academic_year_id = m.academic_year_id
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.id = ? AND m.organization_id = ? AND m.academic_year_id = ? FOR UPDATE`,
        [assignment, orgId, yearId]
      );
      if (!existing.length && !existingMember) throw new DirectoryError('Directory assignment not found.', 404);
      const current = existing[0] || existingMember;
      const sameMember = Number(current.user_id) === user;
      previousPhoto = sameMember ? null : current.profile_image_path;
      const currentPositionId = current.position_id === null || current.position_id === undefined
        ? null
        : Number(current.position_id);
      let existingTargetMember = null;
      if (!sameMember) {
        const [targetMembers] = await connection.execute(
          `SELECT id, position_id FROM organization_year_members
           WHERE organization_id = ? AND academic_year_id = ? AND user_id = ?
           LIMIT 1 FOR UPDATE`,
          [orgId, yearId, user]
        );
        existingTargetMember = targetMembers[0] || null;
        if (
          existingTargetMember
          && existingTargetMember.position_id !== null
          && existingTargetMember.position_id !== undefined
          && Number(existingTargetMember.position_id) !== position
        ) {
          throw new DirectoryError('This member already holds another position for this academic year.', 409);
        }
      }
      if (currentPositionId !== null && (!sameMember || currentPositionId !== position)) {
        const changeType = position === null ? 'unassigned' : 'reassigned';
        await connection.execute(
          `INSERT INTO organization_year_member_assignment_history
             (prior_assignment_id, organization_id, academic_year_id, user_id,
              member_name, position_id, position_title, change_type, changed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            assignment,
            orgId,
            yearId,
            current.user_id,
            current.member_name || null,
            currentPositionId,
            current.position_title || null,
            changeType,
            actor,
          ]
        );
        priorAssignment = {
          userId: current.user_id,
          memberName: current.member_name || null,
          positionId: currentPositionId,
          positionTitle: current.position_title || null,
        };
      }
      if (existingTargetMember && Number(existingTargetMember.id) !== assignment) {
        previousPhoto = null;
        await connection.execute(
          `UPDATE organization_year_members
           SET position_id = NULL, updated_by = ?
           WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
          [actor, assignment, orgId, yearId]
        );
        await connection.execute(
          `UPDATE organization_year_members
           SET position_id = ?, is_listed = 1, updated_by = ?
           WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
          [position, actor, existingTargetMember.id, orgId, yearId]
        );
        savedAssignmentId = Number(existingTargetMember.id);
      } else {
        await connection.execute(
          `UPDATE organization_year_members
           SET user_id = ?, position_id = ?, is_listed = 1, profile_image_path = ?, updated_by = ?
           WHERE id = ? AND organization_id = ? AND academic_year_id = ?`,
          [user, position, sameMember ? current.profile_image_path : null, actor, assignment, orgId, yearId]
        );
      }
    } else {
      const [result] = await connection.execute(
        `INSERT INTO organization_year_members
           (organization_id, academic_year_id, user_id, position_id, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [orgId, yearId, user, position, actor, actor]
      );
      savedAssignmentId = Number(result.insertId) || null;
    }
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-directory] Failed to roll back a member assignment.', rollbackError);
    }
    if (error.code === 'ER_DUP_ENTRY') throw new DirectoryError('This member already has a directory entry for the selected school year.', 409);
    throw error;
  } finally {
    connection.release();
  }
  await logAuditEvent({
    actorUserId: actor,
    action: isExistingAssignment ? 'organization.directory.member_updated' : 'organization.directory.member_assigned',
    targetType: 'organization_year_member',
    targetId: savedAssignmentId,
    details: {
      organizationId: orgId,
      academicYearId: yearId,
      userId: user,
      positionId: position,
      previousAssignment: priorAssignment,
    },
  });
  return { previousPhoto };
}

module.exports = {
  DirectoryError,
  listOrganizationPositionTemplates,
  saveOrganizationPositionTemplate,
  reorderOrganizationPositionTemplates,
  deleteOrganizationPositionTemplate,
  setOrganizationPositionTemplateActive,
  listAcademicYears,
  listOrganizationAcademicYears,
  getCurrentOrganizationYear,
  activateOrganizationAcademicYear,
  getCurrentOrganizationYearAssignment,
  getCurrentOrganizationYearAssignments,
  listCurrentOrganizationYearPositions,
  validateNewOrganizationYearMemberAssignment,
  insertNewOrganizationYearMemberAssignment,
  createAcademicYear,
  updateOrganizationAcademicYear,
  deleteOrganizationAcademicYear,
  listDirectoryOrganizations,
  getOrganizationYearAdminData,
  listOrganizationMembersForAdmin,
  listOrganizationDirectoryYears,
  getPublicOrganizationYearMembers,
  saveOrganizationYearPosition,
  reorderOrganizationYearPositions,
  reorderOrganizationYearMembers,
  deleteOrganizationYearPosition,
  setOrganizationYearPositionActive,
  saveOrganizationYearMember,
};

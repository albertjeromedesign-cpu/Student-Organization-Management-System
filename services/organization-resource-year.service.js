const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { isActiveSystemAdministrator } = require('./organization-authorization-policy');
const {
  getCurrentOrganizationYear,
  getCurrentOrganizationYearAssignment,
} = require('./organization-academic-year.service');

const RESOURCE_TABLES = Object.freeze({
  event: 'events',
  document: 'organization_documents',
  minutes: 'organization_meeting_minutes',
});

class OrganizationResourceYearError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrganizationResourceYearError';
    this.status = status;
  }
}

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

async function getOrganizationYearIdForResource({
  executor = pool,
  organizationId,
  actorId,
  requestedAcademicYearId = null,
}) {
  const organization = positiveId(organizationId);
  const actor = positiveId(actorId);
  if (!organization || !actor) throw new OrganizationResourceYearError('Organization or user is invalid.');

  const isSystemAdmin = await isActiveSystemAdministrator(executor, actor);
  if (!isSystemAdmin) {
    const assignment = await getCurrentOrganizationYearAssignment(organization, actor, executor);
    const currentYear = await getCurrentOrganizationYear(organization, executor);
    if (!assignment || !currentYear) {
      throw new OrganizationResourceYearError('A current academic-year assignment is required.', 403);
    }
    if (
      requestedAcademicYearId
      && positiveId(requestedAcademicYearId) !== Number(currentYear.id)
    ) {
      throw new OrganizationResourceYearError('Only the active academic year can be selected.', 403);
    }
    return Number(currentYear.id);
  }

  const requestedYear = requestedAcademicYearId ? positiveId(requestedAcademicYearId) : null;
  if (requestedAcademicYearId && !requestedYear) {
    throw new OrganizationResourceYearError('Choose a valid academic year.');
  }
  const currentYear = requestedYear ? null : await getCurrentOrganizationYear(organization, executor);
  const academicYearId = requestedYear || (currentYear && Number(currentYear.id));
  if (!academicYearId) {
    throw new OrganizationResourceYearError('Choose an academic year for this resource.');
  }
  const [rows] = await executor.execute(
    `SELECT academic_year_id FROM organization_year_catalog
     WHERE organization_id = ? AND academic_year_id = ?
     LIMIT 1`,
    [organization, academicYearId]
  );
  if (!rows.length) throw new OrganizationResourceYearError('Academic year is not available for this organization.', 404);
  return academicYearId;
}

async function isCurrentOrganizationYearResource(executor, organizationId, academicYearId) {
  if (!academicYearId) return false;
  const currentYear = await getCurrentOrganizationYear(organizationId, executor);
  return Boolean(currentYear && Number(currentYear.id) === Number(academicYearId));
}

async function assertOrganizationResourceMutationAllowed(executor, {
  organizationId,
  academicYearId,
  actorId,
}) {
  if (await isActiveSystemAdministrator(executor, actorId)) return;
  if (!await isCurrentOrganizationYearResource(executor, organizationId, academicYearId)) {
    throw new OrganizationResourceYearError(
      'Only resources assigned to the current academic year can be changed by organization members.',
      403
    );
  }
}

async function assignOrganizationResourceAcademicYear({
  organizationId,
  resourceType,
  resourceId,
  academicYearId,
  actorId,
  ipAddress,
}) {
  const table = RESOURCE_TABLES[resourceType];
  const organization = positiveId(organizationId);
  const resource = positiveId(resourceId);
  const year = positiveId(academicYearId);
  const actor = positiveId(actorId);
  if (!table || !organization || !resource || !year || !actor) {
    throw new OrganizationResourceYearError('Resource, organization, or academic year is invalid.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    if (!await isActiveSystemAdministrator(connection, actor)) {
      throw new OrganizationResourceYearError('Only an active System Administrator can assign a resource year.', 403);
    }
    const [organizations] = await connection.execute(
      `SELECT id FROM organizations
       WHERE id = ? AND organization_status = 'active'
       FOR UPDATE`,
      [organization]
    );
    if (!organizations.length) throw new OrganizationResourceYearError('Organization not found or inactive.', 404);
    const [years] = await connection.execute(
      `SELECT academic_year_id FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id = ?
       LIMIT 1 FOR UPDATE`,
      [organization, year]
    );
    if (!years.length) throw new OrganizationResourceYearError('Academic year is not available for this organization.', 404);
    const [resources] = await connection.execute(
      `SELECT id, academic_year_id FROM ${table}
       WHERE id = ? AND organization_id = ?
       LIMIT 1 FOR UPDATE`,
      [resource, organization]
    );
    if (!resources.length) throw new OrganizationResourceYearError('Organization resource not found.', 404);

    await connection.execute(
      `UPDATE ${table}
       SET academic_year_id = ?
       WHERE id = ? AND organization_id = ?`,
      [year, resource, organization]
    );
    await logAuditEvent({
      actorUserId: actor,
      action: 'organization.resource.academic_year_assigned',
      targetType: `organization_${resourceType}`,
      targetId: resource,
      details: {
        organizationId: organization,
        previousAcademicYearId: resources[0].academic_year_id || null,
        academicYearId: year,
      },
      ipAddress,
      connection,
    });
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-resource-year] Failed to roll back resource year assignment.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  OrganizationResourceYearError,
  getOrganizationYearIdForResource,
  isCurrentOrganizationYearResource,
  assertOrganizationResourceMutationAllowed,
  assignOrganizationResourceAcademicYear,
};

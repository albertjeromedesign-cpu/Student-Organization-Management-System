const { pool } = require('../config/database');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');
const { logAuditEvent } = require('./audit.service');

class OrganizationPermissionGrantError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'OrganizationPermissionGrantError';
    this.status = status;
  }
}

function parsePositiveId(value, label) {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : value;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new OrganizationPermissionGrantError(`Choose a valid ${label}.`);
  }
  return parsed;
}

function normalizeExpiration(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) {
    throw new OrganizationPermissionGrantError('Enter a valid grant expiration date and time.');
  }
  const [date, time] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day ||
    parsed.getUTCHours() !== hour ||
    parsed.getUTCMinutes() !== minute
  ) {
    throw new OrganizationPermissionGrantError('Enter a valid grant expiration date and time.');
  }
  return `${date} ${time}:00`;
}

function validateGrantInput(input = {}) {
  const permissionKey = typeof input.permissionKey === 'string' ? input.permissionKey.trim() : '';
  const effect = typeof input.effect === 'string' ? input.effect.trim() : '';
  if (!ORGANIZATION_PERMISSION_KEYS.includes(permissionKey)) {
    throw new OrganizationPermissionGrantError('Choose a supported organization permission.');
  }
  if (!['allow', 'deny'].includes(effect)) {
    throw new OrganizationPermissionGrantError('Choose Allow or Deny for the grant effect.');
  }
  return { permissionKey, effect, expiresAt: normalizeExpiration(input.expiresAt) };
}

async function listOrganizations(executor = pool) {
  const [rows] = await executor.execute(
    'SELECT id, name, organization_status FROM organizations ORDER BY name, id'
  );
  return rows;
}

async function getOrganization(organizationId, executor = pool, lock = false) {
  const safeOrganizationId = parsePositiveId(organizationId, 'organization');
  const [rows] = await executor.execute(
    `SELECT id, name, organization_status
     FROM organizations
     WHERE id = ?
     LIMIT 1
     ${lock ? 'FOR UPDATE' : ''}`,
    [safeOrganizationId]
  );
  return rows[0] || null;
}

async function listOrganizationPermissionGrants(organizationId, executor = pool) {
  const safeOrganizationId = parsePositiveId(organizationId, 'organization');
  const [rows] = await executor.execute(
    `SELECT id, organization_id, permission_key, effect, expires_at,
            DATE_FORMAT(expires_at, '%Y-%m-%dT%H:%i') AS expires_at_input,
            granted_by, granted_at, updated_by, updated_at
     FROM organization_permission_grants
     WHERE organization_id = ?
     ORDER BY permission_key, effect, id`,
    [safeOrganizationId]
  );
  return rows;
}

async function withGrantTransaction(operation) {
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
          'Organization permission grant operation failed and could not be rolled back.'
        );
      }
    }
    if (error.code === 'ER_DUP_ENTRY') {
      throw new OrganizationPermissionGrantError(
        'A grant with this permission and effect already exists for the selected organization.',
        409
      );
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function createOrganizationPermissionGrant({
  organizationId,
  actorId,
  input,
  ipAddress = null,
}) {
  const safeOrganizationId = parsePositiveId(organizationId, 'organization');
  const safeActorId = parsePositiveId(actorId, 'acting administrator');
  const grant = validateGrantInput(input);
  return withGrantTransaction(async (connection) => {
    const organization = await getOrganization(safeOrganizationId, connection, true);
    if (!organization) throw new OrganizationPermissionGrantError('Organization not found.', 404);
    const [result] = await connection.execute(
      `INSERT INTO organization_permission_grants
       (organization_id, permission_key, effect, expires_at, granted_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [safeOrganizationId, grant.permissionKey, grant.effect, grant.expiresAt, safeActorId, safeActorId]
    );
    await logAuditEvent({
      actorUserId: safeActorId,
      action: 'admin.organization_permission_grant_created',
      targetType: 'organization_permission_grant',
      targetId: result.insertId,
      details: {
        organizationId: safeOrganizationId,
        grantId: result.insertId,
        newValue: grant,
      },
      ipAddress,
      connection,
    });
    return result.insertId;
  });
}

async function updateOrganizationPermissionGrant({
  organizationId,
  grantId,
  actorId,
  input,
  ipAddress = null,
}) {
  const safeOrganizationId = parsePositiveId(organizationId, 'organization');
  const safeGrantId = parsePositiveId(grantId, 'permission grant');
  const safeActorId = parsePositiveId(actorId, 'acting administrator');
  const grant = validateGrantInput(input);
  return withGrantTransaction(async (connection) => {
    const organization = await getOrganization(safeOrganizationId, connection, true);
    if (!organization) throw new OrganizationPermissionGrantError('Organization not found.', 404);
    const [rows] = await connection.execute(
      `SELECT id, organization_id, permission_key, effect, expires_at
       FROM organization_permission_grants
       WHERE id = ? AND organization_id = ?
       LIMIT 1
       FOR UPDATE`,
      [safeGrantId, safeOrganizationId]
    );
    if (!rows.length) throw new OrganizationPermissionGrantError('Permission grant not found for this organization.', 404);
    const previousValue = {
      permissionKey: rows[0].permission_key,
      effect: rows[0].effect,
      expiresAt: rows[0].expires_at,
    };
    await connection.execute(
      `UPDATE organization_permission_grants
       SET permission_key = ?, effect = ?, expires_at = ?, updated_by = ?
       WHERE id = ? AND organization_id = ?`,
      [grant.permissionKey, grant.effect, grant.expiresAt, safeActorId, safeGrantId, safeOrganizationId]
    );
    await logAuditEvent({
      actorUserId: safeActorId,
      action: 'admin.organization_permission_grant_updated',
      targetType: 'organization_permission_grant',
      targetId: safeGrantId,
      details: {
        organizationId: safeOrganizationId,
        grantId: safeGrantId,
        oldValue: previousValue,
        newValue: grant,
      },
      ipAddress,
      connection,
    });
    return safeGrantId;
  });
}

async function revokeOrganizationPermissionGrant({
  organizationId,
  grantId,
  actorId,
  ipAddress = null,
}) {
  const safeOrganizationId = parsePositiveId(organizationId, 'organization');
  const safeGrantId = parsePositiveId(grantId, 'permission grant');
  const safeActorId = parsePositiveId(actorId, 'acting administrator');
  return withGrantTransaction(async (connection) => {
    const organization = await getOrganization(safeOrganizationId, connection, true);
    if (!organization) throw new OrganizationPermissionGrantError('Organization not found.', 404);
    const [rows] = await connection.execute(
      `SELECT id, organization_id, permission_key, effect, expires_at
       FROM organization_permission_grants
       WHERE id = ? AND organization_id = ?
       LIMIT 1
       FOR UPDATE`,
      [safeGrantId, safeOrganizationId]
    );
    if (!rows.length) throw new OrganizationPermissionGrantError('Permission grant not found for this organization.', 404);
    const oldValue = {
      permissionKey: rows[0].permission_key,
      effect: rows[0].effect,
      expiresAt: rows[0].expires_at,
    };
    const [result] = await connection.execute(
      'DELETE FROM organization_permission_grants WHERE id = ? AND organization_id = ?',
      [safeGrantId, safeOrganizationId]
    );
    if (Number(result.affectedRows) !== 1) {
      throw new OrganizationPermissionGrantError('Permission grant was not revoked.', 409);
    }
    await logAuditEvent({
      actorUserId: safeActorId,
      action: 'admin.organization_permission_grant_revoked',
      targetType: 'organization_permission_grant',
      targetId: safeGrantId,
      details: {
        organizationId: safeOrganizationId,
        grantId: safeGrantId,
        oldValue,
      },
      ipAddress,
      connection,
    });
    return safeGrantId;
  });
}

module.exports = {
  OrganizationPermissionGrantError,
  createOrganizationPermissionGrant,
  getOrganization,
  listOrganizationPermissionGrants,
  listOrganizations,
  revokeOrganizationPermissionGrant,
  updateOrganizationPermissionGrant,
};

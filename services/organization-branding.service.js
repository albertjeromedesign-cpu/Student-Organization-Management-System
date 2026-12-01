const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { removeOrganizationImage } = require('../utils/organization-branding');
const {
  hasOrganizationPermission,
  isActiveSystemAdministrator,
} = require('./organization-authorization-policy');
const { getCurrentOrganizationYearAssignment } = require('./organization-academic-year.service');

const BRANDING_COLUMNS = Object.freeze({ logo: 'logo_path', cover: 'cover_path' });

function isPublicRelationsOfficer(positionTitle) {
  if (typeof positionTitle !== 'string') return false;
  const normalizedTitle = positionTitle.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return normalizedTitle === 'public relations officer' || normalizedTitle === 'pro';
}

async function updateOrganizationImage({ organizationId, asset, imagePath, actorId, ipAddress }) {
  const column = BRANDING_COLUMNS[asset];
  if (!column) throw new TypeError('Unsupported organization branding asset.');

  const connection = await pool.getConnection();
  let previousPath;
  try {
    await connection.beginTransaction();
    const isSystemAdmin = await isActiveSystemAdministrator(connection, actorId);
    let accessRows;
    if (isSystemAdmin) {
      [accessRows] = await connection.execute(
        `SELECT id, ${column} FROM organizations
         WHERE id = ? AND organization_status = 'active'
         FOR UPDATE`,
        [organizationId]
      );
      if (!accessRows.length) {
        const error = new Error('Organization not found or inactive.');
        error.status = 404;
        throw error;
      }
    } else {
      [accessRows] = await connection.execute(
        `SELECT om.user_id
         FROM organization_members om
         INNER JOIN users u ON u.id = om.user_id
         INNER JOIN organizations o ON o.id = om.organization_id
         WHERE om.organization_id = ? AND om.user_id = ?
           AND om.membership_status = 'active' AND u.account_status = 'active'
           AND o.organization_status = 'active'
         FOR UPDATE`,
        [organizationId, actorId]
      );
    }
    const assignment = !isSystemAdmin && accessRows.length
      ? await getCurrentOrganizationYearAssignment(organizationId, actorId, connection)
      : null;
    const hasPermission = accessRows.length && await hasOrganizationPermission(connection, {
      userId: actorId,
      organizationId,
      permissionKey: 'organization.branding_manage',
      lock: true,
    });
    if (
      !accessRows.length
      || (!isSystemAdmin && (
        !assignment
        || assignment.position_id === null
        || !isPublicRelationsOfficer(assignment.position_title)
      ))
      || !hasPermission
    ) {
      const error = new Error('Branding permission and the active Public Relations Officer position are both required.');
      error.status = 403;
      throw error;
    }
    if (isSystemAdmin) {
      previousPath = accessRows[0][column];
    } else {
      const [rows] = await connection.execute(
        `SELECT ${column} FROM organizations WHERE id = ? FOR UPDATE`,
        [organizationId]
      );
      if (!rows.length) {
        const error = new Error('Organization not found.');
        error.status = 404;
        throw error;
      }
      previousPath = rows[0][column];
    }
    await connection.execute(`UPDATE organizations SET ${column} = ? WHERE id = ?`, [imagePath, organizationId]);
    await connection.commit();
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[organization-branding] Failed to roll back a branding update.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }

  await logAuditEvent({
    actorUserId: actorId,
    action: `organization.branding.${asset}_updated`,
    targetType: 'organization',
    targetId: organizationId,
    details: { asset },
    ipAddress,
  });

  if (previousPath && previousPath !== imagePath) {
    try {
      await removeOrganizationImage(previousPath);
    } catch (error) {
      console.error('[organization-branding] Failed to remove a replaced organization image.', error);
    }
  }
}

module.exports = { isPublicRelationsOfficer, updateOrganizationImage };

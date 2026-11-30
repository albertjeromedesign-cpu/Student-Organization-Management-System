const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { removeOrganizationImage } = require('../utils/organization-branding');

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
    const [accessRows] = await connection.execute(
      `SELECT om.position_title,
              EXISTS (
                SELECT 1 FROM user_permissions up
                WHERE up.user_id = om.user_id AND up.permission_key = 'organization.branding_manage'
              ) AS has_permission
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.organization_id = ? AND om.user_id = ?
         AND om.membership_status = 'active' AND u.account_status = 'active'
         AND o.organization_status = 'active'
       FOR UPDATE`,
      [organizationId, actorId]
    );
    if (
      !accessRows.length
      || Number(accessRows[0].has_permission) !== 1
      || !isPublicRelationsOfficer(accessRows[0].position_title)
    ) {
      const error = new Error('Branding permission and the active Public Relations Officer position are both required.');
      error.status = 403;
      throw error;
    }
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

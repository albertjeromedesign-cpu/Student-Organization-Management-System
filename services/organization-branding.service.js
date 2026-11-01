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

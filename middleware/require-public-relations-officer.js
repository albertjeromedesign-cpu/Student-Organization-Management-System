const { logAuditEvent } = require('../services/audit.service');
const { isPublicRelationsOfficer } = require('../services/organization-branding.service');

async function requirePublicRelationsOfficer(req, res, next) {
  const isSystemAdmin = req.isSystemAdminForOrganization === true
    && Number(req.currentOrganization?.id) === Number(req.params.organizationId);
  if (isSystemAdmin) return next();
  if (isPublicRelationsOfficer(req.currentMembership?.position_title)) return next();

  try {
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'auth.access_denied',
      targetType: 'organization',
      targetId: req.currentOrganization.id,
      details: {
        reason: 'insufficient_organization_position',
        requiredPosition: 'Public Relations Officer',
        assignedPosition: req.currentMembership.position_title,
      },
      ipAddress: req.ip,
    });
    const error = new Error('Only the Public Relations Officer of this organization can create, edit, publish, or delete draft events.');
    error.status = 403;
    return next(error);
  } catch (error) {
    return next(error);
  }
}

module.exports = requirePublicRelationsOfficer;

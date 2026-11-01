const express = require('express');
const requireAuth = require('../middleware/require-auth');
const requireOrganizationMembership = require('../middleware/require-organization-membership');

const router = express.Router();

/**
 * Development-only demonstration route:
 * Tests organization-scoped officer permissions.
 * Verifies that being an officer in Organization A does NOT grant access to Organization B.
 */
router.get(
  '/organizations/:orgId/officer-test',
  requireAuth,
  requireOrganizationMembership({ allowedRoles: ['officer', 'president'], paramName: 'orgId' }),
  (req, res) => {
    res.json({
      status: 'ok',
      message: 'Authorized organization officer scope verified.',
      organization: {
        id: req.currentOrganization.id,
        code: req.currentOrganization.organization_code,
        name: req.currentOrganization.name,
        status: req.currentOrganization.organization_status,
      },
      membership: {
        id: req.currentMembership.id,
        role: req.currentMembership.membership_role,
        status: req.currentMembership.membership_status,
      },
      user: {
        id: req.currentUser.id,
        email: req.currentUser.email,
        roles: req.currentUser.roles,
      },
    });
  }
);

module.exports = router;


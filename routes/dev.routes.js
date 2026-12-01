const express = require('express');
const requireAuth = require('../middleware/require-auth');
const requireOrganizationMembership = require('../middleware/require-organization-membership');
const requireUserPermission = require('../middleware/require-user-permission');

const router = express.Router();

/**
 * Development-only demonstration route:
 * Tests organization-scoped event permissions.
 * Verifies that a permission in Organization A does NOT grant access to Organization B.
 */
router.get(
  '/organizations/:orgId/officer-test',
  requireAuth,
  requireOrganizationMembership({ paramName: 'orgId' }),
  requireUserPermission('organization.event_view'),
  (req, res) => {
    res.json({
      status: 'ok',
      message: 'Authorized organization permission scope verified.',
      organization: {
        id: req.currentOrganization.id,
        name: req.currentOrganization.name,
        status: req.currentOrganization.organization_status,
      },
      membership: {
        id: req.currentMembership.id,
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


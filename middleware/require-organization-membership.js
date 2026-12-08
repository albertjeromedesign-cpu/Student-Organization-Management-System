const {
  findOrganizationById,
  getUserOrganizationMembership,
} = require('../services/organization.service');
const { logAuditEvent } = require('../services/audit.service');
const { pool } = require('../config/database');
const {
  getEffectiveOrganizationPermissions,
  hasActivePresidentAuthority,
  isActiveSystemAdministrator,
} = require('../services/organization-authorization-policy');
const {
  getCurrentOrganizationYearAssignment,
} = require('../services/organization-academic-year.service');
const { sanitizeReturnUrl } = require('../utils/validation');
const { beginRequestOperation } = require('./request-performance');

/**
 * Reusable organization-scoped authorization middleware.
 * Verifies that:
 * 1. The user is authenticated.
 * 2. The organization exists and is active.
 * 3. The user has an active membership record unless the route opts into System Admin access.
 * 4. The user has an assignment in the organization's active academic year.
 */
function requireOrganizationMembership({
  paramName = 'orgId',
  allowSystemAdmin = false,
} = {}) {
  const middleware = async (req, res, next) => {
    if (!req.currentUser) {
      if (req.accepts(['html', 'json']) === 'json') {
        return res.status(401).json({ status: 'error', message: 'Authentication required.' });
      }
      const returnTo = sanitizeReturnUrl(req.originalUrl);
      return res.redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    }

    if (req.currentUser.accountStatus !== 'active') {
      res.status(403);
      if (req.accepts(['html', 'json']) === 'json') {
        return res.json({ status: 'error', message: 'An active account is required.' });
      }
      return res.renderPage('pages/403', {
        pageTitle: 'Access Denied | CSPC ORBIT',
        forbiddenTitle: 'Account Not Active',
        forbiddenMessage: 'Your account is not eligible to access organization workspaces.',
      });
    }

    const orgIdRaw = req.params[paramName];
    const orgId = Number(orgIdRaw);

    if (!Number.isInteger(orgId) || orgId <= 0) {
      res.status(404);
      if (req.accepts(['html', 'json']) === 'json') {
        return res.json({ status: 'error', message: 'Organization not found.' });
      }
      return res.renderPage('pages/404', {
        pageTitle: 'Organization Not Found | CSPC ORBIT',
        pageDescription: 'The requested organization does not exist.',
      });
    }

    try {
      const organization = await findOrganizationById(orgId);
      if (!organization) {
        res.status(404);
        if (req.accepts(['html', 'json']) === 'json') {
          return res.json({ status: 'error', message: 'Organization not found.' });
        }
        return res.renderPage('pages/404', {
          pageTitle: 'Organization Not Found | CSPC ORBIT',
          pageDescription: 'The requested organization does not exist.',
        });
      }

      if (organization.organization_status !== 'active') {
        await logAuditEvent({
          actorUserId: req.currentUser.id,
          action: 'auth.access_denied',
          targetType: 'organization',
          targetId: orgId,
          details: { reason: 'organization_inactive', status: organization.organization_status },
          ipAddress: req.ip,
        });

        res.status(403);
        if (req.accepts(['html', 'json']) === 'json') {
          return res.json({ status: 'error', message: 'Organization is not active.' });
        }
        return res.renderPage('pages/403', {
          pageTitle: 'Organization Inactive | CSPC ORBIT',
          forbiddenTitle: 'Organization Inactive',
          forbiddenMessage: 'This organization is currently inactive or pending review.',
        });
      }

      const hasSystemAdminRole = Array.isArray(req.currentUser.roles)
        && req.currentUser.roles.includes('system_admin');
      const isSystemAdmin = hasSystemAdminRole
        && await isActiveSystemAdministrator(pool, req.currentUser.id);
      if (isSystemAdmin) {
        if (!allowSystemAdmin) {
          await logAuditEvent({
            actorUserId: req.currentUser.id,
            action: 'auth.access_denied',
            targetType: 'organization',
            targetId: orgId,
            details: { reason: 'system_admin_route_not_enabled' },
            ipAddress: req.ip,
          });
          res.status(403);
          if (req.accepts(['html', 'json']) === 'json') {
            return res.json({
              status: 'error',
              message: 'System administrators cannot use organization member-only actions.',
            });
          }
          return res.renderPage('pages/403', {
            pageTitle: 'Access Denied | CSPC ORBIT',
            forbiddenTitle: 'Access Denied',
            forbiddenMessage: 'This organization action is not available to system administrators.',
          });
        }

        req.currentOrganization = organization;
        req.currentMembership = null;
        req.isPresidentAuthority = false;
        req.isSystemAdminForOrganization = true;
        req.currentOrganizationPermissions = await getEffectiveOrganizationPermissions(
          pool,
          req.currentUser.id,
          orgId
        );
        if (req.session) req.session.lastOrganizationWorkspaceId = orgId;
        return next();
      }

      const membership = await getUserOrganizationMembership(orgId, req.currentUser.id);

      if (!membership || membership.membership_status !== 'active') {
        await logAuditEvent({
          actorUserId: req.currentUser.id,
          action: 'auth.access_denied',
          targetType: 'organization',
          targetId: orgId,
          details: {
            reason: 'not_active_member',
            membershipStatus: membership ? membership.membership_status : 'none',
          },
          ipAddress: req.ip,
        });

        res.status(403);
        if (req.accepts(['html', 'json']) === 'json') {
          return res.json({
            status: 'error',
            message: 'You are not an active member of this organization.',
          });
        }
        return res.renderPage('pages/403', {
          pageTitle: 'Access Denied | CSPC ORBIT',
          forbiddenTitle: 'Access Denied',
          forbiddenMessage:
            'You do not have active membership in this organization to perform this action.',
        });
      }

      const currentYearAssignment = await getCurrentOrganizationYearAssignment(orgId, req.currentUser.id);
      if (!currentYearAssignment) {
        await logAuditEvent({
          actorUserId: req.currentUser.id,
          action: 'auth.access_denied',
          targetType: 'organization',
          targetId: orgId,
          details: { reason: 'no_current_academic_year_assignment' },
          ipAddress: req.ip,
        });

        res.status(403);
        if (req.accepts(['html', 'json']) === 'json') {
          return res.json({
            status: 'error',
            message: 'A valid assignment in the current academic year is required to access this workspace.',
          });
        }
        return res.renderPage('pages/403', {
          pageTitle: 'Access Denied | CSPC ORBIT',
          forbiddenTitle: 'Current-Year Assignment Required',
          forbiddenMessage: "You do not have a valid assignment in this organization's current academic year.",
        });
      }

      const isPresidentAuthority = await hasActivePresidentAuthority(pool, {
        userId: req.currentUser.id,
        organizationId: orgId,
        academicYearId: currentYearAssignment.academic_year_id,
      });

      // Attach verified organization context to request
      req.currentOrganization = organization;
      req.currentMembership = {
        ...membership,
        position_title: currentYearAssignment.position_title,
      };
      req.isPresidentAuthority = isPresidentAuthority;
      req.isSystemAdminForOrganization = false;
      req.currentOrganizationPermissions = await getEffectiveOrganizationPermissions(
        pool,
        req.currentUser.id,
        orgId
      );
      if (req.session) req.session.lastOrganizationWorkspaceId = orgId;
      return next();
    } catch (error) {
      return next(error);
    }
  };

  return async (req, res, next) => {
    const isDocumentsPage = req.method === 'GET'
      && /^\/organizations\/\d+\/documents\/?$/.test((req.originalUrl || '').split('?')[0]);
    if (!isDocumentsPage) return middleware(req, res, next);

    const finishDiagnostic = beginRequestOperation(req, 'organization_authorization');
    let outcome = 'success';
    try {
      return await middleware(req, res, (error) => {
        if (error) outcome = 'error';
        return next(error);
      });
    } catch (error) {
      outcome = 'error';
      return next(error);
    } finally {
      if (res.statusCode >= 400) outcome = 'error';
      finishDiagnostic(outcome);
    }
  };
}

module.exports = requireOrganizationMembership;

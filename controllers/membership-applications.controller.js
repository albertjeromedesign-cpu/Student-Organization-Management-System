const membershipApplicationService = require('../services/membership-application.service');
const { sanitizeReturnUrl } = require('../utils/validation');
const { ApplicationError } = membershipApplicationService;

async function listApplications(req, res, next) {
  try {
    const applications = await membershipApplicationService.getUserMembershipApplications(req.currentUser.id);

    res.renderPage('student/membership-applications', {
      pageTitle: 'My Membership Applications',
      activeNav: 'applications',
      extraStyles: ['/css/organization.css'],
      applications,
    });
  } catch (error) {
    next(error);
  }
}

async function processApply(req, res, next) {
  const orgId = req.params.id;
  const userId = req.currentUser.id;
  const message = req.body.message;

  try {
    const result = await membershipApplicationService.submitApplication(orgId, userId, message, { ipAddress: req.ip });

    req.session.flash = {
      type: 'success',
      message: `Your membership application to "${result.organizationName}" has been submitted successfully.`,
    };

    res.redirect(`/student/organizations/${orgId}`);
  } catch (error) {
    if (error instanceof ApplicationError) {
      req.session.flash = {
        type: 'error',
        message: error.message,
      };
      return res.redirect(`/student/organizations/${orgId}`);
    }
    next(error);
  }
}

async function processWithdraw(req, res, next) {
  const orgId = req.params.id;
  const userId = req.currentUser.id;

  try {
    const result = await membershipApplicationService.withdrawApplication(orgId, userId, { ipAddress: req.ip });

    req.session.flash = {
      type: 'info',
      message: `Your membership application to "${result.organizationName}" has been withdrawn.`,
    };

    const returnTo = sanitizeReturnUrl(
      req.body.returnTo,
      `/student/organizations/${encodeURIComponent(orgId)}`
    );
    res.redirect(returnTo);
  } catch (error) {
    if (error instanceof ApplicationError) {
      req.session.flash = {
        type: 'error',
        message: error.message,
      };
      return res.redirect(`/student/organizations/${orgId}`);
    }
    next(error);
  }
}

module.exports = {
  listApplications,
  processApply,
  processWithdraw,
};

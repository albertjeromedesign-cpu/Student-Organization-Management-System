const userService = require('../services/user.service');

function renderSettingsPage(view, pageTitle, activeNav, options = {}) {
  return (req, res, next) => res.renderPage(view, {
    pageTitle,
    activeNav,
    extraStyles: ['/css/settings-pages.css'],
    ...options,
  }, next);
}

function showPasswordSecurity(req, res, next) {
  return res.renderPage('pages/settings/password-security', {
    pageTitle: 'Password & Security',
    activeNav: 'settings-password-security',
    extraStyles: ['/css/settings-pages.css'],
    extraScripts: ['/js/auth-form.js'],
  }, next);
}

async function processPasswordChange(req, res, next) {
  try {
    await userService.changeUserPassword(req.currentUser.id, {
      currentPassword: req.body?.currentPassword,
      newPassword: req.body?.newPassword,
      confirmPassword: req.body?.confirmPassword,
    }, { ipAddress: req.ip });
    req.session.flash = {
      type: 'success',
      message: 'Your password has been updated.',
    };
  } catch (error) {
    if (!(error instanceof userService.PasswordChangeError)) {
      return next(error);
    }
    req.session.flash = {
      type: 'error',
      message: error.message,
    };
  }

  return res.redirect('/account/password-security');
}

module.exports = {
  showPasswordSecurity,
  processPasswordChange,
  showHelpSupport: renderSettingsPage(
    'pages/settings/help-support',
    'Help & Support',
    'settings-help-support'
  ),
  showPrivacyPolicyTerms: renderSettingsPage(
    'pages/settings/privacy-policy-terms',
    'Privacy Policy & Terms',
    'settings-privacy-policy'
  ),
};

function renderBlankSettingsPage(pageTitle, activeNav) {
  return (req, res, next) => res.renderPage('pages/blank', { pageTitle, activeNav }, next);
}

module.exports = {
  showPasswordSecurity: renderBlankSettingsPage('Password & Security', 'settings-password-security'),
  showHelpSupport: renderBlankSettingsPage('Help & Support', 'settings-help-support'),
  showPrivacyPolicyTerms: renderBlankSettingsPage('Privacy Policy & Terms', 'settings-privacy-policy'),
};

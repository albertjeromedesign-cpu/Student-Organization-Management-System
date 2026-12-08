const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const express = require('express');
const request = require('supertest');
const accountRoutes = require('../routes/account.routes');
const renderPage = require('../middleware/render-page');

const root = path.join(__dirname, '..');
const headerFile = path.join(root, 'views', 'partials', 'header.ejs');

test('authenticated profile dropdown shows user identity and exact destinations', async () => {
  const header = await ejs.renderFile(headerFile, {
    currentUser: {
      id: 8,
      firstName: 'Avery',
      lastName: 'Student',
      username: 'avery.student',
      profilePhotoUrl: '/account/profile-photo/avatar.png',
      roles: ['student'],
      permissions: [],
      accountStatus: 'active',
    },
    activeNav: 'profile',
    currentPath: '/student/profile',
    csrfToken: 'test-token',
  });
  const menu = header.match(/<details class="site-nav__settings-details" open>([\s\S]*?)<\/details>/)?.[1];

  assert.ok(menu, 'authenticated navigation should render the settings dropdown');
  assert.match(header, /data-site-profile-slot hidden>[\s\S]*?site-header__profile-list/);
  assert.match(menu, /<summary[^>]*aria-label="Settings"[^>]*>[\s\S]*?site-nav__profile-avatar[\s\S]*?avatar\.png[\s\S]*?<\/summary>/);
  assert.match(menu, /class="site-nav__settings-identity"[\s\S]*?data-profile-photo-image src="\/account\/profile-photo\/avatar\.png"[\s\S]*?<strong>Avery Student<\/strong>[\s\S]*?<span>Student<\/span>/);
  assert.doesNotMatch(menu.match(/<summary[\s\S]*?<\/summary>/)?.[0] || '', /Profile|Avery|Student|avery\.student/);
  assert.match(menu, />ACCOUNT<\/h2>/);
  assert.match(menu, />SUPPORT &amp; INFORMATION<\/h2>/);
  for (const [href, label] of [
    ['/student/profile', 'Personal Information'],
    ['/account/password-security', 'Password &amp; Security'],
    ['/account/help-support', 'Help &amp; Support'],
    ['/account/privacy-policy-terms', 'Privacy Policy &amp; Terms'],
  ]) {
    assert.match(menu, new RegExp(`href="${href}"[\\s\\S]*?${label}`));
  }
  assert.doesNotMatch(menu, /site-nav__settings-description|View and update your account details|Change your password and secure your account|Find assistance and report problems with ORBIT|Read the application's privacy and usage policies/);
  assert.equal((menu.match(/<a class="site-nav__settings-link site-nav__link"/g) || []).length, 4);
  assert.match(menu, /<\/section>\s*<form action="\/logout" method="POST" class="site-nav__settings-logout-form">\s*<input type="hidden" name="_csrf" value="test-token">\s*<button type="submit" class="site-nav__settings-link site-nav__link site-nav__settings-logout">[\s\S]*?data-lucide="log-out"[\s\S]*?<span class="site-nav__settings-title">Sign Out<\/span>\s*<\/button>\s*<\/form>\s*<\/div>/);
  assert.equal((menu.match(/action="\/logout"/g) || []).length, 1);
  assert.match(header, /<li class="site-nav__theme-item">/);
});

test('mobile profile dropdown uses real member identity and avatar initials when no image is set', async () => {
  const header = await ejs.renderFile(headerFile, {
    currentUser: {
      firstName: 'Alex',
      middleName: 'Jordan',
      lastName: 'Officer',
      username: 'alex.officer',
      roles: ['organization_member'],
      permissions: [],
    },
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    csrfToken: 'test-token',
  });
  const menu = header.match(/<div class="site-nav__workspace-menu site-nav__group-menu site-nav__settings-menu"[\s\S]*?<\/div>\s*<\/details>/)?.[0];

  assert.ok(menu);
  assert.match(menu, /site-nav__settings-identity-avatar" aria-hidden="true">\s*<span>AO<\/span>/);
  assert.match(menu, /<strong>Alex Jordan Officer<\/strong>[\s\S]*?<span>Organization Member<\/span>/);
  assert.match(menu, /action="\/logout" method="POST" class="site-nav__settings-logout-form"/);
  assert.doesNotMatch(header.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0] || '', /Sign Out/);
});

test('guest navigation retains theme controls and has no settings dropdown', async () => {
  const header = await ejs.renderFile(headerFile, { currentPath: '/', activeNav: 'home' });

  assert.doesNotMatch(header, /site-nav__settings-details|Personal Information|Password &amp; Security/);
  assert.match(header, /data-theme-choice="light"/);
  assert.match(header, /data-theme-choice="dark"/);
  assert.match(header, /data-theme-choice="system"/);
  assert.match(header, /data-nav="signin"/);
  assert.match(header, /data-nav="register"/);
  assert.doesNotMatch(header, /action="\/logout"|Sign Out/);
});

test('settings destinations require authentication and render their pages with global navigation', async () => {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  app.use(renderPage);
  app.use((req, res, next) => {
    if (req.get('x-test-user') === 'authenticated') {
      req.currentUser = {
        id: 8,
        firstName: 'Avery',
        lastName: 'Student',
        roles: ['student'],
        permissions: [],
        accountStatus: 'active',
      };
      res.locals.currentUser = req.currentUser;
      res.locals.csrfToken = 'test-token';
    }
    next();
  });
  app.use('/account', accountRoutes);

  const destinations = [
    ['/account/password-security', 'Password & Security', 'settings-password-security'],
    ['/account/help-support', 'Help & Support', 'settings-help-support'],
    ['/account/privacy-policy-terms', 'Privacy Policy & Terms', 'settings-privacy-policy'],
  ];

  for (const [url, title, activeNav] of destinations) {
    await request(app).get(url).expect(302).expect('Location', `/login?returnTo=${encodeURIComponent(url)}`);
    const response = await request(app)
      .get(url)
      .set('x-test-user', 'authenticated')
      .expect(200);
    const escapedTitle = title.replace(/&/g, '&amp;');
    assert.match(response.text, new RegExp(`<title>${escapedTitle}</title>`));
    assert.match(response.text, /<nav id="site-nav"[^>]*aria-label="Primary"/);
    assert.match(response.text, /<details class="site-nav__settings-details" open>/);
    assert.match(response.text, new RegExp(`data-nav="${activeNav}" aria-current="page"`));
    assert.match(response.text, /data-theme-choice="light"/);
    assert.match(response.text, /data-theme-choice="dark"/);
    assert.match(response.text, /data-theme-choice="system"/);
    assert.match(response.text, /<main id="main-content"[^>]*>[\s\S]+<\/main>/);
    assert.match(response.text, /class="site-nav__settings-logout-form"/);
  }

  const passwordPage = (await request(app)
    .get('/account/password-security')
    .set('x-test-user', 'authenticated')).text;
  assert.match(passwordPage, /action="\/account\/password-security" method="POST"/);
  assert.match(passwordPage, /name="currentPassword"/);
  assert.match(passwordPage, /name="newPassword"/);
  assert.match(passwordPage, /name="confirmPassword"/);
  assert.match(passwordPage, /data-password-toggle/);
  assert.match(passwordPage, /8–128 characters, including at least one letter and one number/);
  assert.match(passwordPage, /Update Password/);

  const helpPage = (await request(app)
    .get('/account/help-support')
    .set('x-test-user', 'authenticated')).text;
  assert.match(helpPage, /How do I join an organization\?/);
  assert.match(helpPage, /How do I register for an event\?/);
  assert.match(helpPage, /Why can’t I edit my event\?/);
  assert.match(helpPage, /How do I update my profile\?/);
  assert.equal((helpPage.match(/<details class="settings-accordion">/g) || []).length, 6);
  assert.match(helpPage, /Report a Problem/);
  assert.doesNotMatch(helpPage, /<button[^>]*>[^<]*(?:Report|Submit)/);
  assert.match(helpPage, /href="#faq-account"/);
  assert.match(helpPage, /href="#faq-organization"/);
  assert.match(helpPage, /href="#faq-events"/);

  const privacyPage = (await request(app)
    .get('/account/privacy-policy-terms')
    .set('x-test-user', 'authenticated')).text;
  for (const section of [
    'Information Collected',
    'How Information Is Used',
    'Data Access and Protection',
    'Data Retention',
    'User Privacy Rights',
    'Acceptable System Use',
    'Account Responsibilities',
    'Organization and Event Information',
    'Prohibited Activities',
    'Changes to the Terms',
  ]) {
    assert.match(privacyPage, new RegExp(section));
  }
  assert.match(privacyPage, /awaiting official CSPC approval/i);
  assert.match(privacyPage, /No effective or last-updated date has been assigned/);
  assert.equal((privacyPage.match(/<details class="settings-accordion">/g) || []).length, 10);
});

test('settings dropdown styles support keyboard focus and compact responsive navigation', async () => {
  const components = require('node:fs').readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const responsive = require('node:fs').readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');

  assert.doesNotMatch(components, /\.site-nav__settings-trigger:hover/);
  assert.doesNotMatch(components, /\.site-nav__settings-details\[open\]\s*>\s*\.site-nav__settings-trigger/);
  assert.doesNotMatch(components, /\.site-nav__settings-trigger:active/);
  assert.match(components, /\.site-nav__settings-trigger:focus-visible,\s*\.site-nav__settings-link:focus-visible/);
  assert.match(components, /\.site-nav__settings-details:not\(\[open\]\) > \.site-nav__settings-menu\s*\{\s*display:\s*none;/);
  assert.match(components, /\.site-nav__settings-menu \.site-nav__settings-link\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/);
  assert.match(components, /\.site-nav__settings-identity\s*\{\s*display:\s*none;/);
  assert.match(components, /\.site-nav__settings-logout-form\s*\{[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.match(responsive, /@media \(max-width: 1024px\)[\s\S]*?\.site-nav__settings-trigger\s*\{[^}]*width:\s*48px;[^}]*min-height:\s*48px;[^}]*padding:\s*0;/);
  assert.match(responsive, /\.site-header__profile \.site-header__profile-list\s*\{[^}]*flex-direction:\s*row;[^}]*align-items:\s*center;[^}]*padding:\s*0;/);
  assert.match(responsive, /\.site-nav__workspace-menu:not\(\.site-nav__settings-menu\)\s*\{[^}]*position:\s*static;[^}]*width:\s*100%;/);
  assert.match(responsive, /\.site-header__profile \.site-nav__settings-menu\s*\{[^}]*position:\s*absolute;[^}]*background-color:\s*color-mix\(in srgb, var\(--color-surface\) 72%, transparent\);[^}]*backdrop-filter:\s*blur\(16px\);/);
  assert.match(responsive, /\.site-header__profile \.site-nav__settings-menu\s*\{[^}]*top:\s*calc\(100% \+ 8px\);[^}]*right:\s*0;[^}]*width:\s*min\(16rem,[^}]*transform-origin:\s*top right;/);
  assert.match(responsive, /width:\s*min\(16rem,\s*calc\(100vw - var\(--gutter\) - var\(--gutter\) - var\(--gutter\)\)\);/);
  assert.match(responsive, /\.site-header__profile \.site-nav__settings-trigger:focus-visible\s*\{\s*outline:\s*none;/);
  assert.match(responsive, /\.site-header__profile \.site-nav__settings-trigger:focus-visible \.site-nav__profile-avatar\s*\{[^}]*outline:\s*3px solid var\(--color-brand-focus\);/);
  assert.match(responsive, /\.site-header__profile \.site-nav__settings-identity\s*\{\s*display:\s*flex;[^}]*min-width:\s*0;[^}]*align-items:\s*center;/);
});

test('settings pages use theme tokens and stack their support cards on tablet and mobile', () => {
  const styles = require('node:fs').readFileSync(path.join(root, 'public', 'css', 'settings-pages.css'), 'utf8');

  assert.match(styles, /color:\s*var\(--color-brand\)/);
  assert.match(styles, /background:\s*var\(--color-surface\)/);
  assert.match(styles, /@media \(max-width: 900px\)[\s\S]*?\.settings-support-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/);
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*?\.settings-page__actions,\s*\.settings-page__actions \.button\s*\{\s*width:\s*100%;/);
  assert.match(styles, /\.settings-accordion summary:focus-visible/);
});

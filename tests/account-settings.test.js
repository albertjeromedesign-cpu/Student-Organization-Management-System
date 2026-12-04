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

test('authenticated main navigation uses an avatar-only settings dropdown with exact destinations', async () => {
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
  assert.match(menu, /<summary[^>]*aria-label="Settings"[^>]*>[\s\S]*?site-nav__profile-avatar[\s\S]*?avatar\.png[\s\S]*?<\/summary>/);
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

test('settings destinations require authentication and render the shared blank page with global navigation', async () => {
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
    assert.match(response.text, /<main id="main-content"[^>]*>\s*<\/main>/);
  }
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
  assert.match(components, /\.site-nav__settings-logout-form\s*\{[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.match(responsive, /@media \(max-width: 1024px\)[\s\S]*?\.site-nav__settings-trigger\s*\{[^}]*width:\s*48px;[^}]*min-height:\s*48px;/);
  assert.match(responsive, /\.site-nav__workspace-menu\s*\{[^}]*position:\s*static;[^}]*width:\s*100%;/);
  assert.match(responsive, /\.site-nav__settings-menu\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/);
});

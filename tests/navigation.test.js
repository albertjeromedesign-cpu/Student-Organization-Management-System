const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const path = require('node:path');
const vm = require('node:vm');
const ejs = require('ejs');
const request = require('supertest');
const express = require('express');
const { pool } = require('../config/database');
const app = require('../app');
const organizationWorkspaceRouter = require('../routes/organization-workspace.routes');
const studentRouter = require('../routes/student.routes');
const notificationRouter = require('../routes/notifications.routes');
const organizationsController = require('../controllers/organizations.controller');
const renderPage = require('../middleware/render-page');
const { resolveActiveNav } = require('../utils/navigation');
const { baseLocals: organizationWorkspaceLocals } = require('../utils/organization-workspace-locals');
const auditService = require('../services/audit.service');
const attachWorkspaceNavigation = require('../middleware/attach-workspace-navigation');

const root = path.join(__dirname, '..');

function assertMainNavigationItemsAreIconless(html) {
  const navigation = html.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(navigation, 'expected the primary navigation to render');

  const mainLinks = Array.from(
    navigation.matchAll(/<a\b[^>]*data-nav="(?:organizations|activities|dashboard|admin-dashboard)"[^>]*>[\s\S]*?<\/a>/g),
    (match) => match[0]
  );
  for (const link of mainLinks) {
    assert.doesNotMatch(link, /site-nav__link--iconless|<i\b|<svg\b|data-lucide=/);
    assert.match(link, />\s*(?:Organizations|Events &amp; Activities|Dashboard|Admin Dashboard)<\/a>/);
  }

  const myActivity = Array.from(
    navigation.matchAll(/<summary\b[^>]*site-nav__workspace-trigger[^>]*>[\s\S]*?<\/summary>/g),
    (match) => match[0]
  ).find((summary) => /My activity/.test(summary));
  if (myActivity) {
    assert.doesNotMatch(myActivity, /site-nav__link--iconless|<i\b|<svg\b|data-lucide=/);
    assert.match(myActivity, />My activity<\/summary>/);
  }
}

test('navigation active states follow routes for all portal roles', () => {
  const routeStates = [
    ['/admin', 'admin-dashboard'],
    ['/admin/organization-academic-years', 'admin-organizations'],
    ['/admin/organizations/4/academic-years/12', 'admin-organizations'],
    ['/admin/organizations/create', 'admin-organizations'],
    ['/admin/organizations/4', 'admin-organizations'],
    ['/admin/users/4', 'admin-users'],
    ['/ssc', null],
    ['/ssc/dashboard', null],
    ['/ssc/calendar', null],
    ['/student/dashboard', 'dashboard'],
    ['/student/activities/2', 'activities'],
    ['/student/organizations/3', 'organizations'],
    ['/student/organizations/3/members/12', 'organizations'],
    ['/student/participation', 'participation'],
    ['/student/membership-applications', 'membership-applications'],
    ['/student/notifications/5', 'notifications'],
    ['/notifications', 'notifications'],
    ['/notifications/5', 'notifications'],
    ['/student/profile', 'profile'],
    ['/account', null],
    ['/organizations/7/workspace', 'workspace-workspace'],
    ['/organizations/7/posts', 'workspace-posts'],
    ['/organizations/7/calendar?month=2026-06', 'workspace-calendar'],
    ['/organizations/7/events', 'workspace-events'],
    ['/organizations/7/events?section=drafts', 'workspace-event-drafts'],
    ['/organizations/7/events?section=registrations', 'workspace-event-registrations'],
    ['/organizations/7/events/new', 'workspace-event-create'],
    ['/organizations/7/events/8/registrations', 'workspace-event-registrations'],
    ['/organizations/7/events/8/edit', 'workspace-events'],
    ['/organizations/7/minutes/new', 'workspace-minutes'],
    ['/organizations/9/workspace', 'workspace-workspace'],
    ['/organizations/9/members', 'workspace-members'],
    ['/organizations/9/applications', 'workspace-applications'],
    ['/organizations/9/applications/42/review', 'workspace-applications'],
    ['/organizations/9/events/3/edit', 'workspace-events'],
    ['/organizations/9/documents/3/download', 'workspace-documents'],
  ];

  for (const [pathname, expected] of routeStates) {
    assert.equal(resolveActiveNav(pathname), expected, pathname);
  }
  assert.equal(resolveActiveNav('/organizations/7/settings'), null);
  assert.equal(resolveActiveNav('/unknown'), null);
});

test('workspace navigation follows the current academic-year assignment on every request', async (t) => {
  let activeYearId = 2026;
  const assignments = [{
    organizationId: 7,
    academicYearId: 2026,
    userId: 44,
    positionId: 3,
    positionIsActive: 1,
  }];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      const userId = Number(params[params.length - 1]);
      const organizationIds = params.slice(0, -1).map(Number);
      return [assignments
        .filter((assignment) =>
          organizationIds.includes(assignment.organizationId)
          && assignment.academicYearId === activeYearId
          && assignment.userId === userId
          && assignment.positionIsActive === 1
        )
        .map((assignment) => ({
          organization_id: assignment.organizationId,
          id: 1,
          academic_year_id: assignment.academicYearId,
          position_id: assignment.positionId,
          position_title: 'Officer',
          position_is_active: assignment.positionIsActive,
        }))];
    }
    return [[]];
  });

  const header = path.join(root, 'views', 'partials', 'header.ejs');
  const user = {
    id: 44,
    accountStatus: 'active',
    roles: ['student', 'organization_member'],
    permissions: [],
    memberships: [{
      organization_id: 7,
      organization_name: 'Student Council',
      membership_role: 'officer',
      membership_status: 'active',
      organization_status: 'active',
    }],
  };
  const renderWorkspaceLink = async (currentUser = user) => {
    const req = { currentUser, method: 'GET' };
    const res = { locals: {} };
    let middlewareError;
    await attachWorkspaceNavigation(req, res, (error) => { middlewareError = error; });
    if (middlewareError) throw middlewareError;
    return ejs.renderFile(header, {
      currentUser,
      ...res.locals,
      activeNav: 'dashboard',
      currentPath: '/student/dashboard',
      csrfToken: 'test-token',
    });
  };

  assert.match(await renderWorkspaceLink(), /href="\/organizations\/7\/workspace"/);

  activeYearId = 2027;
  assert.doesNotMatch(await renderWorkspaceLink(), /site-nav__organization-link/);

  assignments.push({
    organizationId: 7,
    academicYearId: 2027,
    userId: 44,
    positionId: 4,
    positionIsActive: 1,
  });
  assert.match(await renderWorkspaceLink(), /href="\/organizations\/7\/workspace"/);

  const unassignedUser = {
    ...user,
    id: 55,
  };
  assert.doesNotMatch(await renderWorkspaceLink(unassignedUser), /site-nav__organization-link/);
});

test('workspace assignments are loaded in one query for all active memberships', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    calls.push({ sql, params });
    return [[
      { organization_id: 7 },
      { organization_id: 9 },
    ]];
  });
  const req = {
    method: 'GET',
    currentUser: {
      id: 44,
      accountStatus: 'active',
      roles: ['organization_member'],
      memberships: [
        { organization_id: 7, membership_status: 'active', organization_status: 'active' },
        { organization_id: 8, membership_status: 'inactive', organization_status: 'active' },
        { organization_id: 9, membership_status: 'active', organization_status: 'active' },
      ],
    },
  };
  const res = { locals: {} };

  await attachWorkspaceNavigation(req, res, (error) => {
    if (error) throw error;
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, [7, 9, 44]);
  assert.deepEqual(
    res.locals.workspaceMemberships.map((membership) => membership.organization_id),
    [7, 9]
  );
  assert.match(calls[0].sql, /HAVING COUNT\(\*\) = 1/);
  assert.match(calls[0].sql, /p\.is_active = 1/);
});

test('shared system type branding stays compact and on one line responsively', async () => {
  const brand = fs.readFileSync(path.join(root, 'views', 'partials', 'logo-branded.ejs'), 'utf8');
  const header = fs.readFileSync(path.join(root, 'views', 'partials', 'header.ejs'), 'utf8');
  const footer = fs.readFileSync(path.join(root, 'views', 'partials', 'footer.ejs'), 'utf8');
  const login = fs.readFileSync(path.join(root, 'views', 'pages', 'auth', 'login.ejs'), 'utf8');
  const register = fs.readFileSync(path.join(root, 'views', 'pages', 'auth', 'register.ejs'), 'utf8');
  const head = fs.readFileSync(path.join(root, 'views', 'partials', 'head.ejs'), 'utf8');
  const componentCss = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const brandPath = path.join(root, 'views', 'partials', 'logo-branded.ejs');

  assert.match(brand, /<span class="brand__subtitle">Student Organization Management System<\/span>/);
  assert.match(brand, /<span class="brand__subtitle brand__subtitle--mobile">CSPC Student Organizations<\/span>/);
  assert.doesNotMatch(brand, /ssc-logo/i);
  assert.doesNotMatch(brand, /logo-mark|orbitLogo/);
  for (const template of [header, footer, login, register]) {
    assert.match(template, /include\(['"][^'"]*logo-branded/);
  }
  const sharedBrand = await ejs.renderFile(brandPath, {});
  for (const filename of ['orbit-logo-light.png', 'orbit-logo-dark.png']) {
    assert.ok(fs.existsSync(path.join(root, 'public', 'images', filename)), `${filename} exists`);
    assert.ok(sharedBrand.includes(`src="/images/${filename}"`), `${filename} is used by the shared brand`);
  }
  assert.match(sharedBrand, /brand__orbit-logo--light" src="\/images\/orbit-logo-light\.png" width="40" height="40"/);
  assert.match(sharedBrand, /brand__orbit-logo--dark" src="\/images\/orbit-logo-dark\.png" width="40" height="40"/);
  assert.doesNotMatch(componentCss, /\.logo-mark/);
  assert.match(componentCss, /html\[data-theme="light"\] \.brand__orbit-logo--light/);
  assert.match(componentCss, /html\[data-theme="dark"\] \.brand__orbit-logo--dark/);
  assert.match(componentCss, /\.brand__orbit-logo\s*\{[^}]*width:\s*40px;[^}]*height:\s*40px;[^}]*object-fit:\s*contain;/);
  assert.match(componentCss, /\.brand__subtitle\s*\{[^}]*font-size:\s*9px;[^}]*line-height:\s*1\.1;[^}]*white-space:\s*nowrap;/);
  assert.match(componentCss, /\.brand__subtitle--mobile\s*\{\s*display:\s*none;/);
  assert.match(componentCss, /\.theme-selector__label--mobile\s*\{\s*display:\s*none;/);
  assert.match(responsiveCss, /\.site-header__bar > \.brand \.brand__subtitle--mobile\s*\{\s*display:\s*block;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/);
  assert.match(responsiveCss, /\.brand__text\s*\{\s*max-width:\s*none;/);
  assert.doesNotMatch(responsiveCss, /\.site-header__bar \.brand__subtitle\s*\{\s*display:\s*none;/);
  assert.doesNotMatch(responsiveCss, /^\s*\.brand__subtitle\s*\{\s*display:\s*none;/m);
  assert.ok(head.indexOf('/js/theme-init.js') < head.indexOf('/css/components.css'));
});

test('mobile navbar keeps the hamburger, centered brand, and profile avatar in separate grid areas', async () => {
  const header = await ejs.renderFile(path.join(root, 'views', 'partials', 'header.ejs'), {
    currentUser: {
      accountStatus: 'active',
      firstName: 'Test',
      lastName: 'User',
      roles: ['student'],
      permissions: [],
    },
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    csrfToken: 'test-token',
  });
  const navbar = header.match(/<div class="site-header__bar">([\s\S]*?)<\/div>\s*<\/div>\s*<\/header>/)?.[1];
  const navigation = header.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');

  assert.ok(navbar);
  assert.ok(navigation);
  assert.match(responsiveCss, /grid-template-columns:\s*48px minmax\(0,\s*1fr\) 48px;[\s\S]*?grid-template-areas:\s*"menu brand profile"/);
  assert.match(responsiveCss, /\.site-header__bar > \.nav-toggle\s*\{[^}]*grid-area:\s*menu;/);
  assert.match(responsiveCss, /\.site-header__bar > \.brand\s*\{[^}]*grid-area:\s*brand;[^}]*width:\s*100%;[^}]*min-width:\s*0;/);
  assert.match(responsiveCss, /\.site-header__profile\s*\{[^}]*grid-area:\s*profile;[^}]*justify-self:\s*end;/);
  assert.match(navbar, /data-nav="dashboard" aria-current="page"/);
  assert.match(header, /brand__subtitle brand__subtitle--mobile">CSPC Student Organizations/);
  assert.doesNotMatch(navigation, /site-nav__profile-avatar|site-nav__settings-item/);
  assert.match(header, /site-header__profile[\s\S]*?site-nav__profile-avatar/);
});

test('shared shell and mobile navigation use full-width unified surfaces', () => {
  const baseCss = fs.readFileSync(path.join(root, 'public', 'css', 'base.css'), 'utf8');
  const layoutCss = fs.readFileSync(path.join(root, 'public', 'css', 'layout.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(root, 'public', 'css', 'themes.css'), 'utf8');
  const componentCss = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');

  assert.match(baseCss, /body\s*\{[^}]*width:\s*100%;[^}]*background:\s*var\(--color-page\);/);
  assert.match(layoutCss, /\.site-header\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;[^}]*width:\s*100%;[^}]*backdrop-filter:\s*blur/);
  assert.match(responsiveCss, /body\.has-mobile-navigation-open::before\s*\{[^}]*position:\s*fixed;[^}]*background:\s*rgb\(2 6 23 \/ 80%\);[^}]*backdrop-filter:\s*blur/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open\s*\{[^}]*position:\s*fixed;[^}]*top:\s*var\(--header-height\);[^}]*bottom:\s*0;[^}]*background-color:\s*var\(--color-surface\);/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open\s*\{[^}]*overflow-x:\s*hidden;[^}]*overflow-y:\s*auto;/);
  assert.match(responsiveCss, /\.site-header\.is-menu-open \.site-header__bar > \.site-nav\.is-open\s*\{[^}]*display:\s*flex;[^}]*height:\s*calc\(100dvh - var\(--header-height\)\);[^}]*max-height:\s*none;/);
  assert.doesNotMatch(responsiveCss, /site-nav__mobile-header|site-nav__mobile-close/);
  assert.doesNotMatch(componentCss + responsiveCss, /site-nav__mobile-section-label/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open > \.site-nav__list\s*\{\s*flex:\s*1 0 auto;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item\s*\{[^}]*margin-top:\s*auto;/);
  assert.doesNotMatch(componentCss + responsiveCss, /site-nav__mobile-logout/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__link\[aria-current="page"\][\s\S]*?\{\s*border:\s*0;[^}]*background:\s*var\(--color-brand-soft\);[^}]*border-radius:\s*12px;[^}]*color:\s*var\(--color-brand\);/);
  assert.match(responsiveCss, /html\[data-theme="dark"\] \.site-header__bar > \.site-nav\.is-open \.site-nav__link\[aria-current="page"\][\s\S]*?\{\s*background:\s*rgb\(59 130 246 \/ 15%\);[^}]*color:\s*#60a5fa;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__list > li > \.site-nav__link,[\s\S]*?min-height:\s*44px;[^}]*gap:\s*8px;[^}]*padding:\s*8px 12px;[^}]*color:\s*var\(--color-text\);/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__options\s*\{[^}]*min-width:\s*0;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__option\s*\{[^}]*min-width:\s*0;[^}]*padding-inline:\s*4px;/);
  assert.match(responsiveCss, /padding:\s*12px[\s\S]{0,160}?max\(16px,\s*env\(safe-area-inset-bottom\)\)[\s\S]{0,100}?overflow-y:\s*auto;/);
  assert.match(responsiveCss, /\.site-header__profile \.site-nav__settings-identity\s*\{\s*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*10px;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__label--mobile\s*\{[^}]*position:\s*static;[^}]*width:\s*auto;[^}]*height:\s*auto;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__list > li > \.site-nav__link,[\s\S]*?\{\s*display:\s*flex;[^}]*background:\s*transparent;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__link--cta\s*\{[^}]*width:\s*100%;|\.site-nav__link--cta\s*\{[^}]*background:\s*var\(--color-action-primary\)/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item\s*\{[^}]*border-top:\s*1px solid/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__options\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;/);
  assert.match(themeCss, /html\[data-theme="dark"\] \.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__option\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--color-surface-secondary\);[^}]*box-shadow:\s*none;/);
  assert.match(componentCss, /\.site-header__profile \.site-nav__settings-menu\s*\{[^}]*border:\s*0;[^}]*background:\s*var\(--color-header-surface\);[^}]*transform-origin:\s*top right;/);
});

test('organization proposal detail route has been removed', async () => {
  const proposalRoutes = organizationWorkspaceRouter.stack
    .filter((layer) => layer.route && String(layer.route.path).includes('proposals'))
    .map((layer) => layer.route.path);
  assert.deepEqual(proposalRoutes, []);
});

test('ICTU recovery navigation is active and visible only to authorized System Admins', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const authorizedHtml = await ejs.renderFile(file, {
    currentUser: {
      id: 9,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.user_manage'],
      memberships: [],
    },
    workspaceMemberships: [],
    activeNav: resolveActiveNav('/admin/account-recovery/1'),
    currentPath: '/admin/account-recovery/1',
    csrfToken: 'test-token',
  });

  assert.equal(resolveActiveNav('/admin/account-recovery'), 'admin-account-recovery');
  assert.match(authorizedHtml, /<details class="site-nav__group-details" open>[\s\S]*?<summary class="site-nav__link site-nav__workspace-trigger is-active">Administration/);
  assert.match(authorizedHtml, /href="\/admin\/account-recovery" data-nav="admin-account-recovery" aria-current="page">[\s\S]*?ICTU Recovery Requests<\/a>/);
  assert.match(authorizedHtml, /data-lucide="lock-keyhole"/);

  for (const user of [
    { roles: ['system_admin'], permissions: ['system.audit_view'] },
    { roles: ['organization_member'], permissions: ['system.user_manage'] },
  ]) {
    const unauthorizedHtml = await ejs.renderFile(file, {
      currentUser: { ...user, accountStatus: 'active', memberships: [] },
      workspaceMemberships: [],
      activeNav: resolveActiveNav('/admin/account-recovery'),
      currentPath: '/admin/account-recovery',
      csrfToken: 'test-token',
    });
    assert.doesNotMatch(unauthorizedHtml, /href="\/admin\/account-recovery"/);
  }
});

test('primary navigation exposes role-appropriate destinations and route state', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const adminHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['system_admin'],
      permissions: ['system.user_manage', 'system.permission_manage'],
      memberships: [],
    },
    activeNav: resolveActiveNav('/admin'),
    currentPath: '/admin',
    csrfToken: 'test-token',
  });
  const adminHomeHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['system_admin'],
      permissions: [
        'system.user_manage',
        'system.organization_manage',
        'system.audit_view',
        'system.permission_manage',
      ],
      memberships: [],
    },
    activeNav: 'home',
    currentPath: '/',
    csrfToken: 'test-token',
  });
  const adminAuditHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['system_admin'],
      permissions: ['system.audit_view'],
      memberships: [],
    },
    activeNav: resolveActiveNav('/admin/audit-logs'),
    currentPath: '/admin/audit-logs',
    csrfToken: 'test-token',
  });
  const nonAdminAuditHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['organization_member'],
      permissions: ['system.audit_view'],
      memberships: [],
    },
    activeNav: null,
    currentPath: '/',
    csrfToken: 'test-token',
  });
  const organizationAdminHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
      memberships: [],
    },
    activeNav: resolveActiveNav('/admin/organization-academic-years'),
    currentPath: '/admin/organization-academic-years',
    csrfToken: 'test-token',
  });
  const adminActivitiesHtml = await ejs.renderFile(file, {
    currentUser: {
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
      memberships: [],
    },
    activeNav: resolveActiveNav('/student/activities'),
    currentPath: '/student/activities',
    csrfToken: 'test-token',
  });
  const dashboardHtml = await ejs.renderFile(path.join(root, 'views', 'admin', 'dashboard.ejs'), {
    stats: { userCount: 10, orgCount: 7, eventCount: 12 },
    departments: [],
    recentAuditLogs: [],
    canViewUserAdministration: false,
    canManageOrganizations: true,
    canViewAuditLogs: true,
  });

  const studentHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [{
        organization_id: 9, membership_role: 'member', organization_name: 'College Student Council',
        membership_status: 'active', organization_status: 'active',
        logo_path: '/uploads/organizations/council-logo.png',
      }],
    },
    workspaceMemberships: [{
      organization_id: 9, membership_role: 'member', organization_name: 'College Student Council',
      membership_status: 'active', organization_status: 'active',
      logo_path: '/uploads/organizations/council-logo.png',
    }],
    activeNav: resolveActiveNav('/student/activities'),
    currentPath: '/student/activities',
    csrfToken: 'test-token',
  });
  const sscHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['organization_member'],
      permissions: ['organization.event_review'],
      memberships: [],
    },
    activeNav: null,
    currentPath: '/',
    csrfToken: 'test-token',
  });
  const officerHomeHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['organization_member'],
      permissions: [],
      memberships: [{
        organization_id: 4,
        membership_role: 'officer',
        organization_name: 'Supreme Student Council',
        membership_status: 'active',
        organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 4, membership_role: 'officer', organization_name: 'Supreme Student Council',
      membership_status: 'active', organization_status: 'active',
    }],
    activeNav: 'home',
    currentPath: '/',
    csrfToken: 'test-token',
  });
  const sscWorkspaceRouteHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['organization_member'],
      permissions: [],
      memberships: [
        {
          organization_id: 4,
          membership_role: 'officer',
          organization_name: 'Supreme Student Council',
          logo_path: '/uploads/organizations/ssc-logo.png',
          membership_status: 'active',
          organization_status: 'active',
        },
        {
          organization_id: 9,
          membership_role: 'officer',
          organization_name: 'College Student Council',
          logo_path: '/uploads/organizations/csc-logo.png',
          membership_status: 'active',
          organization_status: 'active',
        },
      ],
    },
    workspaceMemberships: [
      {
        organization_id: 4, membership_role: 'officer', organization_name: 'Supreme Student Council',
        logo_path: '/uploads/organizations/ssc-logo.png', membership_status: 'active', organization_status: 'active',
      },
      {
        organization_id: 9, membership_role: 'officer', organization_name: 'College Student Council',
        logo_path: '/uploads/organizations/csc-logo.png', membership_status: 'active', organization_status: 'active',
      },
    ],
    activeNav: null,
    currentPath: '/organizations/4/workspace',
    workspaceReturnId: 4,
    csrfToken: 'test-token',
  });
  const sscStudentWorkspaceHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student', 'organization_member'],
      permissions: [],
      memberships: [{
        organization_id: 4,
        membership_role: 'officer',
        organization_name: 'Supreme Student Council',
        membership_status: 'active',
        organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 4, membership_role: 'officer', organization_name: 'Supreme Student Council',
      membership_status: 'active', organization_status: 'active',
    }],
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    workspaceReturnId: 4,
    csrfToken: 'test-token',
  });
  const collegeCouncilStudentWorkspaceHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student', 'college_council'],
      permissions: [],
      memberships: [{
        organization_id: 9,
        membership_role: 'officer',
        organization_name: 'College of Computer Studies Student Council',
        membership_status: 'active',
        organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 9, membership_role: 'officer',
      organization_name: 'College of Computer Studies Student Council',
      membership_status: 'active', organization_status: 'active',
    }],
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    workspaceReturnId: 9,
    csrfToken: 'test-token',
  });
  const governorHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['college_council'],
      permissions: [],
      memberships: [{
        organization_id: 9, membership_role: 'officer', organization_name: 'College Student Council',
        membership_status: 'active', organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 9, membership_role: 'officer', organization_name: 'College Student Council',
      membership_status: 'active', organization_status: 'active',
    }],
    activeNav: null,
    currentPath: '/organizations/9/workspace',
    csrfToken: 'test-token',
  });
  const sasoHtml = await ejs.renderFile(file, {
    currentUser: { accountStatus: 'active', roles: ['organization_member'], permissions: [], memberships: [] },
    activeNav: null,
    currentPath: '/student/profile',
    csrfToken: 'test-token',
  });
  const guestHtml = await ejs.renderFile(file, {
    currentUser: null,
    activeNav: null,
    currentPath: '/',
    csrfToken: 'test-token',
  });
  const guestOrganizationsHtml = await ejs.renderFile(file, {
    currentUser: null,
    activeNav: 'organizations',
    currentPath: '/student/organizations',
    csrfToken: 'test-token',
  });

  assert.match(guestHtml, /<header class="site-header site-header--landing" data-landing-guest-navbar>/);
  assert.match(guestHtml, /<span class="brand__subtitle">Student Organization Management System<\/span>/);
  assert.doesNotMatch(guestHtml, /site-nav__organization-link|<span class="site-nav__workspace-label">Workspaces/);
  assert.match(guestHtml, /<nav id="site-nav" class="site-nav site-nav--landing-guest"/);
  assert.match(guestHtml, /data-guest-navigation/);
  assert.match(guestHtml, /class="site-nav__primary site-nav__primary--guest"[\s\S]*?class="site-nav__list site-nav__list--landing site-nav__list--guest-primary"[\s\S]*?data-nav="organizations"[\s\S]*?data-nav="activities"[\s\S]*?<\/ul>/);
  assert.match(guestHtml, /class="site-nav__actions site-nav__actions--guest"[\s\S]*?class="site-nav__list site-nav__list--landing site-nav__list--guest-actions"[\s\S]*?data-nav="signin"[\s\S]*?data-nav="register"[\s\S]*?Join now[\s\S]*?Get started[\s\S]*?class="site-nav__theme-item"/);
  assert.match(guestHtml, /href="\/register"[^>]*data-nav="register"[^>]*>[\s\S]*?<span class="site-nav__landing-label--desktop">Join now<\/span>[\s\S]*?<span class="site-nav__landing-label--mobile">Get started<\/span><\/a>/);
  assert.match(guestHtml, /data-nav="organizations">Organizations<\/a>/);
  assert.match(guestHtml, /data-nav="activities">Events &amp; Activities<\/a>/);
  assertMainNavigationItemsAreIconless(guestHtml);
  assert.match(guestOrganizationsHtml, /data-guest-navigation/);
  assert.match(guestOrganizationsHtml, /data-nav="organizations" aria-current="page">Organizations<\/a>/);
  assert.match(guestOrganizationsHtml, /data-nav="activities">Events &amp; Activities<\/a>/);
  assertMainNavigationItemsAreIconless(guestOrganizationsHtml);
  assert.doesNotMatch(guestHtml, /data-nav="about"|site-nav__guest-about|href="\/#about"|>\s*About\s*<\/a>/i);
  assert.doesNotMatch(guestOrganizationsHtml, /data-nav="about"|site-nav__guest-about|href="\/#about"|>\s*About\s*<\/a>/i);
  const authenticatedHomeHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      firstName: 'Student',
      lastName: 'User',
      roles: ['student'],
      permissions: [],
      memberships: [{
        organization_id: 9,
        organization_name: 'Home Council',
        membership_role: 'member',
        membership_status: 'active',
        organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 9,
      organization_name: 'Home Council',
      membership_role: 'member',
      membership_status: 'active',
      organization_status: 'active',
    }],
    activeNav: 'home',
    currentPath: '/',
    csrfToken: 'test-token',
  });
  assert.match(authenticatedHomeHtml, /<header class="site-header site-header--landing">/);
  assert.match(authenticatedHomeHtml, /<span class="brand__subtitle">Student Organization Management System<\/span>/);
  assert.equal((authenticatedHomeHtml.match(/class="site-nav__list site-nav__list--landing"/g) || []).length, 1);
  assert.doesNotMatch(authenticatedHomeHtml, /site-nav--landing-guest|site-nav__list--guest-primary|site-nav__list--guest-actions/);
  assert.match(authenticatedHomeHtml, /class="site-nav__list site-nav__list--landing"[\s\S]*?data-nav="organizations"[\s\S]*?data-nav="activities"[\s\S]*?data-nav="dashboard"[\s\S]*?My activity[\s\S]*?data-nav="notifications"[\s\S]*?href="\/organizations\/9\/workspace"[\s\S]*?class="site-nav__theme-item"/);
  assert.doesNotMatch(authenticatedHomeHtml, /site-nav__primary|site-nav__actions/);
  assert.match(authenticatedHomeHtml, /class="site-nav__workspace-label">Workspace<\/span>/);
  assert.match(authenticatedHomeHtml, /href="\/organizations\/9\/workspace"[\s\S]*?class="site-nav__workspace-label">Workspace/);
  assert.doesNotMatch(authenticatedHomeHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu|site-nav__workspace-switcher-chevron|src="\/js\/organization-workspace-switcher\.js"/);
  assert.doesNotMatch(authenticatedHomeHtml, /data-nav="signin"|data-nav="register"|href="\/admin"/);
  const authenticatedNavHtml = authenticatedHomeHtml.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(authenticatedNavHtml);
  assert.doesNotMatch(authenticatedNavHtml, /site-nav__settings-item|data-nav="profile"|ACCOUNT|SUPPORT &amp; INFORMATION/);
  assert.doesNotMatch(authenticatedNavHtml, /site-nav__mobile-logout|Sign Out/);
  assert.match(authenticatedNavHtml, /data-site-profile-placeholder/);
  assert.match(authenticatedHomeHtml, /site-header__profile-list[\s\S]*?site-nav__settings-item[\s\S]*?data-nav="profile"/);
  assert.match(authenticatedHomeHtml, /class="[^"]*site-nav__settings-menu[\s\S]*?action="\/logout" method="POST"[\s\S]*?data-lucide="log-out"[\s\S]*?Sign Out/);
  const multiWorkspaceHomeHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      firstName: 'Student',
      lastName: 'User',
      roles: ['student'],
      permissions: [],
      memberships: [
        {
          organization_id: 9, membership_role: 'member', organization_name: 'First Council',
          membership_status: 'active', organization_status: 'active',
        },
        {
          organization_id: 12, membership_role: 'officer', organization_name: 'Selected Council',
          membership_status: 'active', organization_status: 'active',
        },
      ],
    },
    workspaceMemberships: [
      {
        organization_id: 9, membership_role: 'member', organization_name: 'First Council',
        membership_status: 'active', organization_status: 'active',
      },
      {
        organization_id: 12, membership_role: 'officer', organization_name: 'Selected Council',
        membership_status: 'active', organization_status: 'active',
      },
    ],
    activeNav: 'home',
    currentPath: '/',
    workspaceReturnId: 12,
    csrfToken: 'test-token',
  });
  assert.match(multiWorkspaceHomeHtml, /href="\/organizations\/12\/workspace"/);
  assert.match(multiWorkspaceHomeHtml, /class="site-nav__switcher-option"[\s\S]*?href="\/organizations\/9\/workspace"/);
  for (const html of [
    guestHtml,
    guestOrganizationsHtml,
    authenticatedHomeHtml,
    adminHomeHtml,
    adminHtml,
    studentHtml,
    sscWorkspaceRouteHtml,
    sscStudentWorkspaceHtml,
    governorHtml,
    multiWorkspaceHomeHtml,
  ]) {
    assertMainNavigationItemsAreIconless(html);
    const primaryNavigation = html.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
    assert.ok(primaryNavigation, 'expected the primary navigation to render');
    assert.doesNotMatch(
      primaryNavigation,
      /data-nav="about"|site-nav__guest-about|href="\/#about"|>\s*About\s*<\/a>/i
    );
  }
  const navigationCss = [
    fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8'),
    fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8'),
  ].join('\n');
  assert.doesNotMatch(navigationCss, /\.site-nav__link--iconless|\.site-nav__link[^{}]*::(?:before|after)/);
  assert.match(navigationCss, /a\.site-nav__link:hover/);
  assert.match(navigationCss, /\.site-nav__link\[aria-current="page"\]/);
  assert.match(navigationCss, /\.site-nav__list > li > \.site-nav__link:focus-visible/);
  assert.doesNotMatch(adminHtml, /site-header--landing/);
  assert.doesNotMatch(studentHtml, /site-header--landing/);
  const layoutCss = fs.readFileSync(path.join(root, 'public', 'css', 'layout.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(root, 'public', 'css', 'themes.css'), 'utf8');
  assert.match(
    layoutCss,
    /\.site-header--landing \.site-nav\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*flex-end;/
  );
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav--landing-guest\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*flex-end;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav__primary--guest,[\s\S]*?\.site-nav__actions--guest\s*\{[^}]*display:\s*flex;[^}]*grid-column:\s*auto;[^}]*justify-self:\s*auto;/);
  assert.match(layoutCss, /\.site-header--landing \.site-nav__list--landing\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*4px;/);
  assert.match(layoutCss, /\.site-header--landing \.site-nav__list--landing \.site-nav__link\s*\{[^}]*white-space:\s*nowrap;[^}]*overflow-wrap:\s*normal;/);
  assert.match(layoutCss, /@media \(min-width:\s*1025px\)\s*\{[\s\S]*?\.site-header\[data-landing-guest-navbar\] > \.container\s*\{[^}]*max-width:\s*none;[^}]*padding-inline:\s*var\(--gutter\);/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\]:not\(\.is-scrolled\)\s*\{[^}]*border-color:\s*transparent;[^}]*border-bottom-color:\s*transparent;[^}]*background-color:\s*transparent;[^}]*box-shadow:\s*none;[^}]*backdrop-filter:\s*none;[^}]*-webkit-backdrop-filter:\s*none;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav \[data-nav="signin"\] > \.nav-icon,[\s\S]*?\[data-nav="register"\] > \.nav-icon\s*\{\s*display:\s*none;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav__theme-item \.theme-selector__option > span\s*\{\s*display:\s*none;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav__landing-label--desktop\s*\{\s*display:\s*inline;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.site-nav__landing-label--mobile\s*\{\s*display:\s*none;/);
  assert.match(layoutCss, /\.site-header\[data-landing-guest-navbar\] \.brand__subtitle\s*\{\s*color:\s*var\(--color-text\);/);
  assert.doesNotMatch(layoutCss, /\.site-header--landing \.site-nav__(?:primary|actions)\s*\{/);
  assert.match(layoutCss, /\.site-header--landing\s*~\s*main\s+\.page-home\s*\{\s*padding-top:\s*0;/);
  assert.match(layoutCss, /\.site-header--landing\s*\{[^}]*--landing-header-width:\s*1300px;/);
  assert.match(layoutCss, /\.site-header--landing\s*\{[^}]*--landing-header-width:\s*1300px;[^}]*position:\s*fixed;[^}]*inset:\s*0 auto auto 50%;[^}]*width:\s*100vw;[^}]*transform:\s*translateX\(-50%\);[^}]*background-color:\s*transparent;[^}]*transition:[\s\S]*?width 700ms cubic-bezier\(0\.4,\s*0,\s*0\.2,\s*1\)/);
  assert.match(layoutCss, /\.site-header--landing:not\(\.is-scrolled\)\s*\{[^}]*top:\s*3%;[^}]*left:\s*50%;[^}]*right:\s*auto;[^}]*width:\s*88vw;[^}]*transform:\s*translateX\(-50%\);[^}]*border-color:\s*transparent;[^}]*background:\s*transparent;[^}]*backdrop-filter:\s*none;/);
  assert.match(layoutCss, /\.site-header--landing\.is-scrolled\s*\{[^}]*top:\s*3%;[^}]*left:\s*50%;[^}]*right:\s*auto;[^}]*width:\s*min\(var\(--landing-header-width\),\s*88vw\);[^}]*transform:\s*translateX\(-50%\);[^}]*border-radius:\s*var\(--radius-pill\);[^}]*background-color:\s*color-mix\(in srgb, var\(--color-surface\) 72%, transparent\);[^}]*box-shadow:[\s\S]*?rgba\(25,\s*20,\s*32,\s*0\.035\)[\s\S]*?backdrop-filter:\s*blur\(16px\);/);
  assert.match(themeCss, /html\[data-theme="dark"\] \.site-header--landing:not\(\.is-scrolled\)\s*\{[^}]*border-color:\s*transparent;[^}]*background:\s*transparent;[^}]*backdrop-filter:\s*none;/);
  assert.match(themeCss, /html\[data-theme="dark"\] \.site-header--landing\.is-scrolled\s*\{[^}]*background-color:\s*color-mix\(in srgb,\s*#18181b 72%, transparent\);[^}]*box-shadow:\s*0 1px 3px rgb\(0 0 0 \/ 26%\);/);
  assert.match(themeCss, /@media \(prefers-color-scheme: dark\)\s*\{\s*html:not\(\[data-theme\]\) \.site-header--landing\.is-scrolled\s*\{[^}]*background-color:\s*color-mix\(in srgb,\s*#18181b 72%, transparent\);/);
  assert.match(themeCss, /html\[data-theme="dark"\] \.site-header\.site-header--landing\[data-landing-guest-navbar\]\.is-scrolled\s*\{[^}]*background-color:\s*color-mix\(in srgb, var\(--color-header-surface\) 90%, transparent\);/);
  assert.match(themeCss, /html\[data-theme="dark"\] \.site-header:not\(\.site-header--landing\)\s*\{[^}]*background-color:\s*color-mix/);
  assert.doesNotMatch(themeCss, /@media \(max-width: 1024px\)\s*\{[^}]*\.site-header--landing:not\(\.is-scrolled\)[\s\S]*?background-color:/);
  assert.match(layoutCss, /\.site-header--landing\.is-scrolled\s*>\s*\.container\s*\{[^}]*width:\s*100%;/);
  assert.match(layoutCss, /@media \(prefers-reduced-motion:\s*reduce\)\s*\{\s*\.site-header--landing\s*\{\s*transition:\s*none;/);
  assert.doesNotMatch(layoutCss, /\.site-header--landing[^}]*transform:\s*scale\(/);
  const mainScript = fs.readFileSync(path.join(root, 'public', 'js', 'main.js'), 'utf8');
  assert.doesNotMatch(mainScript, /setLandingHeaderWidth/);
  assert.match(mainScript, /window\.scrollY\s*>\s*24/);
  assert.match(mainScript, /window\.setTimeout\(function\s*\(\)\s*\{[^}]*if\s*\(window\.scrollY\s*>\s*24\)\s*header\.classList\.add\('is-scrolled'\);[^}]*\},\s*125\)/);
  assert.match(mainScript, /window\.clearTimeout\(landingScrollDelay\)/);
  assert.match(mainScript, /header\.classList\.remove\('is-scrolled'\)/);
  assert.doesNotMatch(mainScript, /window\.scrollY\s*\/\s*scrollRange|header\.style\.(?:width|left|borderRadius|backgroundColor)/);
  assert.match(mainScript, /matchMedia\('\(max-width: 1024px\)'\)/);
  assert.match(mainScript, /profileList\.appendChild\(profileItem\)/);
  assert.match(mainScript, /profileParent\.insertBefore\(profileItem, profilePlaceholder\)/);
  assert.match(mainScript, /document\.querySelector\('\.workspace-shell > \.workspace-nav'\)/);
  assert.match(mainScript, /mobileSidebarSlot\.appendChild\(workspaceSidebar\)/);
  assert.match(mainScript, /workspaceSidebarParent\.insertBefore\(workspaceSidebar, workspaceSidebarPlaceholder\)/);
  assert.match(mainScript, /window\.addEventListener\('resize', syncNavigationLocations\)/);
  assert.match(mainScript, /document\.body\.classList\.toggle\('has-mobile-navigation-open', open && mobileNavigation\.matches\)/);
  assert.doesNotMatch(mainScript, /data-mobile-nav-close|closeMenuButton/);
  assert.match(adminHtml, /href="\/admin"[^>]*data-nav="admin-dashboard"/);
  assert.match(adminHomeHtml, /<header class="site-header site-header--landing">/);
  assert.doesNotMatch(adminHomeHtml, /data-nav="dashboard"/);
  assert.match(adminHomeHtml, /href="\/student\/activities"[^>]*data-nav="activities">Events &amp; Activities<\/a>/);
  assert.match(adminHomeHtml, /href="\/admin"[^>]*data-nav="admin-dashboard"/);
  assert.match(adminHomeHtml, /href="\/admin" data-nav="admin-dashboard">[\s\S]*?Admin Dashboard<\/a>/);
  assert.match(adminHomeHtml, /Admin Dashboard/);
  assert.match(adminHomeHtml, /<ul class="site-nav__list site-nav__list--landing">[\s\S]*?href="\/admin"[^>]*data-nav="admin-dashboard"/);
  const adminHomeNavigation = adminHomeHtml.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(adminHomeNavigation);
  assert.ok(adminHomeNavigation.indexOf('data-nav="activities"') < adminHomeNavigation.indexOf('data-nav="admin-dashboard"'));
  assert.ok(adminHomeNavigation.indexOf('data-nav="admin-dashboard"') < adminHomeNavigation.indexOf('data-site-profile-placeholder'));
  assert.ok(adminHomeNavigation.indexOf('data-site-profile-placeholder') < adminHomeNavigation.indexOf('class="site-nav__theme-item"'));
  assert.doesNotMatch(adminHomeNavigation, /<li><a class="site-nav__link" href="\/admin\/organizations"[^>]*data-nav="admin-organizations"/);
  assert.match(adminHomeNavigation, /aria-label="Administration"[\s\S]*?href="\/admin\/organizations"[^>]*data-nav="admin-organizations"[^>]*>[\s\S]*?Organizations<\/a>/);
  assert.match(adminHomeNavigation, /data-nav="admin-audit-logs"[\s\S]*?data-lucide="clipboard-list"[\s\S]*?Audit Logs<\/a>/);
  assert.doesNotMatch(adminHtml, /href="\/admin\/audit-logs"/);
  assert.match(adminAuditHtml, /<details class="site-nav__group-details" open>[\s\S]*?<summary class="site-nav__link site-nav__workspace-trigger is-active">Administration/);
  assert.match(adminAuditHtml, /href="\/admin\/audit-logs" data-nav="admin-audit-logs" aria-current="page">[\s\S]*?data-lucide="clipboard-list"[\s\S]*?Audit Logs<\/a>/);
  assert.doesNotMatch(adminAuditHtml, /settings-2/);
  assert.doesNotMatch(nonAdminAuditHtml, /href="\/admin\/audit-logs"/);
  assert.match(layoutCss, /\.site-header--landing \.site-nav__list--landing\s*\{[^}]*pointer-events:\s*auto;/);
  assert.match(adminHomeHtml, /href="\/admin\/organizations"/);
  assert.doesNotMatch(adminHomeHtml, /href="\/admin\/organization-academic-years"/);
  assert.match(adminHomeHtml, /href="\/admin\/users"/);
  assert.match(adminHomeHtml, /href="\/account\/profile"[^>]*data-nav="profile"/);
  assert.match(adminHomeHtml, /action="\/logout" method="POST"/);
  assert.match(organizationAdminHtml, /href="\/admin\/organizations" data-nav="admin-organizations" aria-current="page">[\s\S]*?data-lucide="[^"]+"[\s\S]*?Organizations<\/a>/);
  assert.match(adminActivitiesHtml, /href="\/student\/activities" data-nav="activities" aria-current="page">Events &amp; Activities<\/a>/);
  assert.doesNotMatch(adminHtml, /Proposal Workflows|Proposal Reviewer Assignments/);
  assert.match(adminHtml, /class="brand" href="\/"[^>]*aria-label="CSPC ORBIT home"/);
  assert.match(adminHtml, /<span class="brand__subtitle">Student Organization Management System<\/span>/);
  assert.match(adminHomeHtml, /<span class="brand__subtitle">Student Organization Management System<\/span>/);
  assert.doesNotMatch(adminHtml, /data-nav="organizations"|data-nav="transparency"|data-nav="notifications"/);
  assert.match(adminHtml, /href="\/student\/activities"[^>]*data-nav="activities"/);
  assert.match(adminHtml, /href="\/account\/profile"[^>]*data-nav="profile"/);
  assert.match(adminHtml, /action="\/logout" method="POST"/);
  assert.match(adminHtml, /href="\/admin\/users"/);
  assert.doesNotMatch(adminHtml, /Event Publication Review|admin-event-publications|href="\/admin\/event-publications"/);
  assert.doesNotMatch(adminHtml, /href="\/admin\/organizations"/);
  assert.doesNotMatch(adminHtml, /Organization Positions &amp; Academic Years/);
  assert.match(organizationAdminHtml, /<details class="site-nav__group-details" open>/);
  assert.doesNotMatch(organizationAdminHtml, /href="\/admin\/organization-academic-years"|Organization Positions &amp; Academic Years/);
  assert.doesNotMatch(dashboardHtml, /href="\/admin\/organization-academic-years"|Organization Positions &amp; Academic Years/);
  assert.doesNotMatch(dashboardHtml, /Event Publication Review|href="\/admin\/event-publications"/);
  assert.doesNotMatch(studentHtml, /site-nav__workspace-details/);
  assert.match(studentHtml, /class="site-nav__workspace-label">Workspace<\/span>/);
  assert.ok(studentHtml.indexOf('data-nav="notifications"') > studentHtml.indexOf('data-nav="dashboard"'));
  assert.ok(studentHtml.indexOf('href="/organizations/9/workspace"') > studentHtml.indexOf('data-nav="notifications"'));
  assert.ok(studentHtml.indexOf('data-site-profile-placeholder') > studentHtml.indexOf('href="/organizations/9/workspace"'));
  assert.ok(studentHtml.indexOf('<li class="site-nav__theme-item">') > studentHtml.indexOf('data-site-profile-placeholder'));
  const studentNavHtml = studentHtml.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
  assert.ok(studentNavHtml);
  assert.doesNotMatch(studentNavHtml, /site-nav__settings-item|data-nav="profile"|ACCOUNT|SUPPORT &amp; INFORMATION/);
  assert.match(studentNavHtml, /^<nav[^>]*>\s*<ul class="site-nav__list/);
  assert.doesNotMatch(studentNavHtml, /MAIN MENU|Navigation<\/|site-nav__mobile-section-label/);
  assert.doesNotMatch(studentNavHtml, /<h2|data-mobile-nav-close|site-nav__mobile-header|site-nav__mobile-close|brand__orbit-logo/);
  assert.doesNotMatch(studentNavHtml, /site-nav__mobile-logout|Sign Out/);
  assert.doesNotMatch(studentNavHtml, /site-nav__profile-avatar|site-nav__settings-heading/);
  assert.match(studentHtml, /site-header__profile-list[\s\S]*?site-nav__settings-item[\s\S]*?data-nav="profile"/);
  assert.match(studentHtml, /<li class="site-nav__theme-item">[\s\S]*?<\/li>\s*<\/ul>/);
  assert.match(adminHtml, /<li class="site-nav__theme-item">[\s\S]*?<\/li>\s*<\/ul>/);
  assert.match(studentHtml, /<button class="nav-toggle"[^>]*aria-controls="site-nav"/);
  assert.equal((studentHtml.match(/<button[^>]*aria-controls="site-nav"/g) || []).length, 1);
  assert.doesNotMatch(studentNavHtml, /data-mobile-nav-close|site-nav__mobile-close|aria-label="Close navigation"/);
  assert.doesNotMatch(studentHtml, /site-nav__mobile-section-label|MAIN MENU/);
  assert.match(studentHtml, /<li[^>]*data-mobile-sidebar-slot[^>]*>\s*<\/li>/);
  assert.match(studentHtml, /class="site-nav__account-item site-nav__organization-switcher[^"]*"[\s\S]*?<\/li>\s*<li[^>]*data-mobile-sidebar-slot/);
  const workspaceShellLayout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');
  assert.equal((workspaceShellLayout.match(/include\('\.\.\/organization\/partials\/nav'\)/g) || []).length, 1);
  assert.match(studentHtml, /class="site-nav__workspace-label">Workspace<\/span>/);
  assert.match(studentHtml, /href="\/organizations\/9\/workspace"/);
  assert.doesNotMatch(studentHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu|site-nav__workspace-switcher-chevron|src="\/js\/organization-workspace-switcher\.js"/);
  assert.match(studentHtml, /class="site-nav__organization-profile"/);
  assert.match(studentHtml, /class="site-nav__organization-avatar-fallback"/);
  assert.match(studentHtml, /class="site-nav__account-item site-nav__organization-switcher/);
  const componentCss = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  assert.match(componentCss, /\.site-nav__link\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*gap:\s*7px;[^}]*font-size:\s*0\.8125rem;[^}]*font-weight:\s*500;/);
  assert.match(responsiveCss, /@media \(min-width: 1281px\)\s*\{[\s\S]*?\.site-nav__link\s*\{[^}]*max-width:\s*100%;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(responsiveCss, /@media \(min-width: 1281px\) and \(max-width: 1400px\)\s*\{[\s\S]*?\.site-header--landing \.site-nav__list--landing\s*\{[^}]*flex-direction:\s*column;/);
  assert.match(responsiveCss, /@media \(max-width: 1024px\)\s*\{[\s\S]*?\.site-nav__list\s*\{[^}]*flex-direction:\s*column;[\s\S]*?\.site-nav__link\s*\{[^}]*min-height:\s*48px;[\s\S]*?\.site-nav__organization-link\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;[\s\S]*?\.site-nav__workspace-switcher-trigger\s*\{[^}]*width:\s*100%;/);
  assert.match(responsiveCss, /grid-template-areas:\s*"menu brand profile"\s*"nav nav nav";/);
  assert.match(responsiveCss, /\.site-nav__list > li > \.site-nav__link,\s*\.site-nav__group-details > \.site-nav__workspace-trigger,\s*\.site-nav__organization-switcher > \.site-nav__workspace-switcher-trigger\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*48px;[^}]*justify-content:\s*flex-start;[^}]*border-radius:\s*var\(--radius-control\);/);
  assert.match(responsiveCss, /\.site-nav__organization-switcher\s*\{[^}]*flex-direction:\s*column;[^}]*align-items:\s*stretch;/);
  assert.match(responsiveCss, /\.site-nav__switcher-menu\s*\{[^}]*position:\s*static;[^}]*display:\s*flex;[^}]*width:\s*100%;[^}]*margin:\s*4px 0;[^}]*padding:\s*4px 0 4px 16px;/);
  assert.match(responsiveCss, /\.site-nav__switcher-option\s*\{[^}]*min-height:\s*48px;[^}]*border-radius:\s*var\(--radius-control\);[^}]*font-size:\s*0\.8125rem;[^}]*font-weight:\s*500;/);
  assert.match(responsiveCss, /html\[data-theme="light"\] \.site-header__profile \.site-nav__settings-menu\s*\{[^}]*background-color:\s*var\(--color-surface\);/);
  assert.match(studentHtml, /data-site-profile-slot hidden>[\s\S]*?site-header__profile-list/);
  assert.match(responsiveCss, /\.site-header--landing\.is-menu-open:not\(\.is-scrolled\),\s*\.site-header--landing\.is-menu-open\.is-scrolled\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/);
  assert.doesNotMatch(responsiveCss, /\.site-header--landing\.is-menu-open:not\(\.is-scrolled\),\s*\.site-header--landing\.is-menu-open\.is-scrolled\s*\{[^}]*\s(?:inset|height):/);
  assert.match(responsiveCss, /\.site-header--landing\.is-menu-open \.site-nav\.is-open\s*\{[^}]*max-height:\s*none;[^}]*padding-bottom:\s*max\(16px,\s*env\(safe-area-inset-bottom\)\);/);
  assert.match(responsiveCss, /body\.has-mobile-navigation-open\s*\{\s*overflow:\s*hidden;/);
  assert.match(responsiveCss, /\.site-header__bar > \.nav-toggle:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--color-brand-focus\);/);
  assert.match(responsiveCss, /\.site-header__bar > \.nav-toggle\s*\{\s*border:\s*0;\s*background:\s*transparent;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__link,[\s\S]*?\.site-header__bar > \.site-nav\.is-open \.site-nav__switcher-option\s*\{\s*border:\s*0;\s*background:\s*transparent;\s*box-shadow:\s*none;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__link\[aria-current="page"\]/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__mobile-sidebar-section \.workspace-nav__item\[aria-current="page"\]/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__options\s*\{[^}]*border:\s*0;[^}]*background:\s*transparent;[^}]*box-shadow:\s*none;/);
  assert.match(responsiveCss, /\.site-header__bar > \.site-nav\.is-open \.site-nav__theme-item \.theme-selector__option\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--color-surface-secondary\);[^}]*color:\s*var\(--color-text\);/);
  assert.match(responsiveCss, /\.site-nav__mobile-sidebar-section\s*\{[^}]*width:\s*100%;[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.match(responsiveCss, /\.site-nav__mobile-sidebar-section \.workspace-nav__card\s*\{[^}]*height:\s*auto;[^}]*max-height:\s*none;[^}]*background:\s*transparent;/);
  assert.match(responsiveCss, /@media \(min-width: 761px\) and \(max-width: 1024px\)\s*\{[\s\S]*?\.container--organization-workspace \.workspace-shell:not\(\.workspace-shell--calendar\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*var\(--workspace-context-width\);/);
  assert.match(responsiveCss, /@media \(max-width: 760px\)\s*\{[\s\S]*?\.container--organization-workspace \.workspace-shell\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);/);
  assert.match(responsiveCss, /@media \(max-width: 760px\)\s*\{[\s\S]*?\.container--organization-workspace \.workspace-shell > \.workspace-context\s*\{\s*display:\s*none;/);
  assert.match(responsiveCss, /\.site-header--landing \.site-nav__list--landing > li > \.site-nav__link\s*\{[^}]*width:\s*100%;[^}]*justify-content:\s*flex-start;/);
  assert.match(responsiveCss, /\.site-header--landing \.site-nav__workspace-switcher-trigger\s*\{[^}]*justify-content:\s*flex-start;[^}]*text-align:\s*left;/);
  assert.match(responsiveCss, /\.site-header--landing \.site-nav__theme-item \.theme-selector__options\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.doesNotMatch(responsiveCss, /\.site-header__bar \.brand__subtitle\s*\{\s*display:\s*none;/);
  assert.match(responsiveCss, /\.site-nav\[data-guest-navigation\] \.site-nav__list > li > \.site-nav__link\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*44px;[^}]*justify-content:\s*flex-start;/);
  assert.doesNotMatch(responsiveCss, /\.site-nav__guest-about/);
  assert.match(responsiveCss, /\.site-nav\[data-guest-navigation\] \.site-nav__link--cta\s*\{[^}]*background:\s*var\(--color-action-primary\) !important;[^}]*color:\s*var\(--color-text-on-primary\) !important;/);
  assert.match(responsiveCss, /\.site-nav\[data-guest-navigation\] \.site-nav__theme-item \.theme-selector__options\s*\{[^}]*display:\s*grid;[^}]*width:\s*100%;[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(responsiveCss, /max-height:\s*min\([\s\S]{0,160}?env\(safe-area-inset-top\)[\s\S]{0,100}?env\(safe-area-inset-bottom\)[\s\S]{0,100}?overflow-y:\s*auto;/);
  assert.match(componentCss, /\.site-nav__organization-switcher\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/);
  assert.match(componentCss, /\.site-nav__workspace-switcher-trigger\s*\{[^}]*display:\s*inline-flex;[^}]*align-items:\s*center;[^}]*gap:\s*8px;[^}]*padding:\s*6px 12px;/);
  assert.match(componentCss, /button\.site-nav__link:hover/);
  assert.match(componentCss, /a\.site-nav__link:hover[\s\S]*?background:\s*var\(--color-surface-secondary\);/);
  assert.match(componentCss, /\.site-nav__link\[aria-current="page"\][\s\S]*?background:\s*var\(--color-brand-soft\);/);
  assert.doesNotMatch(componentCss, /\.site-nav__organization-switcher \.site-nav__organization-link(?::(?:hover|focus|focus-visible|active))/);
  assert.match(componentCss, /\.site-nav__switcher-menu\s*\{[^}]*position:\s*absolute;[^}]*top:\s*calc\(100% \+ 8px\);[^}]*right:\s*0;/);
  assert.match(componentCss, /\.site-nav__switcher-menu\s*\{[^}]*overflow-y:\s*auto;[^}]*scrollbar-width:\s*none;[^}]*-ms-overflow-style:\s*none;/);
  assert.match(componentCss, /\.site-nav__switcher-menu::-webkit-scrollbar\s*\{\s*display:\s*none;/);
  assert.match(componentCss, /\.site-nav__switcher-menu\[hidden\]\s*\{[^}]*display:\s*none;/);
  assert.match(componentCss, /\.notification-nav-link--mobile\s*\{\s*display:\s*none;/);
  assert.match(responsiveCss, /\.notification-menu\s*\{\s*display:\s*none;/);
  assert.match(responsiveCss, /\.notification-nav-link--mobile\s*\{\s*display:\s*flex;/);
  assert.match(governorHtml, /class="site-nav__link notification-nav-link notification-nav-link--mobile" href="\/notifications" data-nav="notifications"/);
  assert.match(responsiveCss, /@media \(min-width: 1025px\) and \(max-width: 1400px\)\s*\{\s*\.site-header--landing\.is-menu-open:not\(\.is-scrolled\) \.site-nav\.is-open\s*\{[^}]*background-color:\s*var\(--color-surface\);/);
  assert.match(responsiveCss, /\.site-header--landing \.site-nav\s*\{[^}]*position:\s*static;[^}]*display:\s*none;[^}]*transform:\s*none;/);
  assert.match(studentHtml, /class="site-nav__organization-logo"[\s\S]*?src="\/uploads\/organizations\/council-logo\.png"/);
  assert.match(studentHtml, /class="site-nav__organization-avatar-fallback"/);
  assert.doesNotMatch(studentHtml, /organization-logo-placeholder\.svg/);
  assert.match(sscWorkspaceRouteHtml, /href="\/organizations\/4\/workspace"/);
  assert.match(officerHomeHtml, /class="site-nav__list site-nav__list--landing"/);
  assert.match(officerHomeHtml, /href="\/organizations\/4\/workspace"/);
  assert.doesNotMatch(officerHomeHtml, /href="\/admin"|Admin Dashboard/);
  assert.match(sscWorkspaceRouteHtml, /class="site-nav__organization-logo"[\s\S]*?src="\/uploads\/organizations\/ssc-logo\.png"/);
  assert.match(sscWorkspaceRouteHtml, /src="\/uploads\/organizations\/csc-logo\.png"/);
  assert.match(sscWorkspaceRouteHtml, /Events &amp; Activities/);
  assert.match(sscWorkspaceRouteHtml, /href="\/student\/dashboard"[^>]*data-nav="dashboard"/);
  assert.match(sscStudentWorkspaceHtml, /data-nav="dashboard" aria-current="page"/);
  assert.match(sscStudentWorkspaceHtml, /Events &amp; Activities/);
  assert.match(sscStudentWorkspaceHtml, /Organizations/);
  assert.match(sscStudentWorkspaceHtml, /href="\/organizations\/4\/workspace"/);
  assert.match(collegeCouncilStudentWorkspaceHtml, /Events &amp; Activities/);
  assert.match(collegeCouncilStudentWorkspaceHtml, /href="\/organizations\/9\/workspace"/);
  assert.match(studentHtml, /My activity/);
  assert.match(adminHtml, /href="\/admin"[^>]*aria-current="page"/);
  assert.doesNotMatch(sscHtml, /Activity Approvals|href="\/ssc\/governance\/events"/);
  assert.match(sscHtml, /Recent notifications/);
  assert.doesNotMatch(sscHtml, /SSC Overview|Governance Overview|href="\/ssc(?:\/|")/);
  assert.match(studentHtml, /View all notifications/);
  for (const html of [guestHtml, studentHtml, governorHtml]) {
    assert.match(html, /href="\/student\/organizations"[^>]*data-nav="organizations"/);
    assert.match(html, /href="\/student\/activities"[^>]*data-nav="activities"/);
    assert.doesNotMatch(html, /data-nav="transparency"|>Transparency<\/a>/);
  }
  assert.match(guestHtml, /href="\/login"[^>]*data-nav="signin"[^>]*>[\s\S]*?Sign in<\/a>/);
  assert.match(guestHtml, /href="\/register"[^>]*data-nav="register"/);
  assert.doesNotMatch(guestHtml, /data-nav="dashboard"|data-nav="profile"|data-nav="notifications"|\/organizations\/\d+\/workspace/);
  assert.doesNotMatch(adminHtml, /href="\/student\/dashboard"[^>]*data-nav="dashboard"/);
  assert.ok(guestHtml.indexOf('data-nav="signin"') > guestHtml.indexOf('data-nav="activities"'));
  assert.ok(guestHtml.indexOf('data-nav="register"') > guestHtml.indexOf('data-nav="signin"'));
  assert.match(governorHtml, /data-unread-count-url="\/notifications\/unread-count"/);
  assert.match(governorHtml, /href="\/organizations\/9\/workspace"/);
  assert.doesNotMatch(governorHtml, /href="\/organizations\/9\/(members|applications|events|tasks|documents)/);
  const multipleMembershipsHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [
        {
          organization_id: 9, membership_role: 'member', organization_name: 'First Council',
          membership_status: 'active', organization_status: 'active',
        },
        {
          organization_id: 12, membership_role: 'officer', organization_name: 'Currently Selected Council',
          membership_status: 'active', organization_status: 'active',
        },
      ],
    },
    workspaceMemberships: [
      {
        organization_id: 9, membership_role: 'member', organization_name: 'First Council',
        membership_status: 'active', organization_status: 'active',
      },
      {
        organization_id: 12, membership_role: 'officer', organization_name: 'Currently Selected Council',
        membership_status: 'active', organization_status: 'active',
      },
    ],
    activeNav: 'workspace-workspace',
    currentPath: '/organizations/12/workspace',
    csrfToken: 'test-token',
  });

  const noActiveWorkspaceHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [
        {
          organization_id: 9, membership_role: 'member', organization_name: 'First Council',
          membership_status: 'active', organization_status: 'active',
        },
        {
          organization_id: 12, membership_role: 'officer', organization_name: 'Second Council',
          membership_status: 'active', organization_status: 'active',
        },
      ],
    },
    workspaceMemberships: [
      {
        organization_id: 9, membership_role: 'member', organization_name: 'First Council',
        membership_status: 'active', organization_status: 'active',
      },
      {
        organization_id: 12, membership_role: 'officer', organization_name: 'Second Council',
        membership_status: 'active', organization_status: 'active',
      },
    ],
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    csrfToken: 'test-token',
  });
  const singleMembershipHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [{
        organization_id: 9, membership_role: 'member', organization_name: 'Only Council',
        membership_status: 'active', organization_status: 'active',
      }],
    },
    workspaceMemberships: [{
      organization_id: 9, membership_role: 'member', organization_name: 'Only Council',
      membership_status: 'active', organization_status: 'active',
    }],
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    csrfToken: 'test-token',
  });
  const unauthorizedWorkspaceHtml = await ejs.renderFile(file, {
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [{
        organization_id: 9, membership_role: 'member', organization_name: 'First Council',
        membership_status: 'inactive', organization_status: 'active',
      }],
    },
    activeNav: 'workspace-workspace',
    currentPath: '/organizations/9/workspace',
    csrfToken: 'test-token',
  });
  assert.match(multipleMembershipsHtml, /href="\/organizations\/12\/workspace"/);
  const activeProfileStart = multipleMembershipsHtml.indexOf('class="site-nav__organization-profile"');
  const activeWorkspaceLabelIndex = multipleMembershipsHtml.indexOf('class="site-nav__workspace-label">Workspaces');
  const activeProfileMarkup = multipleMembershipsHtml.slice(activeProfileStart, activeWorkspaceLabelIndex);
  assert.doesNotMatch(activeProfileMarkup, /Currently Selected Council/);
  assert.match(multipleMembershipsHtml, /site-nav__organization-avatar-fallback"[^>]*>[\s\S]*?CSC[\s\S]*?<\/span>/);
  assert.doesNotMatch(multipleMembershipsHtml, /site-nav__organization-logo/);
  assert.match(multipleMembershipsHtml, /class="site-nav__organization-avatar-fallback"/);
  assert.match(multipleMembershipsHtml, /First Council/);
  assert.match(noActiveWorkspaceHtml, /href="\/organizations\/9\/workspace"/);
  assert.match(noActiveWorkspaceHtml, /Second Council/);
  assert.match(singleMembershipHtml, /class="site-nav__workspace-label">Workspace<\/span>/);
  assert.match(singleMembershipHtml, /href="\/organizations\/9\/workspace"/);
  assert.doesNotMatch(singleMembershipHtml, /href="\/organizations\/9\/workspace"[^>]*aria-current=/);
  assert.doesNotMatch(singleMembershipHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu|site-nav__workspace-switcher-chevron/);
  assert.doesNotMatch(singleMembershipHtml, /src="\/js\/organization-workspace-switcher\.js"/);
  assert.doesNotMatch(singleMembershipHtml, /class="site-nav__organization-name"/);
  assert.match(fs.readFileSync(path.join(root, 'views', 'organization', 'workspace.ejs'), 'utf8'),
    /href="\/student\/organizations\/<%= organization\.id %>">Public organization profile/);
  assert.doesNotMatch(unauthorizedWorkspaceHtml, /site-nav__organization-link|First Council|data-workspace-switcher/);
  assert.match(sasoHtml, /data-unread-count-url="\/notifications\/unread-count"/);
});

test('main navbar dropdown interactions close native and workspace dropdowns consistently', () => {
  const mainScript = fs.readFileSync(path.join(root, 'public', 'js', 'main.js'), 'utf8');

  assert.match(mainScript, /function closeDropdowns\(except\)[\s\S]*?querySelectorAll\('details\[open\]'\)[\s\S]*?querySelectorAll\('\[data-workspace-switcher\]'\)/);
  assert.match(mainScript, /if \(!open\) closeDropdowns\(\);/);
  assert.match(mainScript, /if \(event\.target\.closest\('a'\)\) setMenu\(false\);/);
  assert.match(mainScript, /if \(!event\.target\.closest\('\.site-header details, \.site-header \[data-workspace-switcher\]'\)\) closeDropdowns\(\);/);
  assert.match(mainScript, /if \(event\.key === 'Escape'\)[\s\S]*?closeDropdowns\(\)/);
  assert.match(mainScript, /if \(workspaceSwitcher\) closeDropdowns\(workspaceSwitcher\);/);
});

test('student dashboard uses the same global navigation markup as other student pages', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const currentUser = {
    accountStatus: 'active',
    firstName: 'Test',
    lastName: 'Student',
    roles: ['student'],
    permissions: [],
    memberships: [{
      organization_id: 9,
      organization_name: 'Student Council',
      membership_role: 'member',
      membership_status: 'active',
      organization_status: 'active',
    }],
  };
  const workspaceMemberships = currentUser.memberships;
  const dashboardHtml = await ejs.renderFile(file, {
    currentUser,
    workspaceMemberships,
    activeNav: 'dashboard',
    currentPath: '/student/dashboard',
    csrfToken: 'test-token',
  });
  const profileHtml = await ejs.renderFile(file, {
    currentUser,
    workspaceMemberships,
    activeNav: 'profile',
    currentPath: '/student/profile',
    csrfToken: 'test-token',
  });

  for (const html of [dashboardHtml, profileHtml]) {
    assert.match(html, /data-nav="notifications"/);
    assert.match(html, /site-nav__settings-link site-nav__link" href="\/student\/profile"/);
    assert.match(html, /<li class="site-nav__theme-item">[\s\S]*?<\/li>\s*<\/ul>/);
    assert.equal((html.match(/data-theme-choice=/g) || []).length, 3);
    assert.doesNotMatch(html, /site-header--student-dashboard|site-nav__list--student-dashboard|site-nav__dashboard-search|site-nav__profile-menu|#activity-search/);
  }
});

test('organization workspaces and application pages omit the global footer while public pages retain it', async () => {
  const layout = path.join(root, 'views', 'layouts', 'main.ejs');
  const workspacePaths = [
    '/organizations/9/workspace',
    '/organizations/9/events',
    '/organizations/9/calendar',
    '/organizations/9/documents/3/download',
    '/organizations/9/minutes/4',
  ];
  const publicPaths = [
    '/',
    '/student/organizations',
    '/student/organizations/9',
    '/student/organizations/9/members',
    '/student/activities',
    '/student/activities/12',
  ];
  const applicationPaths = [
    '/student/dashboard',
    '/student/profile',
    '/student/participation',
    '/student/notifications',
    '/student/membership-applications',
    '/organizations/9/members',
    '/login',
    '/register',
    '/admin',
  ];
  const renderLayout = (currentPath, overrides = {}) => ejs.renderFile(layout, {
    pageTitle: 'Test page',
    pageDescription: 'Test page.',
    extraStyles: [],
    extraScripts: [],
    activeNav: null,
    currentPath,
    breadcrumbs: [
      { label: 'Organizations', href: '/organizations' },
      { label: 'Test page', href: null },
    ],
    flash: null,
    body: '<div>Page content</div>',
    showPublicFooter: false,
    organization: { id: 9, name: 'Test Organization' },
    membership: { membership_role: 'member' },
    currentUser: { id: 55, permissions: [] },
    canViewEvents: false,
    canViewDocuments: false,
    canViewMinutes: false,
    canManageMinutes: false,
    canManageMembers: false,
    organizationWorkspaceContext: {
      organization: { id: 9, name: 'Test Organization' },
      membership: { membership_role: 'member' },
      canViewEvents: false,
    },
    ...overrides,
  });

  for (const currentPath of workspacePaths) {
    const html = await renderLayout(currentPath);
    assert.doesNotMatch(html, /class="site-footer"/, currentPath);
    assert.match(html, /class="container[^"]*container--workspace/, currentPath);
    assert.match(html, /class="workspace-shell(?: workspace-shell--calendar)?"/, currentPath);
    assert.match(html, /<nav class="workspace-nav"/, currentPath);
    assert.match(html, /class="workspace-main-scroll"/, currentPath);
    if (currentPath.endsWith('/calendar')) {
      assert.match(html, /class="workspace-shell workspace-shell--calendar"/, currentPath);
      assert.doesNotMatch(html, /<aside class="workspace-context"/, currentPath);
    } else {
      assert.match(html, /<aside class="workspace-context"/, currentPath);
      assert.doesNotMatch(html, /workspace-shell--calendar/, currentPath);
    }
    assert.doesNotMatch(html, /class="breadcrumbs"|aria-label="Breadcrumb"/, currentPath);
  }

  for (const currentPath of publicPaths) {
    const html = await renderLayout(currentPath, { showPublicFooter: true });
    assert.match(html, /class="site-footer"/, currentPath);
    assert.doesNotMatch(html, /class="breadcrumbs"|aria-label="Breadcrumb"/, currentPath);
    assert.doesNotMatch(html, /class="container[^"]*container--workspace/, currentPath);
    // landing page (/) keeps its full container; every other page gets container--app
    if (currentPath === '/') {
      assert.doesNotMatch(html, /container--app/, currentPath + ' — landing must not have container--app');
    } else {
      assert.match(html, /container--app/, currentPath + ' — non-landing must have container--app');
    }
  }

  for (const currentPath of applicationPaths) {
    const html = await renderLayout(currentPath);
    assert.doesNotMatch(html, /class="site-footer"/, currentPath);
  }

  const unauthorizedWorkspace = await renderLayout('/organizations/9/workspace', {
    organization: null,
    membership: null,
    organizationWorkspaceContext: null,
  });
  assert.doesNotMatch(unauthorizedWorkspace, /class="workspace-shell"|<nav class="workspace-nav"/);
  assert.doesNotMatch(unauthorizedWorkspace, /container--organization-workspace/);
});

test('organization workspace fixes both sidebars while the center uses natural page scrolling', () => {
  const organizationCss = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const layoutCss = fs.readFileSync(path.join(root, 'public', 'css', 'layout.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const mainLayout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');

  assert.match(organizationCss, /\.container--organization-workspace\s*\{[^}]*position:\s*relative;[^}]*overflow:\s*visible;/);
  assert.match(organizationCss, /\.workspace-shell\s*\{[^}]*grid-template-columns:\s*var\(--sidebar-width\) minmax\(0, 1fr\) var\(\s*--workspace-context-width\s*\);[^}]*min-height:\s*calc\(\s*100vh/);
  const workspaceMainScroll = organizationCss.match(/\.workspace-main-scroll\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(workspaceMainScroll, /height:\s*auto;/);
  assert.match(workspaceMainScroll, /overflow:\s*visible;/);
  assert.doesNotMatch(workspaceMainScroll, /overflow-y:\s*auto|overflow:\s*auto/);
  assert.match(organizationCss, /\.workspace-shell > \.workspace-nav,[\s\S]*?\.workspace-shell > \.workspace-context\s*\{[^}]*position:\s*fixed;[^}]*top:\s*calc\(var\(--header-height\) \+ var\(--workspace-block-space\)\);[^}]*height:\s*calc\(\s*100dvh/);
  assert.match(organizationCss, /\.workspace-shell > \.workspace-nav\s*\{[^}]*left:\s*max\([\s\S]*?width:\s*var\(--sidebar-width\);/);
  assert.match(organizationCss, /\.workspace-shell > \.workspace-context\s*\{[^}]*right:\s*max\([\s\S]*?width:\s*var\(--workspace-context-width\);/);
  assert.match(organizationCss, /@media \(max-width:\s*760px\)\s*\{[\s\S]*?\.workspace-shell > \.workspace-nav\s*\{[^}]*position:\s*relative;[\s\S]*?\.workspace-shell > \.workspace-context\s*\{[^}]*position:\s*relative;/);
  assert.match(organizationCss, /\.container--organization-workspace\s*\{[^}]*padding:\s*clamp\(14px,\s*1\.5vw,\s*24px\)\s+clamp\(16px,\s*1\.8vw,\s*28px\);[^}]*--workspace-column-gap:\s*clamp\(24px,\s*5vw,\s*80px\);/);
  assert.match(layoutCss, /\.container--workspace\s*\{[^}]*width:\s*min\(100% - \(var\(--gutter\) \* 2\),\s*var\(--container-width\)\);/);
  assert.match(mainLayout, /hasOrganizationWorkspaceShell \? ' container--organization-workspace' : ''/);
  assert.match(mainLayout, /include\('\.\.\/organization\/partials\/nav'\)/);
  assert.match(mainLayout, /class="workspace-main-scroll"/);
  assert.match(mainLayout, /include\('\.\.\/organization\/partials\/context-panel'/);
  assert.match(mainLayout, /if \(!isOrganizationCalendarPage && !isOrganizationDocumentsPage\)/);
  assert.match(mainLayout, /isOrganizationDocumentsPage \? ' workspace-shell--documents' : ''/);
  assert.match(mainLayout, /workspace-shell--calendar/);
  assert.match(layoutCss, /\.container--app\s*\{[^}]*--container-width:\s*var\(--landing-header-width\)/);
  assert.match(organizationCss, /@media \(max-width:\s*1100px\)\s*\{[\s\S]*?--workspace-column-gap:\s*clamp\(14px,\s*2vw,\s*22px\);[\s\S]*?grid-template-columns:\s*var\(--sidebar-width\) minmax\(0, 1fr\) var\(\s*--workspace-context-width\s*\);/);
  assert.doesNotMatch(organizationCss, /\.workspace-page--with-nav > \.workspace-nav\s*\{[^}]*width:\s*248px;/);
  assert.match(organizationCss, /@media \(max-width:\s*760px\)\s*\{[\s\S]*?\.workspace-shell\s*\{[^}]*grid-template-rows:\s*auto auto minmax\(0, 1fr\);/);
  assert.match(organizationCss, /@media \(max-width:\s*760px\)\s*\{[\s\S]*?\.workspace-nav__scroll\s*\{[^}]*overflow-y:\s*auto;/);
  assert.match(responsiveCss, /@media \(max-width:\s*760px\)\s*\{[\s\S]*?\.container--organization-workspace \.workspace-shell > \.workspace-context\s*\{\s*display:\s*none;/);
  assert.doesNotMatch(responsiveCss, /\.workspace-page--with-nav > :not\(\.workspace-nav\)/);
});

test('organization profiles render the full primary navbar for SSC and college council members', async (t) => {
  let hasCurrentYearAssignment = true;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [hasCurrentYearAssignment ? params.slice(0, -1).map((organizationId) => ({
        organization_id: organizationId,
        id: 1,
        academic_year_id: 2026,
        position_id: 3,
        position_title: 'Public Relations Officer',
        position_is_active: 1,
      })) : []];
    }
    if (sql.includes('FROM organizations o') && sql.includes('o.id, o.name')) {
      const organizationId = Number(params[params.length - 1]);
      const isSsc = organizationId === 4;
      return [[{
        id: organizationId,
        name: isSsc ? 'Supreme Student Council' : 'College Council',
        description: 'Organization profile',
        logo_path: isSsc ? '/uploads/organizations/ssc-logo.png' : '/uploads/organizations/ccs-logo.png',
        cover_path: null,
        membership_applications_open: 1,
        organization_status: 'active',
        active_members_count: 5,
        user_membership_role: 'officer',
        user_membership_status: 'active',
        user_position_title: 'Public Relations Officer',
        user_has_pending_app: null,
        user_college_department_id: isSsc ? null : organizationId,
      }]];
    }
    if (sql.includes('FROM events e')) return [[]];
    if (sql.includes('FROM organization_documents d')) return [[]];
    return [[]];
  });

  const currentUser = {
    id: 50,
    accountStatus: 'active',
    roles: ['organization_member'],
    permissions: [],
    memberships: [
      {
        organization_id: 4,
        organization_name: 'Supreme Student Council',
        membership_role: 'officer',
        membership_status: 'active',
        organization_status: 'active',
        logo_path: '/uploads/organizations/ssc-logo.png',
      },
      {
        organization_id: 9,
        organization_name: 'College Council',
        membership_role: 'officer',
        membership_status: 'active',
        organization_status: 'active',
        logo_path: '/uploads/organizations/ccs-logo.png',
      },
    ],
  };
  const pageApp = express();
  pageApp.set('view engine', 'ejs');
  pageApp.set('views', path.join(root, 'views'));
  pageApp.use((req, res, next) => {
    req.currentUser = currentUser;
    res.locals.currentUser = currentUser;
    res.locals.csrfToken = 'navigation-test-token';
    next();
  });
  pageApp.use(attachWorkspaceNavigation);
  pageApp.use(renderPage);
  pageApp.get('/student/organizations/:id', organizationsController.showOrganizationDetail);
  pageApp.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  const browser = request(pageApp);
  for (const [organizationId, organizationName, logo] of [
    [4, 'Supreme Student Council', 'ssc-logo.png'],
    [9, 'College Council', 'ccs-logo.png'],
  ]) {
    const response = await browser.get(`/student/organizations/${organizationId}`).expect(200);
    const html = response.text;
    assert.match(html, /href="\/student\/dashboard"[^>]*data-nav="dashboard"/);
    assert.match(html, /href="\/student\/activities"[^>]*data-nav="activities"/);
    assert.match(html, /href="\/student\/organizations"[^>]*data-nav="organizations"/);
    assert.match(html, /href="\/student\/participation"[^>]*data-nav="participation"/);
    assert.match(html, /href="\/student\/participation"[^>]*data-nav="participation"[^>]*>[\s\S]*?My Events<\/a>/);
    assert.match(html, /href="\/student\/membership-applications"[^>]*data-nav="membership-applications"/);
    assert.match(html, /data-nav="notifications"/);
    assert.match(html, /href="\/student\/profile"[^>]*data-nav="profile"/);
    assert.match(html, /class="nav-icon"/);
    assert.match(html, new RegExp(`href="/organizations/${organizationId}/workspace"`));
    assert.match(html, new RegExp(`src="/uploads/organizations/${logo}"`));
    assert.match(html, new RegExp(`<h1>${organizationName}</h1>`));
    assert.match(html, /\/css\/responsive\.css/);
  }

  hasCurrentYearAssignment = false;
  const formerOfficerResponse = await browser.get('/student/organizations/4').expect(200);
  assert.doesNotMatch(formerOfficerResponse.text, /href="\/organizations\/4\/workspace"/);
  assert.match(formerOfficerResponse.text, /Workspace access requires an assignment in the current academic year/);

  const responsiveCss = await fs.promises.readFile(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  assert.match(responsiveCss, /@media \(min-width: 1281px\)[\s\S]*?\.site-nav__list\s*\{[^}]*flex-wrap:\s*wrap/s);
  assert.match(responsiveCss, /@media \(max-width: 1024px\)[\s\S]*?\.site-nav\.is-open[\s\S]*?overflow-y:\s*auto/s);
});

test('organization workspace navigation groups only working pages and highlights the active module', async () => {
  const file = path.join(root, 'views', 'organization', 'partials', 'nav.ejs');
  const base = {
    organization: { id: 9, name: 'College Student Council' },
    membership: { membership_role: 'president' },
    activeNav: 'workspace-events',
    canManageMembers: true,
    canManageMembershipApplications: true,
    canViewEvents: true,
    canCreateEvent: true,
    canViewDocuments: true,
    canManageBranding: true,
  };
  const presidentHtml = await ejs.renderFile(file, base);

  assert.doesNotMatch(presidentHtml, /Student Portal|href="\/student\/dashboard"/);
  assert.match(presidentHtml, /aria-label="Organization workspace"/);
  assert.doesNotMatch(presidentHtml, /College Student Council|president · CSC/);
  assert.doesNotMatch(presidentHtml, /site-nav__organization-avatar|data-organization-avatar/);
  assert.match(presidentHtml, /<p class="workspace-nav__section-title">Overview<\/p>/);
  assert.doesNotMatch(presidentHtml, /Page Navigator/);
  assert.match(presidentHtml, /Organization Management/);
  assert.match(presidentHtml, /Org\. Directory/);
  assert.doesNotMatch(presidentHtml, /Settings/);
  assert.match(presidentHtml, /Membership Applications/);
  assert.match(presidentHtml, /href="\/organizations\/9\/events" aria-current="page"[\s\S]*?<span>All Events<\/span>/);
  assert.match(presidentHtml, /Calendar/);
  assert.doesNotMatch(presidentHtml, /href="\/organizations\/9\/calendar" aria-current="page"/);
  assert.match(presidentHtml, /href="\/organizations\/9\/events\/new"[\s\S]*?<span>Create Event<\/span>/);
  assert.match(presidentHtml, /href="\/organizations\/9\/events\?section=drafts"[\s\S]*?<span>Drafts<\/span>/);
  assert.doesNotMatch(presidentHtml, /Manage Registrations|section=registrations/);
  assert.match(presidentHtml, /<p class="workspace-nav__section-title">Events &amp; Activities<\/p>/);
  const eventNavigationOrder = ['All Events', 'Calendar', 'Create Event', 'Drafts']
    .map((label) => presidentHtml.indexOf(`<span>${label}</span>`));
  assert.ok(eventNavigationOrder.every((position) => position >= 0));
  assert.deepEqual(eventNavigationOrder, [...eventNavigationOrder].sort((a, b) => a - b));
  assert.ok(
    presidentHtml.indexOf('Events &amp; Activities') < presidentHtml.indexOf('Documents')
  );
  assert.doesNotMatch(presidentHtml, /Forms|Planning|\/proposals/);
  assert.match(presidentHtml, /<span>Documents<\/span>/);
  assert.match(presidentHtml, /href="\/organizations\/9\/calendar"[\s\S]*?<span>Calendar<\/span>/);
  assert.match(presidentHtml, /href="\/organizations\/9\/workspace"[\s\S]*?<span>Dashboard<\/span>/);
  assert.doesNotMatch(presidentHtml, /Announcements|Reports|Audit History/);

  const eventsSubpages = [
    ['workspace-events', '/organizations/9/events'],
    ['workspace-calendar', '/organizations/9/calendar'],
    ['workspace-event-create', '/organizations/9/events/new'],
    ['workspace-event-drafts', '/organizations/9/events?section=drafts'],
  ];
  for (const [activeNav, href] of eventsSubpages) {
    const html = await ejs.renderFile(file, { ...base, activeNav });
    assert.match(html, new RegExp(`href="${href.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" aria-current="page"`));
  }

  const sscHtml = await ejs.renderFile(file, {
    ...base,
    organization: {
      id: 4,
      name: 'Supreme Student Council',
      logo_path: '/uploads/organizations/ssc-logo.png',
    },
    membership: { membership_role: 'officer' },
    activeNav: 'workspace-workspace',
    currentUser: {
      id: 44,
      roles: ['organization_member'],
      permissions: [],
    },
  });
  assert.doesNotMatch(sscHtml, /site-nav__organization-avatar|data-organization-avatar/);
  assert.doesNotMatch(sscHtml, /Governance Overview|href="\/ssc(?:\/|")/);

  const memberHtml = await ejs.renderFile(file, {
    ...base,
    membership: { membership_role: 'member' },
    canManageMembers: false,
    canManageMembershipApplications: false,
    canViewEvents: false,
    canViewDocuments: false,
    canManageBranding: false,
  });
  assert.match(memberHtml, /Org\. Directory/);
  assert.doesNotMatch(memberHtml, /Membership Applications|Events &amp; Activities|Calendar|Task Management|Documents|My Tasks|\/tasks|\/my-tasks/);
  assert.doesNotMatch(memberHtml, /href="\/organizations\/9\/proposals|Forms|Planning/);
});

test('global workspace switcher uses only eligible workspaces and marks the active organization', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const currentWorkspace = {
    organization_id: 9,
    organization_name: 'College Student Council',
    membership_role: 'custom-role',
    membership_status: 'active',
    organization_status: 'active',
    logo_path: '/uploads/organizations/college-council.png',
  };
  const secondWorkspace = {
    organization_id: 4,
    organization_name: 'Engineering Society',
    membership_role: 'another-custom-role',
    membership_status: 'active',
    organization_status: 'active',
    logo_path: '/uploads/organizations/engineering-society.png',
  };
  const base = {
    currentUser: {
      id: 44,
      accountStatus: 'active',
      roles: ['student'],
      permissions: [],
      memberships: [currentWorkspace, secondWorkspace],
    },
    workspaceMemberships: [currentWorkspace],
    currentPath: '/organizations/9/workspace',
    activeNav: 'workspace-workspace',
    csrfToken: 'test-token',
  };

  const noWorkspaceHtml = await ejs.renderFile(file, {
    ...base,
    currentUser: { ...base.currentUser, memberships: [] },
    workspaceMemberships: [],
    currentPath: '/student/dashboard',
    activeNav: 'dashboard',
  });
  assert.doesNotMatch(noWorkspaceHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu/);
  assert.match(noWorkspaceHtml, /href="\/student\/organizations"[^>]*data-nav="organizations"/);

  const singleWorkspaceHtml = await ejs.renderFile(file, {
    ...base,
    currentUser: { ...base.currentUser, memberships: [currentWorkspace] },
    workspaceMemberships: [currentWorkspace],
  });
  assert.match(singleWorkspaceHtml, /<a[\s\S]*?href="\/organizations\/9\/workspace"[\s\S]*?class="site-nav__workspace-label">Workspace<\/span>[\s\S]*?<\/a>/);
  assert.match(singleWorkspaceHtml, /href="\/organizations\/9\/workspace"[\s\S]*?aria-current="page"/);
  assert.doesNotMatch(singleWorkspaceHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu|site-nav__workspace-switcher-chevron|aria-haspopup/);
  assert.equal((singleWorkspaceHtml.match(/class="site-nav__switcher-option"/g) || []).length, 0);
  assert.match(singleWorkspaceHtml, /class="site-nav__organization-avatar"/);
  assert.doesNotMatch(singleWorkspaceHtml, /src="\/js\/organization-workspace-switcher\.js"/);
  assert.doesNotMatch(singleWorkspaceHtml, /workspace-nav__switcher/);
  assert.doesNotMatch(singleWorkspaceHtml, /class="site-nav__organization-name"/);

  const multipleWorkspaceHtml = await ejs.renderFile(file, {
    ...base,
    currentUser: {
      ...base.currentUser,
      memberships: [
        ...base.currentUser.memberships,
        {
          organization_id: 13,
          organization_name: 'Ineligible Organization',
          membership_status: 'active',
          organization_status: 'active',
        },
      ],
    },
    workspaceMemberships: [currentWorkspace, secondWorkspace],
  });

  const switcherButtonAttributeIndex = multipleWorkspaceHtml.indexOf('data-workspace-switcher-toggle');
  const switcherButtonStart = multipleWorkspaceHtml.lastIndexOf('<button', switcherButtonAttributeIndex);
  const switcherButtonEnd = multipleWorkspaceHtml.indexOf('</button>', switcherButtonAttributeIndex) + '</button>'.length;
  assert.ok(switcherButtonStart >= 0 && switcherButtonEnd > switcherButtonStart);
  const switcherButtonMarkup = multipleWorkspaceHtml.slice(switcherButtonStart, switcherButtonEnd);
  const profileIndex = switcherButtonMarkup.indexOf('class="site-nav__organization-profile"');
  const workspaceLabelIndex = switcherButtonMarkup.indexOf('class="site-nav__workspace-label">Workspaces');
  const chevronIndex = switcherButtonMarkup.indexOf('class="site-nav__workspace-switcher-chevron"');
  assert.ok(profileIndex >= 0 && profileIndex < workspaceLabelIndex && workspaceLabelIndex < chevronIndex);
  assert.match(switcherButtonMarkup, /<button[\s\S]*?data-workspace-switcher-toggle[\s\S]*?site-nav__organization-profile[\s\S]*?Workspaces[\s\S]*?site-nav__workspace-switcher-chevron[\s\S]*?<\/button>/);
  assert.doesNotMatch(switcherButtonMarkup, /href=/);
  assert.match(multipleWorkspaceHtml.slice(switcherButtonEnd), /class="site-nav__switcher-menu"[\s\S]*?hidden/);
  assert.match(multipleWorkspaceHtml, /class="site-nav__account-item site-nav__organization-switcher"/);
  assert.doesNotMatch(multipleWorkspaceHtml, /class="site-nav__organization-name"/);
  const profileMarkup = switcherButtonMarkup.slice(profileIndex, workspaceLabelIndex);
  assert.match(profileMarkup, /site-nav__organization-avatar/);
  assert.doesNotMatch(profileMarkup, /College Student Council/);
  assert.match(multipleWorkspaceHtml, /data-organization-avatar[\s\S]*?src="\/uploads\/organizations\/college-council\.png"/);
  assert.match(switcherButtonMarkup, /aria-haspopup="true"[\s\S]*?aria-expanded="false"/);
  assert.match(multipleWorkspaceHtml, /href="\/organizations\/9\/workspace"[\s\S]*?aria-current="true"/);
  assert.match(multipleWorkspaceHtml, /href="\/organizations\/4\/workspace"/);
  assert.equal((multipleWorkspaceHtml.match(/class="site-nav__switcher-option"/g) || []).length, 2);
  assert.match(multipleWorkspaceHtml, /Engineering Society/);
  assert.match(multipleWorkspaceHtml, /src="\/uploads\/organizations\/engineering-society\.png"/);
  assert.doesNotMatch(multipleWorkspaceHtml, /Ineligible Organization/);
  assert.doesNotMatch(multipleWorkspaceHtml, /workspace-nav__switcher/);

  const thirdWorkspace = {
    organization_id: 18,
    organization_name: 'Student Research Society',
    membership_status: 'active',
    organization_status: 'active',
  };
  const threeWorkspaceHtml = await ejs.renderFile(file, {
    ...base,
    workspaceMemberships: [currentWorkspace, secondWorkspace, thirdWorkspace],
  });
  assert.equal((threeWorkspaceHtml.match(/class="site-nav__switcher-option"/g) || []).length, 3);
  assert.match(threeWorkspaceHtml, /href="\/organizations\/18\/workspace"/);
  assert.match(threeWorkspaceHtml, /Student Research Society/);
  assert.match(threeWorkspaceHtml, /class="site-nav__workspace-label">Workspaces<\/span>/);
  assert.match(threeWorkspaceHtml, /class="site-nav__workspace-switcher-chevron"/);

  const switchedWorkspaceHtml = await ejs.renderFile(file, {
    ...base,
    workspaceMemberships: [currentWorkspace, secondWorkspace],
    currentPath: '/organizations/4/workspace',
  });
  const switchedButtonAttributeIndex = switchedWorkspaceHtml.indexOf('data-workspace-switcher-toggle');
  const switchedButtonStart = switchedWorkspaceHtml.lastIndexOf('<button', switchedButtonAttributeIndex);
  const switchedButtonEnd = switchedWorkspaceHtml.indexOf('</button>', switchedButtonAttributeIndex) + '</button>'.length;
  const switchedButtonMarkup = switchedWorkspaceHtml.slice(switchedButtonStart, switchedButtonEnd);
  const switchedProfileIndex = switchedButtonMarkup.indexOf('class="site-nav__organization-profile"');
  const switchedLabelIndex = switchedButtonMarkup.indexOf('class="site-nav__workspace-label">Workspaces');
  const switchedProfileMarkup = switchedButtonMarkup.slice(switchedProfileIndex, switchedLabelIndex);
  assert.match(switchedProfileMarkup, /src="\/uploads\/organizations\/engineering-society\.png"/);
  assert.doesNotMatch(switchedProfileMarkup, /Engineering Society/);
  assert.match(switchedWorkspaceHtml, /href="\/organizations\/4\/workspace"[\s\S]*?aria-current="true"/);
  assert.doesNotMatch(switchedWorkspaceHtml, /class="site-nav__organization-name"/);

  const systemAdminHtml = await ejs.renderFile(file, {
    ...base,
    currentUser: {
      ...base.currentUser,
      roles: ['system_admin'],
    },
    workspaceMemberships: [],
    currentPath: '/admin',
  });
  assert.doesNotMatch(systemAdminHtml, /data-workspace-switcher-toggle|data-workspace-switcher-menu/);
});

test('global Workspaces navigation is active only on organization workspace routes', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const workspace = {
    organization_id: 9,
    organization_name: 'College Student Council',
    membership_status: 'active',
    organization_status: 'active',
  };
  const secondWorkspace = {
    organization_id: 4,
    organization_name: 'Engineering Society',
    membership_status: 'active',
    organization_status: 'active',
  };

  async function assertWorkspaceActive(currentPath, expectedActive, workspaces = [workspace], roles = ['student']) {
    const html = await ejs.renderFile(file, {
      currentUser: {
        id: 44,
        accountStatus: 'active',
        roles,
        permissions: [],
        memberships: workspaces,
      },
      workspaceMemberships: workspaces,
      currentPath,
      activeNav: resolveActiveNav(currentPath),
      csrfToken: 'test-token',
    });
    if (roles.includes('system_admin')) {
      assert.doesNotMatch(html, /site-nav__organization-link[^"]*is-active/);
      return;
    }
    const switcherIndex = html.indexOf('site-nav__organization-link');
    assert.notEqual(switcherIndex, -1, currentPath);
    const switcherStart = html.lastIndexOf('<li', switcherIndex);
    const switcherEnd = html.indexOf('</li>', switcherIndex) + '</li>'.length;
    const switcherMarkup = html.slice(switcherStart, switcherEnd);
    const control = switcherMarkup.match(/<(?:a|button)\b[^>]*site-nav__organization-link[^>]*>/);
    assert.ok(control, currentPath);
    assert.equal(/\bis-active\b/.test(control[0]), expectedActive, currentPath);
    if (workspaces.length === 1) {
      assert.match(switcherMarkup, /class="site-nav__workspace-label">Workspace<\/span>/);
      assert.doesNotMatch(switcherMarkup, /data-workspace-switcher-toggle|data-workspace-switcher-menu|site-nav__workspace-switcher-chevron/);
    } else {
      assert.match(switcherMarkup, /class="site-nav__workspace-label">Workspaces<\/span>/);
      assert.match(switcherMarkup, /data-workspace-switcher-toggle[\s\S]*?data-workspace-switcher-menu/);
    }
  }

  for (const currentPath of [
    '/organizations/123/workspace',
    '/organizations/123/events',
    '/organizations/123/events/new',
    '/organizations/123/documents/8/download',
  ]) {
    await assertWorkspaceActive(currentPath, true);
    await assertWorkspaceActive(currentPath, true, [workspace, secondWorkspace]);
  }

  for (const currentPath of [
    '/events',
    '/notifications',
    '/profile',
    '/',
    '/admin',
    '/admin/users',
    '/organizations/abc/events',
    '/organizations/123/events-archive',
    '/organizations/1234events',
  ]) {
    await assertWorkspaceActive(currentPath, false);
  }

  await assertWorkspaceActive('/admin/users', false, [workspace], ['system_admin']);
});

test('mobile drawer and workspace dropdown controls open and close consistently', () => {
  function createEventTarget(tagName) {
    const listeners = new Map();
    const attributes = {};
    const classNames = new Set();
    return {
      tagName: tagName ? tagName.toUpperCase() : '',
      attributes,
      listeners,
      parentElement: null,
      addEventListener(type, listener) {
        const registered = listeners.get(type) || [];
        registered.push(listener);
        listeners.set(type, registered);
      },
      dispatch(type, event) {
        for (const listener of listeners.get(type) || []) listener(event);
      },
      getAttribute(name) {
        return attributes[name] || null;
      },
      setAttribute(name, value) {
        attributes[name] = value;
      },
      classList: {
        add(name) {
          classNames.add(name);
        },
        contains(name) {
          return classNames.has(name);
        },
        toggle(name, force) {
          const shouldAdd = force === undefined ? !classNames.has(name) : force;
          if (shouldAdd) classNames.add(name);
          else classNames.delete(name);
          return shouldAdd;
        },
      },
    };
  }

  const document = Object.assign(createEventTarget(), {
    body: createEventTarget('body'),
    querySelectorAll(selector) {
      if (selector === '[data-workspace-switcher]') return [switcherRoot];
      return [];
    },
    querySelector(selector) {
      if (selector === '.site-header') return header;
      if (selector === '.nav-toggle') return navToggle;
      return null;
    },
    getElementById(id) {
      return id === 'site-nav' ? nav : null;
    },
  });
  const window = Object.assign(createEventTarget(), {
    innerWidth: 1440,
    innerHeight: 600,
    location: {
      href: '/organizations/9/workspace',
      pathname: '/organizations/9/workspace',
      search: '',
    },
    localStorage: { setItem() {} },
    matchMedia(query) {
      return Object.assign(createEventTarget(), { matches: query === '(max-width: 1024px)' });
    },
  });
  const header = Object.assign(createEventTarget('header'), {
    classList: createEventTarget().classList,
    querySelector() {
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'details[open]') return details.open ? [details] : [];
      if (selector === '[data-workspace-switcher]') return [switcherRoot];
      return [];
    },
  });
  const nav = Object.assign(createEventTarget('nav'), {
    classList: createEventTarget().classList,
    querySelector() {
      return null;
    },
  });
  const navToggle = Object.assign(createEventTarget('button'), {
    attributes: { 'aria-expanded': 'false' },
    getAttribute(name) {
      return this.attributes[name] || null;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    focus() {
      this.focused = true;
    },
  });
  const switcherRoot = Object.assign(createEventTarget('li'), {
    querySelector(selector) {
      if (selector === '[data-workspace-switcher-toggle]') return button;
      if (selector === '[data-workspace-switcher-menu]') return menu;
      return null;
    },
    contains(target) {
      return target === button || target === menu || target === selectedLink;
    },
  });
  const button = Object.assign(createEventTarget('button'), {
    attributes: { 'aria-expanded': 'false' },
    getAttribute(name) {
      return this.attributes[name] || null;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    getBoundingClientRect() {
      return { bottom: 140 };
    },
    focus() {
      this.focused = true;
    },
  });
  const menu = Object.assign(createEventTarget('div'), {
    hidden: true,
    style: {},
    scrollHeight: 180,
    querySelectorAll() {
      return [];
    },
  });
  const selectedLink = createEventTarget('a');
  const details = Object.assign(createEventTarget('details'), {
    open: false,
    matches(selector) {
      return selector === 'details';
    },
    querySelector() {
      return summary;
    },
  });
  const summary = createEventTarget('summary');
  const outside = createEventTarget('div');

  nav.parentElement = header;
  navToggle.parentElement = header;
  switcherRoot.parentElement = nav;
  button.parentElement = switcherRoot;
  menu.parentElement = switcherRoot;
  selectedLink.parentElement = menu;
  details.parentElement = nav;
  summary.parentElement = details;

  function hasAncestor(node, ancestor) {
    while (node) {
      if (node === ancestor) return true;
      node = node.parentElement;
    }
    return false;
  }

  function closest(node, selector) {
    if (selector === 'a') return hasAncestor(node, selectedLink) ? selectedLink : null;
    if (selector === 'summary') return hasAncestor(node, summary) ? summary : null;
    if (selector === 'button, input[type="submit"], [role="menuitem"]') {
      if (hasAncestor(node, button)) return button;
      if (hasAncestor(node, navToggle)) return navToggle;
      return null;
    }
    if (selector === '[data-workspace-switcher-toggle]') {
      return hasAncestor(node, button) ? button : null;
    }
    if (selector === '[data-workspace-switcher]') {
      return hasAncestor(node, switcherRoot) ? switcherRoot : null;
    }
    if (selector === '.site-header') return hasAncestor(node, header) ? header : null;
    if (selector === '.site-header details') return hasAncestor(node, details) ? details : null;
    if (selector === '.site-header details, .site-header [data-workspace-switcher]') {
      if (hasAncestor(node, details)) return details;
      if (hasAncestor(node, switcherRoot)) return switcherRoot;
    }
    return null;
  }

  [button, navToggle, selectedLink, summary, details, outside].forEach((element) => {
    element.closest = function (selector) {
      return closest(this, selector);
    };
  });

  function click(target) {
    const event = { target };
    let current = target;
    while (current) {
      current.dispatch('click', event);
      current = current.parentElement;
    }
    document.dispatch('click', event);
    if (target === summary) details.open = !details.open;
  }

  const switcherScript = fs.readFileSync(
    path.join(root, 'public', 'js', 'organization-workspace-switcher.js'),
    'utf8'
  );
  const mainScript = fs.readFileSync(path.join(root, 'public', 'js', 'main.js'), 'utf8');
  vm.runInNewContext(switcherScript, { document, window });
  vm.runInNewContext(mainScript, { document, window, URLSearchParams });

  click(button);
  assert.equal(menu.hidden, false, 'the menu stays visible after the click bubbles to the document');
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(menu.style.maxHeight, '180px');

  click(button);
  assert.equal(menu.hidden, true, 'clicking the trigger again closes the menu');
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  click(button);
  click(summary);
  assert.equal(menu.hidden, true, 'opening another navbar dropdown closes Workspaces');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(details.open, true, 'the other navbar dropdown still opens');

  click(button);
  assert.equal(details.open, false, 'opening Workspaces closes the other dropdown');
  assert.equal(menu.hidden, false);
  click(selectedLink);
  assert.equal(menu.hidden, true, 'selecting an organization closes the menu');
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  click(button);
  click(outside);
  assert.equal(menu.hidden, true, 'clicking outside closes the menu');
  assert.equal(button.getAttribute('aria-expanded'), 'false');

  click(button);
  document.dispatch('keydown', { key: 'Escape' });
  assert.equal(menu.hidden, true, 'Escape closes the menu');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(button.focused, true);

  click(navToggle);
  assert.equal(nav.classList.contains('is-open'), true);
  assert.equal(navToggle.getAttribute('aria-expanded'), 'true');
  assert.equal(document.body.classList.contains('has-mobile-navigation-open'), true);

  click(navToggle);
  assert.equal(nav.classList.contains('is-open'), false);
  assert.equal(navToggle.getAttribute('aria-expanded'), 'false');
  assert.equal(document.body.classList.contains('has-mobile-navigation-open'), false);
  assert.equal(navToggle.focused, true);
});

test('an authenticated SSC-only account can use the existing student portal route', async (t) => {
  t.mock.method(pool, 'execute', async () => [[{ unread: 2 }]]);
  const testApp = express();
  testApp.use((req, res, next) => {
    req.currentUser = { id: 54, accountStatus: 'active', roles: ['organization_member'], permissions: [] };
    next();
  });
  testApp.use('/student', studentRouter);

  const response = await request(testApp).get('/student/notifications/unread-count');
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { unreadCount: 2 });
});

test('SSC and College Council share all permission-eligible workspace navigation', async () => {
  const file = path.join(root, 'views', 'organization', 'partials', 'nav.ejs');
  const sharedLocals = {
    membership: { membership_role: 'president', position_title: 'President' },
    activeNav: 'workspace-workspace',
    canManageMembers: true,
    canViewEvents: true,
    canViewDocuments: true,
    canViewMinutes: true,
    canManageMinutes: true,
    canManageBranding: true,
  };
  const collegeCouncilHtml = await ejs.renderFile(file, {
    ...sharedLocals,
    organization: { id: 9, name: 'College Council' },
    currentUser: {
      id: 44,
      roles: ['organization_member'],
      permissions: [],
    },
  });
  const sscHtml = await ejs.renderFile(file, {
    ...sharedLocals,
    organization: { id: 4, name: 'Supreme Student Council' },
    currentUser: {
      id: 55,
      roles: ['organization_member'],
      permissions: [],
    },
  });
  const organizationLinks = (html) =>
    [...html.matchAll(/href="(\/organizations\/\d+[^"]*)"/g)]
      .map((match) => match[1].replace(/^\/organizations\/\d+/, ''));
  const coreLinks = organizationLinks(collegeCouncilHtml);

  assert.deepEqual(organizationLinks(sscHtml), coreLinks);
  assert.doesNotMatch(sscHtml, /Governance Overview|SSC Overview/);
  assert.doesNotMatch(collegeCouncilHtml, /Governance Overview|SSC Overview/);
});

test('profile editing and logout stay in the avatar menu, not the mobile drawer', async () => {
  const headerFile = path.join(root, 'views', 'partials', 'header.ejs');
  const profileFile = path.join(root, 'views', 'student', 'profile.ejs');
  const roles = [
    { roles: ['student'] },
    { roles: ['organization_member'] },
    { roles: ['student', 'organization_member'] },
    { roles: ['system_admin'] },
  ];

  for (const { roles: userRoles } of roles) {
    const headerHtml = await ejs.renderFile(headerFile, {
      currentUser: { roles: userRoles, permissions: [], memberships: [] },
      activeNav: 'profile',
      currentPath: '/student/profile',
      csrfToken: 'test-token',
    });
    assert.match(headerHtml, /class="[^"]*site-nav__settings-menu[\s\S]*?<form action="\/logout" method="POST" class="site-nav__settings-logout-form">[\s\S]*?name="_csrf" value="test-token"[\s\S]*?data-lucide="log-out"[\s\S]*?Sign Out[\s\S]*?<\/form>/, userRoles.join(', '));
    const navigationHtml = headerHtml.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)?.[0];
    assert.ok(navigationHtml, userRoles.join(', '));
    assert.doesNotMatch(navigationHtml, /site-nav__mobile-logout|Sign Out/, userRoles.join(', '));
    assert.equal((headerHtml.match(/action="\/logout"/g) || []).length, 1, userRoles.join(', '));
    if (userRoles.includes('system_admin')) {
      assert.doesNotMatch(headerHtml, /href="\/student\/profile"[^>]*data-nav="profile"/, userRoles.join(', '));
      assert.doesNotMatch(headerHtml, /data-nav="notifications"/, userRoles.join(', '));
      continue;
    }
    assert.match(headerHtml, /href="\/student\/profile"[^>]*data-nav="profile"/, userRoles.join(', '));
    assert.doesNotMatch(headerHtml, /href="\/account"|Account Overview/i, userRoles.join(', '));
  }

  const profileHtml = await ejs.renderFile(profileFile, {
    user: {
      firstName: 'Demo',
      middleName: '',
      lastName: 'User',
      studentId: '',
      email: 'demo@example.test',
    },
    csrfToken: 'test-token',
    errors: {},
  });

  assert.doesNotMatch(profileHtml, /Account overview|href="\/account"/i);
  assert.doesNotMatch(profileHtml, /action="\/logout"|Sign Out/);
  assert.match(profileHtml, /<button class="button button--primary" type="submit" form="student-profile-form">Save profile<\/button>/);
});

test('sidebar layout styles are scoped to organization pages that include the sidebar', async () => {
  const organizationViews = path.join(root, 'views', 'organization');
  const workspaceViews = fs.readdirSync(organizationViews)
    .filter((file) => file.endsWith('.ejs'))
    .filter((file) => fs.readFileSync(path.join(organizationViews, file), 'utf8').includes('workspace-page--with-nav'));
  const css = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const mainLayout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const componentCss = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const studentOrganizationDetail = fs.readFileSync(
    path.join(root, 'views', 'student', 'organization-detail.ejs'),
    'utf8'
  );

  assert.ok(workspaceViews.length > 0);
  for (const file of workspaceViews) {
    const markup = fs.readFileSync(path.join(organizationViews, file), 'utf8');
    assert.match(markup, /class="workspace-page workspace-page--with-nav(?: [^"]*)?"/, file);
    assert.doesNotMatch(markup, /include\('partials\/nav'\)/, file);
  }
  assert.match(mainLayout, /include\('\.\.\/organization\/partials\/nav'\)/);
  assert.match(css, /\.workspace-shell\s*\{[^}]*grid-template-columns:\s*var\(--sidebar-width\) minmax\(0, 1fr\) var\(\s*--workspace-context-width\s*\);/);
  const workspaceMainScroll = css.match(/\.workspace-main-scroll\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(workspaceMainScroll, /overflow:\s*visible;/);
  assert.doesNotMatch(workspaceMainScroll, /overflow-y:\s*auto|overflow:\s*auto/);
  assert.match(css, /\.workspace-page\s*\{[\s\S]*?display:\s*flex;[\s\S]*?padding:\s*var\(--section-space\)\s+0;/);
  assert.match(componentCss, /\.site-nav__organization-avatar\s*\{[^}]*width:\s*26px;[^}]*height:\s*26px;[^}]*border-radius:\s*50%;[^}]*overflow:\s*hidden;/);
  assert.match(componentCss, /\.site-nav__organization-logo\s*\{[^}]*object-fit:\s*cover;/);
  const mainScript = fs.readFileSync(path.join(root, 'public', 'js', 'main.js'), 'utf8');
  assert.match(mainScript, /image\.addEventListener\('error', showFallback/);
  assert.match(mainScript, /if \(image\.complete && image\.naturalWidth === 0\) showFallback\(\);/);
  assert.match(responsiveCss, /\.site-nav__organization-link\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*100%;/);
  assert.match(css, /\.workspace-nav__card\s*\{[\s\S]*?border:\s*1px solid var\(--color-border\);[\s\S]*?background:\s*var\(--color-surface\);[\s\S]*?box-shadow:\s*var\(--shadow-card\);/);
  const workspaceNavCard = css.match(/\.workspace-nav__card\s*\{([^}]*)\}/)?.[1] || '';
  const workspaceNavScroll = css.match(/\.workspace-nav__scroll\s*\{([^}]*)\}/)?.[1] || '';
  assert.match(css, /\.workspace-shell > \.workspace-nav\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*1;/);
  assert.match(workspaceNavCard, /min-height:\s*0;[^}]*height:\s*100%;/);
  assert.doesNotMatch(workspaceNavCard, /overflow-y:\s*auto;/);
  assert.match(css, /\.workspace-nav__scroll\s*\{[^}]*flex:\s*1 1 0%;[^}]*height:\s*0;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;[^}]*overscroll-behavior:\s*contain;/);
  assert.match(workspaceNavScroll, /min-width:\s*0;/);
  assert.match(workspaceNavScroll, /max-width:\s*100%;/);
  assert.match(workspaceNavScroll, /max-height:\s*100%;/);
  assert.match(css, /\.workspace-fixed-menu\s*\{[^}]*display:\s*grid;/);
  assert.match(css, /\.workspace-nav__item\s*\{[^}]*max-width:\s*100%;[^}]*min-width:\s*0;/);
  assert.doesNotMatch(css, /workspace-nav__drawer|workspace-nav__toggle|branched-menu__head|branched-menu__body/);
  assert.doesNotMatch(css, /workspace-nav-accent|workspace-nav__card::before|#fffdfd|rgba\(220,\s*89,\s*116/);
  assert.match(css, /\.workspace-nav__item\[aria-current="page"\]\s*\{[\s\S]*?background:\s*var\(--color-brand-soft\);[\s\S]*?color:\s*var\(--color-brand\);/);
  assert.doesNotMatch(mainLayout, /branched-workspace-nav\.js/);
  assert.match(responsiveCss, /@media \(max-width:\s*900px\)\s*\{[\s\S]*?\.page-auth \.auth-card,[\s\S]*?\.page-auth \.auth-info-card\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1;/);
  assert.match(studentOrganizationDetail, /class="[^"]*\bworkspace-page\b[^"]*"/);
  assert.doesNotMatch(studentOrganizationDetail, /workspace-page--with-nav|include\(['"]\.\.\/organization\/partials\/nav/);
});

test('organization workspace navigation marks exactly the current page', async () => {
  const organizationNav = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'nav.ejs'),
    {
      organization: { id: 9, name: 'College Student Council' },
      membership: { membership_role: 'president' },
      activeNav: resolveActiveNav('/organizations/9/events/3/edit'),
      canManageMembers: true,
      canViewEvents: true,
      canViewDocuments: true,
    }
  );
  assert.match(organizationNav, /class="workspace-nav__scroll"/);
  assert.match(organizationNav, /href="\/organizations\/9\/events" aria-current="page"/);
  assert.equal((organizationNav.match(/aria-current="page"/g) || []).length, 1);
});

test('workspace Posts appears between Events and the organization directory', async () => {
  const organizationNav = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'nav.ejs'),
    {
      organization: { id: 9, name: 'College Student Council' },
      membership: { membership_role: 'president' },
      activeNav: resolveActiveNav('/organizations/9/posts'),
      canManageMembers: true,
      canViewEvents: true,
      canViewDocuments: true,
      canViewMinutes: true,
    }
  );
  const eventsIndex = organizationNav.indexOf('Events &amp; Activities');
  const postsIndex = organizationNav.indexOf('>Posts</span>');
  const directoryIndex = organizationNav.indexOf('>Org. Directory</span>');
  assert.ok(eventsIndex >= 0 && postsIndex > eventsIndex && directoryIndex > postsIndex);
  assert.match(organizationNav, /href="\/organizations\/9\/posts" aria-current="page">[\s\S]*?data-lucide="megaphone"/);
});

test('membership applications navigation persists across workspace pages using organization-scoped access', async () => {
  const navFile = path.join(root, 'views', 'organization', 'partials', 'nav.ejs');
  const workspacePaths = [
    '/organizations/9/workspace',
    '/organizations/9/events',
    '/organizations/9/members',
    '/organizations/9/documents',
    '/organizations/9/minutes',
    '/organizations/9/posts',
  ];
  const authorizedPermissions = [
    'organization.membership_manage',
    'organization.event_view',
    'organization.document_view',
    'organization.minutes_view',
  ];

  for (const pathname of workspacePaths) {
    const locals = organizationWorkspaceLocals({
      currentOrganization: { id: 9, name: 'Organization 9', membership_applications_open: 1 },
      currentMembership: { membership_status: 'active' },
      currentOrganizationPermissions: authorizedPermissions,
      originalUrl: pathname,
    });
    const html = await ejs.renderFile(navFile, locals);
    assert.match(html, /href="\/organizations\/9\/applications"/, pathname);
    assert.doesNotMatch(html, /href="\/organizations\/9\/applications" aria-current="page"/, pathname);
  }

  const unauthorizedLocals = organizationWorkspaceLocals({
    currentOrganization: { id: 9, name: 'Organization 9' },
    currentMembership: { membership_status: 'active' },
    currentOrganizationPermissions: ['organization.event_view'],
    originalUrl: '/organizations/9/events',
  });
  const unauthorizedHtml = await ejs.renderFile(navFile, unauthorizedLocals);
  assert.doesNotMatch(unauthorizedHtml, /Membership Applications/);

  const switchedOrganizationLocals = organizationWorkspaceLocals({
    currentOrganization: { id: 10, name: 'Organization 10' },
    currentMembership: { membership_status: 'active' },
    currentOrganizationPermissions: ['organization.event_view'],
    originalUrl: '/organizations/10/events',
  });
  const switchedOrganizationHtml = await ejs.renderFile(navFile, switchedOrganizationLocals);
  assert.doesNotMatch(switchedOrganizationHtml, /Membership Applications/);

  const presidentAuthorityLocals = organizationWorkspaceLocals({
    currentOrganization: { id: 10, name: 'Organization 10' },
    currentMembership: { membership_status: 'active' },
    currentOrganizationPermissions: [],
    isPresidentAuthority: true,
    originalUrl: '/organizations/10/applications/42/review',
  });
  const presidentAuthorityHtml = await ejs.renderFile(navFile, presidentAuthorityLocals);
  assert.match(presidentAuthorityHtml, /href="\/organizations\/10\/applications" aria-current="page"/);
});

test('navigation destinations resolve to protected portal routes', async (t) => {
  const destinations = [
    '/admin',
    '/admin/organizations',
    '/admin/users',
    '/admin/audit-logs',
    '/admin/audit-logs/export.csv',
    '/student/dashboard',
    '/student/participation',
    '/student/membership-applications',
    '/student/notifications',
    '/notifications',
    '/notifications/unread-count',
    '/notifications/recent',
    '/student/profile',
    '/organizations/9/workspace',
    '/organizations/9/posts',
    '/organizations/9/minutes',
    '/organizations/9/calendar',
    '/organizations/9/members',
    '/organizations/9/applications',
    '/organizations/9/events',
    '/organizations/9/documents',
  ];

  for (const destination of destinations) {
    await t.test(`GET ${destination} reaches authentication`, async () => {
      const response = await request(app).get(destination);
      assert.equal(response.status, 302);
      assert.match(response.headers.location, /^\/login\?returnTo=/);
    });
  }
});

test('public activity and organization pages are accessible without authentication', async () => {
  const { listActiveOrganizations } = require('../services/organization.service');
  const organizations = await listActiveOrganizations();
  assert.ok(organizations.length > 0, 'the integration database has active organizations');

  for (const destination of [
    '/student/activities',
    '/student/organizations',
    `/student/organizations/${organizations[0].id}`,
  ]) {
    const response = await request(app).get(destination);
    assert.equal(response.status, 200, `${destination} is public`);
    assert.doesNotMatch(response.headers.location || '', /^\/login/);
  }

  const publicDocumentResponse = await request(app)
    .get(`/student/organizations/${organizations[0].id}/documents/999999`);
  assert.equal(publicDocumentResponse.status, 404);
  assert.doesNotMatch(publicDocumentResponse.headers.location || '', /^\/login/);
});

test('guest account actions require login and preserve a same-site page destination', async () => {
  const response = await request(app)
    .post('/student/activities/1/register')
    .set('Host', '127.0.0.1')
    .set('Referer', 'http://127.0.0.1/student/activities/1');

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/login?returnTo=%2Fstudent%2Factivities%2F1');

  for (const destination of [
    '/student/activities/1/cancel-registration',
    '/student/organizations/1/apply',
    '/student/organizations/1/withdraw-application',
    '/student/organizations/1/follow',
    '/student/organizations/1/unfollow',
    '/student/profile',
  ]) {
    const protectedAction = await request(app).post(destination);
    assert.equal(protectedAction.status, 302, `${destination} requires login`);
    assert.match(protectedAction.headers.location, /^\/login\?returnTo=/);
  }
});

test.after(async () => {
  const { closePool } = require('../config/database');
  const { closeSessionStore } = require('../config/session');
  await closeSessionStore();
  await closePool();
});

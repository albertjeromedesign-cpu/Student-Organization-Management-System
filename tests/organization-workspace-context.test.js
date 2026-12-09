const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const path = require('node:path');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { loadWorkspaceContext } = require('../controllers/organization-workspace.controller');
const { getOrganizationWorkspaceContext } = require('../services/organization-workspace-context.service');

const root = path.join(__dirname, '..');

test('Posts page receives the shared calendar context and stacks it after the feed on small screens', async (t) => {
  t.mock.method(pool, 'execute', async () => [[]]);
  const req = {
    method: 'GET',
    path: '/7/posts',
    originalUrl: '/organizations/7/posts',
    query: {},
    currentOrganization: { id: 7, name: 'College Council' },
    currentMembership: { membership_role: 'member' },
    currentOrganizationPermissions: ['organization.event_view'],
    currentUser: { id: 55, permissions: ['organization.event_view'] },
  };
  const res = { locals: {} };
  await loadWorkspaceContext(req, res, () => {});

  const html = await ejs.renderFile(path.join(root, 'views', 'layouts', 'main.ejs'), {
    title: 'Posts | College Council',
    description: 'Organization posts',
    pageTitle: 'Posts | College Council',
    pageDescription: 'Organization posts',
    currentPath: req.originalUrl,
    organization: req.currentOrganization,
    membership: req.currentMembership,
    organizationWorkspaceContext: res.locals.organizationWorkspaceContext,
    body: '<div class="organization-feed-page">Posts feed</div>',
    extraStyles: [],
    extraScripts: [],
    hideChrome: true,
    showPublicFooter: false,
    flash: null,
  });
  const responsiveStyles = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');

  assert.equal(res.locals.organizationWorkspaceContext.canViewEvents, true);
  assert.match(html, /workspace-shell--posts/);
  assert.match(html, /class="organization-feed-page">Posts feed<\/div>[\s\S]*?<aside class="workspace-context"/);
  assert.match(html, /workspace-context__calendar-panel/);
  assert.match(responsiveStyles, /workspace-shell\.workspace-shell--posts > \.workspace-context[\s\S]*?grid-row:\s*3/);
});

test('workspace calendar uses visible published events scoped to the current organization and date', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('DATE_FORMAT(e.start_at')) {
      return [[{ calendar_date: '2026-03-16', event_count: '2' }]];
    }
    if (sql.includes('SELECT COUNT(*) AS draft_count')) {
      return [[{ draft_count: '3' }]];
    }
    if (sql.includes('SELECT e.id, e.title, e.start_at, e.location')) {
      return [[{
        id: 21,
        title: 'Organization assembly',
        start_at: new Date('2026-03-16T09:00:00Z'),
        location: 'Main hall',
      }]];
    }
    return [[]];
  });

  const context = await getOrganizationWorkspaceContext({
    organizationId: 7,
    permissions: ['organization.event_view'],
    month: '2026-03',
    selectedDate: '2026-03-16',
  });

  const eventQueries = queries.filter(({ sql }) => sql.includes('FROM events e'));
  assert.equal(eventQueries.length, 2);
  assert.ok(eventQueries.every(({ sql }) => sql.includes('approved_document.archived_at IS NULL')));
  assert.ok(eventQueries.every(({ params }) => params[0] === 7));
  assert.equal(context.eventDates[0].calendar_date, '2026-03-16');
  assert.equal(context.selectedDateEvents[0].id, 21);
  assert.deepEqual(eventQueries[1].params, [7, '2026-03-16 00:00:00', '2026-03-17 00:00:00']);
  const draftCountQuery = queries.find(({ sql }) => sql.includes('SELECT COUNT(*) AS draft_count'));
  assert.ok(draftCountQuery.sql.includes("status = 'draft' AND deleted_at IS NULL"));
  assert.deepEqual(draftCountQuery.params, [7]);
  assert.equal(context.draftCount, 3);
  assert.equal(context.canViewEvents, true);
});

test('workspace calendar context does not query events without event-view permission', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    return [[]];
  });

  const context = await getOrganizationWorkspaceContext({
    organizationId: 9,
    permissions: [],
    month: '2026-12',
    selectedDate: '2026-12-01',
  });

  assert.deepEqual(queries, []);
  assert.equal(context.canViewEvents, false);
  assert.deepEqual(context.eventDates, []);
  assert.deepEqual(context.selectedDateEvents, []);
  assert.equal(context.draftCount, 0);
});

test('Drafts navigation shows the current organization count and hides a zero count', async () => {
  const nav = path.join(root, 'views', 'organization', 'partials', 'nav.ejs');
  const shared = {
    organization: { id: 7 },
    membership: { membership_role: 'officer' },
    locals: {
      activeNav: null,
      canViewEvents: true,
      canCreateEvent: false,
      canViewDocuments: false,
      canViewMinutes: false,
      canManageMinutes: false,
      currentUser: { id: 42 },
      canManageMembers: false,
      organizationWorkspaceContext: { draftCount: 3 },
    },
  };
  const countedHtml = await ejs.renderFile(nav, shared);
  assert.match(countedHtml, /<span>Drafts<\/span><span class="workspace-nav__badge" aria-label="3 saved drafts">3<\/span>/);

  const zeroHtml = await ejs.renderFile(nav, {
    ...shared,
    locals: {
      ...shared.locals,
      organizationWorkspaceContext: { draftCount: 0 },
    },
  });
  assert.doesNotMatch(zeroHtml, /workspace-nav__badge/);
});

test('global workspace switcher follows the current URL context and stays out of the module sidebar', async () => {
  const organization = { id: 7, name: 'Current Council' };
  const workspaceMemberships = [
    {
      organization_id: 7,
      organization_name: 'Current Council',
      logo_path: '/uploads/organizations/current-council.png',
    },
    { organization_id: 12, organization_name: 'Second Council' },
  ];
  const header = await ejs.renderFile(
    path.join(root, 'views', 'partials', 'header.ejs'),
    {
      currentUser: {
        id: 55,
        accountStatus: 'active',
        roles: ['student'],
        permissions: [],
        memberships: [],
      },
      workspaceMemberships,
      currentPath: '/organizations/7/calendar',
      activeNav: 'workspace-calendar',
    }
  );
  const sidebar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'nav.ejs'),
    {
      organization,
      activeNav: 'workspace-calendar',
      workspaceMemberships,
    }
  );

  assert.equal(organization.id, 7);
  const switcherButtonAttributeIndex = header.indexOf('data-workspace-switcher-toggle');
  const switcherButtonStart = header.lastIndexOf('<button', switcherButtonAttributeIndex);
  const switcherButtonEnd = header.indexOf('</button>', switcherButtonAttributeIndex) + '</button>'.length;
  const switcherButtonMarkup = header.slice(switcherButtonStart, switcherButtonEnd);
  const profileIndex = switcherButtonMarkup.indexOf('class="site-nav__organization-profile"');
  const workspaceLabelIndex = switcherButtonMarkup.indexOf('class="site-nav__workspace-label">Workspaces');
  const profileMarkup = switcherButtonMarkup.slice(profileIndex, workspaceLabelIndex);
  assert.match(profileMarkup, /src="\/uploads\/organizations\/current-council\.png"/);
  assert.doesNotMatch(profileMarkup, /Current Council/);
  assert.doesNotMatch(header, /class="site-nav__organization-name"/);
  assert.match(header, /href="\/organizations\/7\/workspace"/);
  assert.match(header, /href="\/organizations\/12\/workspace"/);
  assert.match(header, /href="\/organizations\/7\/workspace"[\s\S]*?aria-current="true"/);
  assert.match(header, /data-workspace-switcher-toggle/);
  assert.doesNotMatch(sidebar, /data-workspace-switcher|site-nav__organization-switcher|site-nav__switcher|site-nav__organization-profile/);
  assert.match(sidebar, /href="\/organizations\/7\/workspace"/);
});

test('calendar context stays focused on date selection and selected-day events', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'context-panel.ejs'),
    {
      context: {
        organization: { id: 7, name: 'College Council' },
        canViewEvents: true,
        calendarHref: '/organizations/7/calendar',
        previousMonthHref: '/organizations/7/workspace?workspaceMonth=2026-02',
        nextMonthHref: '/organizations/7/workspace?workspaceMonth=2026-04',
        monthLabel: 'March 2026',
        calendarCells: [{
          date: '2026-03-16',
          day: 16,
          eventCount: 1,
          isToday: false,
          isSelected: true,
          href: '/organizations/7/workspace?workspaceDate=2026-03-16',
        }],
        selectedDate: '2026-03-16',
        selectedDateEvents: [{
          id: 21,
          title: 'Organization assembly',
          start_at: new Date('2026-03-16T09:00:00Z'),
          location: 'Main hall',
        }],
      },
    }
  );

  assert.match(html, /Calendar/);
  assert.match(html, /Workspace context/);
  assert.match(html, /March 2026/);
  assert.match(html, /Organization assembly/);
  assert.match(html, /Main hall/);
  assert.doesNotMatch(html, /Organization overview|Pending tasks|Recent activity|Upcoming events/);
  assert.doesNotMatch(html, /<img/);
});

test('workspace context keeps an organization overview visible without event permission', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'context-panel.ejs'),
    {
      context: {
        organization: { name: 'College Council' },
        membership: { membership_role: 'member', position_title: 'Treasurer' },
        canViewEvents: false,
      },
    }
  );

  assert.match(html, /<aside class="workspace-context"/);
  assert.match(html, /Organization overview/);
  assert.match(html, /College Council/);
  assert.match(html, /Treasurer/);
  assert.doesNotMatch(html, /Calendar/);
});

test('calendar context preserves the current page query while changing month and selected date', async (t) => {
  t.mock.method(pool, 'execute', async () => [[]]);
  const req = {
    method: 'GET',
    path: '/workspace',
    originalUrl: '/organizations/7/workspace?tab=overview',
    query: { workspaceMonth: '2026-03', workspaceDate: '2026-03-16' },
    currentOrganization: { id: 7, name: 'College Council' },
    currentMembership: { membership_role: 'member' },
    currentOrganizationPermissions: ['organization.event_view'],
    currentUser: { id: 55, permissions: ['organization.event_view'] },
  };
  const res = { locals: {} };
  let nextCalled = false;

  await loadWorkspaceContext(req, res, () => {
    nextCalled = true;
  });

  const context = res.locals.organizationWorkspaceContext;
  const selectedCell = context.calendarCells.find((cell) => cell && cell.date === '2026-03-16');
  assert.equal(nextCalled, true);
  assert.equal(context.selectedDate, '2026-03-16');
  assert.equal(selectedCell.isSelected, true);
  assert.match(context.previousMonthHref, /tab=overview/);
  assert.match(context.previousMonthHref, /workspaceMonth=2026-02/);
  assert.match(context.nextMonthHref, /workspaceMonth=2026-04/);
  assert.match(selectedCell.href, /workspaceDate=2026-03-16/);
  for (const cell of context.calendarCells.filter(Boolean)) {
    const url = new URL(cell.href, 'http://orbit.test');
    assert.equal(url.searchParams.get('tab'), 'overview');
    assert.equal(url.searchParams.get('workspaceMonth'), '2026-03');
    assert.equal(url.searchParams.get('workspaceDate'), cell.date);
  }
});

test('right-side calendar renders only valid dates from the selected month', async (t) => {
  t.mock.method(pool, 'execute', async () => [[]]);
  const months = [
    ['2026-02', 28],
    ['2024-02', 29],
    ['2026-04', 30],
    ['2026-05', 31],
  ];

  for (const [month, dayCount] of months) {
    const selectedDate = `${month}-${String(dayCount).padStart(2, '0')}`;
    const res = { locals: {} };
    await loadWorkspaceContext({
      method: 'GET',
      path: '/workspace',
      originalUrl: '/organizations/7/workspace',
      query: { workspaceMonth: month, workspaceDate: selectedDate },
      currentOrganization: { id: 7, name: 'College Council' },
      currentMembership: { membership_role: 'member' },
      currentOrganizationPermissions: ['organization.event_view'],
      currentUser: { id: 55, permissions: ['organization.event_view'] },
    }, res, () => {});

    const context = res.locals.organizationWorkspaceContext;
    const visibleCells = context.calendarCells.filter(Boolean);
    assert.equal(visibleCells.length, dayCount, month);
    assert.deepEqual(
      visibleCells.map((cell) => cell.date),
      Array.from({ length: dayCount }, (_, index) =>
        `${month}-${String(index + 1).padStart(2, '0')}`),
    );
    assert.equal(visibleCells.find((cell) => cell.isSelected).date, selectedDate);
    for (const cell of visibleCells) {
      const date = new URL(cell.href, 'http://orbit.test').searchParams.get('workspaceDate');
      assert.equal(date, cell.date);
      assert.equal(date.slice(0, 7), month);
      assert.equal(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), date);
    }

    const html = await ejs.renderFile(
      path.join(root, 'views', 'organization', 'partials', 'context-panel.ejs'),
      { context },
    );
    const linkedDates = [...html.matchAll(/aria-label="(\d{4}-\d{2}-\d{2}),/g)]
      .map((match) => match[1]);
    assert.deepEqual(linkedDates, visibleCells.map((cell) => cell.date), month);
    assert.equal(
      (html.match(/class="workspace-context__day workspace-context__day--empty"/g) || []).length,
      context.calendarCells.length - dayCount,
      month,
    );
  }
});

test('workspace context loads on modules and skips event queries for users without event access', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async () => {
    queryCount += 1;
    return [[]];
  });
  const moduleRes = { locals: {} };
  await loadWorkspaceContext({
    method: 'GET',
    path: '/organizations/7/documents',
    originalUrl: '/organizations/7/documents',
    query: {},
    currentOrganization: { id: 7, name: 'College Council' },
    currentMembership: { membership_role: 'member' },
    currentOrganizationPermissions: ['organization.event_view'],
    currentUser: { id: 55, permissions: ['organization.event_view'] },
  }, moduleRes, () => {});

  assert.equal(queryCount, 3);
  assert.equal(moduleRes.locals.organizationWorkspaceContext.canViewEvents, true);
  assert.equal(moduleRes.locals.organizationWorkspaceContext.organization.name, 'College Council');

  const res = { locals: {} };
  await loadWorkspaceContext({
    method: 'GET',
    path: '/organizations/7/events',
    originalUrl: '/organizations/7/events',
    query: {},
    currentOrganization: { id: 7, name: 'College Council' },
    currentMembership: { membership_role: 'member' },
    currentOrganizationPermissions: [],
    currentUser: { id: 55, permissions: [] },
  }, res, () => {});

  const outsideWorkspaceRes = { locals: {} };
  await loadWorkspaceContext({
    method: 'GET',
    path: '/student/dashboard',
    currentUser: { permissions: ['organization.event_view'] },
  }, outsideWorkspaceRes, () => {});

  assert.equal(queryCount, 3);
  assert.equal(res.locals.organizationWorkspaceContext.canViewEvents, false);
  assert.deepEqual(res.locals.organizationWorkspaceContext.calendarCells, []);
  assert.equal(outsideWorkspaceRes.locals.organizationWorkspaceContext, undefined);
});

test('Events index defers its calendar context until the controller can await it with page data', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('DATE_FORMAT(e.start_at')) {
      return [[{ calendar_date: '2026-03-16', event_count: '1' }]];
    }
    if (sql.includes('SELECT e.id, e.title, e.start_at, e.location')) {
      return [[{
        id: 21,
        title: 'Organization assembly',
        start_at: new Date('2026-03-16T09:00:00Z'),
        location: 'Main hall',
      }]];
    }
    if (sql.includes('SELECT COUNT(*) AS draft_count')) return [[{ draft_count: '2' }]];
    return [[]];
  });
  const req = {
    method: 'GET',
    path: '/7/events',
    originalUrl: '/organizations/7/events?workspaceMonth=2026-03&workspaceDate=2026-03-16',
    query: { workspaceMonth: '2026-03', workspaceDate: '2026-03-16' },
    currentOrganization: { id: 7, name: 'College Council' },
    currentMembership: { position_title: 'Secretary' },
    currentOrganizationPermissions: ['organization.event_view'],
    currentUser: { id: 55, permissions: ['organization.event_view'] },
  };
  const res = { locals: {} };
  let nextCalled = false;
  const middlewarePromise = loadWorkspaceContext(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(queries.length, 3);
  await middlewarePromise;
  await req.organizationWorkspaceContextPromise;

  assert.equal(res.locals.organizationWorkspaceContext.draftCount, 2);
  assert.equal(res.locals.organizationWorkspaceContext.selectedDateEvents[0].id, 21);
  assert.equal(res.locals.organizationWorkspaceContext.eventDates[0].event_count, '1');
});

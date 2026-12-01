const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const {
  isValidDateTime,
  validateEvent,
  toSqlDateTime,
} = require('../utils/organization-validation');

const validEvent = {
  title: 'Student technology workshop',
  description: 'A longer description for the organization event.',
  proposedLocation: 'Academic Hall',
  category: 'Academic',
  proposedStartAt: '2026-11-10T09:00',
  proposedEndAt: '2026-11-10T12:00',
  registrationOpensAt: '2026-10-20T09:00',
  registrationClosesAt: '2026-11-09T17:00',
  capacity: '25',
};

test('organization event validation', async (t) => {
  await t.test('accepts valid dates and optional counts', () => {
    const result = validateEvent(validEvent);
    assert.equal(result.isValid, true);
    assert.equal(result.values.capacity, 25);
  });

  await t.test('rejects end dates before or equal to start dates', () => {
    const result = validateEvent({ ...validEvent, proposedEndAt: validEvent.proposedStartAt });
    assert.equal(result.errors.proposedEndAt, 'The end must be after the start.');
  });

  await t.test('rejects registration windows that extend beyond the activity start', () => {
    const result = validateEvent({
      ...validEvent,
      registrationOpensAt: '2026-11-11T09:00',
      registrationClosesAt: '2026-11-12T09:00',
    });
    assert.ok(result.errors.registrationOpensAt);
    assert.ok(result.errors.registrationClosesAt);
  });

  await t.test('requires both registration dates and times, or neither', () => {
    const opensOnly = validateEvent({ ...validEvent, registrationClosesAt: '' });
    const closesOnly = validateEvent({ ...validEvent, registrationOpensAt: '' });
    const noWindow = validateEvent({
      ...validEvent,
      registrationOpensAt: '',
      registrationClosesAt: '',
    });

    assert.ok(opensOnly.errors.registrationClosesAt);
    assert.ok(closesOnly.errors.registrationOpensAt);
    assert.equal(noWindow.isValid, true);
  });

  await t.test('rejects registration windows that do not have a positive duration', () => {
    const result = validateEvent({
      ...validEvent,
      registrationClosesAt: validEvent.registrationOpensAt,
    });
    assert.equal(result.errors.registrationClosesAt, 'Registration must close after it opens.');
  });

  await t.test('rejects invalid numeric counts and missing required fields', () => {
    const result = validateEvent({ ...validEvent, title: '', capacity: '-1' });
    assert.ok(result.errors.title);
    assert.ok(result.errors.capacity);
  });

  await t.test('requires Description and ignores a separate Summary input', () => {
    const result = validateEvent({
      ...validEvent,
      description: '',
      summary: 'Legacy summary input must not substitute for Description.',
    });

    assert.equal(result.errors.description, 'This field is required.');
    assert.equal(Object.hasOwn(result.values, 'summary'), false);
  });

  await t.test('event validation no longer consumes proposal-routing fields', () => {
    const result = validateEvent({
      ...validEvent,
      workflowCategory: 'unsupported',
      eventScope: 'multi_organization',
    });
    assert.equal(result.isValid, true);
    assert.equal(Object.hasOwn(result.values, 'workflowCategory'), false);
    assert.equal(Object.hasOwn(result.values, 'eventScope'), false);
  });
});

test('organization date helpers reject impossible calendar times and format SQL datetimes', () => {
  assert.equal(isValidDateTime('2026-02-30T10:00'), false);
  assert.equal(isValidDateTime('2026-10-12T24:00'), false);
  assert.equal(toSqlDateTime('2026-10-12T12:30'), '2026-10-12 12:30:00');
  assert.equal(toSqlDateTime(''), null);
});

test('organization workspace pages render their empty and populated states', async (t) => {
  const organization = {
    id: 4,
    name: 'Test Organization',
    description: 'A test organization.',
    organization_status: 'active',
  };
  const membership = { membership_role: 'president' };
  const common = {
    organization,
    membership,
    isSystemAdmin: false,
    createEventInitiallyDirty: false,
    isLeadership: true,
    isPresident: true,
    canManageMembers: false,
    canManageMembershipApplications: true,
    membershipApplicationsOpen: true,
    canViewEvents: false,
    canViewDocuments: false,
    canManageDocuments: false,
    canManageBranding: false,
    canCreateEvent: false,
    csrfToken: 'test-token',
    currentUser: { id: 1 },
    page: 1,
    totalPages: 1,
  };
  const date = new Date('2026-10-12T08:00:00.000Z');
  const views = [
    ['workspace', {
      ...common,
      counts: { activeMembers: 1, pendingApplications: 0, upcomingActivities: 3, openTasks: 0, documents: 0 },
      upcomingActivities: [
        { id: 10, title: 'Activity one', poster_path: null, description: 'First activity description.', location: 'Hall One', start_at: date, status: 'published' },
        { id: 11, title: 'Activity two', poster_path: null, description: 'Second activity description.', location: 'Hall Two', start_at: date, status: 'published' },
        { id: 12, title: 'Activity three', poster_path: null, description: 'Third activity description.', location: 'Hall Three', start_at: date, status: 'published' },
      ],
      recentTasks: [],
      recentDocuments: [],
      myOpenTasks: [],
    }],
    ['members', { ...common, members: [{ membership_id: 1, user_id: 1, membership_role: 'officer', position_title: 'Vice Governor', membership_status: 'active', first_name: 'Demo', last_name: 'Member' }], totalCount: 1, keyword: '' }],
    ['applications', { ...common, applications: [], totalCount: 0, status: 'pending' }],
    ['documents', { ...common, documents: [{ id: 1, category: null, original_filename: 'archive.pdf', mime_type: 'application/pdf', file_size: 100, visibility: 'organization', uploader_name: null }], documentCategories: [], documentUploadCategories: [], canUploadDocuments: false, maxFileBytes: 10485760 }],
    ['events', { ...common, events: [], canCreateEvent: false, canEditEvent: false, canDeleteEvent: false, canSubmitEvent: false, canCancelEvent: false }],
    ['event-form', { ...common, values: {}, errors: {}, event: null, maxPosterBytes: 5 * 1024 * 1024 }],
    ['event-detail', {
      ...common,
      event: {
        id: 12, title: 'Event', poster_path: null, summary: 'Summary', description: 'Description',
        location: 'Hall', category: 'General', start_at: date, end_at: date,
        registration_opens_at: null, registration_closes_at: null, capacity: null,
        created_by: 1, creator_name: 'Officer', status: 'draft',
      },
      history: [],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
    }],
  ];

  for (const [view, locals] of views) {
    await t.test(`${view} page renders`, async () => {
      const file = path.join(__dirname, '..', 'views', 'organization', `${view}.ejs`);
      const html = await ejs.renderFile(file, locals);
      if (view === 'documents') {
        assert.match(html, /archive\.pdf/);
        assert.match(html, /Former account/);
      } else if (view === 'event-detail') {
        assert.match(html, /Not required/);
        assert.doesNotMatch(html, /Waitlist/);
      } else {
        assert.match(html, /Test Organization/);
      }
      const sscHtml = await ejs.renderFile(file, {
        ...locals,
        organization: {
          ...locals.organization,
          id: 4,
          name: 'Supreme Student Council',
        },
        currentUser: {
          ...locals.currentUser,
          roles: ['student', 'organization_member'],
        },
      });
      const normalizeWorkspaceHtml = (markup) => markup
        .replace(/^[ \t]*<details class="workspace-nav__section" open>\r?\n[ \t]*<summary>Governance<\/summary>[\s\S]*?^[ \t]*<\/details>\r?\n/gm, '')
        .replaceAll('Supreme Student Council', 'Test Organization')
        .replaceAll('SSC', 'TEST_ORG')
        .replaceAll('orgId=4', 'orgId=TEST_ID')
        .replace(/\/organizations\/4(?=\/|")/g, '/organizations/TEST_ID')
        .replace(/\s+/g, ' ')
        .trim();
      assert.equal(normalizeWorkspaceHtml(sscHtml), normalizeWorkspaceHtml(html), `${view} SSC and College Council output`);
      if (view === 'documents') {
        assert.match(html, /Former account/);
      }
      if (view === 'members') {
        assert.match(html, /Vice Governor/);
      }
      if (view === 'event-detail') {
        assert.match(html, /Description/);
        assert.doesNotMatch(html, />Summary</);
        assert.doesNotMatch(html, /Event history|Review and status changes|No review actions have been recorded|workspace-history/);
        assert.match(html, /workspace-grid workspace-grid--single/);
        assert.match(html, /Venue[\s\S]*Hall/);
        assert.match(html, /Schedule[\s\S]*Registration/);
        assert.match(html, /Approved Event Document/);
      }
      if (view === 'workspace') {
        assert.match(html, /Published schedule[\s\S]*Upcoming activities/);
        assert.equal((html.match(/<li class="workspace-schedule-row">/g) || []).length, 3);
        assert.doesNotMatch(html, /First activity description\./);
        assert.match(html, /Hall One/);
        assert.match(html, /View activities/);
        assert.match(html, /event-poster-placeholder\.svg/);
        assert.match(html, /Close membership applications/);
        assert.match(html, /action="\/organizations\/4\/membership-applications\/status"/);
      }
      if (view === 'calendar') {
        assert.match(html, /event-poster-placeholder\.svg/);
      }
    });
  }

});

test('SSC activities calendar renders published events in month and list views', async (t) => {
  const common = {
    csrfToken: 'test-token',
    extraStyles: [],
    activeNav: 'calendar',
    pageTitle: 'SSC activities calendar',
  };
  const calendarItem = {
    item_type: 'published_event',
    id: 12,
    poster_path: null,
    title: 'Published activity',
    organization_name: 'Test Organization',
    status: 'published',
    starts_at: new Date('2026-11-10T09:00:00'),
    ends_at: new Date('2026-11-10T12:00:00'),
  };
  const pages = [
    ['calendar', {
      ...common,
      organizations: [{ organization_id: 4, name: 'Test Organization' }],
      items: [calendarItem],
      periods: [],
      month: '2026-11',
      organizationId: '',
      cells: [null, { day: 1, date: '2026-11-01', items: [calendarItem] }],
      previousMonth: '2026-10',
      nextMonth: '2026-12',
      view: 'month',
    }],
    ['calendar', {
      ...common,
      organizations: [{ organization_id: 4, name: 'Test Organization' }],
      items: [calendarItem],
      periods: [],
      month: '2026-11',
      organizationId: '',
      cells: [],
      previousMonth: '2026-10',
      nextMonth: '2026-12',
      view: 'list',
    }],
  ];
  for (const [view, locals] of pages) {
    await t.test(`${view} page renders`, async () => {
      const file = path.join(__dirname, '..', 'views', 'governance', `${view}.ejs`);
      const html = await ejs.renderFile(file, locals);
      assert.match(html, /Activities calendar/);
      assert.match(html, /Test Organization/);
      assert.match(html, /event-poster-placeholder\.svg/);
    });
  }
});

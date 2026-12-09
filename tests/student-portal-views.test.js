const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const vm = require('node:vm');
const request = require('supertest');
const app = require('../app');

const root = path.join(__dirname, '..');

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(entryPath) : [entryPath];
  });
}

function assertNavigationIconsMatchNavigationIntent(html) {
  const navigationBlocks = Array.from(html.matchAll(/<nav\b[^>]*>[\s\S]*?<\/nav>/g), (match) => match[0]);
  const navigationLinks = navigationBlocks.flatMap((navigation) => {
    if (/class="[^"]*\bworkspace-nav\b/.test(navigation)) {
      return Array.from(navigation.matchAll(/<a\b[^>]*>[\s\S]*?<\/a>/g), (match) => match[0]);
    }
    return Array.from(
      navigation.matchAll(/<a\b[^>]*class="[^"]*\bsite-nav__link\b[^"]*"[^>]*>[\s\S]*?<\/a>/g),
      (match) => match[0]
    );
  });

  assert.ok(navigationLinks.length > 0, 'expected navigation links to be rendered');
  for (const link of navigationLinks) {
    if (/site-nav__link--iconless/.test(link)) {
      assert.doesNotMatch(link, /<i class="nav-icon"/);
      continue;
    }

    assert.ok(/<i class="nav-icon"/.test(link) || /site-nav__profile-avatar/.test(link),
      `navigation link is missing its icon or account avatar: ${link}`);
  }
}

test('every literal renderPage target resolves to an EJS template', () => {
  const sourceFiles = [
    ...walk(path.join(root, 'controllers')),
    ...walk(path.join(root, 'middleware')),
  ].filter((file) => file.endsWith('.js'));
  const missingViews = [];

  for (const sourceFile of sourceFiles) {
    const source = fs.readFileSync(sourceFile, 'utf8');
    for (const match of source.matchAll(/renderPage\s*\(\s*['"]([^'"]+)['"]/g)) {
      const template = path.join(root, 'views', `${match[1]}.ejs`);
      if (!fs.existsSync(template)) missingViews.push(`${path.relative(root, sourceFile)} -> ${match[1]}`);
    }
  }

  assert.deepEqual(missingViews, []);
});

test('student portal views render their populated and empty states', async () => {
  const date = new Date('2026-11-10T09:00:00.000Z');
  const common = { pageTitle: 'Student portal test', activeNav: 'activities', csrfToken: 'test-token' };
  const event = {
    id: 10, organization_id: 4, title: 'Campus workshop', slug: 'campus-workshop',
    poster_path: null,
    summary: 'Deprecated short event summary.',
    description: 'Learn by doing.', location: 'Academic Hall',
    category: 'Academic', start_at: date, end_at: new Date('2026-11-10T12:00:00.000Z'),
    registration_opens_at: new Date('2026-10-20T09:00:00.000Z'),
    registration_closes_at: new Date('2026-11-09T17:00:00.000Z'),
    capacity: 20, registered_count: 8, organization_name: 'Test Organization',
    status: 'completed',
    registration_required: 1,
    user_is_interested: false,
    organization_logo_path: null,
    primaryOrganization: { id: 4, name: 'Test Organization', logo_path: null },
    collaborators: [
      { id: 5, name: 'Partner Organization', logo_path: '/uploads/organizations/partner-logo.png' },
      { id: 6, name: 'CSPC Student Council', logo_path: null },
      {
        id: 7,
        name: 'The Organization for Academic Research, Community Development, and Student Engagement',
        logo_path: '/uploads/organizations/research-logo.png',
      },
    ],
    participatingOrganizations: [
      { id: 4, name: 'Test Organization', logo_path: null },
      { id: 5, name: 'Partner Organization', logo_path: '/uploads/organizations/partner-logo.png' },
      { id: 6, name: 'CSPC Student Council', logo_path: null },
      {
        id: 7,
        name: 'The Organization for Academic Research, Community Development, and Student Engagement',
        logo_path: '/uploads/organizations/research-logo.png',
      },
    ],
    availability: {
      badge: 'Registration Open', badgeType: 'success', canRegister: true, isFull: false,
      capacity: 20, seatsRemaining: 12,
    }, user_registration_status: null,
  };
  const pages = [
    ['activities', { ...common, events: [event], totalCount: 1, page: 1, totalPages: 1, rangeStart: 1, rangeEnd: 1, categories: ['Academic'], organizations: [{ id: 4, name: 'Test Organization' }, { id: 8, name: 'Organization Without Listed Events' }], filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' } }],
    ['activities', { ...common, events: [], totalCount: 0, page: 1, totalPages: 0, categories: [], organizations: [], filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' } }],
    ['event-detail', { ...common, event }],
    ['organizations', { ...common, organizations: [{ id: 4, name: 'Test Organization', description: 'A student group.', membership_applications_open: 1, active_members_count: 5 }], totalCount: 1, page: 1, totalPages: 1, rangeStart: 1, rangeEnd: 1, keyword: '' }],
    ['organization-detail', {
      ...common,
      directoryUrl: '/student/organizations/4/members',
      documentCategories: [
        { value: 'treasurer_files', label: 'Treasurer Files' },
        { value: 'legislative_files', label: 'Legislative Files' },
        { value: 'secretary_files', label: 'Secretary Files' },
      ],
      documents: [],
      academicYears: [
        { id: 3, name: '2025-2026', start_year: 2025, end_year: 2026 },
        { id: 2, name: '2024-2025', start_year: 2024, end_year: 2025 },
      ],
      selectedAcademicYear: { id: 3, name: '2025-2026' },
      members: [{
        first_name: 'Jordan',
        middle_name: 'Lee',
        last_name: 'Jones',
        position_title: 'Chairperson',
        profile_image_path: null,
      }],
      organization: { id: 4, name: 'Test Organization', description: 'A student group.', join_eligibility: 'all_students', join_department_id: null, membership_applications_open: 1, active_members_count: 5, upcomingEvents: [] },
      organizationEvents: [event],
      organizationEventsPage: 1,
      organizationEventsTotalPages: 1,
    }],
    ['organization-members', {
      ...common,
      organization: { id: 4, name: 'Test Organization' },
      academicYears: [{ id: 3, name: '2025-2026', start_year: 2025, end_year: 2026 }],
      selectedAcademicYear: { id: 3, name: '2025-2026' },
      members: [{
        id: 22,
        first_name: 'Jordan',
        middle_name: 'Lee',
        last_name: 'Jones',
        position_title: 'President',
        profile_image_path: null,
      }],
    }],
    ['membership-applications', { ...common, applications: [{ organization_id: 4, organization_name: 'Test Organization', message: 'Please consider my application.', status: 'pending', submitted_at: date }] }],
    ['membership-applications', { ...common, applications: [] }],
    ['notifications', { ...common, notifications: [{ id: 2, type: 'account_update', title: 'Profile updated', message: 'Your profile was updated.', created_at: date, read_at: null }], notificationGroups: [{ key: 'today', label: 'Today', notifications: [{ id: 2, type: 'account_update', title: 'Profile updated', message: 'Your profile was updated.', created_at: date, read_at: null }] }], hasMore: false, nextCursor: null, unreadCount: 1 }],
    ['notifications', { ...common, notifications: [], notificationGroups: [], hasMore: false, nextCursor: null, unreadCount: 0 }],
    ['profile', { ...common, user: { firstName: 'Test', middleName: '', lastName: 'Student', studentId: '', email: 'test@cspc.edu.ph' }, errors: {} }],
    ['participation', {
      ...common,
      myEventsData: require('../services/student-my-events.service').assembleStudentMyEvents([{
        id: 10,
        title: 'Campus workshop',
        organization_name: 'Test Organization',
        poster_path: null,
        location: 'Academic Hall',
        start_at: date,
        end_at: new Date('2026-11-10T12:00:00.000Z'),
        attendance_enabled: 0,
        attendance_frequency: 'once_per_event',
        is_registered: 1,
        is_interested: 0,
      }], []),
    }],
    ['participation', { ...common, myEventsData: { events: [], summary: { totalEvents: 0, registered: 0, attended: 0 } } }],
  ];

  for (const [view, locals] of pages) {
    const file = path.join(root, 'views', 'student', `${view}.ejs`);
    const html = await ejs.renderFile(file, locals);
    assert.match(html, /Test Organization|Campus workshop|Profile updated|No events available yet|No activities found|No applications yet|all caught up|No events in My Events yet|My profile/);
    if (view === 'activities' && locals.events.length === 0) {
      assert.match(html, /No events available yet/);
    }
    if (view === 'notifications' && !locals.hasMore) {
      assert.doesNotMatch(html, /data-notification-load-more/);
    }
    if ((view === 'activities' && locals.events.length) || view === 'event-detail' || view === 'organization-detail') {
      assert.match(html, /event-poster-placeholder\.svg/);
    }
    if (view === 'activities' && locals.events.length) {
      assert.match(html, /href="\/student\/activities\/10"/);
      assert.match(html, /Learn by doing\./);
      assert.doesNotMatch(html, /Deprecated short event summary\./);
      assert.match(html, /All Organizations/);
      assert.match(html, /Organization Without Listed Events/);
      assert.match(html, /Event Title \(A–Z\)/);
      assert.match(html, /Event Title \(Z–A\)/);
      const filterPanel = html.match(/<div class="system-search-filter__panel">([\s\S]*?)<\/div>/)?.[1];
      assert.ok(filterPanel);
      assert.doesNotMatch(filterPanel, /activity-sort-filter/);
      assert.match(html, /<label class="system-search-sort" for="activity-sort-filter">/);
    }
    if (view === 'event-detail') {
      const organizationList = html.match(/<ul class="public-event-detail__organizer-list">([\s\S]*?)<\/ul>/)?.[1];
      assert.ok(organizationList);
      assert.equal((organizationList.match(/class="public-event-detail__organizer-content"/g) || []).length, 4);
      assert.equal((organizationList.match(/class="public-event-detail__organizer-avatar"/g) || []).length, 4);
      assert.match(organizationList, /Partner Organization/);
      assert.match(
        organizationList,
        /The Organization for Academic Research, Community Development, and Student Engagement/
      );
    }
    if (view === 'organization-detail') {
      assert.match(html, /Learn by doing\./);
      assert.doesNotMatch(html, /Deprecated short event summary\./);
    }
    if (view === 'organization-detail') {
      assert.match(html, /href="\/login\?returnTo=%2Fstudent%2Forganizations%2F4">Follow<\/a>/);
      assert.match(html, /Sign in to apply/);
      assert.doesNotMatch(html, /action="\/student\/organizations\/4\/apply"/);
      assert.match(html, /<h2 id="member-directory-heading">Officers<\/h2>/);
      assert.match(html, /View full Officers Directory/);
      assert.match(html, /href="\/student\/organizations\/4\/members"/);
      assert.match(html, /class="bento-card workspace-panel member-directory organization-profile-panel"/);
      assert.match(html, /member-directory__profile-heading/);
      assert.match(html, /Posts[\s\S]*About Organization[\s\S]*Events[\s\S]*Officers[\s\S]*Organization Documents/);
      assert.match(html, /id="organization-profile-panel-about" role="tabpanel"[^>]*data-organization-profile-panel="about"/);
      assert.match(html, /data-organization-profile-panel="events"[^>]*hidden/);
      assert.match(html, /id="organization-profile-tab-posts"[^>]*aria-selected="true"/);
      assert.doesNotMatch(html, /data-organization-profile-panel="posts"[^>]*hidden/);
      assert.match(html, /data-organization-profile-panel="officers"[^>]*hidden/);
      assert.match(html, /data-organization-profile-panel="documents"[^>]*hidden/);
      assert.match(html, /Jordan Lee Jones/);
      assert.match(html, /Chairperson/);
      assert.match(html, /academicYearId=3#officers/);
      assert.doesNotMatch(html, /academicYearId=2[^>]*aria-current="page"/);
      const authenticatedHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
      });
      assert.match(authenticatedHtml, /Join Organization/);
      assert.match(authenticatedHtml, /action="\/student\/organizations\/4\/apply"/);
      assert.match(authenticatedHtml, /data-join-organization-open aria-haspopup="dialog"/);
      assert.match(authenticatedHtml, /<dialog[\s\S]*?action="\/student\/organizations\/4\/apply"[\s\S]*?name="message"/);
      assert.match(authenticatedHtml, /name="_csrf" value="test-token"/);
      assert.match(authenticatedHtml, /data-join-organization-close/);
      assert.match(authenticatedHtml, /action="\/student\/organizations\/4\/follow"/);
      const followingHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
        isFollowingOrganization: true,
      });
      assert.match(followingHtml, /action="\/student\/organizations\/4\/unfollow"/);
      const followingButton = followingHtml.match(/<button class="button button--secondary organization-follow-button"[\s\S]*?<\/button>/)[0];
      assert.match(followingButton, /aria-pressed="true"/);
      assert.match(followingButton, /<i class="nav-icon"[\s\S]*?<\/i>\s*Following/);
      assert.match(followingHtml, /action="\/student\/organizations\/4\/apply"/);
    }
    if (view === 'organization-members') {
      assert.match(html, /2025-2026/);
      assert.match(html, /Jordan Lee Jones/);
      assert.match(html, /President/);
      assert.match(html, /member-directory__avatar" aria-hidden="true">JJ/);
      assert.match(html, /\/student\/organizations\/4"/);
    }
    if (view === 'event-detail') {
      assert.match(html, /class="public-event-detail__layout"/);
      assert.doesNotMatch(html, /event-(?:feedback|evaluation)|evaluation-responses/i);
      assert.match(html, /href="\/student\/activities"/);
      assert.match(html, /href="\/student\/organizations\/4"/);
      const dashboardOriginHtml = await ejs.renderFile(file, {
        ...locals,
        returnTo: '/student/dashboard',
      });
      assert.match(dashboardOriginHtml, /class="public-event-detail__back text-link" href="\/student\/dashboard"/);
      assert.match(html, /Partner Organization/);
      assert.match(html, /src="\/uploads\/organizations\/partner-logo\.png"/);
      assert.match(html, /Event Completed/);
      const backLinkIndex = html.indexOf('href="/student/activities"');
      const organizationLabelIndex = html.indexOf('class="eyebrow">Test Organization');
      const eventTitleIndex = html.indexOf('<h1>Campus workshop</h1>');
      const posterIndex = html.indexOf('class="public-event-detail__poster"');
      const metadataIndex = html.indexOf('class="public-event-detail__metadata"');
      assert.ok(backLinkIndex < organizationLabelIndex);
      assert.ok(organizationLabelIndex < eventTitleIndex);
      assert.ok(eventTitleIndex < posterIndex);
      assert.ok(posterIndex < metadataIndex);

      const metadata = html.match(/<dl class="public-event-detail__metadata"[\s\S]*?<\/dl>/)?.[0];
      assert.ok(metadata);
      const metadataItems = metadata.match(/class="public-event-detail__meta-item"/g) || [];
      assert.equal(metadataItems.length, 4);
      const metadataLabels = Array.from(metadata.matchAll(/<dt>([\s\S]*?)<\/dt>/g), (match) => match[1]);
      assert.equal(metadataLabels.length, 4);
      assert.ok(metadataLabels.every((label) => /<i class="nav-icon"[^>]*data-lucide=/.test(label)));
      assert.match(metadata, /Location[\s\S]*?Date[\s\S]*?Time[\s\S]*?Category/);
      assert.equal((html.match(/>Academic</g) || []).length, 1);
      assert.equal((html.match(/>Event Completed</g) || []).length, 1);
      assert.doesNotMatch(html, /Event availability/);
      assert.match(html, /<h2>Activity Details<\/h2>[\s\S]*?Learn by doing\./);

      const organizerList = html.match(/<ul class="public-event-detail__organizer-list">([\s\S]*?)<\/ul>/)?.[1];
      assert.ok(organizerList);
      const organizerItems = organizerList.match(/<li class="public-event-detail__organizer-item[^"]*">[\s\S]*?<\/li>/g) || [];
      assert.equal(organizerItems.length, 4);
      assert.match(organizerItems[0], /Test Organization[\s\S]*?Primary Organizer/);
      assert.equal((organizerList.match(/>Collaborator<\/span>/g) || []).length, 3);
      assert.match(html, /<h2 id="event-registration-heading">Registration<\/h2>[\s\S]*?>Event Completed/);

      const populatedEventHtml = await ejs.renderFile(file, {
        ...locals,
        event: {
          ...event,
          poster_path: '/uploads/events/campus-workshop.png',
          organization_logo_path: '/uploads/organizations/test-logo.png',
          primaryOrganization: {
            ...event.primaryOrganization,
            logo_path: '/uploads/organizations/test-logo.png',
          },
          description: 'First paragraph.\n\nSecond paragraph.',
        },
      });
      assert.match(populatedEventHtml, /src="\/uploads\/events\/campus-workshop\.png"/);
      assert.match(populatedEventHtml, /src="\/uploads\/organizations\/test-logo\.png"/);
      assert.match(populatedEventHtml, /First paragraph\.\n\nSecond paragraph\./);

      const singleOrganizerHtml = await ejs.renderFile(file, {
        ...locals,
        event: { ...event, collaborators: [] },
      });
      const singleOrganizerList = singleOrganizerHtml.match(/<ul class="public-event-detail__organizer-list">([\s\S]*?)<\/ul>/)?.[1];
      assert.ok(singleOrganizerList);
      assert.equal((singleOrganizerList.match(/class="public-event-detail__organizer-item/g) || []).length, 1);
      assert.match(singleOrganizerList, /Primary Organizer/);
      assert.doesNotMatch(singleOrganizerList, />Collaborator<\/span>/);

      assert.match(html, /Sign in to register/);
      assert.doesNotMatch(html, /action="\/student\/activities\/10\/register"/);
      const authenticatedHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
      });
      assert.match(authenticatedHtml, /action="\/student\/activities\/10\/register"/);
      assert.match(authenticatedHtml, /Register for activity/);
      assert.doesNotMatch(authenticatedHtml, /Waitlist|waitlisted|Join waitlist/);
      assert.doesNotMatch(authenticatedHtml, /action="\/student\/activities\/10\/interest"/);

      const adminReadOnlyHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 42, roles: ['system_admin'] },
        readOnly: true,
      });
      assert.match(adminReadOnlyHtml, /System Administrators can view published activity details but cannot register/);
      assert.doesNotMatch(adminReadOnlyHtml, /action="\/student\/activities\/10\/(?:register|cancel-registration|interest)"/);

      const legacyRegistrationHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: { ...event, user_registration_status: 'waitlisted' },
      });
      assert.match(legacyRegistrationHtml, /A previous registration record exists/);
      assert.doesNotMatch(legacyRegistrationHtml, /Waitlist|waitlisted|Join waitlist/);
      assert.doesNotMatch(legacyRegistrationHtml, /cancel-registration/);

      const noRegistrationHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: {
          ...event,
          status: 'published',
          registration_required: 0,
          registration_opens_at: null,
          registration_closes_at: null,
          user_is_interested: true,
        },
      });
      assert.match(noRegistrationHtml, /No Registration Required/);
      assert.doesNotMatch(noRegistrationHtml, /action="\/student\/activities\/10\/register"/);
      assert.match(noRegistrationHtml, /action="\/student\/activities\/10\/interest"/);
      assert.match(noRegistrationHtml, /Remove Interest/);
      assert.match(noRegistrationHtml, /aria-pressed="true"/);
      assert.ok(
        noRegistrationHtml.indexOf('No Registration Required') <
          noRegistrationHtml.indexOf('action="/student/activities/10/interest"'),
        'the Interested control should follow the no-registration indication',
      );

      const notInterestedHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: {
          ...event,
          status: 'published',
          registration_required: 1,
          registration_opens_at: null,
          registration_closes_at: null,
        },
      });
      assert.match(notInterestedHtml, />Interested<\/button>/);
      assert.match(notInterestedHtml, /aria-pressed="false"/);
      assert.doesNotMatch(notInterestedHtml, /action="\/student\/activities\/10\/register"/);

      const anonymousNoRegistrationHtml = await ejs.renderFile(file, {
        ...locals,
        event: {
          ...event,
          registration_required: 1,
          registration_opens_at: null,
          registration_closes_at: null,
        },
      });
      assert.match(anonymousNoRegistrationHtml, /No Registration Required/);
      assert.match(anonymousNoRegistrationHtml, /Sign in to mark as Interested/);
      assert.doesNotMatch(anonymousNoRegistrationHtml, /action="\/student\/activities\/10\/register"/);

      const detailStyles = fs.readFileSync(path.join(root, 'public', 'css', 'event-detail.css'), 'utf8');
      assert.match(detailStyles, /\.public-event-detail__layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1\.6fr\)\s+minmax\(280px,\s*1fr\)/);
      assert.match(detailStyles, /\.public-event-detail__sidebar\s*\{[^}]*position:\s*sticky;[^}]*top:\s*calc\(var\(--header-height\) \+ 20px\)/);
      assert.match(detailStyles, /@media \(max-width: 900px\)\s*\{[\s\S]*?\.public-event-detail__sidebar\s*\{[^}]*position:\s*static;/);
      assert.match(detailStyles, /@media \(max-width: 700px\)\s*\{[\s\S]*?\.public-event-detail__layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    }
    if (view === 'participation') {
      assert.match(html, /<h1>My Events<\/h1>/);
      if (locals.myEventsData.events.length) {
        assert.match(html, /Total Events[\s\S]*Registered[\s\S]*Attended/);
        assert.match(html, /data-my-events-filter="attended"/);
        assert.match(html, /View Event Details/);
        assert.equal((html.match(/class="student-my-events__card"/g) || []).length, 1);
        assert.match(html, /href="\/student\/activities\/10\?returnTo=%2Fstudent%2Fparticipation"/);
      } else {
        assert.match(html, /No events in My Events yet/);
      }
      assert.doesNotMatch(html, /data-dashboard-my-events|dashboard-attendance/);
    }
    if (view === 'organizations') {
      assert.match(html, /href="\/student\/organizations\/4">View Organization<\/a>/);
      assert.doesNotMatch(html, /Join Organization|\/organizations\/4\/apply/);
    }
  }
});

test('student activity cards compactly summarize collaborators and bound cover badges', async () => {
  const file = path.join(root, 'views', 'student', 'activities.ejs');
  const primaryName = 'The Supreme Council for Student Leadership, Academic Outreach, Research, and Community Partnerships';
  const renderCard = async (collaboratorCount) => {
    const collaborators = Array.from({ length: collaboratorCount }, (_, index) => ({
      id: index + 2,
      name: `The Collaborating Organization ${index + 1} for Community-Based Academic Research, Leadership, and Development`,
      logo_path: null,
    }));
    const primaryOrganization = { id: 1, name: primaryName, logo_path: null };
    const participatingOrganizations = [primaryOrganization, ...collaborators];
    const html = await ejs.renderFile(file, {
      events: [{
        id: 42,
        title: 'Campus Partnership Forum',
        description: 'A campus activity.',
        location: 'Academic Hall',
        start_at: new Date('2026-12-27T09:00:00.000Z'),
        poster_path: null,
        category: 'Academic Leadership and Community Development',
        primaryOrganization,
        collaborators,
        participatingOrganizations,
        availability: { badge: 'No Registration Required', badgeType: 'info' },
      }],
      totalCount: 1,
      page: 1,
      totalPages: 1,
      rangeStart: 1,
      rangeEnd: 1,
      categories: [],
      organizations: [],
      filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' },
    });
    const card = html.match(/<article class="published-event-card">([\s\S]*?)<\/article>/)?.[1];
    assert.ok(card);
    return card;
  };

  for (const collaboratorCount of [1, 2, 4, 7]) {
    const card = await renderCard(collaboratorCount);
    const participantCount = collaboratorCount + 1;
    const logoStack = card.match(/<div class="published-event-organizers__logos">([\s\S]*?)<\/div>/)?.[1];
    const organizationSummary = card.match(/<div class="published-event-organizers__names">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(logoStack);
    assert.ok(organizationSummary);
    assert.equal((logoStack.match(/<img\b/g) || []).length, Math.min(4, participantCount));
    if (participantCount > 4) {
      assert.match(logoStack, new RegExp(`>\\+${participantCount - 4}<`));
    } else {
      assert.doesNotMatch(logoStack, /published-event-organizers__overflow/);
    }
    assert.match(organizationSummary, new RegExp(`${primaryName} \\+ ${collaboratorCount} organization${collaboratorCount === 1 ? '' : 's'}`));
    assert.doesNotMatch(organizationSummary, /Collaborating Organization/);
    assert.ok(card.indexOf('In collaboration') < card.indexOf('published-event-organizers__summary'));
    assert.match(card, /Academic Leadership and Community Development/);
    assert.match(card, /No Registration Required/);
  }

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const responsiveStyles = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  assert.match(styles, /\.published-event-grid\s*\{[^}]*align-items:\s*stretch;/);
  assert.match(styles, /\.published-event-card\s*\{[^}]*height:\s*100%;/);
  assert.match(styles, /\.published-event-card__body\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-height:\s*0;/);
  assert.match(styles, /\.published-event-organizers__logos\s*\{[^}]*flex:\s*0 0 auto;[^}]*max-width:\s*130px;/);
  assert.match(styles, /\.published-event-organizers__names\s*\{[^}]*min-width:\s*0;/);
  assert.match(styles, /\.published-event-card__badges\s*\{[^}]*inset:\s*12px;/);
  assert.match(styles, /\.published-event-card__description\s*\{[^}]*line-clamp:\s*5;[^}]*-webkit-line-clamp:\s*5;/);
  assert.match(styles, /\.published-event-card__meta\s*\{[^}]*margin:\s*auto 0 0;/);
  assert.match(responsiveStyles, /\.published-event-card__badges\s*\{[^}]*inset:\s*8px;/);
});

test('student activity card metadata uses aligned accessible icon rows', async () => {
  const file = path.join(root, 'views', 'student', 'activities.ejs');
  const locations = [
    'Gym',
    'Student Activity Center, Building 4, North Campus, College of Applied Sciences',
  ];
  const startDates = [
    new Date('2026-03-01T08:05:00.000Z'),
    new Date('2026-12-27T23:45:00.000Z'),
  ];
  const html = await ejs.renderFile(file, {
    events: locations.map((location, index) => ({
      id: index + 1,
      title: `Campus event ${index + 1}`,
      description: 'Activity details.',
      location,
      start_at: startDates[index],
      poster_path: null,
      category: 'Academic',
      availability: { badge: 'Registration Open', badgeType: 'success' },
    })),
    totalCount: 2,
    page: 1,
    totalPages: 1,
    rangeStart: 1,
    rangeEnd: 2,
    categories: [],
    organizations: [],
    filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' },
  });
  const cards = Array.from(html.matchAll(/<article class="published-event-card">([\s\S]*?)<\/article>/g), (match) => match[1]);
  assert.equal(cards.length, 2);

  cards.forEach((card, index) => {
    const metadata = card.match(/<dl class="published-event-card__meta">([\s\S]*?)<\/dl>/)?.[1];
    assert.ok(metadata);
    const rows = Array.from(metadata.matchAll(/<div>([\s\S]*?)<\/div>/g), (match) => match[1]);
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.map((row) => row.match(/class="published-event-card__meta-label">([^<]+)</)?.[1]),
      ['Location', 'Date', 'Time'],
    );
    assert.ok(rows.every((row) => /<dt>\s*<i class="nav-icon"[^>]*data-lucide=/.test(row)));
    assert.match(rows[0], new RegExp(`<dd>${locations[index]}</dd>`));
    assert.match(rows[1], new RegExp(`datetime="${startDates[index].toISOString()}"`));
    assert.match(rows[2], new RegExp(`datetime="${startDates[index].toISOString()}"`));
  });

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.published-event-card__meta > div\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*align-items:\s*center;[^}]*gap:\s*8px;/);
  assert.match(styles, /\.published-event-card__meta dd\s*\{[^}]*min-width:\s*0;[^}]*color:\s*var\(--color-text\);[^}]*font-weight:\s*550;[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(styles, /\.published-event-card__meta \.nav-icon\s*\{[^}]*color:\s*var\(--color-text-muted\);/);
  assert.match(styles, /\.published-event-card__meta-label\s*\{[^}]*position:\s*absolute;[^}]*clip-path:\s*inset\(50%\);/);
});

test('student activity cards keep content order and preserve descriptions for five-line clamping', async () => {
  const file = path.join(root, 'views', 'student', 'activities.ejs');
  const primaryOrganization = { id: 1, name: 'Student Council', logo_path: null };
  const longDescription = `${Array(80).fill('Long description content for a campus event.').join(' ')} FINAL_DESCRIPTION_MARKER`;
  const events = [
    { id: 51, title: 'Short description', description: 'One-line description.', location: 'Academic Hall' },
    { id: 52, title: 'Multi-line description', description: Array(24).fill('A medium-length description for this event.').join(' '), location: 'Main Campus' },
    { id: 53, title: 'Very long description', description: longDescription },
  ].map((event) => ({
    ...event,
    start_at: new Date('2026-12-27T09:00:00.000Z'),
    poster_path: null,
    category: 'Academic',
    primaryOrganization,
    collaborators: [],
    participatingOrganizations: [primaryOrganization],
    availability: { badge: 'Registration Open', badgeType: 'success' },
  }));
  const html = await ejs.renderFile(file, {
    events,
    totalCount: events.length,
    page: 1,
    totalPages: 1,
    rangeStart: 1,
    rangeEnd: events.length,
    categories: [],
    organizations: [],
    filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' },
  });
  const cards = html.match(/<article class="published-event-card">[\s\S]*?<\/article>/g) || [];
  assert.equal(cards.length, 3);

  for (const card of cards) {
    const sectionIndexes = [
      card.indexOf('published-event-card__cover'),
      card.indexOf('<h2>'),
      card.indexOf('published-event-organizers'),
      card.indexOf('published-event-card__description'),
      card.indexOf('published-event-card__meta'),
      card.indexOf('published-event-card__action'),
    ];
    assert.ok(sectionIndexes.every((index) => index >= 0));
    assert.deepEqual(sectionIndexes, [...sectionIndexes].sort((a, b) => a - b));
  }

  assert.ok(html.includes(longDescription));
  assert.match(cards[2], /Venue to be announced/);
  assert.match(cards[0], /Academic Hall/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.published-event-grid\s*\{[^}]*align-items:\s*stretch;/);
  assert.match(styles, /\.published-event-card\s*\{[^}]*height:\s*100%;/);
  assert.match(styles, /\.published-event-card__body\s*\{[^}]*flex:\s*1 1 auto;/);
  assert.match(styles, /\.published-event-card__description\s*\{[^}]*-webkit-line-clamp:\s*5;/);
  assert.match(styles, /\.published-event-card__meta\s*\{[^}]*margin:\s*auto 0 0;/);
});

test('student activity listing paginates six filtered events with organization-style controls', async () => {
  const file = path.join(root, 'views', 'student', 'activities.ejs');
  const primaryOrganization = { id: 1, name: 'Student Council', logo_path: null };
  const makeEvent = (id) => ({
    id,
    title: `Campus event ${id}`,
    description: 'Activity description.',
    location: 'Academic Hall',
    start_at: new Date('2026-12-27T09:00:00.000Z'),
    poster_path: null,
    category: 'Academic',
    primaryOrganization,
    collaborators: [],
    participatingOrganizations: [primaryOrganization],
    availability: { badge: 'Registration Open', badgeType: 'success' },
  });
  const renderListing = (events, totalCount, page, totalPages, rangeStart, rangeEnd) => ejs.renderFile(file, {
    events,
    totalCount,
    page,
    totalPages,
    rangeStart,
    rangeEnd,
    categories: ['Academic'],
    organizations: [{ id: 9, name: 'Arts Council' }],
    filters: {
      keyword: 'forum',
      orgId: '9',
      category: 'Academic',
      availability: 'upcoming',
      sort: 'latest',
    },
  });
  const events = Array.from({ length: 14 }, (_, index) => makeEvent(index + 1));
  const firstPage = await renderListing(events.slice(0, 6), 14, 1, 3, 1, 6);
  const secondPage = await renderListing(events.slice(6, 12), 14, 2, 3, 7, 12);
  const lastPage = await renderListing(events.slice(12), 14, 3, 3, 13, 14);
  const onePage = await renderListing(events.slice(0, 5), 5, 1, 1, 1, 5);
  const emptyPage = await renderListing([], 0, 1, 0, 0, 0);

  assert.equal((firstPage.match(/class="published-event-card"/g) || []).length, 6);
  assert.match(firstPage, /Showing 1&ndash;6 of 14 events/);
  assert.match(firstPage, /class="organization-directory__pagination"/);
  assert.match(firstPage, /aria-label="Activity pages"/);
  assert.match(firstPage, /class="[^"]*organization-directory__page-control"[^>]*disabled/);
  assert.match(firstPage, /aria-current="page">1<\/span>/);
  assert.match(firstPage, /href="\/student\/activities\?keyword=forum&amp;orgId=9&amp;category=Academic&amp;availability=upcoming&amp;sort=latest&amp;page=2"/);
  const gridIndex = firstPage.indexOf('<div class="published-event-grid">');
  const paginationIndex = firstPage.indexOf('<div class="organization-directory__pagination">');
  const gridEnd = firstPage.indexOf('</div>', firstPage.lastIndexOf('</article>', paginationIndex));
  assert.ok(gridIndex >= 0 && gridEnd > gridIndex && gridEnd < paginationIndex);

  assert.equal((secondPage.match(/class="published-event-card"/g) || []).length, 6);
  assert.match(secondPage, /Showing 7&ndash;12 of 14 events/);
  assert.match(secondPage, /aria-current="page">2<\/span>/);
  assert.equal((lastPage.match(/class="published-event-card"/g) || []).length, 2);
  assert.match(lastPage, /Showing 13&ndash;14 of 14 events/);
  assert.match(lastPage, /class="[^"]*organization-directory__page-control"[^>]*disabled>Next/);
  assert.match(onePage, /Showing 1&ndash;5 of 5 events/);
  assert.doesNotMatch(onePage, /Activity pages/);
  assert.match(emptyPage, /No activities found/);
  assert.doesNotMatch(emptyPage, /organization-directory__pagination|Activity pages/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const responsiveStyles = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  assert.match(styles, /\.published-event-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveStyles, /@media\s*\(max-width:\s*1024px\)\s*\{[^}]*\.published-event-grid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(responsiveStyles, /@media\s*\(max-width:\s*640px\)\s*\{[^}]*\.published-event-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

test('all public organization profiles use the shared dynamic identity layout', async () => {
  const file = path.join(root, 'views', 'student', 'organization-detail.ejs');
  const documentCategories = [
    { value: 'treasurer_files', label: 'Treasurer Files' },
    { value: 'legislative_files', label: 'Legislative Files' },
    { value: 'secretary_files', label: 'Secretary Files' },
  ];

  for (const organization of [
    {
      id: 2,
      name: 'Arts and Sciences Council',
      description: 'Supporting Arts and Sciences students.',
      logo_path: '/uploads/organizations/arts-logo.png',
      cover_path: '/uploads/organizations/arts-cover.png',
    },
    {
      id: 8,
      name: 'College of Interdisciplinary Studies and Community Development Student Organization',
      description: 'Supporting interdisciplinary studies and community development.',
      logo_path: '/uploads/organizations/computing-logo.png',
      cover_path: '/uploads/organizations/computing-cover.png',
    },
  ]) {
    const html = await ejs.renderFile(file, {
      pageTitle: organization.name,
      activeNav: 'organizations',
      csrfToken: 'test-token',
      currentUser: null,
      organization: {
        ...organization,
        membership_applications_open: 1,
        active_members_count: 5,
        upcomingEvents: [],
        user_membership_status: null,
        user_has_pending_app: false,
      },
      directoryUrl: `/student/organizations/${organization.id}/members`,
      documentCategories,
      documents: [],
      canManageBranding: false,
      brandingAction: '',
      brandingReturnTo: `/student/organizations/${organization.id}`,
      isFollowingOrganization: false,
    });

    assert.match(html, /class="workspace-page organization-profile-page"/);
    assert.match(html, new RegExp(`<h1>${organization.name}<\\/h1>`));
    assert.match(html, new RegExp(`<p>${organization.description}<\\/p>`));
    assert.match(html, new RegExp(`src="${organization.cover_path}"`));
    assert.match(html, new RegExp(`src="${organization.logo_path}"`));
    assert.doesNotMatch(html, /data-organization-code|organization_code/i);
    assert.match(html, /class="organization-profile-summary"/);
    assert.match(html, /class="organization-profile-tabs"/);
    assert.equal((html.match(/data-organization-profile-tab="/g) || []).length, 5);
    assert.equal((html.match(/data-organization-profile-panel="/g) || []).length, 5);
    assert.match(html, /About the organization/);
    assert.match(html, /<h2 id="organization-upcoming-heading">Our Events<\/h2>/);
  }

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.organization-profile-page \.organization-branding__cover\s*\{[^}]*width:\s*100%;[^}]*height:\s*clamp\(150px,\s*24vw,\s*330px\);/);
  assert.match(styles, /\.organization-profile-page \.organization-branding__cover img\s*\{[^}]*object-position:\s*center;/);
  assert.match(styles, /\.organization-branding__cover\s*\{\s*height:\s*clamp\(150px,\s*24vw,\s*280px\);/);
  assert.match(styles, /\.organization-profile-page \.organization-branding__identity\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;[^}]*align-items:\s*center;/);
  assert.match(styles, /\.organization-profile-summary\s*\{[^}]*display:\s*flex;[^}]*min-width:\s*0;[^}]*align-items:\s*center;/);
  assert.match(styles, /\.organization-profile-page \.organization-branding__logo\s*\{[^}]*position:\s*static;[^}]*margin-top:\s*0;/);
  assert.match(styles, /\.organization-profile-heading__copy\s*\{[^}]*min-width:\s*0;/);
  assert.match(styles, /\.organization-profile-heading__copy h1\s*\{[^}]*font-size:\s*clamp\(2\.125rem,\s*1\.8rem \+ 2vw,\s*3\.125rem\);[^}]*font-weight:\s*750;[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(styles, /\.organization-profile-heading__copy p\s*\{[^}]*font-size:\s*var\(--text-body\);/);
  assert.match(styles, /\.organization-profile-heading__actions\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*flex-wrap:\s*nowrap;[^}]*gap:\s*10px;/);
  assert.match(styles, /\.organization-profile-heading__actions \.button\s*\{[^}]*min-height:\s*42px;[^}]*white-space:\s*nowrap;/);
  assert.match(styles, /\.organization-profile-tabs\s*\{[^}]*display:\s*flex;[^}]*overflow-x:\s*auto;[^}]*border-bottom:\s*1px solid var\(--color-border\);[^}]*scrollbar-width:\s*none;[^}]*-ms-overflow-style:\s*none;/);
  assert.match(styles, /\.organization-profile-tabs::\-webkit-scrollbar\s*\{\s*display:\s*none;/);
  assert.match(styles, /\.organization-profile-tabs__tab\[aria-selected="true"\]\s*\{[^}]*border-bottom-color:\s*var\(--color-brand\);[^}]*color:\s*var\(--color-brand\);/);
  assert.match(styles, /\.organization-profile-panel\[hidden\]\s*\{[^}]*display:\s*none\s*!important;/);
  assert.match(styles, /@media \(max-width: 1000px\) and \(min-width: 761px\) \{[\s\S]*?\.organization-profile-summary\s*\{[^}]*gap:\s*16px;/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__identity\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-heading__actions\s*\{[^}]*width:\s*112px;[^}]*flex-direction:\s*column;/);
  assert.match(styles, /@media \(max-width: 380px\) \{[\s\S]*?\.organization-profile-heading__actions \.button\s*\{[^}]*padding-inline:\s*5px;/);
});

test('list action rows reserve a right-side column and remain responsive', async () => {
  const date = new Date('2026-11-10T09:00:00.000Z');
  const notificationItems = [{
    id: 1,
    title: 'A deliberately long notification title that wraps onto multiple lines',
    type: 'account_update',
    message: 'A longer message to verify that the action area stays independent of variable content width.',
    created_at: date,
    read_at: null,
  }, {
    id: 2,
    title: 'Short notice',
    type: 'account_update',
    message: 'Read item.',
    created_at: date,
    read_at: date,
  }];
  const notifications = await ejs.renderFile(
    path.join(root, 'views', 'student', 'notifications.ejs'),
    {
      pageTitle: 'Notifications',
      notifications: notificationItems,
      notificationGroups: [{ key: 'today', label: 'Today', notifications: notificationItems }],
      unreadCount: 1,
      hasMore: true,
      nextCursor: { createdAt: date.toISOString(), id: '2' },
      csrfToken: 'test-token',
    }
  );
  assert.match(notifications, /class="bento-card workspace-panel list-action-row/);
  assert.match(notifications, /class="list-action-row__content"/);
  assert.equal((notifications.match(/class="workspace-actions list-action-row__actions"/g) || []).length, 2);
  assert.equal((notifications.match(/action="\/notifications\/\d+\/read"/g) || []).length, 1);
  assert.match(notifications, /data-notification-group="today"/);
  assert.match(notifications, /data-notification-load-more/);

  const applications = await ejs.renderFile(
    path.join(root, 'views', 'student', 'membership-applications.ejs'),
    {
      pageTitle: 'Applications',
      applications: [{
        organization_id: 4,
        organization_name: 'A very long organization name that may wrap',
        message: 'Application details of varying lengths.',
        status: 'pending',
        submitted_at: date,
      }],
      csrfToken: 'test-token',
    }
  );
  assert.match(applications, /class="bento-card workspace-panel list-action-row"/);
  assert.match(applications, /class="list-action-row__actions"/);
  assert.match(applications, /withdraw-application/);

  const componentsCss = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const responsiveCss = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  assert.match(componentsCss, /\.list-action-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;/);
  assert.match(componentsCss, /\.list-action-row__actions\s*\{[^}]*justify-content:\s*flex-end;/);
  assert.match(responsiveCss, /@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.list-action-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
});

test('public organization profile renders three upcoming event cards per page with boundary controls', async () => {
  const file = path.join(root, 'views', 'student', 'organization-detail.ejs');
  const organization = {
    id: 4,
    name: 'Test Organization',
    description: 'A student group.',
    join_eligibility: 'all_students',
    join_department_id: null,
    membership_applications_open: 1,
    active_members_count: 5,
  };
  const locals = {
    pageTitle: 'Organization test',
    csrfToken: 'test-token',
    documentCategories: [],
    documents: [],
    organization,
  };

  const allEvents = Array.from({ length: 5 }, (_, index) => ({
      id: index + 1,
      title: index === 0 ? 'A long activity title that should wrap naturally' : `Activity ${index + 1}`,
      description: index === 0 ? 'Description with an unusuallylongunbrokenwordthatmustnotoverflow the activity card.' : `Description ${index + 1}`,
      poster_path: null,
      category: 'Academic',
      location: 'Academic Hall',
      start_at: new Date('2026-12-02T09:00:00.000Z'),
    }));
  const renderPage = async (events, page, totalPages) => ejs.renderFile(file, {
    ...locals,
    organizationEvents: events,
    organizationEventsPage: page,
    organizationEventsTotalPages: totalPages,
    selectedAcademicYear: { id: 11, name: '2025-2026' },
  });

  const emptyHtml = await renderPage([], 1, 0);
  assert.equal((emptyHtml.match(/class="published-event-card"/g) || []).length, 0);
  assert.match(emptyHtml, /No events available yet\./);
  assert.match(emptyHtml, /Page 1 of 1/);
  assert.match(emptyHtml, /Previous[\s\S]*disabled/);
  assert.match(emptyHtml, /Next[\s\S]*disabled/);

  for (const availableCount of [1, 2, 3]) {
    const html = await renderPage(allEvents.slice(0, availableCount), 1, 1);
    assert.equal((html.match(/class="published-event-card"/g) || []).length, availableCount);
    assert.match(html, /Page 1 of 1/);
    assert.match(html, /href="\/student\/activities\/1"/);
    assert.match(html, /event-poster-placeholder\.svg/);
    assert.match(html, /A long activity title that should wrap naturally/);
    assert.match(html, /unusuallylongunbrokenwordthatmustnotoverflow/);
    assert.match(html, /Previous[\s\S]*disabled/);
    assert.match(html, /Next[\s\S]*disabled/);
  }

  const firstPage = await renderPage(allEvents.slice(0, 3), 1, 2);
  assert.equal((firstPage.match(/class="published-event-card"/g) || []).length, 3);
  assert.match(firstPage, /Page 1 of 2/);
  assert.match(firstPage, /href="\/student\/organizations\/4\?eventsPage=2&amp;academicYearId=11#events"/);
  assert.match(firstPage, /Previous[\s\S]*disabled/);

  const lastPage = await renderPage(allEvents.slice(3), 2, 2);
  assert.equal((lastPage.match(/class="published-event-card"/g) || []).length, 2);
  assert.match(lastPage, /Page 2 of 2/);
  assert.match(lastPage, /href="\/student\/organizations\/4\?eventsPage=1&amp;academicYearId=11#events"/);
  assert.match(lastPage, /Next[\s\S]*disabled/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.published-event-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(styles, /\.published-event-card\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/);
});

test('public organization profile tabs switch panels without navigating away', () => {
  const source = fs.readFileSync(path.join(root, 'public', 'js', 'public-organization-profile.js'), 'utf8');
  const listeners = {};
  const joinOpenListeners = [];
  const joinCloseListeners = [];
  const historyUpdates = [];
  let focusedTab = null;
  const dialog = {
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
    querySelectorAll(selector) {
      return selector === '[data-join-organization-close]'
        ? [{ addEventListener: (name, callback) => joinCloseListeners.push(callback) }]
        : [];
    },
  };
  const joinButton = {
    addEventListener(name, callback) {
      joinOpenListeners.push(callback);
    },
  };
  const tabs = ['about', 'posts', 'events', 'officers', 'documents'].map((name) => {
    const attributes = {};
    const classes = new Set();
    return {
      dataset: { organizationProfileTab: name },
      attributes,
      classList: {
        toggle(className, enabled) {
          if (enabled) classes.add(className);
          else classes.delete(className);
        },
        contains(className) {
          return classes.has(className);
        },
      },
      setAttribute(key, value) {
        attributes[key] = value;
      },
      focus() {
        focusedTab = name;
      },
      tabIndex: -1,
    };
  });
  const panels = ['about', 'posts', 'events', 'officers', 'documents'].map((name) => ({
    dataset: { organizationProfilePanel: name },
    hidden: true,
  }));
  const tablist = {
    addEventListener(name, callback) {
      listeners[name] = callback;
    },
  };
  const document = {
    readyState: 'complete',
    querySelector(selector) {
      if (selector === '[data-organization-profile-tabs]') return tablist;
      if (selector === '[data-join-organization-dialog]') return dialog;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-organization-profile-tab]') return tabs;
      if (selector === '[data-organization-profile-panel]') return panels;
      if (selector === '[data-join-organization-open]') return [joinButton];
      return [];
    },
  };
  const window = {
    location: { hash: '#officers', pathname: '/student/organizations/4', search: '' },
    history: {
      replaceState(...args) {
        historyUpdates.push(args);
      },
    },
  };

  vm.runInNewContext(source, { document, window });
  assert.equal(tabs[3].attributes['aria-selected'], 'true');
  assert.equal(panels[3].hidden, false);
  assert.deepEqual(panels.map((panel) => panel.hidden), [true, true, true, false, true]);

  listeners.click({
    target: { closest: () => tabs[2] },
  });
  assert.equal(tabs[2].attributes['aria-selected'], 'true');
  assert.deepEqual(panels.map((panel) => panel.hidden), [true, true, false, true, true]);
  assert.equal(historyUpdates.at(-1)[2], '/student/organizations/4#events');

  let preventedDefault = false;
  listeners.keydown({
    target: { closest: () => tabs[2] },
    key: 'ArrowRight',
    preventDefault() {
      preventedDefault = true;
    },
  });
  assert.equal(preventedDefault, true);
  assert.equal(focusedTab, 'officers');
  assert.equal(tabs[3].attributes['aria-selected'], 'true');
  assert.deepEqual(panels.map((panel) => panel.hidden), [true, true, true, false, true]);

  joinOpenListeners[0]();
  assert.equal(dialog.open, true);
  joinCloseListeners[0]();
  assert.equal(dialog.open, false);
});

test('student organization views show the disabled membership state when applications are closed', async () => {
  const organization = {
    id: 4,
    name: 'Test Organization',
    description: 'A student group.',
    membership_applications_open: 0,
    active_members_count: 5,
    upcomingEvents: [],
  };
  const detailHtml = await ejs.renderFile(path.join(root, 'views', 'student', 'organization-detail.ejs'), {
    pageTitle: 'Organization test',
    csrfToken: 'test-token',
    documentCategories: [],
    documents: [],
    organization,
  });
  const cardHtml = await ejs.renderFile(path.join(root, 'views', 'student', 'partials', 'organization-card.ejs'), {
    organization,
    featured: false,
  });

  for (const html of [detailHtml]) {
    assert.match(html, /Membership Closed/);
    assert.match(html, /disabled/);
    assert.match(html, /Organization membership applications are currently closed\. Please check back later\./);
    assert.doesNotMatch(html, /name="message"/);
  }
  assert.match(cardHtml, /href="\/student\/organizations\/4">View Organization<\/a>/);
  assert.doesNotMatch(cardHtml, /Join Organization|Membership Closed|\/organizations\/4\/apply/);
});

test('student dashboard renders the requested dynamic sections and destinations', async () => {
  const file = path.join(root, 'views', 'student', 'dashboard.ejs');
  const html = await ejs.renderFile(file, {
    user: { firstName: 'Test' },
    dashboardClock: { greeting: 'Good afternoon,', date: 'Sunday, December 6' },
    metrics: { myOrganizations: 2, myEvents: 3, unreadNotifications: 5 },
    upcomingEvents: [],
    recentNotifications: [],
  });

  assert.match(html, /page-student-dashboard/);
  assert.match(html, /<span data-dashboard-greeting>Good afternoon,<\/span>\s*<strong>Test!<\/strong>/);
  assert.match(html, /data-dashboard-date>Sunday, December 6/);
  assert.match(html, /My Organizations[\s\S]*?>2</);
  assert.match(html, /My Events[\s\S]*?>3</);
  assert.match(html, /Unread Notifications[\s\S]*?>5</);
  assert.equal((html.match(/class="dashboard-panel dashboard-metric-card"/g) || []).length, 3);
  assert.doesNotMatch(html, /Event Registrations|Verified Attendance|Total Events/);
  assert.match(html, /My Events/);
  assert.match(html, /Recent Updates/);
  assert.doesNotMatch(html, /Published Campus Opportunities|View All Activities|No events available yet|event-poster/);
  assert.match(html, /YOUR SCHEDULE/);
  assert.match(html, /Your upcoming registered and interested events\./);
  assert.match(html, /0 Upcoming/);
  assert.match(html, /No upcoming events/);
  assert.match(html, /Events you register for or mark as Interested will appear here\./);
  assert.match(html, /View All My Events/);
  assert.match(html, /class="button button--secondary dashboard-events-view-all" href="\/student\/participation"/);
  assert.match(html, /Browse Activities/);
  assert.doesNotMatch(html, /Upcoming Activities|Upcoming Events/);
  assert.match(html, /href="\/student\/activities"/);
  assert.match(html, /href="\/student\/organizations"/);
  assert.match(html, /href="\/student\/participation"/);
  assert.match(html, /href="\/student\/notifications"/);
  assert.ok(html.indexOf('My Events') < html.indexOf('Recent Updates'));
  const dashboardStyles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const dashboardResponsiveStyles = fs.readFileSync(path.join(root, 'public', 'css', 'responsive.css'), 'utf8');
  const dashboardThemeStyles = fs.readFileSync(path.join(root, 'public', 'css', 'themes.css'), 'utf8');
  assert.match(dashboardStyles, /\.page-student-dashboard \.dashboard-kpis\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(dashboardResponsiveStyles, /@media \(max-width:\s*560px\)\s*\{[^}]*\.page-student-dashboard \.dashboard-kpis\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(dashboardStyles, /\.dashboard-welcome__greeting span,\s*\.dashboard-welcome__greeting strong\s*\{[^}]*font-size:\s*inherit;[^}]*line-height:\s*inherit;[^}]*vertical-align:\s*baseline;/);
  assert.match(dashboardStyles, /\.dashboard-welcome__greeting span\s*\{[^}]*font-weight:\s*400;/);
  assert.match(dashboardStyles, /\.dashboard-welcome__greeting strong\s*\{[^}]*font-weight:\s*700;/);
  const cloudIllustration = html.match(/<svg class="dashboard-welcome__illustration"[\s\S]*?<\/svg>/)?.[0];
  assert.ok(cloudIllustration);
  assert.match(cloudIllustration, /viewBox="0 0 240 100"/);
  assert.equal((cloudIllustration.match(/<path\b/g) || []).length, 1);
  assert.match(cloudIllustration, /stop-color="#FFFFFF" stop-opacity="0\.95"/);
  assert.match(cloudIllustration, /stop-color="#F1F5F9" stop-opacity="0\.85"/);
  assert.doesNotMatch(cloudIllustration, /<circle\b|<ellipse\b|stroke=/);
  assert.doesNotMatch(`${html}\n${dashboardStyles}\n${dashboardThemeStyles}`, /dashboard-welcome__(?:orb|moon|star|cloud--|cloud-glow|night-glow)|illustration-(?:light|night)/);
  assert.match(dashboardStyles, /\.dashboard-welcome__illustration\s*\{[^}]*z-index:\s*0;[^}]*top:\s*-8px;[^}]*right:\s*16px;[^}]*pointer-events:\s*none;[^}]*user-select:\s*none;[^}]*drop-shadow\(0 8px 16px rgba\(148, 163, 184, 0\.12\)\)/);
  assert.match(dashboardStyles, /\.dashboard-welcome__illustration\s*\{[^}]*z-index:\s*0;[^}]*pointer-events:\s*none;[^}]*user-select:\s*none;/);
  assert.match(dashboardStyles, /\.dashboard-welcome__copy\s*\{[^}]*z-index:\s*10;/);
  assert.match(dashboardStyles, /\.dashboard-welcome__actions\s*\{[^}]*z-index:\s*10;/);
  assert.match(dashboardThemeStyles, /html\[data-theme="dark"\] \.dashboard-welcome__cloud-stop--top\s*\{[^}]*stop-opacity:\s*0\.07;/);
  assert.match(dashboardThemeStyles, /html\[data-theme="dark"\] \.dashboard-welcome__cloud-stop--bottom\s*\{[^}]*stop-opacity:\s*0\.01;/);
  assert.match(dashboardThemeStyles, /html\[data-theme="dark"\] \.dashboard-welcome__illustration\s*\{\s*filter:\s*none;/);

  const populated = await ejs.renderFile(file, {
    user: { firstName: 'Test' },
    dashboardClock: { greeting: 'Good afternoon,', date: 'Sunday, December 6' },
    metrics: { myOrganizations: 1, myEvents: 1, unreadNotifications: 0 },
    upcomingEvents: [
      {
        id: 10, title: 'Campus workshop', organization_name: 'Test Organization',
        participationStatus: 'Registered', start_at: new Date('2026-12-10T09:00:00.000Z'),
        end_at: new Date('2026-12-10T12:00:00.000Z'),
      },
      {
        id: 11, title: 'Student gathering', organization_name: 'Student Council',
        participationStatus: 'Interested', start_at: new Date('2026-12-11T09:00:00.000Z'),
        end_at: new Date('2026-12-11T12:00:00.000Z'),
      },
      {
        id: 12, title: 'Career workshop', organization_name: 'Engineering Society',
        participationStatus: 'Registered', start_at: new Date('2026-12-12T09:00:00.000Z'),
        end_at: new Date('2026-12-12T12:00:00.000Z'),
      },
      {
        id: 13, title: 'Extra event', organization_name: 'Fourth Organization',
        participationStatus: 'Interested', start_at: new Date('2026-12-13T09:00:00.000Z'),
        end_at: new Date('2026-12-13T12:00:00.000Z'),
      },
    ],
    recentNotifications: [{
      title: 'Registration updated',
      message: 'Your event registration was updated.',
      created_at: new Date('2026-10-10T09:00:00.000Z'),
      read_at: null,
    }],
  });
  assert.match(populated, /3 Upcoming/);
  assert.equal((populated.match(/class="dashboard-event-item"/g) || []).length, 3);
  assert.match(populated, /href="\/student\/activities\/10\?returnTo=%2Fstudent%2Fdashboard">[\s\S]*?Campus workshop/);
  assert.ok(populated.indexOf('Campus workshop') < populated.indexOf('Student gathering'));
  assert.ok(populated.indexOf('Student gathering') < populated.indexOf('Career workshop'));
  assert.doesNotMatch(populated, /Extra event/);
  assert.match(populated, /dashboard-event-status--registered">Registered/);
  assert.match(populated, /dashboard-event-status--interested">Interested/);
  assert.match(populated, /dashboard-event-item__time/);
  assert.match(populated, /dashboard-event-date__day/);
  assert.match(populated, /View All My Events/);
  assert.match(populated, /Registration updated/);
  assert.match(populated, /dashboard-update--unread/);
  assert.equal((populated.match(/<i class="nav-icon"/g) || []).length, 7);
  assert.equal((populated.match(/class="nav-icon dashboard-event-item__chevron"/g) || []).length, 3);
  assert.doesNotMatch(populated, /\p{Extended_Pictographic}/u);
});

test('student dashboard clock uses Manila time across greeting and date boundaries', () => {
  const { getDashboardClockLabels } = require('../public/js/student-dashboard-clock');
  const cases = [
    ['2026-12-05T20:59:00.000Z', 'Good evening,', 'Sunday, December 6'],
    ['2026-12-05T21:00:00.000Z', 'Good morning,', 'Sunday, December 6'],
    ['2026-12-06T03:59:00.000Z', 'Good morning,', 'Sunday, December 6'],
    ['2026-12-06T04:00:00.000Z', 'Good afternoon,', 'Sunday, December 6'],
    ['2026-12-06T09:59:00.000Z', 'Good afternoon,', 'Sunday, December 6'],
    ['2026-12-06T10:00:00.000Z', 'Good evening,', 'Sunday, December 6'],
    ['2026-12-06T16:00:00.000Z', 'Good evening,', 'Monday, December 7'],
    ['2026-12-06T20:59:00.000Z', 'Good evening,', 'Monday, December 7'],
    ['2026-12-06T21:00:00.000Z', 'Good morning,', 'Monday, December 7'],
  ];

  for (const [timestamp, greeting, date] of cases) {
    assert.deepEqual(getDashboardClockLabels(new Date(timestamp)), { greeting, date });
  }
});

test('organization directory renders only the current page in the organization grid', async () => {
  const file = path.join(root, 'views', 'student', 'organizations.ejs');
  const html = await ejs.renderFile(file, {
    keyword: '',
    totalCount: 14,
    page: 1,
    totalPages: 3,
    rangeStart: 1,
    rangeEnd: 6,
    organizations: [
      { id: 1, name: 'Supreme Student Council', description: 'Organization council.', active_members_count: 12 },
      { id: 2, name: 'Arts and Sciences Council', description: 'College council.', active_members_count: 5 },
      { id: 3, name: 'Computer Studies Council', description: 'College council.', active_members_count: 7 },
      { id: 4, name: 'Engineering Council', description: 'College council.', active_members_count: 4 },
      { id: 5, name: 'Health Council', description: 'College council.', active_members_count: 3 },
      { id: 6, name: 'Education Council', description: 'College council.', active_members_count: 6 },
    ],
  });

  const regularGridIndex = html.indexOf('organization-directory__grid');
  assert.match(html, /class="workspace-page organization-directory"/);
  assert.equal((html.match(/Supreme Student Council/g) || []).length, 1);
  assert.match(html, /<div class="workspace-grid organization-directory__grid">/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /organization-card--featured/);
  assert.match(html, /Showing 1&ndash;6 of 14 organizations/);
  assert.match(html, /Arts and Sciences Council/);
  assert.match(html, /Computer Studies Council|Engineering Council|Health Council|Education Council/);
  assert.doesNotMatch(html, /Hospitality Council/);
  assert.match(html, /href="\/student\/organizations\/1"/);
  assert.ok(html.indexOf('Supreme Student Council') > regularGridIndex);
  const organizationCards = html.match(/<article\b[^>]*class="[^"]*organization-card[^"]*"[^>]*>[\s\S]*?<\/article>/g) || [];
  assert.equal(organizationCards.length, 6);
  assert.equal((html.match(/>View Organization<\/a>/g) || []).length, 6);
  assert.match(html, /aria-current="page">1<\/span>/);
  assert.match(html, /href="\/student\/organizations\?keyword=&amp;applications=&amp;sort=name_asc&amp;page=3"/);
  for (const organizationId of [1, 2, 3, 4, 5, 6]) {
    assert.match(html, new RegExp(`href="/student/organizations/${organizationId}">View Organization<\\/a>`));
  }
  const organizationStyles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.doesNotMatch(html, /data-organization-code|organization_code/i);
  assert.equal((html.match(/class="bento-card workspace-panel organization-card/g) || []).length, 6);
  assert.match(organizationStyles, /\.organization-directory \.workspace-page__heading\s*\{\s*justify-content:\s*flex-start;/);
  assert.match(organizationStyles, /\.organization-directory__grid\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(organizationStyles, /@media\s*\(max-width:\s*1000px\)\s*\{[^}]*\.organization-directory__grid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(organizationStyles, /\.organization-directory__grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(organizationStyles, /background:\s*var\(--color-brand-soft\);/);
  assert.doesNotMatch(organizationStyles, /--org-glow-color|\.organization-card::before|\.organization-card:hover::before/);
});

test('public homepage presents organizations without a singled-out organization', async () => {
  const file = path.join(root, 'views', 'pages', 'home.ejs');
  const html = await ejs.renderFile(file, {
    currentUser: null,
    organizations: [
      { id: 1, name: 'Supreme Student Council', logo_path: '/ssc.png' },
      { id: 2, name: 'Arts Council', logo_path: '/arts.png' },
      { id: 3, name: 'Engineering Council', logo_path: '/engineering.png' },
    ],
    upcomingActivities: [],
    homeContentUnavailable: false,
  });

  assert.ok(html.indexOf('alt="Arts Council logo"') < html.indexOf('alt="Supreme Student Council logo"'));
  assert.ok(html.indexOf('alt="Engineering Council logo"') < html.indexOf('alt="Supreme Student Council logo"'));
  assert.match(html, /aria-label="Student organizations"/);
  assert.match(html, /<div class="page-home" id="about">/);
  assert.match(html, /Upcoming events/);
  assert.doesNotMatch(html, /class="section landing-community"|class="section landing-about"|Transparency and community|Stay informed\. Take part\. Find your community\.|About CSPC ORBIT|One connected community at Camarines Sur Polytechnic Colleges\./);
  assert.doesNotMatch(html, /landing-community|Explore organization officers/);
  assert.doesNotMatch(html, /\/student\/organizations\/\d+\/members/);
  assert.match(html, /class="badge-pill__new">New<\/span>[\s\S]*?Academic Year 2026–2027/);
  assert.doesNotMatch(html, /class="badge-pill__arrow"/);
});

test('homepage workspace link includes active memberships without checking legacy role values', async () => {
  const file = path.join(root, 'views', 'pages', 'home.ejs');
  const html = await ejs.renderFile(file, {
    currentUser: { id: 44, roles: ['student'] },
    workspaceMemberships: [
      {
        organization_id: 7,
        membership_role: 'legacy-custom-role',
        membership_status: 'active',
        organization_status: 'active',
      },
    ],
    organizations: [],
    upcomingActivities: [],
    homeContentUnavailable: false,
  });

  assert.match(html, /href="\/organizations\/7\/workspace">Organization Workspace/);
});

test('SSC users no longer receive overview navigation links', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const common = { csrfToken: 'test-token', memberships: [] };
  const sscHtml = await ejs.renderFile(file, {
    ...common,
    currentUser: { accountStatus: 'active', roles: ['organization_member'], permissions: [], memberships: [] },
    activeNav: null,
  });
  const studentHtml = await ejs.renderFile(file, {
    ...common,
    currentUser: {
      accountStatus: 'active',
      roles: ['student'],
      memberships: [
        {
          organization_id: 9,
          membership_role: 'member',
          organization_name: 'A Long Organization Name That Should Not Widen The Header',
          membership_status: 'active',
          organization_status: 'active',
        },
        {
          organization_id: 10,
          membership_role: 'officer',
          organization_name: 'Inactive Organization',
          membership_status: 'inactive',
          organization_status: 'active',
        },
      ],
    },
    activeNav: 'dashboard',
  });
  const administratorHtml = await ejs.renderFile(file, {
    ...common,
    currentUser: { roles: ['system_admin'], permissions: ['system.user_manage'], memberships: [] },
    currentPath: '/admin/users',
    activeNav: null,
  });

  assert.doesNotMatch(sscHtml, /SSC Overview|Governance Overview|href="\/ssc(?:\/|")/);
  assert.doesNotMatch(sscHtml.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)[0], /Assigned Organizations/);
  assert.match(sscHtml, /href="\/student\/activities"[^>]*data-nav="activities"/);
  assert.match(sscHtml, /href="\/student\/organizations"[^>]*data-nav="organizations"/);
  assert.match(studentHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), />\s*Events &amp; Activities<\/a>/);
  assert.match(studentHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), />\s*Organizations<\/a>/);
  assert.match(studentHtml, /<summary class="site-nav__link site-nav__workspace-trigger site-nav__link--iconless">/);
  assert.match(studentHtml, /href="\/organizations\/9\/workspace"/);
  assert.doesNotMatch(studentHtml, /href="\/organizations\/10\/workspace"/);
  assert.match(studentHtml, /m6 9 6 6 6-6/);
  assert.doesNotMatch(studentHtml, /SSC Dashboard/);
  assert.match(administratorHtml, /User Accounts &amp; Roles/);
  assert.doesNotMatch(administratorHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), /SSC Dashboard|Activity Approvals/);
  assert.match(administratorHtml, /href="\/student\/activities"[^>]*data-nav="activities"/);

  const headerSource = fs.readFileSync(file, 'utf8');
  const primaryNavigationSource = headerSource.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)[0];
  const primaryLinkCount = (primaryNavigationSource.match(/<a class="site-nav__link/g) || []).length;
  assert.ok(primaryLinkCount > 0);
  assert.match(primaryNavigationSource, /site-nav__link--iconless/);
  assert.match(sscHtml, /class="[^"]*site-nav__settings-menu[\s\S]*?action="\/logout" method="POST"[\s\S]*?Sign Out/);
});

test('organization and shared navigation keep Lucide icons on other navigation items', async () => {
  const organizationNavigation = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'nav.ejs'),
    {
      organization: { id: 9 },
      membership: { membership_role: 'president' },
      isPresident: true,
      canManageMembers: false,
      canViewEvents: false,
      canViewDocuments: false,
    }
  );
  const sharedNavigation = await ejs.renderFile(
    path.join(root, 'views', 'partials', 'header.ejs'),
    {
      currentUser: {
        roles: ['organization_member'],
        permissions: [],
        memberships: [],
      },
      activeNav: 'notifications',
      csrfToken: 'test-token',
    }
  );

  assertNavigationIconsMatchNavigationIntent(organizationNavigation);
  assertNavigationIconsMatchNavigationIntent(sharedNavigation);
});

test('notification navigation badge shows unread counts and hides at zero', async () => {
  const file = path.join(root, 'views', 'partials', 'notification-link.ejs');
  const unreadHtml = await ejs.renderFile(file, {
    activeNav: 'notifications',
    unreadNotificationCount: 3,
    recentNotifications: [{
      id: 5,
      title: 'Event update',
      message: 'An organization event has been updated.',
      created_at: new Date('2026-11-10T09:00:00.000Z'),
      read_at: null,
    }],
    csrfToken: 'test-token',
  });
  const caughtUpHtml = await ejs.renderFile(file, {
    activeNav: null,
    unreadNotificationCount: 0,
  });

  assert.match(unreadHtml, /data-unread-count-url="\/notifications\/unread-count"/);
  assert.match(unreadHtml, /data-notifications-url="\/notifications\/recent"/);
  assert.match(unreadHtml, /<a class="site-nav__link notification-nav-link notification-nav-link--mobile" href="\/notifications" data-nav="notifications"/);
  assert.match(unreadHtml, /<details class="notification-menu">/);
  assert.match(unreadHtml, /aria-label="Notifications, 3 unread"/);
  const notificationControls = [
    unreadHtml.match(/<a class="site-nav__link notification-nav-link notification-nav-link--mobile"[\s\S]*?<\/a>/)?.[0],
    unreadHtml.match(/<summary class="site-nav__link notification-nav-link"[\s\S]*?<\/summary>/)?.[0],
  ];
  assert.ok(notificationControls.every(Boolean));
  for (const control of notificationControls) {
    assert.match(control, /aria-label="Notifications, 3 unread"/);
    assert.deepEqual(Array.from(control.matchAll(/data-lucide="([^"]+)"/g), (match) => match[1]), ['bell']);
    assert.doesNotMatch(control, /<span>Notifications<\/span>/);
  }
  assert.match(unreadHtml, /data-nav="notifications"[^>]*aria-current="page"/);
  assert.match(unreadHtml, /data-notification-badge[^>]*>3<\/span>/);
  assert.match(unreadHtml, /action="\/notifications\/5\/open"/);
  assert.match(unreadHtml, /action="\/notifications\/5\/read"/);
  assert.match(unreadHtml, /href="\/notifications"/);
  assert.match(caughtUpHtml, /data-notification-badge[^>]*hidden[^>]*>0<\/span>/);

  const mainScript = fs.readFileSync(path.join(root, 'public', 'js', 'main.js'), 'utf8');
  assert.match(mainScript, /notificationLinks\.forEach\(function \(link\)/);
  assert.match(mainScript, /badge\.textContent = String\(count\)/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
  const unreadRule = styles.match(/\.notification-menu__item\.is-unread\s*\{([^}]*)\}/)?.[1];
  assert.ok(unreadRule);
  assert.match(unreadRule, /background:\s*var\(--color-brand-soft\);/);
  assert.doesNotMatch(unreadRule, /border/);
});

test('student profile renders the unified details card and interactive Campus ID', async () => {
  const template = path.join(root, 'views', 'student', 'profile.ejs');
  const html = await ejs.renderFile(template, {
    csrfToken: 'test-token',
    errors: {},
    user: {
      firstName: 'Alex',
      lastName: 'Student',
      email: 'alex@example.edu',
      googleLinked: true,
      profilePhotoUrl: 'https://lh3.googleusercontent.com/profile-image',
    },
  });

  assert.match(html, /data-profile-photo-url="https:\/\/lh3\.googleusercontent\.com\/profile-image"/);
  assert.doesNotMatch(html, /managed by your Google Account|myaccount\.google\.com/);
  assert.match(html, /class="student-profile-card"/);
  assert.match(html, /class="student-profile-card__main"/);
  assert.match(html, /student-profile-card__details[\s\S]*class="workspace-actions student-profile-card__actions"/);
  assert.match(html, /Personal details/);
  assert.match(html, /Your name and student ID reflect immediately on your Campus ID Card\./);
  assert.match(html, /data-profile-lanyard-root/);
  assert.match(html, /data-profile-badge-photo-button/);
  assert.match(html, /data-branding-crop="profile"/);
  assert.match(html, /data-branding-dialog/);
  assert.match(html, /accept="image\/png,image\/jpeg,image\/webp/);
  assert.match(html, /Drag to swing · Click card to flip/);
  for (const id of ['firstName', 'middleName', 'lastName', 'studentId', 'email', 'collegeDepartment']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /Save profile/);
  assert.doesNotMatch(html, /action="\/logout"|Sign Out/);
  assert.match(html, /data-fallback-image="\/images\/organization-logo-placeholder\.svg"/);
  assert.match(html, /data-back-image="\/images\/organization-logo-placeholder\.svg"/);
});

test('student profile lanyard framing preserves assembly visibility', () => {
  const lanyardSource = fs.readFileSync(path.join(root, 'components', 'Lanyard.jsx'), 'utf8');
  const profileCss = fs.readFileSync(path.join(root, 'public', 'css', 'student-profile.css'), 'utf8');

  assert.match(lanyardSource, /let viewHeight = \(layout\.height \/ clamp\(s\.size,\s*0\.15,\s*0\.9\)\) \* 1\.08/);
  assert.match(profileCss, /\.student-profile-card__stage\s*\{[^}]*overflow:\s*visible;/s);
});

test('student account pages require authentication', async (t) => {
  const destinations = [
    '/student/dashboard',
    '/student/membership-applications',
    '/student/notifications',
    '/student/notifications/unread-count',
    '/notifications',
    '/notifications/load-more',
    '/notifications/unread-count',
    '/student/profile',
    '/student/participation',
  ];

  for (const destination of destinations) {
    await t.test(`GET ${destination} redirects unauthenticated visitors`, async () => {
      const response = await request(app).get(destination);
      assert.equal(response.status, 302);
      assert.match(response.headers.location, /^\/login\?returnTo=/);
    });
  }

  for (const destination of [
    '/notifications/1/open',
    '/notifications/1/read',
    '/notifications/read-all',
    '/student/notifications/1/open',
    '/student/notifications/1/read',
    '/student/notifications/read-all',
  ]) {
    await t.test(`POST ${destination} redirects unauthenticated visitors`, async () => {
      const visitor = request.agent(app);
      const loginPage = await visitor.get('/login');
      const csrfToken = loginPage.text.match(/name="_csrf" value="([^"]+)"/)[1];
      const response = await visitor.post(destination).type('form').send({ _csrf: csrfToken });
      assert.equal(response.status, 302);
      assert.match(response.headers.location, /^\/login\?returnTo=/);
    });
  }
});

test.after(async () => {
  const { closePool } = require('../config/database');
  const { closeSessionStore } = require('../config/session');
  await closeSessionStore();
  await closePool();
});

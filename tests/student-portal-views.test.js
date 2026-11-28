const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const request = require('supertest');
const app = require('../app');

const root = path.join(__dirname, '..');

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(entryPath) : [entryPath];
  });
}

function assertNavigationLinksHaveIcons(html) {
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
    assert.ok(
      /<svg class="nav-icon"/.test(link) || /site-nav__profile-avatar/.test(link),
      `navigation link is missing its icon or account avatar: ${link}`
    );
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
    summary: 'A practical workshop.', description: 'Learn by doing.', location: 'Academic Hall',
    category: 'Academic', start_at: date, end_at: new Date('2026-11-10T12:00:00.000Z'),
    capacity: 20, registered_count: 8, organization_name: 'Test Organization',
    status: 'completed',
    organization_logo_path: null,
    participatingOrganizations: [{ id: 4, name: 'Test Organization', logo_path: null }],
    collaborators: [],
    organization_code: 'TEST_ORG', availability: {
      badge: 'Registration Open', badgeType: 'success', canRegister: true, isFull: false,
      capacity: 20, seatsRemaining: 12,
    }, user_registration_status: null,
  };
  const pages = [
    ['activities', { ...common, events: [event], totalCount: 1, page: 1, totalPages: 1, categories: ['Academic'], organizations: [{ id: 4, name: 'Test Organization' }], filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' } }],
    ['activities', { ...common, events: [], totalCount: 0, page: 1, totalPages: 1, categories: [], organizations: [], filters: { keyword: '', orgId: '', category: '', availability: '', sort: 'soonest' } }],
    ['event-detail', { ...common, event }],
    ['organizations', { ...common, organizations: [{ id: 4, organization_code: 'TEST_ORG', name: 'Test Organization', description: 'A student group.', membership_applications_open: 1, active_members_count: 5 }], totalCount: 1, page: 1, totalPages: 1, keyword: '' }],
    ['organization-detail', {
      ...common,
      directoryUrl: '/student/organizations/4/members',
      documentCategories: [
        { value: 'treasurer_files', label: 'Treasurer Files' },
        { value: 'legislative_files', label: 'Legislative Files' },
        { value: 'secretary_files', label: 'Secretary Files' },
      ],
      documents: [],
      organization: { id: 4, organization_code: 'TEST_ORG', name: 'Test Organization', description: 'A student group.', membership_applications_open: 1, active_members_count: 5, upcomingEvents: [event] },
    }],
    ['organization-members', {
      ...common,
      organization: { id: 4, organization_code: 'TEST_ORG', name: 'Test Organization' },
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
    ['membership-applications', { ...common, applications: [{ organization_id: 4, organization_name: 'Test Organization', organization_code: 'TEST_ORG', message: 'Please consider my application.', status: 'pending', submitted_at: date }] }],
    ['membership-applications', { ...common, applications: [] }],
    ['notifications', { ...common, notifications: [{ id: 2, type: 'account_update', title: 'Profile updated', message: 'Your profile was updated.', created_at: date, read_at: null }], totalCount: 1, unreadCount: 1, page: 1, totalPages: 1 }],
    ['notifications', { ...common, notifications: [], totalCount: 0, unreadCount: 0, page: 1, totalPages: 1 }],
    ['profile', { ...common, user: { firstName: 'Test', middleName: '', lastName: 'Student', studentId: '', email: 'test@cspc.edu.ph' }, errors: {} }],
    ['participation', { ...common, participationRecords: [{ event_id: 10, event_title: 'Campus workshop', organization_name: 'Test Organization', organization_code: 'TEST_ORG', attendance_status: 'present', category: 'Academic', location: 'Academic Hall', start_at: date, checked_in_at: date }] }],
    ['participation', { ...common, participationRecords: [] }],
  ];

  for (const [view, locals] of pages) {
    const file = path.join(root, 'views', 'student', `${view}.ejs`);
    const html = await ejs.renderFile(file, locals);
    assert.match(html, /Test Organization|Campus workshop|Profile updated|No events available yet|No activities found|No applications yet|all caught up|No verified attendance yet|My profile/);
    if (view === 'activities' && locals.events.length === 0) {
      assert.match(html, /No events available yet/);
    }
    if ((view === 'activities' && locals.events.length) || view === 'event-detail' || view === 'organization-detail') {
      assert.match(html, /event-poster-placeholder\.svg/);
    }
    if (view === 'activities' && locals.events.length) {
      assert.match(html, /href="\/student\/activities\/10"/);
    }
    if (view === 'organization-detail') {
      assert.match(html, /href="\/login\?returnTo=%2Fstudent%2Forganizations%2F4">Follow<\/a>/);
      assert.match(html, /Sign in to apply/);
      assert.doesNotMatch(html, /action="\/student\/organizations\/4\/apply"/);
      assert.match(html, /<h2 id="member-directory-heading">Officers<\/h2>/);
      assert.match(html, /View Officers/);
      assert.match(html, /href="\/student\/organizations\/4\/members"/);
      assert.match(html, /class="bento-card workspace-panel member-directory"/);
      assert.match(html, /member-directory__profile-heading/);
      assert.doesNotMatch(html, /Jordan Lee Jones/);
      const authenticatedHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
      });
      assert.match(authenticatedHtml, /Join Organization/);
      assert.match(authenticatedHtml, /action="\/student\/organizations\/4\/apply"/);
      assert.match(authenticatedHtml, /action="\/student\/organizations\/4\/follow"/);
      const followingHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
        isFollowingOrganization: true,
      });
      assert.match(followingHtml, /action="\/student\/organizations\/4\/unfollow"/);
      const followingButton = followingHtml.match(/<button class="button button--secondary organization-follow-button"[\s\S]*?<\/button>/)[0];
      assert.match(followingButton, /aria-pressed="true"/);
      assert.match(followingButton, /<svg class="nav-icon"[\s\S]*?<\/svg>\s*Following/);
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
      assert.match(html, /Event Feedback/);
      assert.match(html, /No feedback has been shared yet/);
      assert.match(html, /Only registered participants can rate and review this event/);
      assert.match(html, /href="\/student\/organizations\/4"/);
      assert.match(html, /Event Completed/);
      assert.doesNotMatch(html, /action="[^"]*feedback|\/feedback/);

      const populatedEventHtml = await ejs.renderFile(file, {
        ...locals,
        event: {
          ...event,
          poster_path: '/uploads/events/campus-workshop.png',
          organization_logo_path: '/uploads/organizations/test-logo.png',
          description: 'First paragraph.\n\nSecond paragraph.',
        },
      });
      assert.match(populatedEventHtml, /src="\/uploads\/events\/campus-workshop\.png"/);
      assert.match(populatedEventHtml, /src="\/uploads\/organizations\/test-logo\.png"/);
      assert.match(populatedEventHtml, /First paragraph\.\n\nSecond paragraph\./);

      const completedRegisteredHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: { ...event, status: 'completed', user_registration_status: 'registered' },
        eventFeedback: [],
      });
      assert.match(completedRegisteredHtml, /data-evaluation-url="\/student\/activities\/10\/evaluation"/);
      assert.match(completedRegisteredHtml, /data-submit-url="\/student\/activities\/10\/evaluation"/);
      assert.match(completedRegisteredHtml, /data-csrf-token="test-token"/);
      assert.match(completedRegisteredHtml, /Loading evaluation form/);
      assert.match(completedRegisteredHtml, /\/js\/event-evaluation\.js/);
      assert.doesNotMatch(completedRegisteredHtml, /action="\/student\/activities\/10\/feedback"/);

      const upcomingRegisteredHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: { ...event, status: 'published', user_registration_status: 'registered' },
        eventFeedback: [],
      });
      assert.match(upcomingRegisteredHtml, /data-event-evaluation/);
      assert.doesNotMatch(upcomingRegisteredHtml, /action="\/student\/activities\/10\/feedback"/);

      const ownFeedbackHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { id: 27, roles: ['student'] },
        event: { ...event, status: 'completed', user_registration_status: 'registered' },
        eventFeedback: [{
          rating: 5,
          reviewText: 'A helpful workshop.',
          participantName: 'Test Student',
          createdAt: date,
          isOwnFeedback: true,
        }],
      });
      assert.match(ownFeedbackHtml, /data-event-evaluation/);
      assert.match(ownFeedbackHtml, /A helpful workshop\./);
      assert.doesNotMatch(ownFeedbackHtml, /action="\/student\/activities\/10\/feedback"/);

      assert.match(html, /Sign in to register/);
      assert.doesNotMatch(html, /action="\/student\/activities\/10\/register"/);
      const authenticatedHtml = await ejs.renderFile(file, {
        ...locals,
        currentUser: { roles: ['student'] },
      });
      assert.match(authenticatedHtml, /action="\/student\/activities\/10\/register"/);
      assert.match(authenticatedHtml, /Register for activity/);
    }
    if (view === 'organizations') {
      assert.match(html, /href="\/student\/organizations\/4">View Organization<\/a>/);
      assert.doesNotMatch(html, /Join Organization|\/organizations\/4\/apply/);
    }
  }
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
      organization_code: 'CAS-CSC',
      name: 'Arts and Sciences Council',
      description: 'Supporting Arts and Sciences students.',
      logo_path: '/uploads/organizations/arts-logo.png',
      cover_path: '/uploads/organizations/arts-cover.png',
    },
    {
      id: 8,
      organization_code: 'CIS-CDSO',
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
        organization_type: 'student_organization',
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
    assert.doesNotMatch(html, new RegExp(`<p class="eyebrow">${organization.organization_code}<\\/p>`));
    assert.match(html, /class="organization-profile-summary"/);
    assert.match(html, /class="workspace-grid"/);
    assert.match(html, /About the organization/);
    assert.match(html, /Upcoming activities/);
  }

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(styles, /\.organization-profile-page \.organization-branding__cover\s*\{[^}]*width:\s*100%;[^}]*height:\s*clamp\(150px,\s*24vw,\s*280px\);/);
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
  assert.match(styles, /\.organization-profile-page \.workspace-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-page \.workspace-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(styles, /@media \(max-width: 1000px\) and \(min-width: 761px\) \{[\s\S]*?\.organization-profile-summary\s*\{[^}]*gap:\s*16px;/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__identity\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/);
  assert.match(styles, /@media \(max-width: 380px\) \{[\s\S]*?\.organization-profile-heading__actions \.button\s*\{[^}]*padding-inline:\s*8px;/);
});

test('list action rows reserve a right-side column and remain responsive', async () => {
  const date = new Date('2026-11-10T09:00:00.000Z');
  const notifications = await ejs.renderFile(
    path.join(root, 'views', 'student', 'notifications.ejs'),
    {
      pageTitle: 'Notifications',
      notifications: [{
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
      }],
      unreadCount: 1,
      totalPages: 1,
      page: 1,
      totalCount: 1,
      csrfToken: 'test-token',
    }
  );
  assert.match(notifications, /class="bento-card workspace-panel list-action-row/);
  assert.match(notifications, /class="list-action-row__content"/);
  assert.equal((notifications.match(/class="workspace-actions list-action-row__actions"/g) || []).length, 2);
  assert.equal((notifications.match(/action="\/notifications\/\d+\/read"/g) || []).length, 1);

  const applications = await ejs.renderFile(
    path.join(root, 'views', 'student', 'membership-applications.ejs'),
    {
      pageTitle: 'Applications',
      applications: [{
        organization_id: 4,
        organization_name: 'A very long organization name that may wrap',
        organization_code: 'LONG',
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

test('student organization views show the disabled membership state when applications are closed', async () => {
  const organization = {
    id: 4,
    organization_code: 'TEST_ORG',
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

test('organization task assignment options include all active organization members', async () => {
  const template = path.join(root, 'views', 'organization', 'tasks.ejs');
  const locals = {
    organization: { id: 9, name: 'College Student Council' },
    activeNav: 'workspace-tasks',
    currentPath: '/organizations/9/tasks',
    currentUser: { id: 2, permissions: ['organization.task_manage'] },
    membership: { membership_role: 'president' },
    canManageTasks: true,
    canManageMembers: true,
    canViewActivities: true,
    canViewEvents: true,
    canViewTasks: true,
    canViewDocuments: true,
    tasks: [{
      id: 10, title: 'Existing task', description: '', assigned_to: 27,
      created_by: 2,
      assignee_name: 'Existing assignee', creator_name: 'Council Governor',
      priority: 'normal', status: 'todo', dueAtInput: '', event_id: 5,
      related_event_title: 'Council Orientation', assigned_by_name: 'Task Coordinator',
    }],
    members: [
      { user_id: 2, first_name: 'Council', last_name: 'Governor', membership_role: 'president' },
      { user_id: 27, first_name: 'Existing', last_name: 'Assignee', membership_role: 'member', can_view_tasks: 0 },
      { user_id: 28, first_name: 'Eligible', last_name: 'Member', membership_role: 'member', can_view_tasks: 1 },
    ],
    totalCount: 1,
    page: 1,
    totalPages: 1,
    filters: { status: '', assignee: '', priority: '' },
    events: [{ id: 5, title: 'Council Orientation' }],
    taskValues: { title: '', description: '', dueAt: '', priority: 'normal', assignedTo: '', eventId: '' },
    taskErrors: {},
    csrfToken: 'test-token',
  };
  const html = await ejs.renderFile(template, locals);

  assert.match(html, /<h2 id="task-create-title">Create Task<\/h2>/);
  assert.match(html, /data-open-task-modal><svg[\s\S]*?<\/svg>Create Task/);
  assert.match(html, /action="\/organizations\/9\/tasks" method="POST"/);
  assert.match(html, /id="task-assignee" name="assignedTo"[^>]*><option value="">Choose an assignee<\/option><option value="2">Council Governor<\/option><option value="27">Existing Assignee<\/option><option value="28">Eligible Member<\/option>/);
  assert.match(html, /id="task-event" name="eventId"[^>]*><option value="">No related event<\/option><option value="5">Council Orientation<\/option>/);
  assert.match(html, /<option value="27" selected>Existing Assignee<\/option>/);
  assert.match(html, /<option value="5" selected>Council Orientation<\/option>/);
  assert.match(html, /Event: Council Orientation/);
  assert.match(html, /Assigned by Task Coordinator/);

  const emptyEventsHtml = await ejs.renderFile(template, { ...locals, events: [], tasks: [] });
  assert.match(emptyEventsHtml, /No events are available for this organization yet\./);
  assert.match(emptyEventsHtml, /<option value="">No related event<\/option>/);

  const unknownAssignerHtml = await ejs.renderFile(template, {
    ...locals,
    tasks: [{ ...locals.tasks[0], assigned_by_name: null }],
  });
  assert.match(unknownAssignerHtml, /Assigned by Unknown/);

  const pendingVerificationHtml = await ejs.renderFile(template, {
    ...locals,
    tasks: [{ ...locals.tasks[0], status: 'pending_verification', assigned_to: 27 }],
  });
  assert.match(pendingVerificationHtml, /For Review/);
  assert.match(pendingVerificationHtml, /name="action" value="verify"/);
  assert.match(pendingVerificationHtml, /name="action" value="return"/);

  const selfAssignedHtml = await ejs.renderFile(template, {
    ...locals,
    currentUser: { ...locals.currentUser, id: 27 },
    tasks: [{ ...locals.tasks[0], status: 'pending_verification', assigned_to: 27 }],
  });
  assert.match(selfAssignedHtml, /Pending review by Task Coordinator/);
  assert.doesNotMatch(selfAssignedHtml, /name="action" value="verify"/);

  const revisionHtml = await ejs.renderFile(template, {
    ...locals,
    tasks: [{
      ...locals.tasks[0],
      status: 'needs_more_work',
      revision_reason: 'Please correct the room layout.',
    }],
  });
  assert.match(revisionHtml, /Needs Revision/);
  assert.match(revisionHtml, /Please correct the room layout\./);

  const verifiedHtml = await ejs.renderFile(template, {
    ...locals,
    tasks: [{
      ...locals.tasks[0],
      status: 'verified_complete',
      verified_by_name: 'Reviewing Officer',
      verified_at: new Date('2026-10-20T10:00:00Z'),
    }],
  });
  assert.match(verifiedHtml, /Completed/);
  assert.match(verifiedHtml, /Approved by Reviewing Officer/);
});

test('student dashboard renders live metrics, cards, and navigation destinations', async () => {
  const file = path.join(root, 'views', 'student', 'dashboard.ejs');
  const html = await ejs.renderFile(file, {
    user: { firstName: 'Test' },
    metrics: { upcomingEvents: 2, verifiedParticipation: 3, pendingApplications: 1, unreadNotifications: 4 },
    upcomingRegistered: [],
    featuredActivities: [],
    recentNotifications: [],
  });

  assert.match(html, /page-student-dashboard/);
  assert.match(html, /Welcome back, Test/);
  assert.match(html, /Upcoming Activities/);
  assert.match(html, /No upcoming event registrations/);
  assert.match(html, /No events available yet/);
  assert.match(html, /href="\/student\/activities"/);
  assert.match(html, /href="\/student\/organizations"/);
  assert.match(html, /href="\/student\/participation"/);

  const populated = await ejs.renderFile(file, {
    user: { firstName: 'Test' },
    metrics: { upcomingEvents: 1, verifiedParticipation: 0, pendingApplications: 0, unreadNotifications: 0 },
    upcomingRegistered: [{
      id: 10, title: 'Campus workshop', poster_path: null, category: 'Academic',
      registration_status: 'registered', organization_name: 'Test Organization',
      location: 'Academic Hall', start_at: new Date('2026-11-10T09:00:00.000Z'),
    }],
    featuredActivities: [{
      id: 10, title: 'Campus workshop', poster_path: null, category: 'Academic',
      summary: 'A practical workshop.', organization_name: 'Test Organization',
      location: 'Academic Hall', start_at: new Date('2026-11-10T09:00:00.000Z'),
      availability: { badgeType: 'success', badge: 'Registration Open' },
      user_registration_status: null,
    }],
    recentNotifications: [],
  });
  assert.equal((populated.match(/event-poster-placeholder\.svg/g) || []).length, 2);
  assert.equal((populated.match(/<svg class="nav-icon"/g) || []).length, 4);
  assert.doesNotMatch(populated, /\p{Extended_Pictographic}/u);
});

test('organization directory lists every organization in the same paginated grid', async () => {
  const file = path.join(root, 'views', 'student', 'organizations.ejs');
  const html = await ejs.renderFile(file, {
    keyword: '',
    totalCount: 7,
    page: 1,
    totalPages: 1,
    organizations: [
      { id: 1, organization_code: 'SSC', name: 'Supreme Student Council', description: 'Organization council.', active_members_count: 12 },
      { id: 2, organization_code: 'CAS-CSC', name: 'Arts and Sciences Council', description: 'College council.', active_members_count: 5 },
      { id: 3, organization_code: 'CCS-SC', name: 'Computer Studies Council', description: 'College council.', active_members_count: 7 },
      { id: 4, organization_code: 'CEA-CSC', name: 'Engineering Council', description: 'College council.', active_members_count: 4 },
      { id: 5, organization_code: 'CHS-SC', name: 'Health Council', description: 'College council.', active_members_count: 3 },
      { id: 6, organization_code: 'CTDE-CSC', name: 'Education Council', description: 'College council.', active_members_count: 6 },
      { id: 7, organization_code: 'CTHBM-CSC', name: 'Hospitality Council', description: 'College council.', active_members_count: 2 },
    ],
  });

  const regularGridIndex = html.indexOf('organization-directory__grid');
  assert.match(html, /class="workspace-page organization-directory"/);
  assert.equal((html.match(/Supreme Student Council/g) || []).length, 1);
  assert.match(html, /<div class="workspace-grid organization-directory__grid">/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /organization-card--featured/);
  assert.match(html, /Arts and Sciences Council/);
  assert.match(html, /Computer Studies Council/);
  assert.match(html, /Engineering Council/);
  assert.match(html, /Health Council/);
  assert.match(html, /Education Council/);
  assert.match(html, /Hospitality Council/);
  assert.match(html, /href="\/student\/organizations\/1"/);
  assert.ok(html.indexOf('Supreme Student Council') > regularGridIndex);
  const organizationCodes = [
    'SSC',
    'CAS-CSC',
    'CCS-SC',
    'CEA-CSC',
    'CHS-SC',
    'CTDE-CSC',
    'CTHBM-CSC',
  ];
  const organizationCards = html.match(/<article\b[^>]*class="[^"]*organization-card[^"]*"[^>]*>[\s\S]*?<\/article>/g) || [];
  assert.equal((html.match(/>View Organization<\/a>/g) || []).length, 7);
  for (const organizationId of [1, 2, 3, 4, 5, 6, 7]) {
    assert.match(html, new RegExp(`href="/student/organizations/${organizationId}">View Organization<\\/a>`));
  }
  const organizationStyles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  for (const code of organizationCodes) {
    const card = organizationCards.find((markup) => markup.includes(code));
    assert.ok(card, `${code} has a directory card`);
    assert.ok(card.includes(`data-organization-code="${code}"`), `${code} card is keyed by its organization code`);
  }
  assert.equal((html.match(/class="bento-card workspace-panel organization-card/g) || []).length, 7);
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
      { id: 1, organization_code: 'SSC', name: 'Supreme Student Council', logo_path: '/ssc.png' },
      { id: 2, organization_code: 'CAS-CSC', name: 'Arts Council', logo_path: '/arts.png' },
      { id: 3, organization_code: 'CEA-CSC', name: 'Engineering Council', logo_path: '/engineering.png' },
    ],
    upcomingActivities: [],
    homeContentUnavailable: false,
  });

  assert.ok(html.indexOf('alt="Arts Council logo"') < html.indexOf('alt="Supreme Student Council logo"'));
  assert.ok(html.indexOf('alt="Engineering Council logo"') < html.indexOf('alt="Supreme Student Council logo"'));
  assert.match(html, /aria-label="Student organizations"/);
  assert.match(html, /href="\/student\/organizations">Explore organization officers/);
  assert.doesNotMatch(html, /\/student\/organizations\/\d+\/members/);
});

test('SSC users no longer receive overview navigation links', async () => {
  const file = path.join(root, 'views', 'partials', 'header.ejs');
  const common = { csrfToken: 'test-token', memberships: [] };
  const sscHtml = await ejs.renderFile(file, {
    ...common,
    currentUser: { accountStatus: 'active', roles: ['ssc_staff'], permissions: [], memberships: [] },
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
  assert.doesNotMatch(sscHtml, /Organization Proposals|Activity Approvals|Proposal Calendar/);
  assert.match(sscHtml, /href="\/student\/activities"[^>]*data-nav="activities"/);
  assert.match(sscHtml, /href="\/student\/organizations"[^>]*data-nav="organizations"/);
  assert.match(studentHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), />\s*Events &amp; Activities<\/a>/);
  assert.match(studentHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), />\s*Organizations<\/a>/);
  assert.match(studentHtml, /<summary class="site-nav__link site-nav__workspace-trigger">/);
  assert.match(studentHtml, /href="\/organizations\/9\/workspace"/);
  assert.doesNotMatch(studentHtml, /href="\/organizations\/10\/workspace"/);
  assert.match(studentHtml, /m6 9 6 6 6-6/);
  assert.doesNotMatch(studentHtml, /SSC Dashboard|Organization Proposals/);
  assert.match(administratorHtml, /User Accounts &amp; Roles/);
  assert.doesNotMatch(administratorHtml.replace(/<svg\b[\s\S]*?<\/svg>/g, ''), /SSC Dashboard|Activity Approvals/);
  assert.doesNotMatch(administratorHtml, /href="\/student\/activities"[^>]*data-nav="activities"/);

  const headerSource = fs.readFileSync(file, 'utf8');
  const primaryNavigationSource = headerSource.match(/<nav id="site-nav"[\s\S]*?<\/nav>/)[0];
  const primaryLinkCount = (primaryNavigationSource.match(/<a class="site-nav__link/g) || []).length;
  const primaryIconCount = (primaryNavigationSource.match(/include\('nav-icon'/g) || []).length;
  assert.ok(primaryIconCount >= primaryLinkCount);
  assert.doesNotMatch(sscHtml, /action="\/logout"|Sign Out/);
});

test('organization and governance navigation render consistent SVG icons', async () => {
  const organizationNavigation = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'partials', 'nav.ejs'),
    {
      organization: { id: 9 },
      membership: { membership_role: 'president' },
      isPresident: true,
      canManageMembers: false,
      canViewActivities: false,
      canViewEvents: false,
      canViewTasks: false,
      canViewDocuments: false,
    }
  );
  const governanceNavigation = await ejs.renderFile(
    path.join(root, 'views', 'partials', 'header.ejs'),
    {
      currentUser: {
        roles: ['ssc_staff'],
        permissions: ['organization.proposal_review_finance'],
        memberships: [],
      },
      activeNav: 'ssc-proposals',
      csrfToken: 'test-token',
    }
  );

  assertNavigationLinksHaveIcons(organizationNavigation);
  assertNavigationLinksHaveIcons(governanceNavigation);
});

test('notification navigation badge shows unread counts and hides at zero', async () => {
  const file = path.join(root, 'views', 'partials', 'notification-link.ejs');
  const unreadHtml = await ejs.renderFile(file, {
    activeNav: 'notifications',
    unreadNotificationCount: 3,
    recentNotifications: [{
      id: 5,
      title: 'Proposal review requested',
      message: 'A proposal needs your review.',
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
  assert.match(unreadHtml, /aria-label="Notifications, 3 unread"/);
  assert.match(unreadHtml, /data-notification-badge[^>]*>3<\/span>/);
  assert.match(unreadHtml, /action="\/notifications\/5\/open"/);
  assert.match(unreadHtml, /action="\/notifications\/5\/read"/);
  assert.match(unreadHtml, /href="\/notifications"/);
  assert.match(caughtUpHtml, /data-notification-badge[^>]*hidden[^>]*>0<\/span>/);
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
  assert.doesNotMatch(html, /Profile photo|managed by your Google Account|myaccount\.google\.com/);
  assert.match(html, /class="student-profile-card"/);
  assert.match(html, /class="student-profile-card__main"/);
  assert.match(html, /student-profile-card__details[\s\S]*class="workspace-actions student-profile-card__actions"/);
  assert.match(html, /Personal details/);
  assert.match(html, /Your name and student ID reflect immediately on your Campus ID Card\./);
  assert.match(html, /data-profile-lanyard-root/);
  assert.match(html, /data-profile-badge-photo-button/);
  assert.match(html, /data-profile-badge-photo-input/);
  assert.match(html, /accept="image\/png,image\/jpeg,image\/webp/);
  assert.match(html, /Drag to swing · Click card to flip/);
  for (const id of ['firstName', 'middleName', 'lastName', 'studentId', 'email', 'collegeDepartment']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /Save profile/);
  assert.match(html, /Sign Out/);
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

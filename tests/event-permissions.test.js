const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const fs = require('node:fs');
const path = require('path');
const { pool } = require('../config/database');
const {
  GLOBAL_PERMISSION_KEYS,
  PERMISSION_DEPENDENCIES,
  findPermissionDependencyViolations,
} = require('../config/permission-keys');
const requireUserPermission = require('../middleware/require-user-permission');
const { canEditEvent, getEventTransition } = require('../utils/event-workflow');

test('event action permissions are independently configurable', () => {
  for (const permission of [
    'organization.event_create',
    'organization.event_edit',
    'organization.event_delete',
    'organization.event_submit',
    'organization.event_cancel',
  ]) {
    assert.ok(GLOBAL_PERMISSION_KEYS.includes(permission), `${permission} should be assignable by an administrator`);
  }
  for (const permission of [
    'organization.activity_view',
    'organization.activity_create',
    'organization.activity_edit',
    'organization.activity_delete',
    'organization.activity_submit',
    'organization.activity_cancel',
  ]) {
    assert.ok(!GLOBAL_PERMISSION_KEYS.includes(permission), `${permission} should no longer be supported`);
  }
  assert.ok(!GLOBAL_PERMISSION_KEYS.includes('organization.event_publish'));
  assert.ok(!GLOBAL_PERMISSION_KEYS.some((permission) => permission.startsWith('organization.proposal_')));
});

test('action grants require explicit module-view grants in the permission catalog', () => {
  assert.ok(GLOBAL_PERMISSION_KEYS.includes('organization.document_upload'));
  assert.deepEqual(PERMISSION_DEPENDENCIES['organization.document_upload'], ['organization.document_view']);
  assert.deepEqual(
    findPermissionDependencyViolations(['organization.document_upload']),
    [{ permission: 'organization.document_upload', dependency: 'organization.document_view' }],
  );
  assert.deepEqual(
    findPermissionDependencyViolations(['organization.document_upload', 'organization.document_view']),
    [],
  );
});

test('permission middleware requires the exact assigned key', async () => {
  let passed = false;
  await requireUserPermission('organization.event_edit')({
    currentUser: { id: 42, permissions: ['organization.event_edit'] },
  }, {}, (error) => {
    assert.equal(error, undefined);
    passed = true;
  });
  assert.equal(passed, true);

  const originalExecute = pool.execute;
  pool.execute = async () => [{ affectedRows: 1 }];
  try {
    let denied;
    await requireUserPermission('organization.event_delete')({
      currentUser: { id: 42, permissions: ['organization.event_edit'] },
      originalUrl: '/organizations/1/events/2/delete',
      ip: '127.0.0.1',
    }, {}, (error) => {
      denied = error;
    });
    assert.equal(denied.status, 403);
  } finally {
    pool.execute = originalExecute;
  }
});

test('event publication is immediate for organization publishing actions', () => {
  assert.equal(getEventTransition('draft', 'submit'), 'published');
  assert.equal(getEventTransition('published', 'cancel'), 'cancelled');
  assert.equal(getEventTransition('cancelled', 'delete'), 'deleted');
  assert.equal(getEventTransition('published', 'submit'), null);
  assert.equal(getEventTransition('published', 'delete'), null);
  assert.equal(getEventTransition('rejected', 'delete'), null);
  assert.equal(getEventTransition('completed', 'cancel'), null);
  assert.equal(canEditEvent('draft'), true);
  assert.equal(canEditEvent('published'), true);
});

test('event management controls render only for assigned actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const date = new Date('2026-11-03T08:00:00.000Z');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    isPresident: false,
    csrfToken: 'csrf',
    events: [{ id: 4, title: 'Draft Event', location: 'Hall', start_at: date, status: 'draft', poster_path: null }],
    drafts: [{ id: 4, title: 'Draft Event', location: 'Hall', start_at: date, status: 'draft', poster_path: null }],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const html = await ejs.renderFile(view, locals);
  assert.doesNotMatch(html, />Create event</);
  assert.doesNotMatch(html, />Edit</);
  assert.doesNotMatch(html, />Delete draft</);
  assert.doesNotMatch(html, />Submit for review</);
  assert.doesNotMatch(html, />Cancel event</);
});

test('All Events includes every status while Drafts shows only saved drafts', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const shared = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    events: [
      { id: 31, title: 'Genuine saved draft', status: 'draft', start_at: null },
      {
        id: 32,
        title: 'Already published event',
        status: 'published',
        start_at: null,
      },
    ],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const allEventsHtml = await ejs.renderFile(view, { ...shared, eventPage: 'all' });
  assert.match(allEventsHtml, /<h1>All Events<\/h1>/);
  assert.match(allEventsHtml, /Genuine saved draft/);
  assert.match(allEventsHtml, /Already published event/);
  assert.match(allEventsHtml, /<span class="pill(?: organization-event-card__status)?">Draft<\/span>/);
  assert.match(allEventsHtml, /Published/);

  const draftsHtml = await ejs.renderFile(view, {
    ...shared,
    eventPage: 'drafts',
    drafts: shared.events,
  });
  const draftSection = draftsHtml.match(/<section class="workspace-grid workspace-grid--single" aria-labelledby="organization-drafts-title">([\s\S]*?)<\/section>/)[1];
  assert.match(draftsHtml, /<h1>Drafts<\/h1>/);
  assert.match(draftSection, /Genuine saved draft/);
  assert.doesNotMatch(draftSection, /Already published event/);
  assert.doesNotMatch(draftsHtml, /Published/);
});

test('All Events cards render the requested information and preserve published actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const event = {
    id: 64,
    title: 'SIKLAB 2026',
    description: 'This description should not appear on the card.',
    location: 'CSC Campus',
    start_at: new Date('2026-12-27T02:00:00.000Z'),
    end_at: new Date('2026-12-27T09:00:00.000Z'),
    status: 'published',
    poster_path: '/uploads/siklab.jpg',
    formValues: { title: 'SIKLAB 2026' },
  };
  const html = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    events: [event],
    canCreateEvent: false,
    canEditEvent: true,
    canDeleteEvent: true,
    canSubmitEvent: false,
    canCancelEvent: true,
    canManageRegistrations: true,
  });
  const cardMatch = html.match(
    /<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/
  );
  assert.ok(cardMatch);
  const card = cardMatch[1];

  assert.match(card, /src="\/uploads\/siklab\.jpg"/);
  assert.match(card, /SIKLAB 2026/);
  assert.equal((card.match(/class="organization-event-card__meta-item"/g) || []).length, 3);
  assert.ok(card.includes(event.start_at.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })));
  assert.ok(card.includes(event.start_at.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  })));
  assert.match(card, /CSC Campus/);
  assert.match(card, /pill pill--success organization-event-card__status">Published/);
  assert.doesNotMatch(card, /Featured Event|This description should not appear/);
  assert.doesNotMatch(card, /action="\/organizations\/3\/events\/64\/delete"/);

  let lastActionIndex = -1;
  for (const label of ['Details', 'Edit Event', 'Manage Registrations', 'Cancel Event']) {
    const actionIndex = card.indexOf(`>${label}</`);
    assert.ok(actionIndex > lastActionIndex, `${label} should retain the requested action order`);
    lastActionIndex = actionIndex;
  }
  assert.doesNotMatch(card, /<svg\b|class="nav-icon"|organization-event-card__action-icon/);
  assert.match(card, /href="\/organizations\/3\/events\/64"/);
  assert.match(card, /data-update-url="\/organizations\/3\/events\/64\/update"/);
  assert.match(card, /href="\/organizations\/3\/events\/64\/registrations"/);
  assert.match(card, /action="\/organizations\/3\/events\/64\/cancel"/);

  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');
  const cardLayout = styles.match(/\.workspace-page--with-nav \.workspace-panel\.organization-event-card\s*\{([^}]*)\}/);
  const informationRule = styles.match(/\.organization-event-card__information\s*\{([^}]*)\}/);
  const actionItemRule = styles.match(/\.organization-event-card__actions > a,[\s\S]*?\{([^}]*)\}/);
  const actionRules = [...styles.matchAll(/\.organization-event-card__actions\s*\{([^}]*)\}/g)]
    .map((match) => match[1]);
  assert.ok(cardLayout);
  assert.ok(informationRule);
  assert.ok(actionItemRule);
  assert.match(cardLayout[1], /align-items:\s*stretch/);
  assert.match(cardLayout[1], /min-height:\s*284px/);
  assert.match(styles, /\.organization-event-card__poster-wrap\s*\{[^}]*height:\s*100%[^}]*align-items:\s*stretch/);
  assert.match(styles, /\.organization-event-card__poster\s*\{[^}]*height:\s*100%[^}]*object-fit:\s*cover/);
  assert.match(informationRule[1], /height:\s*100%/);
  assert.match(informationRule[1], /justify-content:\s*center/);
  assert.match(informationRule[1], /gap:\s*12px/);
  assert.doesNotMatch(informationRule[1], /justify-content:\s*space-between/);
  assert.ok(actionRules.length >= 2);
  assert.match(actionRules[0], /justify-content:\s*center/);
  assert.match(actionRules[0], /gap:\s*10px/);
  assert.match(actionItemRule[1], /max-width:\s*none/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-event-card__actions \.button\s*\{[^}]*min-height:\s*42px/);
  assert.ok(actionRules.every((rule) => !/\bborder(?:-(?:left|top))?\s*:/.test(rule)));
});

test('organization calendar remains available to authorized members without management controls', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const html = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'member', position_title: null },
    month: '2026-11',
    view: 'month',
    cells: [],
    events: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    csrfToken: 'csrf',
    createEventValues: { category: '', waitlistEnabled: '1' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });

  assert.match(html, /Organization Calendar/);
  assert.match(html, /No events available yet for this month/);
  assert.match(html, /Manage events/);
  assert.doesNotMatch(html, />Create event</);
  assert.doesNotMatch(html, /data-event-edit-dialog|data-open-event-edit-modal/);

  const proHtml = await ejs.renderFile(view, {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer', position_title: 'Public Relations Officer' },
    month: '2026-11',
    view: 'month',
    cells: [{
      day: 10,
      date: '2026-11-10',
      items: [{
        id: 21,
        title: 'Student Forum',
        status: 'draft',
        start_at: new Date('2026-11-10T09:00:00.000Z'),
        poster_path: null,
        formValues: {
          title: 'Student Forum',
          description: 'Saved details.',
          proposedLocation: 'Hall',
          category: 'Academic',
          proposedStartAt: '2026-11-10T09:00',
          proposedEndAt: '2026-11-10T10:00',
          registrationOpensAt: '',
          registrationClosesAt: '',
          capacity: '',
          waitlistEnabled: '1',
          approvedEventDocumentId: '',
        },
      }],
    }],
    events: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: true,
    canEditEvent: true,
    csrfToken: 'csrf',
    createEventValues: { category: 'General', waitlistEnabled: '1' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });
  assert.match(proHtml, /<span aria-hidden="true">\+<\/span> Create Event/);
  assert.match(proHtml, /href="\/organizations\/3\/events\/new"[^>]*>.*Create Event<\/a>/);
  assert.doesNotMatch(proHtml, /data-event-create-dialog|data-open-event-modal|event-create-dialog--create/);
  assert.match(proHtml, /data-event-edit-dialog/);
  assert.match(proHtml, /data-open-event-edit-modal/);
  assert.match(proHtml, /data-update-url="\/organizations\/3\/events\/21\/update"/);
  assert.match(proHtml, /data-event-values="[^"]*Student Forum/);
  assert.match(proHtml, /id="edit-event-title"/);
  assert.match(proHtml, /Approved Document/);
  assert.doesNotMatch(proHtml, /name="approvedEventDocument"|Or upload a new supporting document/);
  assert.match(proHtml, /No documents available in this organization's repository\./);
});

test('undated drafts remain accessible from the organization workspace', async () => {
  const eventView = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const calendarView = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const draft = { id: 91, title: null, location: null, start_at: null, status: 'draft' };
  const shared = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer', position_title: 'Public Relations Officer' },
    csrfToken: 'csrf',
    events: [draft],
    drafts: [draft],
    eventPage: 'drafts',
    canCreateEvent: true,
    canEditEvent: true,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const eventsHtml = await ejs.renderFile(eventView, shared);
  assert.match(eventsHtml, /Untitled draft/);
  assert.match(eventsHtml, /No scheduled date/);
  assert.match(eventsHtml, /Draft/);
  assert.doesNotMatch(eventsHtml, /No events available yet/);

  const calendarHtml = await ejs.renderFile(calendarView, {
    ...shared,
    month: '2026-11',
    view: 'month',
    cells: [],
    events: [],
    undatedDrafts: [draft],
    calendarEvents: [],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    createEventValues: { category: 'General', waitlistEnabled: '1' },
    createEventErrors: {},
    maxPosterBytes: 5 * 1024 * 1024,
  });
  assert.match(calendarHtml, /Drafts without a scheduled date/);
  assert.match(calendarHtml, /Untitled draft/);
});

test('only the assigned Public Relations Officer sees event management controls', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'all',
    events: [{
      id: 4,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
      approved_proposal_document_id: 52,
    }],
    drafts: [{
      id: 4,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
      approved_proposal_document_id: 52,
    }],
    canCreateEvent: true,
    canEditEvent: true,
    canDeleteEvent: false,
    canCancelEvent: false,
  };
  const officerHtml = await ejs.renderFile(view, {
    ...locals,
    canCreateEvent: false,
    canEditEvent: false,
    canSubmitEvent: false,
  });
  assert.doesNotMatch(officerHtml, />Publish event</);
  assert.doesNotMatch(officerHtml, />Create event</);
  assert.doesNotMatch(officerHtml, />Edit</);

  const proHtml = await ejs.renderFile(view, { ...locals, canSubmitEvent: true });
  assert.match(proHtml, />Publish event</);
  assert.match(proHtml, /action="\/organizations\/3\/events\/4\/submit"/);
  assert.match(proHtml, /class="bento-card workspace-panel organization-event-card"/);
  assert.match(proHtml, /class="organization-event-card__actions"/);
});

test('authorized organization officers see draft deletion while members do not', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    eventPage: 'drafts',
    events: [{
      id: 4,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
    }],
    drafts: [{
      id: 4,
      title: 'Draft Event',
      location: 'Hall',
      start_at: new Date('2026-11-03T08:00:00.000Z'),
      status: 'draft',
      poster_path: null,
    }],
    canCreateEvent: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
  };
  const officerHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: true });
  assert.match(officerHtml, /Delete Draft/);
  assert.match(officerHtml, /data-event-title="Draft Event"/);
  assert.match(officerHtml, /name="returnTo" value="drafts"/);
  assert.doesNotMatch(officerHtml, /onsubmit=/);

  const memberHtml = await ejs.renderFile(view, {
    ...locals,
    membership: { membership_role: 'member' },
    canDeleteEvent: false,
  });
  assert.doesNotMatch(memberHtml, /Delete Draft/);
});

test('draft event details render a confirmed delete action only for authorized officers', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    csrfToken: 'csrf',
    event: {
      id: 4,
      title: 'Draft Event',
      description: '',
      location: '',
      category: 'General',
      status: 'draft',
      start_at: null,
      end_at: null,
      registration_opens_at: null,
      registration_closes_at: null,
      capacity: null,
      waitlist_enabled: false,
      poster_path: null,
    },
    history: [],
    canViewDocuments: false,
    canEditEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canDeleteEvent: true,
  };
  const officerHtml = await ejs.renderFile(view, locals);
  assert.match(officerHtml, /action="\/organizations\/3\/events\/4\/delete"/);
  assert.match(officerHtml, /data-event-title="Draft Event"/);
  assert.doesNotMatch(officerHtml, /onsubmit=/);

  const unauthorizedHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: false });
  assert.doesNotMatch(unauthorizedHtml, /\/events\/4\/delete/);
});

test('cancelled events can be deleted from every management view only with delete authorization', async () => {
  const event = {
    id: 64,
    title: 'Cancelled Forum',
    description: '',
    location: 'Academic Hall',
    category: 'General',
    status: 'cancelled',
    start_at: new Date('2026-11-10T09:00:00'),
    end_at: new Date('2026-11-10T10:00:00'),
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: null,
    waitlist_enabled: false,
    poster_path: null,
  };
  const organization = { id: 3, name: 'Test Organization' };
  const csrfToken = 'csrf';
  const canDeleteEvent = true;
  const eventList = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'events.ejs'),
    {
      organization,
      membership: { membership_role: 'officer' },
      csrfToken,
      eventPage: 'all',
      events: [event],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent,
      canSubmitEvent: false,
      canCancelEvent: false,
    }
  );
  const calendarView = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const calendarLocals = {
    organization,
    membership: { membership_role: 'officer' },
    month: '2026-11',
    cells: [{ date: '2026-11-10', day: 10, items: [event] }],
    events: [event],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent,
    csrfToken,
  };
  const calendarViews = [];
  for (const view of ['month', 'week', 'list']) {
    calendarViews.push([
      `calendar ${view}`,
      await ejs.renderFile(calendarView, { ...calendarLocals, view }),
    ]);
  }
  const eventDetail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs'),
    {
      organization,
      membership: { membership_role: 'officer' },
      csrfToken,
      event,
      canViewDocuments: false,
      canEditEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
      canDeleteEvent,
    }
  );
  const authorizedViews = [['All Events', eventList], ...calendarViews, ['Event Details', eventDetail]];
  for (const [viewName, html] of authorizedViews) {
    assert.match(html, /action="\/organizations\/3\/events\/64\/delete"/, `${viewName} should expose deletion`);
    assert.match(html, /data-confirm-title="Delete this event\?"/, `${viewName} should use the event confirmation`);
    assert.match(html, /data-confirm-label="Delete Event"/, `${viewName} should use the event action label`);
  }

  const unauthorizedCalendarViews = [];
  for (const view of ['month', 'week', 'list']) {
    unauthorizedCalendarViews.push(
      await ejs.renderFile(calendarView, { ...calendarLocals, view, canDeleteEvent: false })
    );
  }
  const unauthorizedEventList = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'events.ejs'),
    {
      organization,
      membership: { membership_role: 'member' },
      csrfToken,
      eventPage: 'all',
      events: [event],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
    }
  );
  const unauthorizedDetail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs'),
    {
      organization,
      membership: { membership_role: 'member' },
      csrfToken,
      event,
      canViewDocuments: false,
      canEditEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
      canDeleteEvent: false,
    }
  );
  for (const html of unauthorizedCalendarViews) {
    assert.doesNotMatch(html, /\/events\/64\/delete/);
  }
  assert.doesNotMatch(unauthorizedEventList, /\/events\/64\/delete/);
  assert.doesNotMatch(unauthorizedDetail, /\/events\/64\/delete/);
});

test('organization calendar renders saved draft events with a Draft label', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'calendar.ejs');
  const locals = {
    organization: { id: 3, name: 'Test Organization' },
    membership: { membership_role: 'officer' },
    month: '2026-11',
    view: 'month',
    cells: [{
      date: '2026-11-10',
      day: 10,
      items: [{
        id: 22,
        title: 'Saved Draft',
        status: 'draft',
        start_at: new Date('2026-11-10T09:00:00'),
        poster_path: null,
      }],
    }],
    events: [{
      id: 22,
      title: 'Saved Draft',
      status: 'draft',
      start_at: new Date('2026-11-10T09:00:00'),
      end_at: new Date('2026-11-10T10:00:00'),
      location: 'Hall',
    }],
    previousMonth: '2026-10',
    nextMonth: '2026-12',
    canViewEvents: true,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: true,
    csrfToken: 'csrf',
  };
  const html = await ejs.renderFile(view, locals);
  assert.match(html, /Saved Draft/);
  assert.match(html, /<span>Draft<\/span>|Draft/);
  assert.match(html, /action="\/organizations\/3\/events\/22\/delete"/);
  assert.match(html, /name="returnTo" value="calendar"/);
  assert.doesNotMatch(html, /onsubmit=/);

  const undatedHtml = await ejs.renderFile(view, {
    ...locals,
    undatedDrafts: [{ id: 23, title: 'Undated Draft', status: 'draft' }],
    cells: [],
    events: [],
  });
  assert.match(undatedHtml, /action="\/organizations\/3\/events\/23\/delete"/);

  const listHtml = await ejs.renderFile(view, {
    ...locals,
    view: 'list',
    events: [
      { id: 24, title: 'Listed Draft', status: 'draft', location: null, start_at: null, end_at: null },
      { id: 25, title: 'Published Event', status: 'published', location: null, start_at: null, end_at: null },
    ],
  });
  assert.match(listHtml, /action="\/organizations\/3\/events\/24\/delete"/);
  assert.doesNotMatch(listHtml, /action="\/organizations\/3\/events\/25\/delete"/);

  const unauthorizedHtml = await ejs.renderFile(view, { ...locals, canDeleteEvent: false });
  assert.doesNotMatch(unauthorizedHtml, /\/events\/22\/delete/);
});

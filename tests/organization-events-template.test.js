const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');

const root = path.join(__dirname, '..');
const template = path.join(root, 'views', 'organization', 'events.ejs');
const stylesheet = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');

function defaultEvent(overrides = {}) {
  return {
    id: 12,
    organization_id: 7,
    academic_year_id: 2026,
    title: 'Campus Research Forum',
    description: 'A research event',
    status: 'published',
    start_at: new Date('2026-06-03T09:00:00'),
    end_at: new Date('2026-06-03T11:30:00'),
    location: 'Main Auditorium',
    poster_path: '/uploads/event-poster.png',
    attendance_enabled: 1,
    approved_proposal_document_id: 22,
    approved_proposal_document_name: 'Approved proposal',
    formValues: { title: 'Campus Research Forum' },
    ...overrides,
  };
}

async function renderEvents({ event = defaultEvent(), ...overrides } = {}) {
  return ejs.renderFile(template, {
    organization: { id: 7, name: 'CSPC' },
    eventPage: 'all',
    events: [event],
    page: 1,
    totalPages: 0,
    eventFilters: {
      search: '',
      orgId: '',
      availability: '',
      category: '',
      sort: 'recent',
    },
    eventFilterOrganizations: [],
    eventFilterCategories: [],
    currentAcademicYearId: 2026,
    isSystemAdmin: false,
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canManageRegistrations: false,
    canManageAttendance: false,
    csrfToken: 'test-csrf-token',
    ...overrides,
  });
}

test('manageable event has one Manage Event primary and moves Details to the overflow menu', async () => {
  const html = await renderEvents({
    canEditEvent: true,
    canManageRegistrations: true,
    canManageAttendance: true,
    canCancelEvent: true,
  });
  const card = html.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];

  assert.equal((card.match(/organization-event-card__primary/g) || []).length, 1);
  assert.match(card, /organization-event-card__primary[^>]*>Manage Event<\/button>/);
  assert.match(card, /organization-event-actions__menu[\s\S]*?href="\/organizations\/7\/events\/12"[^>]*>[\s\S]*?Details/);
  assert.match(card, /\/events\/12\/registrations/);
  assert.match(card, /\/events\/12\/attendance/);
  assert.match(card, /organization-event-actions__item--danger[^>]*>[\s\S]*?Cancel Event/);
  assert.match(card, /data-lucide="circle-x"/);
  assert.match(card, /data-confirm-variant="danger"/);
  assert.doesNotMatch(card, /organization-event-actions__menu[\s\S]*?Edit Event/);
});

test('read-only and status-ineligible event cards expose only permitted actions', async () => {
  const readOnlyHtml = await renderEvents();
  const readOnlyCard = readOnlyHtml.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];
  assert.match(readOnlyCard, /organization-event-card__primary[^>]*>Details<\/a>/);
  assert.doesNotMatch(readOnlyCard, /Manage Event|Manage Registrations|Manage Attendance|Cancel Event/);
  assert.match(readOnlyCard, /No additional actions/);

  const cancelledHtml = await renderEvents({
    event: defaultEvent({ status: 'cancelled' }),
    canEditEvent: true,
    canCancelEvent: true,
    canManageAttendance: true,
  });
  const cancelledCard = cancelledHtml.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];
  assert.match(cancelledCard, /organization-event-card__primary[^>]*>Details<\/a>/);
  assert.doesNotMatch(cancelledCard, /Manage Event|Manage Attendance|Cancel Event/);
});

test('draft-only publish and delete actions remain in the menu with CSRF and confirmation data', async () => {
  const html = await renderEvents({
    event: defaultEvent({ status: 'draft' }),
    canEditEvent: true,
    canSubmitEvent: true,
    canDeleteEvent: true,
  });
  const card = html.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];
  assert.match(card, /organization-event-card__primary[^>]*>Manage Event<\/button>/);
  assert.match(card, /name="_csrf" value="test-csrf-token"/);
  assert.match(card, /data-confirm-context="Publish event"/);
  assert.match(card, /Publish Event/);
  assert.match(card, /Delete Draft/);
});

test('All Events toolbar, poster ratio, and Lucide metadata icons use the requested presentation', async () => {
  const html = await renderEvents({
    eventFilters: {
      search: 'Forum',
      orgId: '9',
      availability: 'upcoming',
      category: '',
      sort: 'soonest',
    },
  });
  const toolbar = html.match(/<form class="workspace-filter system-search-form organization-events-search organization-events-search--all"[\s\S]*?<\/form>/)[0];
  const card = html.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];

  assert.match(toolbar, /placeholder="Search events\.\.\."/);
  assert.match(toolbar, /<span>Filter<\/span>[\s\S]*?>2<\/span>/);
  assert.match(toolbar, /<span>Sort by<\/span>/);
  assert.match(toolbar, /name="sort"[^>]*data-live-search-sort/);
  assert.match(card, /organization-event-card__poster/);
  assert.match(stylesheet, /organization-event-card__poster-wrap[\s\S]*?aspect-ratio:\s*4\s*\/\s*3;/);
  assert.match(stylesheet, /organization-event-card__poster\s*\{[^}]*object-fit:\s*contain;/);
  assert.match(card, /data-lucide="calendar-days"/);
  assert.match(card, /data-lucide="clock"/);
  assert.match(card, /data-lucide="map-pin"/);
  assert.match(stylesheet, /\.workspace-page--with-nav \.workspace-filter\.organization-events-search--all[\s\S]*?border:\s*0;/);
  assert.match(stylesheet, /@media \(max-width: 760px\)[\s\S]*?\.workspace-page--with-nav \.workspace-panel\.organization-event-card[\s\S]*?grid-template-columns:\s*minmax\(82px,\s*112px\)\s+minmax\(0,\s*1fr\)/);
});

test('missing event metadata uses readable fallbacks without an empty time row', async () => {
  const html = await renderEvents({
    event: defaultEvent({ start_at: null, end_at: null, location: null }),
  });
  const card = html.match(/<article class="bento-card workspace-panel organization-event-card">([\s\S]*?)<\/article>/)[1];
  const metadataItems = card.match(/organization-event-card__meta-item/g) || [];
  assert.equal(metadataItems.length, 2);
  assert.match(card, /No scheduled date/);
  assert.match(card, /Venue not set/);
  assert.doesNotMatch(card, /data-lucide="clock"/);
});

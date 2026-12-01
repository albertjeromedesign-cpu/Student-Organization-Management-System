const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');

const daysFromNow = (days) => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

test('Drafts controller searches, filters, sorts, and resets draft listings', async (t) => {
  const eventService = require('../services/organization-events.service');
  const organizationService = require('../services/organization.service');
  const drafts = [
    {
      id: 1,
      organization_id: 4,
      title: 'Old Draft',
      description: 'A quiet workshop',
      status: 'draft',
      created_at: new Date('2024-01-01T00:00:00Z'),
      start_at: daysFromNow(30),
      end_at: daysFromNow(30),
      registration_opens_at: daysFromNow(10),
      registration_closes_at: daysFromNow(29),
      registration_required: 0,
    },
    {
      id: 2,
      organization_id: 4,
      title: 'Recent Draft',
      description: 'Planning a campus fair',
      status: 'draft',
      created_at: new Date('2024-06-01T00:00:00Z'),
      start_at: daysFromNow(-30),
      end_at: daysFromNow(-29),
      registration_required: 1,
    },
    {
      id: 3,
      organization_id: 4,
      title: 'Orientation',
      description: 'Campus orientation planning',
      status: 'draft',
      created_at: new Date('2023-01-01T00:00:00Z'),
      start_at: daysFromNow(60),
      end_at: daysFromNow(60),
      registration_required: 0,
    },
    {
      id: 4,
      organization_id: 4,
      title: 'Untimed Draft',
      description: '',
      status: 'draft',
      created_at: new Date('2025-01-01T00:00:00Z'),
      start_at: null,
      registration_required: 0,
    },
  ];
  t.mock.method(eventService, 'listOrganizationEvents', async () => drafts);
  t.mock.method(organizationService, 'listActiveOrganizations', async () => []);
  const { showEvents } = require('../controllers/organization-events.controller');

  async function getDraftPage(query) {
    let locals;
    let forwardedError;
    await showEvents({
      currentOrganization: { id: 4, name: 'Test Organization' },
      currentMembership: { membership_role: 'member', position_title: 'Member' },
      currentUser: { permissions: [] },
      originalUrl: '/organizations/4/events?section=drafts',
      query: { section: 'drafts', ...query },
    }, {
      renderPage(view, renderedLocals) {
        assert.equal(view, 'organization/events');
        locals = renderedLocals;
      },
    }, (error) => {
      forwardedError = error;
    });
    assert.equal(forwardedError, undefined);
    return locals;
  }

  const titleSearch = await getDraftPage({ search: 'recent' });
  assert.deepEqual(titleSearch.events.map((event) => event.id), [2]);

  const descriptionSearch = await getDraftPage({ search: 'ORIENTATION' });
  assert.deepEqual(descriptionSearch.events.map((event) => event.id), [3]);

  const upcoming = await getDraftPage({ eventDate: 'upcoming' });
  assert.deepEqual(upcoming.events.map((event) => event.id), [1, 3]);

  const past = await getDraftPage({ eventDate: 'past' });
  assert.deepEqual(past.events.map((event) => event.id), [2]);

  const registrationRequired = await getDraftPage({ registration: 'required' });
  assert.deepEqual(registrationRequired.events.map((event) => event.id), [1]);

  const registrationNotRequired = await getDraftPage({ registration: 'not_required' });
  assert.deepEqual(registrationNotRequired.events.map((event) => event.id), [4, 2, 3]);

  const oldest = await getDraftPage({ sort: 'oldest' });
  assert.deepEqual(oldest.events.map((event) => event.id), [3, 1, 2, 4]);

  const combined = await getDraftPage({
    search: 'campus',
    eventDate: 'upcoming',
    registration: 'not_required',
  });
  assert.deepEqual(combined.events.map((event) => event.id), [3]);

  const reset = await getDraftPage({ search: 'no match', sort: 'invalid', eventDate: 'invalid' });
  assert.deepEqual(reset.events, []);
  assert.deepEqual(reset.draftFilters, {
    search: 'no match',
    eventDate: '',
    registration: '',
    sort: 'newest',
  });
  assert.equal(reset.totalPages, 0);
});

test('Drafts search controls and filtered empty state render without changing draft actions', async () => {
  const view = path.join(__dirname, '..', 'views', 'organization', 'events.ejs');
  const event = {
    id: 61,
    organization_id: 4,
    title: 'Saved draft',
    status: 'draft',
    start_at: null,
    registration_required: 1,
  };
  const baseLocals = {
    organization: { id: 4, name: 'Test Organization' },
    csrfToken: 'csrf',
    eventPage: 'drafts',
    events: [event],
    drafts: [event],
    canCreateEvent: false,
    canEditEvent: false,
    canDeleteEvent: false,
    canSubmitEvent: false,
    canCancelEvent: false,
    canManageRegistrations: false,
    draftFilters: { search: '', eventDate: '', registration: '', sort: 'newest' },
    totalPages: 0,
  };
  const html = await ejs.renderFile(view, baseLocals);
  assert.match(html, /data-live-search-form data-live-search-target="#organization-drafts-results"/);
  assert.match(html, /name="section" value="drafts"/);
  assert.match(html, /Search draft titles and descriptions/);
  assert.match(html, /value="upcoming">Upcoming/);
  assert.match(html, /value="past">Past/);
  assert.match(html, /value="required">Required/);
  assert.match(html, /value="not_required">Not Required/);
  assert.match(html, /Newest Draft First/);
  assert.match(html, /Oldest Draft First/);
  assert.match(html, /Saved draft/);
  assert.doesNotMatch(html, /workspace-pagination/);

  const emptyHtml = await ejs.renderFile(view, {
    ...baseLocals,
    events: [],
    drafts: [],
    draftFilters: { search: 'missing', eventDate: '', registration: '', sort: 'newest' },
  });
  assert.match(emptyHtml, /No drafts match your search or filters/);
  assert.doesNotMatch(emptyHtml, /No saved drafts/);
});

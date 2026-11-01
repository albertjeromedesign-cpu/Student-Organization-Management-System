const test = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const path = require('path');

const viewsDirectory = path.join(__dirname, '..', 'views');
const flashMessage = 'Publication review saved.';
const flashTypes = ['success', 'error', 'info'];
const pageFixtures = [
  {
    view: 'admin/event-publications',
    locals: { events: [] },
  },
  {
    view: 'admin/event-publication-detail',
    locals: {
      csrfToken: 'test-token',
      event: {
        id: 21,
        organization_name: 'Council',
        organization_code: 'COUNCIL',
        title: 'Student Forum',
        summary: 'A student forum.',
        description: 'A detailed forum description.',
        location: 'Academic Hall',
        category: 'Academic',
        start_at: new Date('2026-11-10T09:00:00.000Z'),
        end_at: new Date('2026-11-10T10:00:00.000Z'),
        registration_opens_at: null,
        registration_closes_at: null,
        capacity: null,
        waitlist_enabled: false,
        creator_name: 'Reviewer',
        approved_proposal_document_id: null,
        approved_proposal_document_available: false,
        proposal_id: null,
      },
      history: [],
    },
  },
];

for (const { view, locals } of pageFixtures) {
  for (const type of flashTypes) {
    test(`${view} renders a ${type} flash once through the shared layout`, async () => {
      const body = await ejs.renderFile(path.join(viewsDirectory, `${view}.ejs`), locals);
      const html = await ejs.renderFile(path.join(viewsDirectory, 'layouts', 'main.ejs'), {
        pageTitle: 'Event publication review',
        pageDescription: 'Review event publication requests.',
        extraStyles: [],
        extraScripts: [],
        activeNav: 'admin-event-publications',
        currentPath: '/admin/event-publications',
        breadcrumbs: [],
        flash: { type, message: flashMessage },
        body,
      });

      assert.equal(html.split(flashMessage).length - 1, 1);
      assert.equal((html.match(new RegExp(`class="flash flash--${type}"`, 'g')) || []).length, 1);
    });
  }
}

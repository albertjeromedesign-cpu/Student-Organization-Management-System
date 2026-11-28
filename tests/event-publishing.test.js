const assert = require('node:assert/strict');
const ejs = require('ejs');
const express = require('express');
const fs = require('node:fs/promises');
const path = require('node:path');
const session = require('express-session');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const organizationWorkspaceRouter = require('../routes/organization-workspace.routes');
const renderPage = require('../middleware/render-page');
const { csrfProtection, attachCsrfToken } = require('../middleware/csrf');
const {
  EventManagementError,
  getEligibleEventDocuments,
  getEventPublicationReview,
  deleteOrganizationEvent,
  listOrganizationEvents,
  saveOrganizationEvent,
  saveOrganizationEventDraft,
  submitOrganizationEvent,
  transitionEventPublication,
} = require('../services/organization-events.service');
const {
  getActivityById,
  getPublishedActivities,
  getUpcomingRegisteredActivityCount,
} = require('../services/activity.service');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

function createConnection({
  membershipRows = [{ membership_role: 'officer', position_title: 'Public Relations Officer' }],
  permissionRows = [{ id: 1 }],
  reviewerRows = [{ id: 33 }],
  eventRows = [{
    id: 21,
    title: 'Student Forum',
    summary: 'A student forum.',
    description: 'A detailed forum description.',
    location: 'Academic Hall',
    start_at: '2026-11-10 09:00:00',
    end_at: '2026-11-10 10:00:00',
    status: 'draft',
    organization_name: 'Council',
  }],
  draftRows = [{ id: 21, status: 'draft', poster_path: null }],
  deletableEventRows = [{ id: 21, status: 'draft' }],
  documentRows = [{ id: 52, stored_filename: 'proposal.pdf', original_filename: 'proposal.pdf', mime_type: 'application/pdf' }],
  selectedDocumentRows = [{ id: 52 }],
  reviewEventRows = [{
    id: 21,
    organization_id: 7,
    title: 'Student Forum',
    summary: 'A student forum.',
    description: 'A detailed forum description.',
    location: 'Academic Hall',
    start_at: '2026-11-10 09:00:00',
    end_at: '2026-11-10 10:00:00',
    status: 'pending_approval',
    created_by: 33,
    organization_name: 'Council',
    document_id: 52,
    stored_filename: 'proposal.pdf',
    original_filename: 'proposal.pdf',
    mime_type: 'application/pdf',
  }],
  notificationRecipients = [{ id: 41 }],
  followerRows = [],
} = {}) {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_members om')) return [membershipRows];
      if (sql.includes('SELECT id FROM user_permissions')) return [permissionRows];
      if (sql.includes('SELECT id FROM organization_documents')) return [selectedDocumentRows];
      if (sql.includes("r.name = 'system_admin'")) return [reviewerRows];
      if (sql.includes('SELECT e.id, e.title, e.summary, e.description, e.location')) {
        return [eventRows.map((row) => ({
          summary: 'A student forum.',
          description: 'A detailed forum description.',
          location: 'Academic Hall',
          start_at: '2026-11-10 09:00:00',
          end_at: '2026-11-10 10:00:00',
          ...row,
        }))];
      }
      if (sql.includes('SELECT id, status, poster_path FROM events')) {
        return [draftRows];
      }
      if (sql.includes('SELECT id, status FROM events')) return [deletableEventRows];
      if (sql.includes('FROM event_approved_proposal_documents event_document')) {
        return [documentRows];
      }
      if (
        sql.includes('SELECT d.id, d.stored_filename')
        && sql.includes('FROM organization_documents d')
      ) {
        return [[{
          ...(documentRows[0] || {}),
          id: Number(params[0]),
          stored_filename: 'approved-event-document.pdf',
          original_filename: 'approved-event-document.pdf',
          mime_type: 'application/pdf',
        }]];
      }
      if (sql.includes('SELECT d.id, d.stored_filename')) return [documentRows];
      if (sql.includes('SELECT e.id, e.organization_id, e.title, e.summary, e.description')) {
        return [reviewEventRows.map((row) => ({
          summary: 'A student forum.',
          description: 'A detailed forum description.',
          location: 'Academic Hall',
          start_at: '2026-11-10 09:00:00',
          end_at: '2026-11-10 10:00:00',
          ...row,
        }))];
      }
      if (sql.includes('SELECT DISTINCT u.id')) return [notificationRecipients];
      if (sql.includes('FROM organization_follows f')) return [followerRows];
      if (sql.includes('INSERT INTO event_review_history')) return [{ insertId: 900 }];
      return [{ affectedRows: 1, insertId: 901 }];
    },
  };
  return { connection, statements };
}

function mockConnection(t, connection, mockFileAccess = true) {
  t.mock.method(pool, 'getConnection', async () => connection);
  if (mockFileAccess) {
    t.mock.method(fs, 'access', async () => {});
    t.mock.method(fs, 'readFile', async () => Buffer.from('%PDF-1.7\nApproved document'));
    t.mock.method(fs, 'rename', async () => {});
  }
}

function submitEventForm(client, url, body) {
  const form = client.post(url).set('Accept', 'text/html');
  for (const [key, value] of Object.entries(body)) {
    form.field(key, value === null || value === undefined ? '' : String(value));
  }
  return form;
}

const validEventValues = {
  title: 'Student Forum',
  summary: 'A student forum.',
  description: 'A detailed forum description.',
  location: 'Academic Hall',
  category: 'Academic',
  startAt: '2026-11-10T09:00:00',
  endAt: '2026-11-10T10:00:00',
  registrationOpensAt: null,
  registrationClosesAt: null,
  capacity: null,
  waitlistEnabled: true,
};

test('only the active organization Public Relations Officer can create and edit events without extra account permissions', async (t) => {
  for (const [action, eventId] of [['create', null], ['edit', 21]]) {
    await t.test(`${action} is allowed for the assigned position across organization IDs`, async (subtest) => {
      const { connection, statements } = createConnection({ permissionRows: [] });
      mockConnection(subtest, connection);

      const result = await saveOrganizationEvent({
        organizationId: 8,
        eventId,
        actorId: 33,
        values: validEventValues,
        approvedEventDocumentId: eventId ? null : '52',
      });

      assert.equal(result.eventId, eventId || 901);
      assert.ok(statements.some(({ sql, params }) =>
        sql.includes('FROM organization_members om')
          && sql.includes('om.organization_id = ?')
          && Number(params[0]) === 8
      ));
      assert.ok(statements.some(({ sql }) =>
        sql.includes(action === 'create' ? "INSERT INTO events" : 'UPDATE events SET title')
      ));
      if (action === 'create') {
        const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
        assert.ok(!insert.sql.includes('proposal_id'));
      }
      assert.ok(!statements.some(({ sql, params }) =>
        sql.includes('permission_key IN') && params.some((key) =>
          ['organization.event_create', 'organization.event_edit'].includes(key)
        )
      ));
    });
  }
});

test('saving an event draft does not require a supporting document or publish the event', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [] });
  mockConnection(t, connection, false);

  const result = await saveOrganizationEventDraft({
    organizationId: 7,
    actorId: 33,
    values: validEventValues,
    ipAddress: '127.0.0.1',
  });

  assert.equal(result.eventId, 901);
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
  assert.ok(insert.sql.includes("'draft'"));
  assert.ok(insert.sql.includes('NULL, NULL'));
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO event_approved_proposal_documents')));
  assert.ok(!statements.some(({ sql }) => sql.includes('publication_approved_at = CURRENT_TIMESTAMP')));
  assert.ok(!statements.some(({ sql }) => sql.includes('FROM organization_follows f')));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_review_history') && params.includes('draft_saved')
  ));
});

test('empty and partial drafts persist without applying publish-required fields', async (t) => {
  for (const [name, values, expected] of [
    ['empty', {
      title: '', summary: '', description: '', location: '', category: '',
      startAt: '', endAt: '', registrationOpensAt: '', registrationClosesAt: '',
      capacity: null, waitlistEnabled: true,
    }, [null, null, null, null, null, null]],
    ['partial', {
      title: 'Planning session', summary: '', description: 'Initial notes', location: '',
      category: '', startAt: '', endAt: '', registrationOpensAt: '',
      registrationClosesAt: '', capacity: null, waitlistEnabled: true,
    }, ['Planning session', null, 'Initial notes', null, null, null]],
  ]) {
    await t.test(`${name} draft is stored as draft data`, async (subtest) => {
      const { connection, statements } = createConnection({ permissionRows: [] });
      mockConnection(subtest, connection, false);
      await saveOrganizationEventDraft({ organizationId: 7, actorId: 33, values });
      const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
      assert.ok(insert);
      assert.equal(insert.params[2], expected[0]);
      assert.equal(insert.params[4], expected[1]);
      assert.equal(insert.params[5], expected[2]);
      assert.equal(insert.params[6], expected[3]);
      assert.equal(insert.params[8], expected[4]);
      assert.equal(insert.params[9], expected[5]);
      assert.ok(insert.sql.includes("'draft'"));
      assert.ok(!statements.some(({ sql }) => sql.includes("'published'")));
    });
  }
});

test('publishing rejects incomplete event details before changing event status', async (t) => {
  const { connection, statements } = createConnection({
    eventRows: [{
      id: 21, title: null, summary: null, description: null, location: null,
      start_at: null, end_at: null, status: 'draft', organization_name: 'Council',
    }],
  });
  mockConnection(t, connection, false);
  await assert.rejects(
    submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError
      && error.status === 400
      && /event title, summary, description, venue, valid start date and time, valid end date and time/i.test(error.message)
  );
  assert.ok(!statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
});

test('saving a draft preserves a selected repository document reference', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [] });
  mockConnection(t, connection, false);

  await saveOrganizationEventDraft({
    organizationId: 7,
    actorId: 33,
    values: validEventValues,
    approvedEventDocumentId: '52',
  });

  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_approved_proposal_documents')
      && params[1] === 7 && params[2] === 52
  ));
});

test('editing a draft without choosing a replacement retains its existing document relationship', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [], draftRows: [{ id: 21, status: 'draft', poster_path: null }] });
  mockConnection(t, connection, false);
  await saveOrganizationEventDraft({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    values: {
      ...validEventValues,
      title: 'Updated draft',
      summary: '',
      description: '',
      location: '',
      startAt: '',
      endAt: '',
    },
  });
  const update = statements.find(({ sql }) => sql.includes('UPDATE events') && sql.includes("status = 'draft'"));
  assert.ok(update);
  assert.deepEqual(update.params.slice(0, 5), ['Updated draft', null, null, null, 'Academic']);
  assert.deepEqual(update.params.slice(5, 7), [null, null]);
  assert.ok(!statements.some(({ sql }) => sql.includes('DELETE FROM event_approved_proposal_documents')));
  assert.ok(!statements.some(({ sql }) => sql.includes('DELETE FROM organization_documents')));
});

test('only an active Public Relations Officer can save drafts and only draft status can be retained', async (t) => {
  const unauthorized = createConnection({
    membershipRows: [{ membership_role: 'officer', position_title: 'Secretary' }],
  });
  mockConnection(t, unauthorized.connection, false);
  await assert.rejects(
    saveOrganizationEventDraft({
      organizationId: 7,
      eventId: 21,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!unauthorized.statements.some(({ sql }) => sql.includes('UPDATE events')));

  const published = createConnection({
    permissionRows: [],
    draftRows: [{ id: 21, status: 'published', poster_path: null }],
  });
  mockConnection(t, published.connection, false);
  await assert.rejects(
    saveOrganizationEventDraft({
      organizationId: 7,
      eventId: 21,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 409
  );
  assert.ok(!published.statements.some(({ sql }) => sql.includes('UPDATE events SET')));
});

test('draft deletion uses existing officer permission, is organization-scoped, and retains documents', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [{ id: 1 }] });
  mockConnection(t, connection, false);

  await deleteOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    ipAddress: '127.0.0.1',
  });

  const deletion = statements.find(({ sql }) => sql.includes('UPDATE events SET deleted_at'));
  assert.deepEqual(deletion.params, [21, 7]);
  assert.ok(!statements.some(({ sql }) => /DELETE FROM organization_documents/.test(sql)));
});

test('only the owning organization Public Relations Officer can delete a draft', async (t) => {
  for (const membership of [
    { membership_role: 'president', position_title: 'SSC President' },
    { membership_role: 'officer', position_title: 'Secretary' },
    { membership_role: 'member', position_title: null },
  ]) {
    await t.test(`${membership.position_title || 'unassigned member'} is denied even with event-delete permission`, async (subtest) => {
      const unauthorized = createConnection({
        membershipRows: [membership],
        permissionRows: [{ id: 1 }],
      });
      mockConnection(subtest, unauthorized.connection, false);
      await assert.rejects(
        deleteOrganizationEvent({
          organizationId: 7,
          eventId: 21,
          actorId: 33,
        }),
        (error) => error instanceof EventManagementError && error.status === 403
      );
      assert.ok(!unauthorized.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
    });
  }

  await t.test('Public Relations Officer is allowed', async (subtest) => {
    const pro = createConnection({
      membershipRows: [{ membership_role: 'officer', position_title: 'Public Relations Officer' }],
      permissionRows: [{ id: 1 }],
    });
    mockConnection(subtest, pro.connection, false);
    await deleteOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 });
    assert.ok(pro.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
  });
});

test('draft deletion refuses rejected or published events', async (t) => {
  for (const status of ['rejected', 'published', 'pending_approval', 'approved', 'cancelled']) {
    const { connection, statements } = createConnection({
      deletableEventRows: [{ id: 21, status }],
    });
    mockConnection(t, connection, false);
    await assert.rejects(
      deleteOrganizationEvent({
        organizationId: 7,
        eventId: 21,
        actorId: 33,
      }),
      (error) => error instanceof EventManagementError && error.status === 409
    );
    assert.ok(!statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
  }
});

test('draft deletion rejects actors without organization membership and drafts outside the current organization', async (t) => {
  const unauthorized = createConnection({
    membershipRows: [{ membership_role: 'member', position_title: null }],
  });
  mockConnection(t, unauthorized.connection, false);
  await assert.rejects(
    deleteOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!unauthorized.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));

  const otherOrganization = createConnection({ deletableEventRows: [] });
  mockConnection(t, otherOrganization.connection, false);
  await assert.rejects(
    deleteOrganizationEvent({ organizationId: 8, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 404
  );
  const scopedLookup = otherOrganization.statements.find(({ sql }) => sql.includes('SELECT id, status FROM events'));
  assert.deepEqual(scopedLookup.params, [21, 8]);
  assert.ok(!otherOrganization.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
});

test('event creation requires an existing document from the current organization', async (t) => {
  const missingUpload = createConnection();
  mockConnection(t, missingUpload.connection, false);
  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 400
      && /document from this organization/i.test(error.message)
  );
  assert.ok(!missingUpload.statements.some(({ sql }) => sql.includes('INSERT INTO events')));

  const crossOrganization = createConnection({ selectedDocumentRows: [] });
  mockConnection(t, crossOrganization.connection, false);
  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validEventValues,
      approvedEventDocumentId: '99',
    }),
    (error) => error instanceof EventManagementError && error.status === 400
      && /document from this organization/i.test(error.message)
  );
  assert.ok(!crossOrganization.statements.some(({ sql }) => sql.includes('INSERT INTO events')));
});

test('event creation publishes with an approved organization document and has no proposal linkage', async (t) => {
  const { connection, statements } = createConnection({
    permissionRows: [],
    followerRows: [{ user_id: 71, organization_name: 'Council' }],
  });
  mockConnection(t, connection);

  const result = await saveOrganizationEvent({
    organizationId: 7,
    actorId: 33,
    values: validEventValues,
    approvedEventDocumentId: '52',
  });
  const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
  assert.equal(result.eventId, 901);
  assert.ok(!insert.sql.includes('proposal_id'));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO event_approved_proposal_documents')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO event_review_history')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
  const followerNotification = statements.find(({ sql, params }) =>
    sql.includes('INSERT INTO notifications') && params.includes('organization_event_published')
  );
  assert.ok(followerNotification);
  assert.equal(followerNotification.params[0], 71);
  assert.equal(followerNotification.params[4], 'event');
  assert.equal(followerNotification.params[5], '901');
  assert.equal(followerNotification.params[6], '/student/activities/901');
  assert.equal(followerNotification.params[7], 'organization-follow:event:7:901:71');
});

test('editing an already published event does not notify its followers again', async (t) => {
  const { connection, statements } = createConnection({
    permissionRows: [],
    draftRows: [{ id: 21, status: 'published', poster_path: null }],
    followerRows: [{ user_id: 71, organization_name: 'Council' }],
  });
  mockConnection(t, connection);

  await saveOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    values: validEventValues,
    approvedEventDocumentId: '52',
  });

  assert.ok(!statements.some(({ sql }) => sql.includes('FROM organization_follows f')));
});

test('event submission requires an approved event document and does not read proposal records', async (t) => {
  const { connection, statements } = createConnection({
    followerRows: [{ user_id: 71, organization_name: 'Council' }],
    eventRows: [{
      id: 21,
      title: 'Student Forum',
      summary: 'A student forum.',
      description: 'A detailed forum description.',
      location: 'Academic Hall',
      start_at: '2026-11-10 09:00:00',
      end_at: '2026-11-10 10:00:00',
      status: 'draft',
    }],
  });
  mockConnection(t, connection);

  const result = await submitOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
  });
  assert.equal(result.status, 'published');
  assert.ok(statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
  assert.ok(statements.some(({ sql }) => sql.includes('FROM event_approved_proposal_documents')));
  assert.ok(!statements.some(({ sql }) => sql.includes('event_proposals')));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO notifications') && params.includes('organization_event_published')
  ));
});

test('an existing same-organization repository document can be linked to an event', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [] });
  mockConnection(t, connection);

  const result = await saveOrganizationEvent({
    organizationId: 7,
    actorId: 33,
    values: validEventValues,
    approvedEventDocumentId: '52',
  });

  assert.equal(result.eventId, 901);
  const organizationCheck = statements.find(({ sql }) => sql.includes('SELECT id FROM organization_documents'));
  assert.ok(organizationCheck.sql.includes('organization_id = ?'));
  assert.deepEqual(organizationCheck.params, [52, 7]);
  const link = statements.find(({ sql }) => sql.includes('INSERT INTO event_approved_proposal_documents'));
  assert.ok(link);
  assert.deepEqual(link.params, [901, 7, 52, 33]);
});

test('server rejects cross-organization document IDs before creating an event', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [], selectedDocumentRows: [] });
  mockConnection(t, connection, false);

  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validEventValues,
      approvedEventDocumentId: '99',
    }),
    (error) => error instanceof EventManagementError && error.status === 400
      && /document from this organization/i.test(error.message)
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));
});

test('eligible document selector returns every active document for the organization', async (t) => {
  let query = '';
  let params = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    query = sql;
    params = values;
    return [[{
      id: 52,
      original_filename: 'approved-program.pdf',
      mime_type: 'application/pdf',
      category: 'event_program',
    }]];
  });

  const documents = await getEligibleEventDocuments(7);
  assert.equal(documents.length, 1);
  assert.ok(query.includes('d.organization_id = ?'));
  assert.ok(query.includes('d.archived_at IS NULL'));
  assert.doesNotMatch(query, /proposal_compliance_items|event_proposals|LIMIT/i);
  assert.deepEqual(params, [7]);
});

test('organization calendar query includes owner-scoped drafts for the requested month', async (t) => {
  let query = '';
  let params = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    query = sql;
    params = values;
    return [[{ id: 22, status: 'draft', organization_id: 7 }]];
  });

  const events = await listOrganizationEvents(7, '2026-11');
  assert.equal(events[0].status, 'draft');
  assert.ok(query.includes('e.organization_id = ?'));
  assert.ok(query.includes('e.summary, e.description'));
  assert.ok(query.includes('e.registration_opens_at, e.registration_closes_at, e.capacity, e.waitlist_enabled'));
  assert.ok(query.includes("e.status = 'draft' AND e.start_at >= ? AND e.start_at < ?"));
  assert.ok(query.includes('e.start_at < ? AND e.end_at > ?'));
  assert.doesNotMatch(query, /e\.status\s*=\s*'published'/);
  assert.deepEqual(params, [
    7,
    '2026-12-01 00:00:00',
    '2026-11-01 00:00:00',
    '2026-12-01 00:00:00',
    '2026-11-01 00:00:00',
  ]);
});

test('organization event list applies an exact draft status filter in SQL', async (t) => {
  let query = '';
  let params = [];
  t.mock.method(pool, 'execute', async (sql, values) => {
    query = sql;
    params = values;
    return [[{ id: 23, status: 'draft', organization_id: 7 }]];
  });

  const drafts = await listOrganizationEvents(7, null, 'draft');
  assert.equal(drafts[0].status, 'draft');
  assert.match(query, /e\.organization_id = \? AND e\.deleted_at IS NULL AND e\.status = 'draft'/);
  assert.doesNotMatch(query, /LIMIT/i);
  assert.deepEqual(params, [7]);

  await listOrganizationEvents(7);
  assert.doesNotMatch(query, /e\.status\s*(?:=|<>)/);
  assert.doesNotMatch(query, /LIMIT/i);
  assert.deepEqual(params, [7]);
});

test('public activity listing and detail queries exclude drafts at the database level', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    return [[]];
  });

  const listingStart = queries.length;
  await getPublishedActivities();
  const listingQueries = queries.slice(listingStart);
  const detailStart = queries.length;
  await getActivityById(22);
  const detailQueries = queries.slice(detailStart);

  const listingEventQueries = listingQueries.filter((query) => query.includes('events e'));
  const detailEventQueries = detailQueries.filter((query) => query.includes('events e'));
  assert.ok(listingEventQueries.length >= 4);
  assert.ok(listingEventQueries.every((query) => query.includes("e.status = 'published'")));
  assert.ok(detailEventQueries.length > 0);
  assert.ok(detailEventQueries.every((query) => query.includes("e.status IN ('published', 'completed')")));
  assert.ok([...listingEventQueries, ...detailEventQueries].every((query) => !query.includes("e.status = 'draft'")));
});

test('event form uses required predefined category options and rejects custom category values in validation', async () => {
  const { validateProposal } = require('../utils/organization-validation');
  const categories = ['Academic','Sports','Cultural','Social','Leadership','Community Service','Organizational','Others'];
  for (const category of categories) {
    assert.ok(categories.includes(category));
  }
  const missing = validateProposal({
    title: 'Forum', summary: 'Summary', description: 'Description',
    proposedLocation: 'Hall', category: '',
    proposedStartAt: '2026-11-10T09:00', proposedEndAt: '2026-11-10T10:00',
  });
  assert.equal(missing.values.category, '');
  assert.equal(missing.errors.category, 'Select an event category.');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'partials', 'event-form-fields.ejs'),
    {
      organization: { id: 7, name: 'Test Organization' },
      event: null,
      values: { category: '' },
      errors: {},
      maxPosterBytes: 5 * 1024 * 1024,
      eligibleEventDocuments: [],
      activeOrganizations: [],
      collaboratorOrganizationIds: [],
      eventCategories: categories,
    }
  );
  assert.match(html, /<select[^>]*name="category"[^>]*required>/);
  assert.match(html, /<option value="">Select event category<\/option>/);
  for (const category of categories) assert.match(html, new RegExp(`value="${category}"`));
  assert.doesNotMatch(html, /value="General"/);
});

test('event form shows document name, type, upload date, and an open link without upload controls', async () => {
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'partials', 'event-form-fields.ejs'),
    {
      organization: { id: 7 },
      event: null,
      values: { approvedEventDocumentId: '52' },
      errors: {},
      maxPosterBytes: 5 * 1024 * 1024,
      eligibleEventDocuments: [{
        id: 52,
        original_filename: 'approved-program.pdf',
        mime_type: 'application/pdf',
        category: 'event_program',
        created_at: new Date('2026-10-21T10:00:00Z'),
      }],
    }
  );

  assert.match(html, /approved-program\.pdf/);
  assert.match(html, /application\/pdf[\s\S]*Uploaded/);
  assert.match(html, /data-open-url="\/organizations\/7\/documents\/52"/);
  assert.match(html, /value="52"[^>]*selected/);
  assert.match(html, /Preview or open selected document/);
  assert.doesNotMatch(html, /Supporting proposal|approvedProposalId|data-event-proposal/);
  assert.match(html, /Approved Document<\/strong> <span class="caption">Required<\/span>/);
  assert.match(html, /Select a document from this organization's Organization Documents/);
  assert.doesNotMatch(html, /name="approvedEventDocument"|Or upload a new supporting document/);
});

test('event service rejects non-Public Relations Officer create and edit attempts before writes', async (t) => {
  for (const [action, eventId] of [['create', null], ['edit', 21]]) {
    await t.test(`${action} is denied to other organization positions`, async (subtest) => {
      const { connection, statements } = createConnection({
        membershipRows: [{ membership_role: 'president', position_title: 'Governor' }],
        permissionRows: [{ id: 1 }],
      });
      mockConnection(subtest, connection, false);

      await assert.rejects(
        saveOrganizationEvent({
          organizationId: 7,
          eventId,
          actorId: 33,
          values: validEventValues,
        }),
        (error) => error instanceof EventManagementError && error.status === 403
      );
      assert.ok(!statements.some(({ sql }) =>
        sql.includes('INSERT INTO events') || sql.includes('UPDATE events SET title')
      ));
    });
  }
});

test('event direct URLs deny other officers while members with event-view access can open the calendar', async (t) => {
  const statements = [];
  const membershipChecks = [];
  let membershipRole = 'officer';
  let positionTitle = 'Secretary';
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('SELECT * FROM organizations WHERE id')) {
      return [[{ id: Number(params[0]), name: 'Council', organization_status: 'active' }]];
    }
    if (sql.includes('SELECT om.*, o.name AS organization_name')) {
      membershipChecks.push(Number(params[0]));
      return [[{
        organization_id: Number(params[0]),
        user_id: 33,
        membership_status: 'active',
        membership_role: membershipRole,
        position_title: positionTitle,
        organization_status: 'active',
      }]];
    }
    if (sql.includes('SELECT e.id, e.organization_id, e.created_by')) {
      return [[{
        id: 21,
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
        status: 'draft',
        publication_approved_at: null,
        approved_proposal_document_id: null,
        creator_name: 'Organization Public Relations Officer',
        poster_path: null,
        publication_document_available: 1,
      }]];
    }
    if (sql.includes('FROM event_review_history h')) return [[]];
    if (sql.includes('FROM event_collaborators ec')) return [[]];
    if (sql.includes('FROM organization_documents d')) return [[]];
    if (sql.includes('FROM organization_tasks t')) return [[]];
    if (sql.startsWith('SELECT COUNT(*) AS total FROM organization_members om')) return [[{ total: 0 }]];
    if (sql.includes('SELECT om.id AS membership_id')) return [[]];
    if (sql.includes('SELECT e.id, e.organization_id')) {
      return [[{
        id: 21,
        organization_id: 7,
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
        waitlist_enabled: 1,
        status: 'draft',
        poster_path: null,
        approved_proposal_document_id: 52,
        approved_proposal_document_name: 'Approved program.pdf',
        calendar_date: '2026-11-10',
      }]];
    }
    if (sql.includes('FROM events e')) return [[]];
    return [{ affectedRows: 1 }];
  });

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test-only-session-secret', resave: false, saveUninitialized: true }));
  app.use(renderPage);
  app.use((req, res, next) => {
    req.currentUser = {
      id: 33,
      accountStatus: 'active',
      roles: [],
      permissions: ['organization.event_view', 'organization.event_delete'],
    };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__test-token', (req, res) => res.send(res.locals.csrfToken));
  app.use('/organizations', organizationWorkspaceRouter);
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const client = request.agent(app);
  const calendar = await client.get('/organizations/7/calendar').set('Accept', 'text/html');
  assert.equal(calendar.status, 200);
  assert.match(calendar.text, /Organization Calendar/);
  assert.match(calendar.text, /workspace-shell workspace-shell--calendar/);
  assert.doesNotMatch(calendar.text, /class="workspace-context"/);
  assert.match(calendar.text, /src="\/js\/organization-calendar.js"/);
  assert.match(calendar.text, /href="\/organizations\/7\/tasks"[\s\S]*?<span>Task Management<\/span>/);
  assert.doesNotMatch(calendar.text, /data-open-event-modal/);
  assert.doesNotMatch(calendar.text, /data-event-edit-dialog/);
  const weekCalendar = await client.get('/organizations/7/calendar?month=2026-11&view=week&week=2026-11-10').set('Accept', 'text/html');
  assert.equal(weekCalendar.status, 200);
  assert.match(weekCalendar.text, /aria-current="page">Week<\/a>/);
  assert.match(weekCalendar.text, /Student Forum/);
  const eventDetails = await client.get('/organizations/7/events/21').set('Accept', 'text/html');
  assert.equal(eventDetails.status, 200);
  assert.match(eventDetails.text, /Student Forum/);
  assert.doesNotMatch(eventDetails.text, /\/events\/21\/edit/);
  const eventsList = await client.get('/organizations/7/events').set('Accept', 'text/html');
  assert.equal(eventsList.status, 200);
  assert.match(eventsList.text, /class="workspace-context"/);
  assert.match(eventsList.text, /href="\/organizations\/7\/tasks"[\s\S]*?<span>Task Management<\/span>/);
  assert.doesNotMatch(eventsList.text, />Create event</);

  membershipRole = 'member';
  const memberCalendar = await client.get('/organizations/7/calendar').set('Accept', 'text/html');
  assert.equal(memberCalendar.status, 200);
  assert.doesNotMatch(memberCalendar.text, /href="\/organizations\/7\/tasks"[\s\S]*?<span>Task Management<\/span>/);
  membershipRole = 'officer';

  const newDraft = await client.get('/organizations/7/events/new').set('Accept', 'application/json');
  assert.equal(newDraft.status, 403);
  const editDraft = await client.get('/organizations/7/events/21/edit').set('Accept', 'application/json');
  assert.equal(editDraft.status, 403);
  const csrfToken = await client.get('/__test-token').then(({ text }) => text);
  const submitRequest = await client
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken });
  assert.equal(submitRequest.status, 403);
  const createRequest = await client
    .post('/organizations/7/events')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, title: 'Unauthorized draft' });
  assert.equal(createRequest.status, 403);
  const updateRequest = await client
    .post('/organizations/7/events/21/update')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, title: 'Unauthorized update' });
  assert.equal(updateRequest.status, 403);
  const deleteDraftRequest = await client
    .post('/organizations/7/events/21/delete')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken });
  assert.equal(deleteDraftRequest.status, 403);
  membershipRole = 'president';
  positionTitle = 'SSC President';
  const presidentDeleteRequest = await client
    .post('/organizations/7/events/21/delete')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken });
  assert.equal(presidentDeleteRequest.status, 403);
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));

  membershipRole = 'officer';
  positionTitle = 'Public Relations Officer';
  const proCalendar = await client.get('/organizations/7/calendar?month=2026-11').set('Accept', 'text/html');
  assert.equal(proCalendar.status, 200);
  assert.match(proCalendar.text, />Create Event</);
  assert.match(proCalendar.text, /href="\/organizations\/7\/events\/new"[^>]*>.*Create Event<\/a>/);
  assert.doesNotMatch(proCalendar.text, /data-event-create-dialog|data-open-event-modal|event-create-dialog--create/);
  assert.match(proCalendar.text, /data-event-edit-dialog/);
  assert.match(proCalendar.text, /data-confirmation-dialog/);
  assert.doesNotMatch(proCalendar.text, /name="approvedEventDocument"|Or upload a new supporting document/);
  assert.match(proCalendar.text, /No documents available in this organization's repository\./);
  const { connection: proDeletionConnection, statements: proDeletionStatements } = createConnection({
    membershipRows: [{ membership_role: 'officer', position_title: 'Public Relations Officer' }],
    permissionRows: [{ id: 1 }],
  });
  mockConnection(t, proDeletionConnection, false);
  const proDeleteRequest = await client
    .post('/organizations/7/events/21/delete')
    .set('Accept', 'text/html')
    .type('form')
    .send({ _csrf: csrfToken });
  assert.equal(proDeleteRequest.status, 302);
  assert.equal(proDeleteRequest.headers.location, '/organizations/7/events');
  assert.ok(proDeletionStatements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
  const proNewDraft = await client.get('/organizations/7/events/new').set('Accept', 'text/html');
  assert.equal(proNewDraft.status, 200);
  const proEditDraft = await client.get('/organizations/7/events/21/edit').set('Accept', 'text/html');
  assert.equal(proEditDraft.status, 302);
  assert.equal(proEditDraft.headers.location, '/organizations/7/events/21');
  assert.doesNotMatch(proEditDraft.text, /event-edit-form/);
  const proEventDetails = await client.get('/organizations/7/events/21').set('Accept', 'text/html');
  assert.equal(proEventDetails.status, 200);
  assert.match(proEventDetails.text, /data-open-event-edit-modal/);
  assert.match(proEventDetails.text, /data-event-edit-dialog/);
  assert.match(proEventDetails.text, /name="eventAction" value="draft" data-save-event-draft/);
  assert.match(proEventDetails.text, /novalidate/);
  assert.doesNotMatch(proEventDetails.text, /href="\/organizations\/7\/events\/21\/edit"/);
  assert.match(proEventDetails.text, /action="\/organizations\/7\/events\/21\/update"/);
  const invalidModalPublish = await client
    .post('/organizations/7/events/21/update')
    .set('Accept', 'text/html')
    .type('form')
    .send({ _csrf: csrfToken, eventAction: 'publish' });
  assert.equal(invalidModalPublish.status, 400);
  assert.match(invalidModalPublish.text, /data-open-on-load="true"/);
  assert.match(invalidModalPublish.text, /This field is required/);
  assert.doesNotMatch(invalidModalPublish.text, /action="\/organizations\/7\/events\/21\/edit"/);

  const directDocumentUpload = await client
    .post('/organizations/7/events')
    .set('Accept', 'text/html')
    .field('_csrf', csrfToken)
    .attach('approvedEventDocument', Buffer.from('%PDF-1.7\nDocument'), {
      filename: 'supporting-document.pdf',
      contentType: 'application/pdf',
    });
  assert.equal(directDocumentUpload.status, 400);
  assert.doesNotMatch(directDocumentUpload.text, /name="approvedEventDocument"/);

  const { connection: createConnectionForRequest, statements: createStatements } = createConnection({ permissionRows: [] });
  t.mock.method(pool, 'getConnection', async () => createConnectionForRequest);
  t.mock.method(fs, 'readFile', async () => Buffer.from('%PDF-1.7\nApproved document'));
  t.mock.method(fs, 'rename', async () => {});
  const emptyDraft = await submitEventForm(client, '/organizations/7/events', {
    _csrf: csrfToken,
    eventAction: 'draft',
  });
  assert.equal(emptyDraft.status, 302, emptyDraft.text);
  const partialDraft = await submitEventForm(client, '/organizations/7/events', {
    _csrf: csrfToken,
    eventAction: 'draft',
    title: 'Partially completed draft',
  });
  assert.equal(partialDraft.status, 302, partialDraft.text);
  const incompletePublish = await submitEventForm(client, '/organizations/7/events', {
    _csrf: csrfToken,
    eventAction: 'publish',
  });
  assert.equal(incompletePublish.status, 400);
  assert.match(incompletePublish.text, /Event title/);
  assert.match(incompletePublish.text, /This field is required/);
  assert.match(incompletePublish.text, /valid start date and time/i);
  assert.match(incompletePublish.text, /Select an event category/);

  const eventFormBody = {
    _csrf: csrfToken,
    title: 'Public Relations Officer-created event',
    summary: 'Created by the assigned Public Relations Officer.',
    description: 'A valid event draft.',
    proposedLocation: 'Academic Hall',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T10:00',
    registrationOpensAt: '',
    registrationClosesAt: '',
    capacity: '',
    expectedParticipants: '',
    waitlistEnabled: '1',
    approvedEventDocumentId: '52',
  };
  const proSaveDraft = await submitEventForm(client, '/organizations/7/events', {
    ...eventFormBody,
    eventAction: 'draft',
    title: 'Public Relations Officer saved draft',
    approvedEventDocumentId: '',
  });
  assert.equal(proSaveDraft.status, 302, proSaveDraft.text);
  assert.ok(createStatements.some(({ sql }) =>
    sql.includes("VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, NULL, NULL)")
  ));
  assert.ok(!createStatements.some(({ sql }) =>
    sql.includes("status, poster_path, published_at, publication_approved_at")
      && sql.includes("'published'")
  ));

  const proCreate = await submitEventForm(client, '/organizations/7/events', eventFormBody);
  assert.equal(proCreate.status, 302, proCreate.text);
  assert.ok(createStatements.some(({ sql }) => sql.includes('INSERT INTO events')));
  assert.ok(createStatements.some(({ sql }) => sql.includes("status, poster_path, published_at, publication_approved_at")));
  assert.ok(!createStatements.some(({ sql }) => sql.includes("INSERT INTO organization_documents")));
  assert.ok(createStatements.some(({ sql }) => sql.includes("INSERT INTO event_approved_proposal_documents")));
  const createInsert = createStatements.find(({ sql }) => sql.includes('INSERT INTO events'));
  assert.ok(!createInsert.sql.includes('proposal_id'));
  const emptyDraftEdit = await submitEventForm(client, '/organizations/7/events/21/update', {
    _csrf: csrfToken,
    eventAction: 'draft',
  });
  assert.equal(emptyDraftEdit.status, 302, emptyDraftEdit.text);
  const partialDraftEdit = await submitEventForm(client, '/organizations/7/events/21/update', {
    _csrf: csrfToken,
    eventAction: 'draft',
    title: 'Resumed draft',
    description: 'Saved progress',
  });
  assert.equal(partialDraftEdit.status, 302, partialDraftEdit.text);
  const draftUpdates = createStatements.filter(({ sql }) =>
    sql.includes('UPDATE events') && sql.includes("status = 'draft'")
  );
  assert.ok(draftUpdates.length >= 2);
  assert.deepEqual(draftUpdates[0].params.slice(0, 5), [null, null, null, null, '']);
  assert.deepEqual(draftUpdates[0].params.slice(5, 7), [null, null]);
  assert.deepEqual(draftUpdates[1].params.slice(0, 5), ['Resumed draft', null, 'Saved progress', null, '']);
  assert.ok(!createStatements.some(({ sql }) => sql.includes('DELETE FROM event_approved_proposal_documents')));
  assert.ok(!draftUpdates.some(({ sql }) => sql.includes("status = 'published'")));
  const proUpdate = await submitEventForm(client, '/organizations/7/events/21/update', {
    ...eventFormBody, title: 'Public Relations Officer-updated event',
  });
  assert.equal(proUpdate.status, 302, proUpdate.text);
  assert.ok(createStatements.some(({ sql }) => sql.includes('UPDATE events SET title') && sql.includes("status = 'published'")));
});

test('organization event submission requires a same-organization active Approved Event Document', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [] });
  mockConnection(t, connection);

  const result = await submitOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    ipAddress: '127.0.0.1',
  });

  test('repository documents remain publishable without redundant proposal-compliance status checks', async (t) => {
    const { connection, statements } = createConnection({
      permissionRows: [],
      eventRows: [{ id: 21, title: 'Student Forum', status: 'draft', organization_name: 'Council' }],
      documentRows: [{
        id: 52,
        stored_filename: 'proposal.pdf',
        original_filename: 'proposal.pdf',
        mime_type: 'application/pdf',
        has_compliance_history: 1,
        has_approved_compliance: 0,
      }],
    });
    mockConnection(t, connection);

    const result = await submitOrganizationEvent({
      organizationId: 7,
      eventId: 21,
      actorId: 33,
      ipAddress: '127.0.0.1',
    });
    assert.equal(result.status, 'published');
    assert.ok(statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
  });

  assert.deepEqual(result, { eventId: 21, status: 'published' });
  const documentQuery = statements.find(({ sql }) => sql.includes('event_approved_proposal_documents'));
  assert.ok(documentQuery.sql.includes('d.organization_id = event_document.organization_id'));
  assert.ok(documentQuery.sql.includes('d.archived_at IS NULL'));
  assert.deepEqual(documentQuery.params, [21, 7]);
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes("UPDATE events SET status = 'published'") && params.includes(21)
  ));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_review_history') && params.includes('published_by_public_relations_officer')
  ));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO audit_logs') && params.includes('organization.event.published')
  ));
});

test('returned events can be resubmitted for publication review', async (t) => {
  const returnedEvent = {
    id: 21,
    title: 'Student Forum',
    status: 'rejected',
    organization_name: 'Council',
  };
  const { connection } = createConnection({ eventRows: [returnedEvent] });
  mockConnection(t, connection);

  assert.deepEqual(
    await submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    { eventId: 21, status: 'published' }
  );
});

test('only the active Public Relations Officer in the event-owning organization can submit publication', async (t) => {
  const deniedCases = [
    { title: 'Secretary position', membershipRows: [{ membership_role: 'officer', position_title: 'Secretary' }] },
    { title: 'missing organization membership', membershipRows: [] },
  ];
  for (const { title, membershipRows } of deniedCases) {
    await t.test(title, async (subtest) => {
      const { connection, statements } = createConnection({ membershipRows });
      mockConnection(subtest, connection);
      await assert.rejects(
        submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
        (error) => error instanceof EventManagementError && error.status === 403
      );
      assert.ok(!statements.some(({ sql }) => sql.includes('SELECT e.id, e.title, e.status')));
      assert.ok(!statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
    });
  }
});

test('direct event publication requests enforce the recorded organization position', async (t) => {
  const statements = [];
  const membershipChecks = [];
  const positionsByOrganization = new Map([
    [7, 'Secretary'],
    [8, 'Secretary'],
  ]);
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_members om')) {
        const positionTitle = positionsByOrganization.get(Number(params[0]));
        return positionTitle ? [[{ position_title: positionTitle }]] : [[]];
      }
      if (sql.includes('SELECT e.id, e.title, e.summary, e.description, e.location')) {
        return [[{
          id: 21,
          title: 'Student Forum',
          summary: 'A student forum.',
          description: 'A detailed forum description.',
          location: 'Academic Hall',
          start_at: '2026-11-10 09:00:00',
          end_at: '2026-11-10 10:00:00',
          status: 'draft',
          organization_name: 'Council',
        }]];
      }
      if (sql.includes('SELECT d.id, d.stored_filename')) {
        return [[{ id: 52, stored_filename: 'proposal.pdf', original_filename: 'proposal.pdf', mime_type: 'application/pdf' }]];
      }
      if (sql.includes('SELECT DISTINCT u.id')) return [[]];
      if (sql.includes('FROM organization_follows f')) return [[]];
      if (sql.includes('INSERT INTO event_review_history')) return [{ insertId: 900 }];
      return [{ affectedRows: 1, insertId: 901 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(fs, 'access', async () => {});
  t.mock.method(fs, 'readFile', async () => Buffer.from('%PDF-1.7\nApproved document'));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('SELECT * FROM organizations WHERE id')) {
      return [[{
        id: Number(params[0]),
        name: Number(params[0]) === 7 ? 'Council' : 'Other Council',
        organization_code: Number(params[0]) === 7 ? 'CSC' : 'SSC',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('SELECT om.*, o.name AS organization_name')) {
      membershipChecks.push(Number(params[0]));
      const positionTitle = positionsByOrganization.get(Number(params[0]));
      return positionTitle
        ? [[{
          organization_id: Number(params[0]),
          user_id: 33,
          membership_status: 'active',
          membership_role: 'officer',
          position_title: positionTitle,
          organization_status: 'active',
        }]]
        : [[]];
    }
    return [{ affectedRows: 1 }];
  });

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'event-publication-csrf-test-secret',
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { maxAge: 60 * 60 * 1000 },
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 33, accountStatus: 'active', roles: [], permissions: [] };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__csrf', (req, res) => res.json({ token: res.locals.csrfToken }));
  app.use('/organizations', organizationWorkspaceRouter);
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const browser = request.agent(app);
  const csrfToken = (await browser.get('/__csrf').expect(200)).body.token;
  const denied = await browser
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, position_title: 'Public Relations Officer', organizationId: 7 });
  assert.equal(denied.status, 403);
  assert.match(denied.body.message, /Public Relations Officer/);
  assert.ok(!statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));

  positionsByOrganization.set(7, 'Public Relations Officer');
  const permitted = await browser
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, position_title: 'Secretary', organizationId: 8 });
  assert.equal(permitted.status, 302);
  const publishedUpdate = statements.find(({ sql }) => sql.includes("UPDATE events SET status = 'published'"));
  assert.deepEqual(publishedUpdate.params, [21, 7]);

  positionsByOrganization.set(8, 'Secretary');
  const crossOrganization = await browser
    .post('/organizations/8/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, position_title: 'Public Relations Officer' });
  assert.equal(crossOrganization.status, 403);
  assert.ok(membershipChecks.includes(8));
  assert.ok(!statements.some(({ sql, params }) =>
    sql.includes("UPDATE events SET status = 'published'") && params.includes(8)
  ));
});

test('missing documents block submission without changing event status', async (t) => {
  const { connection, statements } = createConnection({ documentRows: [] });
  mockConnection(t, connection);
  await assert.rejects(
    submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 409
      && /Approved Event Document/.test(error.message)
  );
  assert.ok(!statements.some(({ sql }) =>
    sql.includes("UPDATE events SET status = 'published'")
  ));
});

test('submission rejects a missing document file and events outside the organization scope', async (t) => {
  const missingFile = createConnection();
  const outsideOrganization = createConnection({ eventRows: [] });
  let connectionIndex = 0;
  t.mock.method(pool, 'getConnection', async () => (
    connectionIndex++ === 0 ? missingFile.connection : outsideOrganization.connection
  ));
  t.mock.method(fs, 'readFile', async () => {
    throw Object.assign(new Error('file not found'), { code: 'ENOENT' });
  });
  await assert.rejects(
    submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 409
      && /Approved Event Document is missing/.test(error.message)
  );
  assert.ok(!missingFile.statements.some(({ sql }) =>
    sql.includes("UPDATE events SET status = 'published'")
  ));

  await assert.rejects(
    submitOrganizationEvent({ organizationId: 8, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 404
  );
  assert.ok(!outsideOrganization.statements.some(({ sql }) =>
    sql.includes('FROM event_approved_proposal_documents')
  ));
});

test('publication review is restricted to active System Administrators with explicit permission', async (t) => {
  const { connection, statements } = createConnection({ reviewerRows: [] });
  mockConnection(t, connection);

  await assert.rejects(
    transitionEventPublication({ eventId: 21, actorId: 33, action: 'approve' }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!statements.some(({ sql }) =>
    sql.includes('SELECT e.id, e.organization_id, e.title, e.status, e.created_by')
  ));
  const permissionQuery = statements.find(({ sql }) => sql.includes("r.name = 'system_admin'"));
  assert.ok(permissionQuery.sql.includes("u.account_status = 'active'"));
  assert.ok(permissionQuery.sql.includes("up.permission_key = 'system.event_publication_review'"));
});

test('publication review marks inaccessible or unsupported proposal documents unavailable', async (t) => {
  const event = {
    id: 21,
    organization_id: 7,
    title: 'Student Forum',
    status: 'pending_approval',
    organization_name: 'Council',
    approved_proposal_document_id: 52,
    approved_proposal_document_stored_filename: 'proposal.pdf',
    approved_proposal_document_mime_type: 'application/pdf',
    approved_proposal_document_file_size: 1024,
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes("r.name = 'system_admin'")) return [[{ id: 33 }]];
    if (sql.includes('FROM events e')) return [[event]];
    if (sql.includes('FROM event_review_history')) return [[]];
    throw new Error(`Unexpected publication review query: ${sql}`);
  });
  t.mock.method(fs, 'access', async () => {
    throw Object.assign(new Error('file not found'), { code: 'ENOENT' });
  });

  const result = await getEventPublicationReview(33, 21);
  assert.equal(result.event.approved_proposal_document_available, false);
  assert.deepEqual(result.history, []);
});

test('publication review disables approval and explains when its supporting document is unavailable', async () => {
  const date = new Date('2026-11-10T09:00:00.000Z');
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'event-publication-detail.ejs'),
    {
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
        start_at: date,
        end_at: date,
        registration_opens_at: null,
        registration_closes_at: null,
        capacity: null,
        waitlist_enabled: false,
        creator_name: 'Reviewer',
        approved_proposal_document_id: null,
        approved_proposal_document_available: false,
      },
      history: [],
      flash: null,
    }
  );

  assert.match(html, /Approve publication<\/button>/);
  assert.match(html, /<button[^>]*disabled[^>]*>Approve publication<\/button>/);
  assert.match(html, /Approval is unavailable until the organization provides an accessible PDF, PNG, or JPEG Approved Event Document/);
});

test('authorized System Administrators can approve and return publication requests with history without proposal approval', async (t) => {
  const approved = createConnection({
    followerRows: [{ user_id: 71, organization_name: 'Council' }],
  });
  mockConnection(t, approved.connection);
  assert.deepEqual(
    await transitionEventPublication({
      eventId: 21,
      actorId: 33,
      action: 'approve',
      ipAddress: '127.0.0.1',
    }),
    { eventId: 21, status: 'published' }
  );
  assert.ok(approved.statements.some(({ sql }) =>
    sql.includes("UPDATE events SET status = 'published'")
  ));
  assert.ok(approved.statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_review_history') && params.includes('publication_approved')
  ));
  assert.ok(approved.statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO notifications') && params.includes('event_publication_approved')
  ));
  assert.ok(approved.statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO notifications') && params.includes('organization_event_published')
  ));

  const followerQueryCount = approved.statements.filter(({ sql }) =>
    sql.includes('FROM organization_follows f')
  ).length;
  const returned = approved;
  await assert.rejects(
    transitionEventPublication({
      eventId: 21,
      actorId: 33,
      action: 'return',
    }),
    (error) => error instanceof EventManagementError && error.status === 400
  );
  assert.deepEqual(
    await transitionEventPublication({
      eventId: 21,
      actorId: 33,
      action: 'return',
      comment: 'Please correct the event date.',
    }),
    { eventId: 21, status: 'rejected' }
  );
  assert.ok(returned.statements.some(({ sql }) =>
    sql.includes("UPDATE events SET status = 'rejected'")
  ));
  assert.ok(returned.statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_review_history') && params.includes('publication_returned')
  ));
  assert.ok(returned.statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO notifications') && params.includes('event_publication_returned')
  ));
  assert.equal(returned.statements.filter(({ sql }) =>
    sql.includes('FROM organization_follows f')
  ).length, followerQueryCount);
});

test('an administrator can return a pending event even when its document is missing', async (t) => {
  const { connection, statements } = createConnection({
    reviewEventRows: [{
      id: 21,
      organization_id: 7,
      title: 'Student Forum',
      status: 'pending_approval',
      created_by: 33,
      organization_name: 'Council',
      document_id: null,
      stored_filename: null,
      mime_type: null,
    }],
  });
  mockConnection(t, connection, false);
  t.mock.method(fs, 'access', async () => {
    throw new Error('The file should not be accessed for return decisions.');
  });

  assert.deepEqual(
    await transitionEventPublication({
      eventId: 21,
      actorId: 33,
      action: 'return',
      comment: 'Attach the missing approved proposal.',
    }),
    { eventId: 21, status: 'rejected' }
  );
  assert.ok(statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'rejected'")));
  assert.ok(!statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
});

test('events without a valid linked document cannot be approved', async (t) => {
  const { connection, statements } = createConnection({
    reviewEventRows: [{
      id: 21,
      organization_id: 7,
      title: 'Student Forum',
      status: 'pending_approval',
      created_by: 33,
      organization_name: 'Council',
      document_id: null,
      stored_filename: null,
      mime_type: null,
    }],
  });
  mockConnection(t, connection);

  await assert.rejects(
    transitionEventPublication({ eventId: 21, actorId: 33, action: 'approve' }),
    (error) => error instanceof EventManagementError && error.status === 409
  );
  assert.ok(!statements.some(({ sql }) =>
    sql.includes("UPDATE events SET status = 'published'")
  ));
});

test('student-facing publications require a current Approved Event Document; proposals are optional', () => {
  assert.match(EVENT_PUBLICATION_VISIBILITY_CONDITION, /approved_document\.archived_at IS NULL/);
  assert.doesNotMatch(EVENT_PUBLICATION_VISIBILITY_CONDITION, /accepted_compliance|linked_compliance/);
  assert.match(EVENT_PUBLICATION_VISIBILITY_CONDITION, /event_document\.organization_id = e\.organization_id/);
  assert.doesNotMatch(EVENT_PUBLICATION_VISIBILITY_CONDITION, /supporting_proposal|proposal_review_history/);
});

test('student event queries apply the publication visibility predicate', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    return [[]];
  });

  assert.equal(await getActivityById(21), null);
  await getPublishedActivities();
  assert.ok(queries.length >= 5);
  assert.ok(queries.every((sql) => sql.includes(EVENT_PUBLICATION_VISIBILITY_CONDITION)));
});

test('student dashboard registered-event counts include newly reviewed publications', async (t) => {
  let query = '';
  t.mock.method(pool, 'execute', async (sql, params) => {
    query = sql;
    assert.deepEqual(params, [42]);
    return [[{ count: 3 }]];
  });

  assert.equal(await getUpcomingRegisteredActivityCount(42), 3);
  assert.ok(query.includes(EVENT_PUBLICATION_VISIBILITY_CONDITION));
});

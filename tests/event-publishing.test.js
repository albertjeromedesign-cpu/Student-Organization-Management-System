const assert = require('node:assert/strict');
const ejs = require('ejs');
const express = require('express');
const fsSync = require('node:fs');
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
  deleteOrganizationEvent,
  getOrganizationEvent,
  getOrganizationEventFilterOptions,
  listOrganizationEvents,
  saveOrganizationEvent,
  saveOrganizationEventDraft,
  submitOrganizationEvent,
} = require('../services/organization-events.service');
const {
  getActivityById,
  getPublishedActivities,
  getUpcomingRegisteredActivityCount,
} = require('../services/activity.service');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { getOrganizationDetailsById } = require('../services/organization.service');

function createConnection({
  membershipRows = [{ id: 15, membership_role: 'officer', position_title: 'Public Relations Officer' }],
  currentYearRows = [{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }],
  currentYearRowsByOrganization = null,
  yearAssignmentRows = null,
  permissionRows = [{ id: 1 }],
  reviewerRows = [],
  systemAdminRows = [],
  activeOrganizationRows = [{ id: 7 }],
  eventRows = [{
    id: 21,
    academic_year_id: 2026,
    title: 'Student Forum',
    description: 'A detailed forum description.',
    location: 'Academic Hall',
    start_at: '2026-11-10 09:00:00',
    end_at: '2026-11-10 10:00:00',
    status: 'draft',
    organization_name: 'Council',
  }],
  editableEventRows = null,
  draftRows = [{ id: 21, academic_year_id: 2026, status: 'draft', poster_path: null }],
  deletableEventRows = [{ id: 21, status: 'draft', academic_year_id: 2026 }],
  documentRows = [{ id: 52, stored_filename: 'proposal.pdf', original_filename: 'proposal.pdf', mime_type: 'application/pdf' }],
  selectedDocumentRows = [{ id: 52 }],
  reviewEventRows = [{
    id: 21,
    organization_id: 7,
    academic_year_id: 2026,
    title: 'Student Forum',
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
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [currentYearRowsByOrganization
          ? currentYearRowsByOrganization[Number(params[0])] || []
          : currentYearRows];
      }
      if (sql.includes('FROM organization_year_members m')) {
        const rows = yearAssignmentRows === null
          ? (membershipRows[0]?.position_title
            ? [{
              id: 1,
              position_id: 3,
              position_title: membershipRows[0].position_title,
              membership_role: membershipRows[0].membership_role || 'officer',
              position_is_active: 1,
            }]
            : [])
          : yearAssignmentRows;
        return [rows.map((row) => ({
          membership_role: membershipRows[0]?.membership_role || 'officer',
          ...row,
        }))];
      }
      if (sql.includes('FROM organization_year_catalog') && !sql.includes('organization_year_catalog oy')) {
        return [[{ academic_year_id: params[1] }]];
      }
      if (sql.includes('FROM organization_members om')) return [membershipRows];
      if (sql.includes('FROM organization_permission_grants')) {
        const rows = typeof permissionRows === 'function' ? permissionRows(params[1]) : permissionRows;
        return [rows.map((row) => row.permission_key
          ? row
          : { permission_key: params[1], effect: 'allow', expires_at: null })];
      }
      if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
      if (sql.includes('SELECT id FROM organization_documents')) return [selectedDocumentRows];
      if (sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.status, e.poster_path')) {
        const rows = editableEventRows === null
          ? [{ id: params[0], organization_id: params[1], academic_year_id: 2026, status: draftRows[0]?.status || 'draft', poster_path: draftRows[0]?.poster_path || null }]
          : (typeof editableEventRows === 'function' ? editableEventRows(params) : editableEventRows);
        return [rows.map((row) => ({ academic_year_id: 2026, ...row }))];
      }
      if (sql.includes('SELECT 1') && sql.includes("r.name = 'system_admin'")) return [systemAdminRows];
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
        return [activeOrganizationRows];
      }
      if (sql.includes("r.name = 'system_admin'")) return [reviewerRows];
      if (sql.includes('COALESCE(NULLIF(e.description, \'\'), e.summary) AS description')) {
        return [eventRows.map((row) => ({
          academic_year_id: 2026,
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
      if (sql.includes('SELECT id, status, academic_year_id FROM events')) {
        return [deletableEventRows.map((row) => ({ academic_year_id: 2026, ...row }))];
      }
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
      if (sql.includes('COALESCE(NULLIF(e.description, \'\'), e.summary) AS description')) {
        return [reviewEventRows.map((row) => ({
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

function mockListingConnection(t) {
  const connection = {
    execute: (sql, ...args) => sql.includes('information_schema.COLUMNS')
      ? Promise.resolve([[{ database_name: 'test', events_object_type: 'BASE TABLE' }]])
      : pool.execute(sql, ...args),
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(console, 'info', () => {});
  return connection;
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
  description: 'A detailed forum description.',
  location: 'Academic Hall',
  category: 'Academic',
  startAt: '2026-11-10T09:00:00',
  endAt: '2026-11-10T10:00:00',
  registrationOpensAt: null,
  registrationClosesAt: null,
  capacity: null,
};

test('event creation and editing require explicit action and view grants plus active organization assignment', async (t) => {
  for (const [action, eventId] of [['create', null], ['edit', 21]]) {
    await t.test(`${action} is allowed for the assigned position across organization IDs`, async (subtest) => {
      const { connection, statements } = createConnection();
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
        assert.equal(insert.params[1], 2026);
      }
      const grantedKeys = statements
        .filter(({ sql }) => sql.includes('FROM organization_permission_grants'))
        .map(({ params }) => params[1]);
      assert.deepEqual(grantedKeys, [
        'organization.event_view',
        action === 'create' ? 'organization.event_create' : 'organization.event_edit',
      ]);
    });
  }
});

test('event actions are denied when the action grant is present but event view is missing', async (t) => {
  const { connection, statements } = createConnection({ permissionRows: [] });
  mockConnection(t, connection, false);

  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 403,
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));
  assert.deepEqual(
    statements.filter(({ sql }) => sql.includes('FROM organization_permission_grants')).map(({ params }) => params[1]),
    ['organization.event_view'],
  );
});

test('event creation, editing, and deletion require their own action grants beyond event view', async (t) => {
  const permissions = (key) => key === 'organization.event_view' ? [{ id: 1 }] : [];
  const create = createConnection({ permissionRows: permissions });
  mockConnection(t, create.connection, false);
  await assert.rejects(
    saveOrganizationEvent({ organizationId: 7, actorId: 33, values: validEventValues }),
    (error) => error instanceof EventManagementError && error.status === 403,
  );
  assert.deepEqual(
    create.statements.filter(({ sql }) => sql.includes('FROM organization_permission_grants')).map(({ params }) => params[1]),
    ['organization.event_view', 'organization.event_create'],
  );

  const edit = createConnection({
    permissionRows: permissions,
    draftRows: [{ id: 21, status: 'draft', poster_path: null }],
  });
  mockConnection(t, edit.connection, false);
  await assert.rejects(
    saveOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33, values: validEventValues }),
    (error) => error instanceof EventManagementError && error.status === 403,
  );
  assert.deepEqual(
    edit.statements.filter(({ sql }) => sql.includes('FROM organization_permission_grants')).map(({ params }) => params[1]),
    ['organization.event_view', 'organization.event_edit'],
  );
  assert.ok(!edit.statements.some(({ sql }) => sql.includes('UPDATE events')));

  const deletion = createConnection({ permissionRows: permissions });
  mockConnection(t, deletion.connection, false);
  await assert.rejects(
    deleteOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError && error.status === 403,
  );
  assert.ok(!deletion.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
});

test('collaborating organization editors update the shared event without changing its primary-owned relationships', async (t) => {
  await t.test('published event', async (subtest) => {
    const { connection, statements } = createConnection({
      currentYearRowsByOrganization: {
        7: [{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }],
        9: [{ id: 2027, name: '2027-2028', start_year: 2027, end_year: 2028 }],
      },
      editableEventRows: [{ id: 21, organization_id: 7, academic_year_id: 2027, status: 'published', poster_path: null }],
      documentRows: [{
        id: 52,
        stored_filename: 'proposal.pdf',
        original_filename: 'proposal.pdf',
        mime_type: 'application/pdf',
      }],
    });
    mockConnection(subtest, connection);

    const result = await saveOrganizationEvent({
      organizationId: 9,
      eventId: 21,
      actorId: 33,
      values: validEventValues,
    });

    assert.equal(result.eventId, 21);
    const update = statements.find(({ sql }) => sql.includes('UPDATE events SET title'));
    assert.deepEqual(update.params.slice(-2), [21, 7]);
    assert.ok(!statements.some(({ sql }) =>
      sql.includes('DELETE FROM event_collaborators')
      || sql.includes('INSERT INTO event_collaborators')
      || sql.includes('INSERT INTO event_approved_proposal_documents')
    ));
    const history = statements.find(({ sql }) => sql.includes('INSERT INTO event_review_history'));
    assert.equal(history.params[1], 7);
    const activeYearLookups = statements
      .filter(({ sql }) => sql.includes('FROM organization_year_catalog oy'))
      .map(({ params }) => Number(params[0]));
    assert.ok(activeYearLookups.includes(9));
    assert.ok(!activeYearLookups.includes(7));
  });

  await t.test('draft event', async (subtest) => {
    const { connection, statements } = createConnection({
      currentYearRowsByOrganization: {
        7: [{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }],
        9: [{ id: 2027, name: '2027-2028', start_year: 2027, end_year: 2028 }],
      },
      editableEventRows: [{ id: 21, organization_id: 7, academic_year_id: 2027, status: 'draft', poster_path: null }],
    });
    mockConnection(subtest, connection, false);

    const result = await saveOrganizationEventDraft({
      organizationId: 9,
      eventId: 21,
      actorId: 33,
      values: validEventValues,
    });

    assert.equal(result.eventId, 21);
    const update = statements.find(({ sql }) => sql.includes('UPDATE events'));
    assert.deepEqual(update.params.slice(-2), [21, 7]);
    assert.ok(!statements.some(({ sql }) =>
      sql.includes('DELETE FROM event_collaborators')
      || sql.includes('INSERT INTO event_collaborators')
      || sql.includes('INSERT INTO event_approved_proposal_documents')
    ));
    const activeYearLookups = statements
      .filter(({ sql }) => sql.includes('FROM organization_year_catalog oy'))
      .map(({ params }) => Number(params[0]));
    assert.ok(activeYearLookups.includes(9));
    assert.ok(!activeYearLookups.includes(7));
  });
});

test('collaborative draft saves and published updates reject different or unassigned workspace years', async (t) => {
  for (const [yearLabel, academicYearId] of [
    ['previous year', 2026],
    ['different year', 2028],
    ['unassigned year', null],
  ]) {
    for (const [operation, status, save] of [
      ['draft save', 'draft', saveOrganizationEventDraft],
      ['published update', 'published', saveOrganizationEvent],
    ]) {
      await t.test(`${operation} rejects ${yearLabel}`, async (subtest) => {
        const { connection, statements } = createConnection({
          currentYearRowsByOrganization: {
            7: [{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }],
            9: [{ id: 2027, name: '2027-2028', start_year: 2027, end_year: 2028 }],
          },
          editableEventRows: [{
            id: 21,
            organization_id: 7,
            academic_year_id: academicYearId,
            status,
            poster_path: null,
          }],
        });
        mockConnection(subtest, connection, false);

        await assert.rejects(
          save({
            organizationId: 9,
            eventId: 21,
            actorId: 33,
            values: validEventValues,
          }),
          (error) => error.status === 403
            && error.message === 'Only resources assigned to the current academic year can be changed by organization members.'
        );
        assert.ok(!statements.some(({ sql }) => sql.includes('UPDATE events')));
      });
    }
  }
});

test('an unrelated organization cannot update a shared event', async (t) => {
  const { connection, statements } = createConnection({ editableEventRows: [] });
  mockConnection(t, connection, false);

  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 11,
      eventId: 21,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 404
  );
  assert.ok(!statements.some(({ sql }) =>
    sql.includes('UPDATE events SET title')
    || sql.includes('DELETE FROM event_collaborators')
    || sql.includes('INSERT INTO event_collaborators')
  ));
});

test('collaborating organization can retrieve the same event with both organizations', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT o.id, o.name, o.logo_path')) {
      return [[{
        id: 9,
        name: 'Partner Organization',
        logo_path: '/uploads/partner.svg',
      }]];
    }
    if (sql.includes('FROM event_review_history h')) return [[]];
    if (sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.created_by')) {
      return [[{
        id: 21,
        organization_id: 7,
        academic_year_id: 2026,
        academic_year_name: '2026-2027',
        title: 'Student Forum',
        status: 'published',
        event_organization_name: 'Primary Organization',
        event_organization_logo_path: '/uploads/primary.svg',
      }]];
    }
    return [[]];
  });

  const result = await getOrganizationEvent(9, 21);
  assert.equal(result.event.organization_id, 7);
  assert.equal(result.event.academic_year_name, '2026-2027');
  assert.equal(result.collaborators[0].name, 'Partner Organization');
  const detailQuery = queries.find(({ sql }) => sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.created_by'));
  assert.match(detailQuery.sql, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  assert.match(detailQuery.sql, /organization_year_catalog event_year_scope/);
  assert.match(detailQuery.sql, /organization_academic_years event_academic_year/);
  assert.deepEqual(detailQuery.params, [21, 9, 9]);
});

test('public event detail retrieves every collaborating organization and profile image', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM event_collaborators ec')) {
      return [[{
        event_id: 21,
        id: 9,
        name: 'Partner Organization',
        logo_path: '/uploads/partner.svg',
      }]];
    }
    if (sql.includes('WHERE e.id = ?')) {
      return [[{
        id: 21,
        organization_id: 7,
        title: 'Student Forum',
        start_at: new Date('2026-11-10T09:00:00Z'),
        end_at: new Date('2026-11-10T10:00:00Z'),
        organization_name: 'Primary Organization',
        organization_logo_path: '/uploads/primary.svg',
        registered_count: 0,
        registration_required: 1,
      }]];
    }
    return [[]];
  });

  const event = await getActivityById(21);
  assert.deepEqual(event.participatingOrganizations.map((organization) => organization.name), [
    'Primary Organization',
    'Partner Organization',
  ]);
  assert.equal(event.participatingOrganizations[1].logo_path, '/uploads/partner.svg');
});

test('saving an event draft does not require a supporting document or publish the event', async (t) => {
  const { connection, statements } = createConnection();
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
  assert.ok(insert.sql.includes("'draft', ?, NULL"));
  assert.equal(insert.params[1], 2026);
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO event_approved_proposal_documents')));
  assert.ok(!statements.some(({ sql }) => sql.includes('publication_approved_at = CURRENT_TIMESTAMP')));
  assert.ok(!statements.some(({ sql }) => sql.includes('FROM organization_follows f')));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO event_review_history') && params.includes('draft_saved')
  ));
});

test('active System Admin can create current-year events and manage historical events without membership', async (t) => {
  const systemAdminRows = [{ 1: 1 }];
  const historicalValues = {
    ...validEventValues,
    academicYearId: '2023',
    startAt: '2023-02-15T09:00:00',
    endAt: '2023-02-15T10:00:00',
  };
  const rejectedCreate = createConnection({ systemAdminRows });
  mockConnection(t, rejectedCreate.connection, false);
  await assert.rejects(
    saveOrganizationEventDraft({
      organizationId: 7,
      actorId: 50,
      values: historicalValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!rejectedCreate.statements.some(({ sql }) => sql.includes('INSERT INTO events')));

  const create = createConnection({ systemAdminRows });
  mockConnection(t, create.connection, false);
  const created = await saveOrganizationEventDraft({
    organizationId: 7,
    actorId: 50,
    values: { ...historicalValues, academicYearId: '2026' },
  });
  assert.equal(created.eventId, 901);
  const createdEvent = create.statements.find(({ sql }) => sql.includes('INSERT INTO events'));
  assert.ok(createdEvent);
  assert.equal(createdEvent.params[1], 2026);
  assert.equal(create.statements.some(({ sql }) => sql.includes('FROM organization_members om')), false);
  assert.equal(create.statements.some(({ sql }) => sql.includes('organization_year_catalog')), true);
  assert.equal(create.statements.some(({ sql }) => sql.includes('organization_year_members')), false);

  const edit = createConnection({
    systemAdminRows,
    editableEventRows: [{ id: 21, organization_id: 7, academic_year_id: 2023, status: 'draft', poster_path: null }],
  });
  mockConnection(t, edit.connection, false);
  await saveOrganizationEventDraft({
    organizationId: 7,
    eventId: 21,
    actorId: 50,
    values: historicalValues,
  });
  assert.ok(edit.statements.some(({ sql }) => sql.includes('UPDATE events') && sql.includes('SET title')));
  assert.equal(edit.statements.some(({ sql }) => sql.includes('FROM organization_members om')), false);

  const deletion = createConnection({
    systemAdminRows,
    deletableEventRows: [{ id: 21, academic_year_id: 2023, status: 'cancelled' }],
  });
  mockConnection(t, deletion.connection, false);
  await deleteOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 50,
  });
  assert.ok(deletion.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
  assert.equal(deletion.statements.some(({ sql }) => /DELETE FROM events\b/.test(sql)), false);
  assert.equal(deletion.statements.some(({ sql }) => sql.includes('FROM organization_members om')), false);
});

test('empty and partial drafts persist without applying publish-required fields', async (t) => {
  for (const [name, values, expected] of [
    ['empty', {
      title: '', description: '', location: '', category: '',
      startAt: '', endAt: '', registrationOpensAt: '', registrationClosesAt: '',
      capacity: null,
    }, [null, null, null, '', null]],
    ['partial', {
      title: 'Planning session', description: 'Initial notes', location: '',
      category: '', startAt: '', endAt: '', registrationOpensAt: '',
      registrationClosesAt: '', capacity: null,
    }, ['Planning session', 'Initial notes', null, '', null]],
  ]) {
    await t.test(`${name} draft is stored as draft data`, async (subtest) => {
      const { connection, statements } = createConnection();
      mockConnection(subtest, connection, false);
      await saveOrganizationEventDraft({ organizationId: 7, actorId: 33, values });
      const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
      assert.ok(insert);
      assert.doesNotMatch(insert.sql, /\bsummary\b/i);
      assert.equal(insert.params[3], expected[0]);
      assert.equal(insert.params[5], expected[1]);
      assert.equal(insert.params[6], expected[2]);
      assert.equal(insert.params[7], expected[3]);
      assert.equal(insert.params[8], expected[4]);
      assert.ok(insert.sql.includes("'draft'"));
      assert.ok(!statements.some(({ sql }) => sql.includes("'published'")));
    });
  }
});

test('publishing rejects incomplete event details before changing event status', async (t) => {
  const { connection, statements } = createConnection({
    eventRows: [{
      id: 21, title: null, description: null, location: null,
      start_at: null, end_at: null, status: 'draft', organization_name: 'Council',
    }],
  });
  mockConnection(t, connection, false);
  await assert.rejects(
    submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventManagementError
      && error.status === 400
      && /event title, event description, venue, valid start date and time, valid end date and time/i.test(error.message)
  );
  assert.ok(!statements.some(({ sql }) => sql.includes("UPDATE events SET status = 'published'")));
});

test('saving a draft preserves a selected repository document reference', async (t) => {
  const { connection, statements } = createConnection();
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
  const { connection, statements } = createConnection({ draftRows: [{ id: 21, status: 'draft', poster_path: null }] });
  mockConnection(t, connection, false);
  await saveOrganizationEventDraft({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    values: {
      ...validEventValues,
      title: 'Updated draft',
      description: '',
      location: '',
      startAt: '',
      endAt: '',
    },
  });
  const update = statements.find(({ sql }) => sql.includes('UPDATE events') && sql.includes("status = 'draft'"));
  assert.ok(update);
  assert.deepEqual(update.params.slice(0, 5), ['Updated draft', null, null, 'Academic', null]);
  assert.deepEqual(update.params.slice(5, 7), [null, null]);
  assert.ok(!statements.some(({ sql }) => sql.includes('DELETE FROM event_approved_proposal_documents')));
  assert.ok(!statements.some(({ sql }) => sql.includes('DELETE FROM organization_documents')));
});

test('an active assigned member with explicit permission can save drafts regardless of position name', async (t) => {
  const authorized = createConnection({
    membershipRows: [{ id: 15, membership_role: 'officer', position_title: 'Secretary' }],
  });
  mockConnection(t, authorized.connection, false);
  await saveOrganizationEventDraft({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    values: validEventValues,
  });
  assert.ok(authorized.statements.some(({ sql }) =>
    sql.includes('UPDATE events') && sql.includes('SET title')
  ));

  const published = createConnection({
    permissionRows: [{ id: 1 }],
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

test('cancelled events can be soft-deleted through the existing permission and audit flow', async (t) => {
  const { connection, statements } = createConnection({
    deletableEventRows: [{ id: 21, status: 'cancelled' }],
  });
  mockConnection(t, connection, false);

  await deleteOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    ipAddress: '127.0.0.1',
  });

  const deletion = statements.find(({ sql }) => sql.includes('UPDATE events SET deleted_at'));
  assert.deepEqual(deletion.params, [21, 7]);
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO audit_logs') && params.includes('organization.event.deleted')
  ));
  assert.ok(!statements.some(({ sql }) => /DELETE FROM organization_documents/.test(sql)));
});

test('organization members cannot delete a cancelled event from a different Academic Year', async (t) => {
  const { connection, statements } = createConnection({
    currentYearRows: [{ id: 2027, name: '2027-2028', start_year: 2027, end_year: 2028 }],
    deletableEventRows: [{ id: 21, status: 'cancelled', academic_year_id: 2026 }],
  });
  mockConnection(t, connection, false);

  await assert.rejects(
    deleteOrganizationEvent({
      organizationId: 7,
      eventId: 21,
      actorId: 33,
    }),
    (error) => error.status === 403
      && error.message === 'Only resources assigned to the current academic year can be changed by organization members.'
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
});

test('explicit event-delete permission allows any active assigned organization member to delete drafts', async (t) => {
  for (const membership of [
    { id: 15, membership_role: 'president', position_title: 'Governor' },
    { id: 15, membership_role: 'officer', position_title: 'Secretary' },
    { id: 15, membership_role: 'member', position_title: 'Auditor' },
  ]) {
    await t.test(`${membership.position_title} is authorized by explicit permission`, async (subtest) => {
      const authorized = createConnection({
        membershipRows: [membership],
        permissionRows: [{ id: 1 }],
      });
      mockConnection(subtest, authorized.connection, false);
      await deleteOrganizationEvent({
        organizationId: 7,
        eventId: 21,
        actorId: 33,
      });
      assert.ok(authorized.statements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
    });
  }
});

test('deletion continues to refuse statuses other than draft or cancelled', async (t) => {
  for (const status of ['rejected', 'published', 'pending_approval', 'approved', 'completed']) {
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

test('event deletion rejects actors without organization membership and events outside the current organization', async (t) => {
  const unauthorized = createConnection({
    membershipRows: [{ membership_role: 'member', position_title: null }],
    deletableEventRows: [{ id: 21, status: 'cancelled' }],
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
  const scopedLookup = otherOrganization.statements.find(({ sql }) => sql.includes('SELECT id, status, academic_year_id FROM events'));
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
    permissionRows: [{ id: 1 }],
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

test('valid event creation publishes with attendance enabled or disabled, independently of registration', async (t) => {
  const { validatedEvent } = require('../controllers/organization-events.controller');
  const scenarios = [
    { attendance: false, registration: false },
    { attendance: true, registration: false },
    { attendance: false, registration: true },
    { attendance: true, registration: true },
  ];

  for (const scenario of scenarios) {
    await t.test(
      `attendance ${scenario.attendance ? 'enabled' : 'disabled'}, registration ${scenario.registration ? 'required' : 'not required'}`,
      async (subtest) => {
        const formValues = {
          title: 'Student Forum',
          description: 'A detailed forum description.',
          proposedLocation: 'Academic Hall',
          category: 'Academic',
          proposedStartAt: '2026-11-10T09:00',
          proposedEndAt: '2026-11-10T10:00',
          registrationOpensAt: scenario.registration ? '2026-11-01T09:00' : '',
          registrationClosesAt: scenario.registration ? '2026-11-09T17:00' : '',
          capacity: '',
          attendanceEnabled: scenario.attendance ? '1' : '',
          attendanceEnabledDefault: '0',
          attendanceFrequency: 'once_per_event',
        };
        const validation = validatedEvent(formValues);
        assert.equal(validation.isValid, true, JSON.stringify(validation.errors));

        const { connection, statements } = createConnection();
        mockConnection(subtest, connection);
        const result = await saveOrganizationEvent({
          organizationId: 7,
          actorId: 33,
          values: validation.values,
          approvedEventDocumentId: '52',
        });

        const insert = statements.find(({ sql }) => sql.includes('INSERT INTO events'));
        assert.equal(result.eventId, 901);
        assert.match(insert.sql, /'published'/);
        assert.equal(insert.params[13], scenario.registration ? 1 : 0);
        assert.equal(insert.params[14], scenario.attendance ? 1 : 0);
        assert.equal(insert.params[15], 'once_per_event');
        assert.equal(insert.params[12], null);
      }
    );
  }
});

test('event edits preserve the enabled attendance setting and persist an explicit disable', async (t) => {
  const { validatedEvent } = require('../controllers/organization-events.controller');
  for (const attendanceEnabled of [true, false]) {
    await t.test(attendanceEnabled ? 'unrelated edit keeps attendance enabled' : 'unchecked edit disables attendance', async (subtest) => {
      const { connection, statements } = createConnection({
        editableEventRows: [{
          id: 21,
          organization_id: 7,
          academic_year_id: 2026,
          status: 'published',
          poster_path: null,
          attendance_enabled: 1,
          attendance_frequency: 'once_per_event',
          start_at: '2026-11-10 09:00:00',
          end_at: '2026-11-10 10:00:00',
        }],
      });
      mockConnection(subtest, connection);

      const validation = validatedEvent({
        title: 'Student Forum',
        description: 'A detailed forum description.',
        proposedLocation: 'Academic Hall',
        category: 'Academic',
        proposedStartAt: '2026-11-10T09:00',
        proposedEndAt: '2026-11-10T10:00',
        registrationOpensAt: '',
        registrationClosesAt: '',
        capacity: '',
        attendanceEnabled: attendanceEnabled ? '1' : undefined,
        attendanceEnabledDefault: '0',
        attendanceFrequency: 'once_per_event',
      });

      await saveOrganizationEvent({
        organizationId: 7,
        eventId: 21,
        actorId: 33,
        values: validation.values,
        approvedEventDocumentId: '52',
      });

      const update = statements.find(({ sql }) => sql.includes('UPDATE events SET title'));
      assert.equal(update.params[10], attendanceEnabled ? 1 : 0);
    });
  }
});

test('invalid required event details still prevent publication', async (t) => {
  const { validatedEvent } = require('../controllers/organization-events.controller');
  const validation = validatedEvent({
    title: 'Student Forum',
    description: '',
    proposedLocation: 'Academic Hall',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T10:00',
    registrationOpensAt: '',
    registrationClosesAt: '',
    capacity: '',
    attendanceEnabled: '',
    attendanceFrequency: 'once_per_event',
  });
  assert.equal(validation.isValid, false);
  assert.equal(validation.errors.description, 'This field is required.');

  const { connection, statements } = createConnection();
  mockConnection(t, connection);
  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validation.values,
      approvedEventDocumentId: '52',
    }),
    (error) => error instanceof EventManagementError && error.status === 400
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));
});

test('event creation denies unauthorized actors and rejects a different academic year', async (t) => {
  const { validatedEvent } = require('../controllers/organization-events.controller');
  const validFormValues = {
    title: 'Student Forum',
    description: 'A detailed forum description.',
    proposedLocation: 'Academic Hall',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T10:00',
    registrationOpensAt: '',
    registrationClosesAt: '',
    capacity: '',
    attendanceEnabled: '',
    attendanceFrequency: 'once_per_event',
  };
  const validation = validatedEvent(validFormValues);
  assert.equal(validation.isValid, true);

  const unauthorized = createConnection({ permissionRows: [] });
  mockConnection(t, unauthorized.connection);
  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validation.values,
      approvedEventDocumentId: '52',
    }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!unauthorized.statements.some(({ sql }) => sql.includes('INSERT INTO events')));

  const wrongAcademicYear = createConnection();
  mockConnection(t, wrongAcademicYear.connection);
  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: { ...validation.values, academicYearId: '2025' },
      approvedEventDocumentId: '52',
    }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!wrongAcademicYear.statements.some(({ sql }) => sql.includes('INSERT INTO events')));
});

test('editing an already published event does not notify its followers again', async (t) => {
  const { connection, statements } = createConnection({
    permissionRows: [{ id: 1 }],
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
      academic_year_id: 2026,
      title: 'Student Forum',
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
  const { connection, statements } = createConnection();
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
  const { connection, statements } = createConnection({ selectedDocumentRows: [] });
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
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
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
  mockListingConnection(t);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    query = sql;
    params = values;
    return [[{ id: 22, status: 'draft', organization_id: 7 }]];
  });

  const events = await listOrganizationEvents(7, '2026-11');
  assert.equal(events[0].status, 'draft');
  assert.ok(query.includes('e.organization_id = ?'));
  assert.ok(query.includes("COALESCE(NULLIF(e.description, ''), e.summary) AS description"));
  assert.ok(query.includes('e.registration_opens_at, e.registration_closes_at, e.capacity'));
  assert.match(query, /COALESCE\(event_year_scope\.display_name, event_academic_year\.name\) AS academic_year_name/);
  assert.match(query, /LEFT JOIN organization_year_catalog event_year_scope[\s\S]*event_year_scope\.organization_id = e\.organization_id[\s\S]*event_year_scope\.academic_year_id = e\.academic_year_id/);
  assert.match(query, /LEFT JOIN organization_academic_years event_academic_year[\s\S]*event_academic_year\.id = e\.academic_year_id/);
  assert.match(query, /CASE WHEN \(e\.registration_opens_at IS NOT NULL AND e\.registration_closes_at IS NOT NULL\) THEN 1 ELSE 0 END AS registration_required/);
  assert.ok(query.includes("e.status = 'draft' AND e.start_at >= ? AND e.start_at < ?"));
  assert.ok(query.includes('e.start_at < ? AND e.end_at > ?'));
  assert.doesNotMatch(query, /e\.status\s*=\s*'published'/);
  assert.deepEqual(params, [
    7,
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
  mockListingConnection(t);
  t.mock.method(pool, 'execute', async (sql, values) => {
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    query = sql;
    params = values;
    return [[{ id: 23, status: 'draft', organization_id: 7 }]];
  });

  const drafts = await listOrganizationEvents(7, null, 'draft');
  assert.equal(drafts[0].status, 'draft');
  assert.match(query, /e\.organization_id = \?[\s\S]*e\.status = 'draft'/);
  assert.doesNotMatch(query, /LIMIT/i);
  assert.deepEqual(params, [7, 7]);

  await listOrganizationEvents(7);
  assert.doesNotMatch(query, /e\.status\s*(?:=|<>)/);
  assert.doesNotMatch(query, /LIMIT/i);
  assert.deepEqual(params, [7, 7]);
});

test('organization event listing runs its temporary diagnostic and event SELECT on one connection', async (t) => {
  const calls = [];
  let released = false;
  const diagnostic = {
    database_name: 'orbit',
    current_user: 'app@%',
    hostname: 'mysql-1',
    port: 3306,
    connection_id: 42,
    has_academic_year_id: 1,
    events_object_type: 'BASE TABLE',
  };
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('information_schema.COLUMNS')) return [[diagnostic]];
      return [[]];
    },
    release() {
      released = true;
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const diagnosticLogs = [];
  t.mock.method(console, 'info', (...args) => diagnosticLogs.push(args));

  const events = await listOrganizationEvents(7);

  assert.deepEqual(events, []);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /DATABASE\(\).*CURRENT_USER\(\).*@@hostname.*@@port.*CONNECTION_ID\(\)/s);
  assert.match(calls[0].sql, /information_schema\.COLUMNS[\s\S]*academic_year_id/);
  assert.match(calls[0].sql, /TABLE_TYPE[\s\S]*information_schema\.TABLES/);
  assert.match(calls[1].sql, /SELECT e\.id, e\.organization_id, e\.academic_year_id/);
  assert.deepEqual(calls[1].params, [7, 7]);
  assert.deepEqual(diagnosticLogs, [['[organization-events-diagnostic]', diagnostic]]);
  assert.equal(released, true);
});

test('organization event listing proceeds when its temporary diagnostic query fails', async (t) => {
  const calls = [];
  let released = false;
  const diagnosticError = Object.assign(new Error('Metadata access denied'), {
    code: 'ER_ACCESS_DENIED_ERROR',
  });
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('information_schema.COLUMNS')) throw diagnosticError;
      return [[]];
    },
    release() {
      released = true;
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const errorLogs = [];
  t.mock.method(console, 'error', (...args) => errorLogs.push(args));
  t.mock.method(console, 'info', () => {});

  const events = await listOrganizationEvents(7);

  assert.deepEqual(events, []);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /information_schema\.COLUMNS/);
  assert.match(calls[1].sql, /SELECT e\.id, e\.organization_id, e\.academic_year_id/);
  assert.deepEqual(calls[1].params, [7, 7]);
  assert.deepEqual(errorLogs, [[
    '[organization-events-diagnostic] Diagnostic query failed:',
    { code: 'ER_ACCESS_DENIED_ERROR', message: 'Metadata access denied' },
  ]]);
  assert.equal(released, true);
});

test('organization event listing logs only SQL error details and releases its connection on failure', async (t) => {
  const calls = [];
  let released = false;
  const sqlError = Object.assign(new Error("Unknown column 'e.academic_year_id'"), {
    code: 'ER_BAD_FIELD_ERROR',
  });
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('information_schema.COLUMNS')) return [[{ database_name: 'orbit' }]];
      throw sqlError;
    },
    release() {
      released = true;
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const diagnosticLogs = [];
  t.mock.method(console, 'info', (...args) => diagnosticLogs.push(args));
  const errorLogs = [];
  t.mock.method(console, 'error', (...args) => errorLogs.push(args));

  await assert.rejects(listOrganizationEvents(7), (error) => error === sqlError);

  assert.equal(calls.length, 2);
  assert.deepEqual(diagnosticLogs, [['[organization-events-diagnostic]', { database_name: 'orbit' }]]);
  assert.deepEqual(errorLogs, [[
    '[organization-events-diagnostic] Event SELECT failed:',
    { code: 'ER_BAD_FIELD_ERROR', message: "Unknown column 'e.academic_year_id'" },
  ]]);
  assert.equal(released, true);
});

test('organization event listing paginates filtered results by five and clamps invalid pages', async (t) => {
  let totalCount = 12;
  const queries = [];
  mockListingConnection(t);
  const allEvents = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    organization_id: 7,
    title: `Event ${index + 1}`,
  }));
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: totalCount }]];
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    if (sql.includes('LIMIT ? OFFSET ?')) {
      const [limit, offset] = params.slice(-2);
      return [allEvents.slice(0, totalCount).slice(offset, offset + limit)];
    }
    return [[]];
  });

  const pageTwo = await listOrganizationEvents(7, null, null, { page: '2' });
  assert.equal(pageTwo.totalCount, 12);
  assert.equal(pageTwo.totalPages, 3);
  assert.equal(pageTwo.page, 2);
  assert.deepEqual(pageTwo.events.map((event) => event.id), [6, 7, 8, 9, 10]);

  const listQuery = queries.find(({ sql }) => sql.includes('LIMIT ? OFFSET ?'));
  assert.ok(listQuery);
  assert.match(listQuery.sql, /e\.updated_at DESC,\s*e\.id DESC LIMIT \? OFFSET \?/);
  assert.match(listQuery.sql, /e\.organization_id = \?[\s\S]*e\.deleted_at IS NULL/);
  assert.match(listQuery.sql, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  assert.deepEqual(listQuery.params, [7, 7, 5, 5]);
  const countQuery = queries.find(({ sql }) => sql.includes('COUNT(*) AS total'));
  assert.ok(countQuery);
  assert.match(countQuery.sql, /e\.organization_id = \?[\s\S]*e\.deleted_at IS NULL/);
  assert.deepEqual(countQuery.params, [7, 7]);

  const lastPage = await listOrganizationEvents(7, null, null, { page: '99' });
  assert.equal(lastPage.page, 3);
  assert.deepEqual(lastPage.events.map((event) => event.id), [11, 12]);

  const invalidPage = await listOrganizationEvents(7, null, null, { page: '0' });
  assert.equal(invalidPage.page, 1);
  assert.deepEqual(invalidPage.events.map((event) => event.id), [1, 2, 3, 4, 5]);

  totalCount = 0;
  const emptyPage = await listOrganizationEvents(7, null, null, { page: '8' });
  assert.equal(emptyPage.page, 1);
  assert.equal(emptyPage.totalPages, 0);
  assert.deepEqual(emptyPage.events, []);
});

test('workspace event search combines filters before five-item pagination and sorts safely', async (t) => {
  const queries = [];
  mockListingConnection(t);
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 12 }]];
    return [[]];
  });

  const individualFilters = [
    [{ search: 'festival' }, /e\.title LIKE \?[\s\S]*e\.description LIKE \?[\s\S]*e\.location LIKE \?/],
    [{ orgId: '9' }, /e\.organization_id = \?[\s\S]*selected_ec\.organization_id = \?/],
    [{ category: 'Academic' }, /e\.category = \?/],
    [{ availability: 'upcoming' }, /e\.start_at >= CURRENT_TIMESTAMP/],
    [{ availability: 'past' }, /e\.end_at < CURRENT_TIMESTAMP/],
    [{ availability: 'open' }, /e\.registration_opens_at IS NULL[\s\S]*e\.registration_closes_at IS NULL/],
  ];
  for (const [filters, expectedCondition] of individualFilters) {
    queries.length = 0;
    await listOrganizationEvents(7, null, null, filters);
    const listingQuery = queries.find(({ sql }) => sql.includes('LIMIT ? OFFSET ?'));
    assert.ok(listingQuery);
    assert.match(listingQuery.sql, expectedCondition);
  }

  const sortOrders = [
    ['recent', /ORDER BY e\.updated_at DESC, e\.id DESC/],
    ['published', /ORDER BY e\.published_at DESC, e\.id DESC/],
    ['soonest', /ORDER BY \(e\.start_at IS NULL\) ASC, e\.start_at ASC, e\.id ASC/],
    ['title_asc', /ORDER BY e\.title ASC, e\.id ASC/],
    ['title_desc', /ORDER BY e\.title DESC, e\.id DESC/],
  ];
  for (const [sort, expectedOrder] of sortOrders) {
    queries.length = 0;
    await listOrganizationEvents(7, null, null, { sort });
    const listingQuery = queries.find(({ sql }) => sql.includes('LIMIT ? OFFSET ?'));
    assert.ok(listingQuery);
    assert.match(listingQuery.sql, expectedOrder);
  }

  queries.length = 0;
  const page = await listOrganizationEvents(7, null, null, {
    page: '2',
    search: ' campus ',
    orgId: '9',
    availability: 'open',
    category: 'Academic',
    sort: 'published',
  });
  const countQuery = queries.find(({ sql }) => sql.includes('COUNT(*) AS total'));
  const listingQuery = queries.find(({ sql }) => sql.includes('LIMIT ? OFFSET ?'));
  assert.equal(page.totalCount, 12);
  assert.equal(page.totalPages, 3);
  assert.equal(page.page, 2);
  assert.deepEqual(page.filters, {
    search: 'campus',
    orgId: '9',
    availability: 'open',
    category: 'Academic',
    sort: 'published',
  });
  assert.ok(countQuery);
  assert.ok(listingQuery);
  assert.match(countQuery.sql, /e\.title LIKE \?[\s\S]*e\.category = \?[\s\S]*e\.registration_closes_at IS NULL/);
  assert.match(listingQuery.sql, /e\.title LIKE \?[\s\S]*e\.category = \?[\s\S]*e\.registration_closes_at IS NULL/);
  assert.match(listingQuery.sql, /ORDER BY e\.published_at DESC, e\.id DESC LIMIT \? OFFSET \?/);
  assert.deepEqual(listingQuery.params.slice(0, -2), countQuery.params);
  assert.deepEqual(listingQuery.params.slice(-2), [5, 5]);
  assert.deepEqual(listingQuery.params.slice(2, 9), Array(7).fill('%campus%'));
  assert.deepEqual(listingQuery.params.slice(9, 11), [9, 9]);
  assert.equal(listingQuery.params[11], 'Academic');
});

test('workspace event filter options come from scoped event organizations and categories', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('participating_organization.id')) {
      return [[{ id: 7, name: 'Current Organization' }, { id: 9, name: 'Collaborating Organization' }]];
    }
    if (sql.includes('SELECT DISTINCT e.category')) {
      return [[{ category: 'Academic' }, { category: 'Community Service' }]];
    }
    return [[]];
  });

  const optionsPromise = getOrganizationEventFilterOptions(7);
  assert.equal(queries.length, 2);
  const options = await optionsPromise;
  assert.deepEqual(options, {
    organizations: [
      { id: 7, name: 'Current Organization' },
      { id: 9, name: 'Collaborating Organization' },
    ],
    categories: ['Academic', 'Community Service'],
  });
  assert.equal(queries.length, 2);
  assert.ok(queries.every(({ sql, params }) => {
    assert.match(sql, /e\.deleted_at IS NULL/);
    assert.match(sql, /event_collaborators/);
    assert.deepEqual(params.slice(0, 2), [7, 7]);
    return true;
  }));
  assert.match(queries[0].sql, /UNION/);
  assert.match(queries[0].sql, /participating_organization\.name ASC/);
  assert.match(queries[1].sql, /SELECT DISTINCT e\.category/);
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
  assert.ok(listingEventQueries.length >= 3);
  assert.ok(listingEventQueries.every((query) => query.includes("e.status = 'published'")));
  assert.ok(detailEventQueries.length > 0);
  assert.ok(detailEventQueries.every((query) => query.includes("e.status IN ('published', 'completed')")));
  assert.ok([...listingEventQueries, ...detailEventQueries].every((query) => !query.includes("e.status = 'draft'")));
});

test('public event listings include collaborative events in organization filters', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    return [[]];
  });

  await getPublishedActivities({ orgId: 9 });
  const listing = queries.find(({ sql }) => sql.includes('SELECT\n      e.id, e.organization_id'));
  assert.ok(listing);
  assert.match(listing.sql, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  assert.deepEqual(listing.params, [9, 9, 6, 0]);
});

test('organization profile events use scoped upcoming pagination with a three-event page size', async (t) => {
  const queries = [];
  const startAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 8 }]];
    if (sql.includes('FROM events e') && sql.includes('LIMIT ? OFFSET ?')) {
      return [[1, 2, 3].map((id) => ({
        id,
        organization_id: 9,
        title: `Event ${id}`,
        status: 'published',
        start_at: startAt,
        end_at: new Date(startAt.getTime() + 60 * 60 * 1000),
        registration_opens_at: null,
        registration_closes_at: null,
        capacity: null,
        registered_count: 0,
      }))];
    }
    return [[]];
  });

  const result = await getPublishedActivities({
    orgId: 9,
    availability: 'upcoming',
    includeOngoingEvents: true,
    sort: 'soonest',
    page: 2,
    pageSize: 3,
    includeFilterOptions: false,
  });
  const count = queries.find(({ sql }) => sql.includes('COUNT(*) AS total'));
  const listing = queries.find(({ sql }) => sql.includes('LIMIT ? OFFSET ?'));
  assert.ok(count);
  assert.ok(listing);
  for (const { sql } of [count, listing]) {
    assert.match(sql, /e\.organization_id = \?[\s\S]*event_collaborators/);
    assert.match(sql, /e\.end_at >= CURRENT_TIMESTAMP/);
    assert.match(sql, /e\.status = 'published'/);
    assert.ok(sql.includes(EVENT_PUBLICATION_VISIBILITY_CONDITION));
  }
  assert.deepEqual(listing.params, [9, 9, 3, 3]);
  assert.equal(result.events.length, 3);
  assert.equal(result.page, 2);
  assert.equal(result.totalPages, 3);
  assert.equal(result.rangeStart, 4);
  assert.equal(result.rangeEnd, 6);
  assert.deepEqual(result.categories, []);
  assert.deepEqual(result.organizations, []);
  assert.equal(queries.length, 3);
});

test('public organization profiles include events where that organization is a collaborator', async (t) => {
  let eventsQuery;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations o')) {
      return [[{
        id: 9,
        name: 'Partner Organization',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('FROM events e')) {
      eventsQuery = { sql, params };
    }
    return [[]];
  });

  const organization = await getOrganizationDetailsById(9);
  assert.equal(organization.id, 9);
  assert.match(eventsQuery.sql, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators ec/s);
  assert.match(eventsQuery.sql, /ORDER BY e\.start_at ASC\s+LIMIT 3/);
  assert.deepEqual(eventsQuery.params, [9, 9]);
});

test('event form uses required predefined category options and rejects custom category values in validation', async () => {
  const { validateEvent } = require('../utils/organization-validation');
  const categories = ['Academic','Sports','Cultural','Social','Leadership','Community Service','Organizational','Others'];
  for (const category of categories) {
    assert.ok(categories.includes(category));
  }
  const missing = validateEvent({
    title: 'Forum', summary: 'Legacy summary input', description: 'Description',
    proposedLocation: 'Hall', category: '',
    proposedStartAt: '2026-11-10T09:00', proposedEndAt: '2026-11-10T10:00',
  });
  assert.equal(missing.values.category, '');
  assert.equal(missing.errors.category, 'Select an event category.');
  assert.equal(Object.hasOwn(missing.values, 'summary'), false);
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
  assert.doesNotMatch(html, /name="registrationRequired"|name="waitlistEnabled"|>Waitlist</);
  assert.match(html, /Registration is required only when both dates and times are set/);
  assert.match(html, /<option value="">Select event category<\/option>/);
  assert.match(html, /name="description"[^>]*maxlength="10000"[^>]*rows="7"/);
  assert.match(html, /Explain the event in detail/);
  assert.doesNotMatch(html, /name="summary"|>Summary</);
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

test('collaborator edit form keeps organization relationships and owner documents read-only', async () => {
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'partials', 'event-form-fields.ejs'),
    {
      organization: { id: 9, name: 'Partner Organization' },
      event: {
        id: 21,
        organization_id: 7,
        event_organization_name: 'Primary Organization',
        event_organization_logo_path: '/uploads/primary.svg',
        approved_proposal_document_id: 52,
        approved_proposal_document_name: 'approved-event.pdf',
        collaborators: [{
          id: 9,
          name: 'Partner Organization',
          logo_path: '/uploads/partner.svg',
        }],
      },
      isCollaboratorEditor: true,
      values: { category: 'Academic' },
      errors: {},
      maxPosterBytes: 5 * 1024 * 1024,
      eligibleEventDocuments: [{ id: 99, original_filename: 'partner-document.pdf' }],
      activeOrganizations: [],
    }
  );

  assert.match(html, /Primary Organization/);
  assert.match(html, /Partner Organization/);
  assert.match(html, /approved-event\.pdf/);
  assert.doesNotMatch(html, /name="collaboratorOrganizationIds"|data-approved-document-select|partner-document\.pdf/);
});

test('organization event details render the primary and collaborating organizations', async () => {
  const viewPath = path.join(__dirname, '..', 'views', 'organization', 'event-detail.ejs');
  const renderEventDetail = (collaborators) => ejs.renderFile(viewPath, {
      organization: { id: 9, name: 'Partner Organization' },
      event: {
        id: 21,
        organization_id: 7,
        title: 'Student Forum',
        status: 'published',
        category: 'Academic',
        event_organization_name: 'Primary Organization',
        event_organization_logo_path: '/uploads/primary.svg',
        start_at: new Date('2026-11-10T09:00:00Z'),
        end_at: new Date('2026-11-10T10:00:00Z'),
        publication_document_available: 1,
      },
      collaborators,
      history: [],
      csrfToken: 'test-token',
      locals: { flash: null },
      canEditEvent: false,
      canSubmitEvent: false,
      canDeleteEvent: false,
      canCancelEvent: false,
      canViewDocuments: false,
    });

  const collaboratorScenarios = [
    [],
    [{ id: 9, name: 'Partner Organization', logo_path: '/uploads/partner.svg' }],
    [
      { id: 9, name: 'Partner Organization', logo_path: '/uploads/partner.svg' },
      { id: 10, name: 'CSPC Orbit Student Council', logo_path: null },
      {
        id: 11,
        name: 'The Organization for Academic Research, Community Development, and Student Engagement',
        logo_path: '/uploads/research.svg',
      },
    ],
  ];

  for (const collaborators of collaboratorScenarios) {
    const html = await renderEventDetail(collaborators);
    const organizationList = html.match(/<ul class="workspace-list event-organization-list">([\s\S]*?)<\/ul>/)?.[1];
    assert.ok(organizationList);
    assert.equal(
      (organizationList.match(/class="event-organization-list__content"/g) || []).length,
      collaborators.length + 1
    );
    assert.equal(
      (organizationList.match(/class="event-organization-list__avatar event-collaboration-org__logo"/g) || []).length,
      collaborators.length + 1
    );
    assert.match(organizationList, /Primary Organization/);
  }

  const collaborativeHtml = await renderEventDetail(collaboratorScenarios[2]);
  assert.match(collaborativeHtml, /Partner Organization/);
  assert.match(collaborativeHtml, /CSPC Orbit Student Council/);
  assert.match(
    collaborativeHtml,
    /The Organization for Academic Research, Community Development, and Student Engagement/
  );
  assert.match(collaborativeHtml, /src="\/uploads\/primary\.svg"/);
  assert.match(collaborativeHtml, /src="\/uploads\/partner\.svg"/);

  const organizationStyles = fsSync.readFileSync(
    path.join(__dirname, '..', 'public', 'css', 'organization.css'),
    'utf8'
  );
  const studentEventStyles = fsSync.readFileSync(
    path.join(__dirname, '..', 'public', 'css', 'event-detail.css'),
    'utf8'
  );
  assert.match(
    organizationStyles,
    /\.workspace-list\.event-organization-list\s*>\s*li\s*\{[^}]*justify-content:\s*flex-start;[^}]*align-items:\s*center;[^}]*gap:\s*12px;/s
  );
  assert.match(
    organizationStyles,
    /\.event-organization-list__name\s*\{[^}]*overflow-wrap:\s*anywhere;/s
  );
  assert.match(
    studentEventStyles,
    /\.public-event-detail__organizer-item\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*flex-start;[^}]*gap:\s*12px;/s
  );
  assert.match(
    studentEventStyles,
    /\.public-event-detail__organizer-name\s*\{[^}]*overflow-wrap:\s*anywhere;/s
  );
});

test('event service rejects assigned members who lack explicit action permissions', async (t) => {
  for (const [action, eventId] of [['create', null], ['edit', 21]]) {
    await t.test(`${action} is denied to other organization positions`, async (subtest) => {
      const { connection, statements } = createConnection({
        membershipRows: [{ membership_role: 'president', position_title: 'Governor' }],
        permissionRows: [],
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

test('position titles cannot authorize event creation without explicit grants', async (t) => {
  const { connection, statements } = createConnection({
    membershipRows: [{ membership_role: 'officer', position_title: 'Public Relations Officer' }],
    permissionRows: [],
    yearAssignmentRows: [{
      id: 8,
      position_id: 3,
      position_title: 'Secretary',
      membership_role: 'officer',
      position_is_active: 1,
    }],
  });
  mockConnection(t, connection, false);

  await assert.rejects(
    saveOrganizationEvent({
      organizationId: 7,
      actorId: 33,
      values: validEventValues,
    }),
    (error) => error instanceof EventManagementError && error.status === 403
  );
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));
});

test('event direct URLs follow explicit permissions regardless of legacy position labels', async (t) => {
  const statements = [];
  const membershipChecks = [];
  let membershipRole = 'officer';
  let positionTitle = 'Secretary';
  let assignedPermissions = ['organization.event_view', 'organization.event_delete'];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: positionTitle ? 3 : null,
        position_title: positionTitle,
        membership_role: membershipRole,
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [assignedPermissions.map((permission_key) => ({
        permission_key,
        effect: 'allow',
        expires_at: null,
      })).filter((grant) => !params[1] || grant.permission_key === params[1])];
    }
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: Number(params[0]), name: 'Council', organization_status: 'active' }]];
    }
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id')) {
      membershipChecks.push(Number(params[0]));
      return [[{
        id: 1,
        organization_id: Number(params[0]),
        user_id: 33,
        membership_status: 'active',
        membership_role: membershipRole,
        position_title: positionTitle,
        organization_status: 'active',
      }]];
    }
    if (/SELECT om\.id\s+FROM organization_members om/.test(sql)) return [[{ id: 1 }]];
    if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
    if (sql.includes('SELECT e.id, e.organization_id, e.academic_year_id, e.created_by')) {
      return [[{
        id: 21,
        organization_id: 7,
        academic_year_id: 2026,
        title: 'Student Forum',
        description: 'A detailed forum description.',
        location: 'Academic Hall',
        category: 'Academic',
        start_at: '2026-11-10 09:00:00',
        end_at: '2026-11-10 10:00:00',
        registration_opens_at: null,
        registration_closes_at: null,
        capacity: 75,
        waitlist_enabled: false,
        status: 'draft',
        publication_approved_at: null,
        approved_proposal_document_id: 52,
        approved_proposal_document_name: 'SSC approved-event.pdf',
        creator_name: 'Organization Public Relations Officer',
        poster_path: '/uploads/events/shared-event-poster.png',
        publication_document_available: 1,
      }]];
    }
    if (sql.includes('FROM event_review_history h')) return [[]];
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    if (sql.includes('SELECT o.id, o.name, o.logo_path')) {
      return [[{ id: 8, name: 'Partner Organization', logo_path: '/uploads/partner.svg' }]];
    }
    if (sql.includes('FROM organization_documents d')) return [[]];
    if (sql.startsWith('SELECT COUNT(*) AS total FROM organization_members om')) return [[{ total: 0 }]];
    if (sql.includes('SELECT e.id, e.organization_id')) {
      return [[{
        id: 21,
        organization_id: 7,
        title: 'Student Forum',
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
  const listingConnectionCalls = [];
  const listingConnection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    async execute(sql, params = []) {
      listingConnectionCalls.push({ sql, params });
      if (sql.includes('information_schema.COLUMNS')) {
        return [[{
          database_name: 'test',
          current_user_name: 'test@localhost',
          hostname: 'mysql-test',
          port: 3306,
          connection_id: 1,
          has_academic_year_id: 1,
          events_object_type: 'BASE TABLE',
        }]];
      }
      return pool.execute(sql, params);
    },
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => listingConnection);
  t.mock.method(console, 'info', () => {});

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
      permissions: assignedPermissions,
    };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__test-token', (req, res) => res.send(res.locals.csrfToken));
  app.use('/organizations', organizationWorkspaceRouter);
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const client = request.agent(app);
  assignedPermissions = [];
  const deniedCalendar = await client.get('/organizations/7/calendar').set('Accept', 'application/json');
  assert.equal(deniedCalendar.status, 403);
  assignedPermissions = ['organization.event_view', 'organization.event_delete'];
  const calendar = await client.get('/organizations/7/calendar').set('Accept', 'text/html');
  assert.equal(calendar.status, 200);
  assert.ok(listingConnectionCalls.some(({ sql }) => sql.includes('information_schema.COLUMNS')));
  assert.ok(listingConnectionCalls.some(({ sql }) =>
    sql.includes('SELECT e.id, e.organization_id, e.academic_year_id')
  ));
  assert.match(calendar.text, /Organization Calendar/);
  const currentMonthLabel = new Date().toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
  });
  assert.ok(calendar.text.includes(currentMonthLabel));
  assert.match(calendar.text, /workspace-shell workspace-shell--calendar/);
  assert.doesNotMatch(calendar.text, /class="workspace-context"/);
  assert.match(calendar.text, /src="\/js\/organization-calendar.js"/);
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
  assert.doesNotMatch(eventsList.text, />Create event</);

  membershipRole = 'member';
  const memberCalendar = await client.get('/organizations/7/calendar').set('Accept', 'text/html');
  assert.equal(memberCalendar.status, 200);
  membershipRole = 'officer';

  const newDraft = await client.get('/organizations/7/events/new').set('Accept', 'application/json');
  assert.equal(newDraft.status, 403);
  const editDraft = await client.get('/organizations/7/events/21/edit').set('Accept', 'application/json');
  assert.equal(editDraft.status, 403);
  const csrfToken = await client.get('/__test-token').then(({ text }) => text);
  const missingCsrfToken = await client
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({});
  assert.equal(missingCsrfToken.status, 403);
  const invalidCsrfToken = await client
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: 'invalid-token' });
  assert.equal(invalidCsrfToken.status, 403);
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
  assert.equal(deleteDraftRequest.status, 302);
  membershipRole = 'president';
  positionTitle = 'SSC President';
  const presidentDeleteRequest = await client
    .post('/organizations/7/events/21/delete')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken });
  assert.equal(presidentDeleteRequest.status, 302);
  assert.ok(!statements.some(({ sql }) => sql.includes('INSERT INTO events')));

  membershipRole = 'officer';
  positionTitle = 'Public Relations Officer';
  assignedPermissions = [
    'organization.event_view',
    'organization.event_create',
    'organization.event_edit',
    'organization.event_delete',
    'organization.event_submit',
  ];
  const proCalendar = await client.get('/organizations/7/calendar?month=2026-11').set('Accept', 'text/html');
  assert.equal(proCalendar.status, 200);
  assert.match(proCalendar.text, />Create Event</);
  assert.match(
    proCalendar.text,
    /href="\/organizations\/7\/events\/new"[^>]*>[\s\S]*?Create Event[\s\S]*?<\/a>/
  );
  assert.doesNotMatch(proCalendar.text, /data-event-create-dialog|data-open-event-modal|event-create-dialog--create/);
  assert.match(proCalendar.text, /data-event-edit-dialog/);
  assert.match(proCalendar.text, /data-confirmation-dialog/);
  assert.doesNotMatch(proCalendar.text, /name="approvedEventDocument"|Or upload a new supporting document/);
  assert.match(proCalendar.text, /No documents available in this organization's repository\./);
  const { connection: proDeletionConnection, statements: proDeletionStatements } = createConnection({
    membershipRows: [{ id: 15, membership_role: 'officer', position_title: 'Public Relations Officer' }],
    permissionRows: [{ id: 1 }],
    draftRows: [{ id: 21, status: 'cancelled', poster_path: null }],
    deletableEventRows: [{ id: 21, status: 'cancelled' }],
  });
  mockConnection(t, proDeletionConnection, false);
  const proDeleteRequest = await client
    .post('/organizations/7/events/21/delete')
    .set('Accept', 'text/html')
    .type('form')
    .send({ _csrf: csrfToken, returnTo: 'calendar' });
  assert.equal(proDeleteRequest.status, 302);
  assert.equal(proDeleteRequest.headers.location, '/organizations/7/calendar');
  assert.ok(proDeletionStatements.some(({ sql }) => sql.includes('UPDATE events SET deleted_at')));
  const proNewDraft = await client.get('/organizations/7/events/new').set('Accept', 'text/html');
  assert.equal(proNewDraft.status, 200);
  assert.match(proNewDraft.text, /data-create-event-unsaved/);
  assert.match(proNewDraft.text, /data-unsaved-event-dialog/);
  assert.match(proNewDraft.text, /\/js\/create-event-unsaved-changes\.js/);
  const saveDraftAction = proNewDraft.text.indexOf('data-unsaved-event-save');
  const stayAction = proNewDraft.text.indexOf('data-unsaved-event-stay');
  const discardAction = proNewDraft.text.indexOf('data-unsaved-event-discard');
  assert.ok(saveDraftAction < stayAction && stayAction < discardAction);
  const proEditDraft = await client.get('/organizations/7/events/21/edit').set('Accept', 'text/html');
  assert.equal(proEditDraft.status, 200);
  assert.doesNotMatch(proEditDraft.text, /data-create-event-unsaved|data-unsaved-event-dialog|create-event-unsaved-changes/);
  assert.match(proEditDraft.text, /data-open-on-load="true"/);
  assert.match(proEditDraft.text, /data-event-edit-dialog/);
  assignedPermissions = ['organization.event_view'];
  const collaboratorWithoutEditPermission = await client
    .get('/organizations/8/events/21/edit')
    .set('Accept', 'text/html');
  assert.equal(collaboratorWithoutEditPermission.status, 403);
  assignedPermissions = [
    'organization.event_view',
    'organization.event_create',
    'organization.event_edit',
    'organization.event_delete',
    'organization.event_submit',
  ];
  const collaboratorEdit = await client
    .get('/organizations/8/events/21/edit')
    .set('Accept', 'text/html');
  assert.equal(collaboratorEdit.status, 200);
  assert.match(collaboratorEdit.text, /data-open-on-load="true"/);
  assert.match(collaboratorEdit.text, /Collaboration is managed by the primary organizing organization/);
  assert.doesNotMatch(collaboratorEdit.text, /data-approved-document-select/);
  const collaboratorEditForm = collaboratorEdit.text.match(
    /<form[^>]*data-event-edit-form[^>]*>[\s\S]*?<\/form>/
  )?.[0];
  assert.ok(collaboratorEditForm);
  assert.match(collaboratorEditForm, /name="title"[^>]*value="Student Forum"/);
  assert.match(collaboratorEditForm, /name="description"[^>]*>A detailed forum description\.<\/textarea>/);
  assert.match(collaboratorEditForm, /<option value="Academic" selected>Academic<\/option>/);
  assert.match(collaboratorEditForm, /name="proposedLocation"[^>]*value="Academic Hall"/);
  assert.match(collaboratorEditForm, /name="proposedStartAt"[^>]*value="2026-11-10T09:00"/);
  assert.match(collaboratorEditForm, /name="proposedEndAt"[^>]*value="2026-11-10T10:00"/);
  assert.match(collaboratorEditForm, /name="capacity"[^>]*value="75"/);
  assert.match(collaboratorEditForm, /src="\/uploads\/events\/shared-event-poster\.png"/);
  assert.match(collaboratorEditForm, /Currently attached: <strong>SSC approved-event\.pdf<\/strong>/);
  assert.match(collaboratorEditForm, /The primary organizing organization manages this document\./);
  assert.doesNotMatch(collaboratorEditForm, /name="approvedEventDocumentId"|data-approved-document-select/);
  assert.match(collaboratorEditForm, /Partner Organization/);
  assert.doesNotMatch(collaboratorEditForm, /name="collaboratorOrganizationIds"/);
  assert.doesNotMatch(collaboratorEditForm, /name="academicYearId"/);

  const collaboratorValidationError = await client
    .post('/organizations/8/events/21/update')
    .set('Accept', 'text/html')
    .type('form')
    .send({
      _csrf: csrfToken,
      eventAction: 'publish',
      title: 'Submitted title after validation',
      description: 'Submitted description after validation',
      category: 'Academic',
      proposedLocation: 'Updated Hall',
      proposedStartAt: '',
      proposedEndAt: '',
    });
  assert.equal(collaboratorValidationError.status, 400);
  const collaboratorErrorForm = collaboratorValidationError.text.match(
    /<form[^>]*data-event-edit-form[^>]*>[\s\S]*?<\/form>/
  )?.[0];
  assert.ok(collaboratorErrorForm);
  assert.match(collaboratorErrorForm, /name="title"[^>]*value="Submitted title after validation"/);
  assert.match(collaboratorErrorForm, /name="description"[^>]*>Submitted description after validation<\/textarea>/);
  assert.match(collaboratorErrorForm, /name="proposedLocation"[^>]*value="Updated Hall"/);
  assert.match(collaboratorErrorForm, /name="capacity"[^>]*value="75"/);

  const proEventDetails = await client.get('/organizations/7/events/21').set('Accept', 'text/html');
  assert.equal(proEventDetails.status, 200);
  assert.match(proEventDetails.text, /data-open-event-edit-modal/);
  assert.match(proEventDetails.text, /data-event-edit-dialog/);
  assert.match(proEventDetails.text, /data-open-on-load="false"/);
  assert.match(proEventDetails.text, /data-event-values="[^"]*Student Forum/);
  assert.match(proEventDetails.text, /name="eventAction" value="draft" data-save-event-draft/);
  assert.match(proEventDetails.text, /novalidate/);
  assert.doesNotMatch(proEventDetails.text, /href="\/organizations\/7\/events\/21\/edit"/);
  assert.match(proEventDetails.text, /action="\/organizations\/7\/events\/21\/update"/);
  const modalFormToken = proEventDetails.text.match(
    /<form[^>]*data-event-edit-form[^>]*>[\s\S]*?name="_csrf" value="([^"]+)"/
  )[1];
  const multipartInvalidPublish = await client
    .post('/organizations/7/events/21/update')
    .set('Accept', 'text/html')
    .field('_csrf', modalFormToken)
    .field('eventAction', 'publish');
  assert.equal(multipartInvalidPublish.status, 400);
  const reRenderedModal = multipartInvalidPublish.text.match(
    /<form[^>]*data-event-edit-form[^>]*>[\s\S]*?<\/form>/
  )[0];
  const refreshedModalToken = reRenderedModal.match(/name="_csrf" value="([^"]+)"/)[1];
  assert.ok(refreshedModalToken);
  const multipartPublishRetry = await client
    .post('/organizations/7/events/21/update')
    .set('Accept', 'text/html')
    .field('_csrf', refreshedModalToken)
    .field('eventAction', 'publish');
  assert.equal(multipartPublishRetry.status, 400);
  assert.match(multipartPublishRetry.text, /This field is required/);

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

  const { connection: createConnectionForRequest, statements: createStatements } = createConnection();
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
  assert.doesNotMatch(incompletePublish.text, /data-create-event-initially-dirty/);
  const failedPublishWithInput = await submitEventForm(client, '/organizations/7/events', {
    _csrf: csrfToken,
    eventAction: 'publish',
    title: 'Unsaved title after validation',
  });
  assert.equal(failedPublishWithInput.status, 400);
  assert.match(failedPublishWithInput.text, /data-create-event-initially-dirty/);

  const eventFormBody = {
    _csrf: csrfToken,
    title: 'Public Relations Officer-created event',
    description: 'A valid event draft.',
    proposedLocation: 'Academic Hall',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T10:00',
    registrationOpensAt: '',
    registrationClosesAt: '',
    capacity: '',
    registrationRequired: '1',
    approvedEventDocumentId: '52',
  };
  const partialRegistrationWindow = await submitEventForm(client, '/organizations/7/events', {
    ...eventFormBody,
    title: 'Invalid partial registration window',
    registrationOpensAt: '2026-10-20T09:00',
  });
  assert.equal(partialRegistrationWindow.status, 400);
  assert.match(partialRegistrationWindow.text, /Provide both registration dates and times/);
  assert.equal(createStatements.some(({ sql, params }) =>
    sql.includes('INSERT INTO events') && params[2] === 'Invalid partial registration window'
  ), false);

  const proSaveDraft = await submitEventForm(client, '/organizations/7/events', {
    ...eventFormBody,
    eventAction: 'draft',
    title: 'Public Relations Officer saved draft',
    approvedEventDocumentId: '',
  });
  assert.equal(proSaveDraft.status, 302, proSaveDraft.text);
  assert.ok(createStatements.some(({ sql }) =>
    sql.includes("'draft', ?, NULL)")
  ));
  assert.ok(!createStatements.some(({ sql }) =>
    sql.includes("publication_approved_at") && sql.includes("'published'")
  ));

  const proCreate = await submitEventForm(client, '/organizations/7/events', eventFormBody);
  assert.equal(proCreate.status, 302, proCreate.text);
  assert.ok(createStatements.some(({ sql }) => sql.includes('INSERT INTO events')));
  assert.ok(createStatements.some(({ sql }) => sql.includes("status, poster_path, published_at")));
  assert.ok(!createStatements.some(({ sql }) => sql.includes("INSERT INTO organization_documents")));
  assert.ok(createStatements.some(({ sql }) => sql.includes("INSERT INTO event_approved_proposal_documents")));
  const createInsert = createStatements.find(({ sql }) =>
    sql.includes('INSERT INTO events') && sql.includes("'published'")
  );
  assert.ok(!createInsert.sql.includes('proposal_id'));
  assert.match(createInsert.sql, /registration_required/);
  assert.doesNotMatch(createInsert.sql, /\bsummary\b/i);
  assert.equal(createInsert.params[5], eventFormBody.description);
  assert.equal(createInsert.params[12], null);
  assert.match(createInsert.sql, /capacity, waitlist_enabled,\s*registration_required/);
  assert.match(createInsert.sql, /VALUES \([\s\S]*?, 0, \?, \?, \?, 'published'/);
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
  assert.deepEqual(draftUpdates[0].params.slice(0, 5), [null, null, null, '', null]);
  assert.deepEqual(draftUpdates[0].params.slice(5, 7), [null, null]);
  assert.deepEqual(draftUpdates[1].params.slice(0, 5), ['Resumed draft', 'Saved progress', null, '', null]);
  assert.ok(draftUpdates.every(({ sql }) => !/\bsummary\b/i.test(sql)));
  assert.ok(!createStatements.some(({ sql }) => sql.includes('DELETE FROM event_approved_proposal_documents')));
  assert.ok(!draftUpdates.some(({ sql }) => sql.includes("status = 'published'")));
  const proUpdate = await submitEventForm(client, '/organizations/7/events/21/update', {
    ...eventFormBody, title: 'Public Relations Officer-updated event',
  });
  assert.equal(proUpdate.status, 302, proUpdate.text);
  assert.ok(createStatements.some(({ sql }) => sql.includes('UPDATE events SET title') && sql.includes("status = 'published'")));
  const updatedWithoutTimeframe = createStatements.find(({ sql, params }) =>
    sql.includes('UPDATE events SET title') && params[0] === 'Public Relations Officer-updated event'
  );
  assert.equal(updatedWithoutTimeframe.params[9], 0);

  const proCreateWithTimeframe = await submitEventForm(client, '/organizations/7/events', {
    ...eventFormBody,
    title: 'Registration timeframe event',
    registrationOpensAt: '2026-10-20T09:00',
    registrationClosesAt: '2026-11-09T17:00',
    registrationRequired: '0',
    waitlistEnabled: '1',
  });
  assert.equal(proCreateWithTimeframe.status, 302, proCreateWithTimeframe.text);
  const createWithTimeframe = createStatements.find(({ sql, params }) =>
    sql.includes('INSERT INTO events') && sql.includes("'published'") && params[3] === 'Registration timeframe event'
  );
  assert.equal(createWithTimeframe.params[13], 1);
  assert.match(createWithTimeframe.sql, /VALUES \([\s\S]*?, 0, \?, \?, \?, 'published'/);

  const proUpdateWithTimeframe = await submitEventForm(client, '/organizations/7/events/21/update', {
    ...eventFormBody,
    title: 'Registration timeframe update',
    registrationOpensAt: '2026-10-20T09:00',
    registrationClosesAt: '2026-11-09T17:00',
    registrationRequired: '0',
    waitlistEnabled: '1',
  });
  assert.equal(proUpdateWithTimeframe.status, 302, proUpdateWithTimeframe.text);
  const updatedWithTimeframe = createStatements.find(({ sql, params }) =>
    sql.includes('UPDATE events SET title') && params[0] === 'Registration timeframe update'
  );
  assert.equal(updatedWithTimeframe.params[9], 1);
});

test('organization event submission requires a same-organization active Approved Event Document', async (t) => {
  const { connection, statements } = createConnection();
  mockConnection(t, connection);

  const result = await submitOrganizationEvent({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
    ipAddress: '127.0.0.1',
  });

  test('repository documents remain publishable without redundant proposal-compliance status checks', async (t) => {
    const { connection, statements } = createConnection({
      permissionRows: [{ id: 1 }],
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
    sql.includes('INSERT INTO event_review_history') && params.includes(    'published')
  ));
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO audit_logs') && params.includes('organization.event.published')
  ));
});

test('draft events publish directly without a review status', async (t) => {
  const draftEvent = {
    id: 21,
    title: 'Student Forum',
    status: 'draft',
    organization_name: 'Council',
  };
  const { connection } = createConnection({ eventRows: [draftEvent] });
  mockConnection(t, connection);

  assert.deepEqual(
    await submitOrganizationEvent({ organizationId: 7, eventId: 21, actorId: 33 }),
    { eventId: 21, status: 'published' }
  );
});

test('direct publication uses organization membership and explicit publish grants', async (t) => {
  const deniedCases = [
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

test('direct event publication requests require active membership and explicit grants', async (t) => {
  const statements = [];
  const membershipChecks = [];
  const positionsByOrganization = new Map([
    [7, 'Public Relations Officer'],
    [8, 'Secretary'],
  ]);
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
      }
      if (sql.includes('FROM organization_year_members m')) {
        const positionTitle = positionsByOrganization.get(Number(params[0]));
        return [positionTitle
          ? [{
            id: 1,
            position_id: 3,
            position_title: positionTitle,
            membership_role: 'officer',
            position_is_active: 1,
          }]
          : []];
      }
      if (sql.includes('FROM organization_permission_grants')) {
        return [[{ permission_key: params[1], effect: 'allow', expires_at: null }]];
      }
      if (/SELECT om\.id\s+FROM organization_members om/.test(sql)) {
        return positionsByOrganization.has(Number(params[0])) ? [[{ id: 1 }]] : [[]];
      }
      if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
      if (sql.includes('FROM organization_members om')) {
        const positionTitle = positionsByOrganization.get(Number(params[0]));
        return positionTitle
          ? [[{ id: 1, membership_role: 'officer', position_title: positionTitle, membership_status: 'active' }]]
          : [[]];
      }
      if (sql.includes('COALESCE(NULLIF(e.description, \'\'), e.summary) AS description')) {
        return [[{
          id: 21,
          academic_year_id: 2026,
          title: 'Student Forum',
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
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      const positionTitle = positionsByOrganization.get(Number(params[0]));
      return [positionTitle
        ? [{
          id: 1,
          position_id: 3,
          position_title: positionTitle,
          membership_role: 'officer',
          position_is_active: 1,
        }]
        : []];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [['organization.event_view', 'organization.event_submit']
        .filter((permission_key) => !params[1] || permission_key === params[1])
        .map((permission_key) => ({
          permission_key,
          effect: 'allow',
          expires_at: null,
        }))];
    }
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{
        id: Number(params[0]),
        name: Number(params[0]) === 7 ? 'Council' : 'Other Council',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id')) {
      membershipChecks.push(Number(params[0]));
      const positionTitle = positionsByOrganization.get(Number(params[0]));
      return positionTitle
        ? [[{
          id: 1,
          organization_id: Number(params[0]),
          user_id: 33,
          membership_status: 'active',
          membership_role: 'officer',
          position_title: positionTitle,
          organization_status: 'active',
        }]]
        : [[]];
    }
    if (/SELECT om\.id\s+FROM organization_members om/.test(sql)) {
      return positionsByOrganization.has(Number(params[0])) ? [[{ id: 1 }]] : [[]];
    }
    if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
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
    req.currentUser = {
      id: 33,
      accountStatus: 'active',
      roles: [],
      permissions: ['organization.event_view', 'organization.event_submit'],
    };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__csrf', (req, res) => res.json({ token: res.locals.csrfToken }));
  app.use('/organizations', organizationWorkspaceRouter);
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const browser = request.agent(app);
  const csrfToken = (await browser.get('/__csrf').expect(200)).body.token;
  positionsByOrganization.set(7, 'Public Relations Officer');
  const permittedSecretary = await browser
    .post('/organizations/7/events/21/submit')
    .set('Accept', 'application/json')
    .type('form')
    .send({ _csrf: csrfToken, position_title: 'Public Relations Officer', organizationId: 7 });
  assert.equal(permittedSecretary.status, 302);
  const publishedUpdate = statements.find(({ sql }) => sql.includes("UPDATE events SET status = 'published'"));
  assert.deepEqual(publishedUpdate.params, [21, 7]);

  positionsByOrganization.delete(8);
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
  const eventQueries = queries.filter((sql) => sql.includes('FROM events e'));
  assert.ok(eventQueries.every((sql) => sql.includes(EVENT_PUBLICATION_VISIBILITY_CONDITION)));
  assert.ok(queries.some((sql) => sql.includes('FROM organizations o')));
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

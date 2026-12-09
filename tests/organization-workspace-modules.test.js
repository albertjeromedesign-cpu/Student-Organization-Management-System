const assert = require('node:assert/strict');
const fs = require('fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const ejs = require('ejs');
const { pool } = require('../config/database');
const { listOrganizationEvents } = require('../services/organization-events.service');
const {
  normalizeCalendarMonth,
  shiftCalendarMonth,
  normalizeCalendarDate,
  shiftCalendarDate,
  startOfCalendarWeek,
  buildCalendarCells,
  buildCalendarWeekCells,
} = require('../utils/calendar');
const {
  listMeetingMinutes,
  listMeetingMinutesForAuthorizedRequest,
  getMeetingMinutes,
  createMeetingMinutes,
  deleteMeetingMinutes,
  verifyMeetingMinutesManage,
  getMeetingMinutesDocument,
  validateMeetingMinutesUpload,
} = require('../services/organization-workspace-modules.service');
const { loadConfig } = require('../config/env');
const organizationWorkspaceController = require('../controllers/organization-workspace.controller');
const {
  ORGANIZATION_PERMISSION_KEYS,
  PERMISSION_DETAILS,
  SYSTEM_PERMISSION_KEYS,
} = require('../config/permission-keys');
const root = path.join(__dirname, '..');
const MINUTES_VIEW = 'organization.minutes_view';

function organizationGrantRows(permissionKeys, params = []) {
  return [permissionKeys
    .filter((permissionKey) => !params[1] || permissionKey === params[1])
    .map((permission_key) => ({ permission_key, effect: 'allow', expires_at: null }))];
}

const sourceMinutes = {
  id: 31,
  academic_year_id: 2026,
  title: 'Monthly meeting',
  meeting_date: new Date('2026-06-15T00:00:00Z'),
  content: 'Initial record',
  document_path: null,
  original_filename: null,
  correction_of_id: null,
  correction_reason: null,
};

function mockConnection(t, {
  allowAccess = true,
  minutes = sourceMinutes,
  positionTitle = 'Secretary',
  membershipRole = 'officer',
  canView = true,
  canManage = true,
  systemAdmin = false,
} = {}) {
  const calls = [];
  const steps = [];
  const connection = {
    beginTransaction: async () => steps.push('begin'),
    execute: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) return [systemAdmin ? [{ 1: 1 }] : []];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 }]];
      }
      if (sql.includes('FROM organization_year_members m')) {
        return [allowAccess ? [{
          id: 1,
          academic_year_id: 2026,
          position_id: positionTitle ? 3 : null,
          position_title: positionTitle,
          membership_role: membershipRole,
          position_is_active: 1,
        }] : []];
      }
      if (sql.includes('FROM organization_year_catalog')) {
        return [[{ academic_year_id: params[1] }]];
      }
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
        return [[{ id: 7 }]];
      }
      if (sql.includes('FROM organization_permission_grants')) {
        const canGrant = params[1] === MINUTES_VIEW ? canView : canManage;
        return [canGrant
          ? [{ permission_key: params[1], effect: 'allow', expires_at: null }]
          : []];
      }
      if (sql.includes('FROM organization_members om')) {
        return [allowAccess ? [{
          id: 1,
          membership_role: membershipRole,
          position_title: positionTitle,
          can_view: Number(canView),
          can_manage: Number(canManage),
        }] : []];
      }
      if (sql.includes('FROM organization_meeting_minutes')) return [minutes ? [minutes] : []];
      if (sql.startsWith('INSERT INTO organization_meeting_minutes')) return [{ insertId: 99 }];
      if (sql.startsWith('UPDATE organizations') || sql.startsWith('UPDATE organization_meeting_minutes')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      return [[]];
    },
    commit: async () => steps.push('commit'),
    rollback: async () => steps.push('rollback'),
    release: () => steps.push('release'),
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  return { calls, steps, connection };
}

function makeMinutesDeleteConnection({ minutes, deleteError = null, canView = true, canManage = true }) {
  const calls = [];
  const steps = [];
  const connection = {
    beginTransaction: async () => steps.push('begin'),
    execute: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) return [[]];
      if (sql.includes('FROM organization_members om')) return [[{ id: 1, user_id: 54 }]];
      if (sql.includes('FROM organization_permission_grants')) {
        const allowed = params[1] === MINUTES_VIEW ? canView : canManage;
        return [allowed
          ? [{ permission_key: params[1], effect: 'allow', expires_at: null }]
          : []];
      }
      if (sql.startsWith('DELETE FROM organization_meeting_minutes')) {
        if (deleteError) throw deleteError;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('FROM organization_meeting_minutes')) return [[minutes]];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      return [[]];
    },
    commit: async () => steps.push('commit'),
    rollback: async () => steps.push('rollback'),
    release: () => steps.push('release'),
  };
  return { calls, steps, connection };
}

test('official meeting minutes validation requires a title and actual date', () => {
  assert.equal(validateMeetingMinutesUpload({
    title: 'Meeting',
    meetingDate: '2026-06-15',
  }).isValid, true);
  assert.equal(validateMeetingMinutesUpload({
    title: 'Meeting',
    meetingDate: '2026-02-31',
  }).isValid, false);
  assert.equal(validateMeetingMinutesUpload({ title: '', meetingDate: '2026-06-15' }).errors.title, 'Meeting title is required.');
});

test('organization calendar month navigation reuses an organization-scoped event query', async (t) => {
  let captured;
  const connection = {
    execute: (sql, ...args) => sql.includes('information_schema.COLUMNS')
      ? Promise.resolve([[{ database_name: 'test', events_object_type: 'BASE TABLE' }]])
      : pool.execute(sql, ...args),
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(console, 'info', () => {});
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('SELECT ec.event_id, o.id')) return [[]];
    captured = { sql, params };
    return [[{
      id: 8,
      organization_id: 7,
      title: 'Council assembly',
      calendar_date: '2026-06-15',
    }]];
  });
  const events = await listOrganizationEvents(7, '2026-06');
  assert.equal(normalizeCalendarMonth('2026-06'), '2026-06');
  assert.equal(normalizeCalendarMonth('2026-13'), null);
  const localDate = new Date(2025, 6, 15, 12);
  assert.equal(
    normalizeCalendarMonth(undefined, localDate),
    `${localDate.getFullYear()}-${String(localDate.getMonth() + 1).padStart(2, '0')}`,
  );
  assert.equal(shiftCalendarMonth('2026-06', -1), '2026-05');
  assert.deepEqual(captured.params, [
    7,
    7,
    '2026-07-01 00:00:00',
    '2026-06-01 00:00:00',
    '2026-07-01 00:00:00',
    '2026-06-01 00:00:00',
  ]);
  assert.match(captured.sql, /EXISTS\s*\(\s*SELECT 1 FROM event_collaborators/s);
  assert.match(captured.sql, /e\.organization_id = \?/);
  assert.match(captured.sql, /e\.start_at IS NULL AND e\.status = 'draft'/);
  assert.match(captured.sql, /e\.status = 'draft' AND e\.start_at >= \? AND e\.start_at < \?/);
  assert.match(captured.sql, /e\.start_at < \? AND e\.end_at > \?/);
  assert.deepEqual(buildCalendarCells('2026-06', events)[15].items.map((event) => event.id), [8]);
});

test('monthly calendar cells fill complete Sunday-first weeks across month boundaries', () => {
  const december = buildCalendarCells('2026-12', []);
  assert.equal(december.length, 35);
  assert.equal(december[0].date, '2026-11-29');
  assert.equal(december[1].date, '2026-11-30');
  assert.equal(december[33].date, '2027-01-01');
  assert.equal(december[34].date, '2027-01-02');
  assert.equal(december.filter((cell) => cell.isCurrentMonth).length, 31);

  const february = buildCalendarCells('2026-02', []);
  assert.equal(february.length, 28);
  assert.equal(february[0].date, '2026-02-01');
  assert.equal(february[27].date, '2026-02-28');

  const may = buildCalendarCells('2026-05', []);
  assert.equal(may.length, 42);
  assert.equal(may[0].date, '2026-04-26');
  assert.equal(may[41].date, '2026-06-06');
  assert.equal(may.filter((cell) => cell.isCurrentMonth).length, 31);
});

test('meeting minutes permissions remain explicitly assignable', async () => {
  const addedKeys = ['organization.minutes_view', 'organization.minutes_manage'];
  for (const key of addedKeys) {
    assert.ok(ORGANIZATION_PERMISSION_KEYS.includes(key));
    assert.ok(PERMISSION_DETAILS[key]);
  }
});

test('calendar week helpers preserve Sunday-first dates and place items on exact dates', () => {
  assert.equal(normalizeCalendarDate('2026-11-19'), '2026-11-19');
  assert.equal(normalizeCalendarDate('2026-02-30'), null);
  assert.equal(startOfCalendarWeek('2026-11-19'), '2026-11-15');
  assert.equal(shiftCalendarDate('2026-11-29', 7), '2026-12-06');
  const cells = buildCalendarWeekCells('2026-11-15', [
    { id: 8, calendar_date: '2026-11-19' },
  ]);
  assert.equal(cells.length, 7);
  assert.equal(cells[4].date, '2026-11-19');
  assert.deepEqual(cells[4].items.map((item) => item.id), [8]);
});

test('Edit User has no manual system-role or system-permission editor', async () => {
  const html = await ejs.renderFile(path.join(root, 'views', 'admin', 'user-detail.ejs'), {
    currentUser: { roles: ['system_admin'] },
    user: { id: 54, fullName: 'Test User', email: 'user@example.test', username: 'test', account_status: 'active', roleNames: [] },
    accountStatuses: ['active', 'pending', 'suspended'],
    collegeDepartments: [],
    hasAmbiguousCollegeDepartment: false,
    allRoles: [{ id: 1, name: 'student', description: 'Standard student account.' }],
    csrfToken: 'test-csrf',
    canManageUsers: true,
  });
  assert.match(html, /name="_csrf" value="test-csrf"/);
  assert.match(html, /status-badge--active">Active/);
  assert.doesNotMatch(html, /System Roles|Assign system roles|name="roles"|\/users\/54\/role/);
  assert.doesNotMatch(html, /System-level permissions|System Permissions|name="permissions"|\/users\/54\/permissions/);
  assert.doesNotMatch(html, /settings_manage|Organization Settings/);
});

test('user detail renders active, pending, and suspended account states accurately', async () => {
  const expectedLabels = { active: 'Active', pending: 'Pending', suspended: 'Suspended' };
  for (const [status, label] of Object.entries(expectedLabels)) {
    const html = await ejs.renderFile(path.join(root, 'views', 'admin', 'user-detail.ejs'), {
      currentUser: { permissions: [] },
      user: { id: 54, fullName: 'Test User', email: 'user@example.test', account_status: status, roleNames: [] },
      accountStatuses: ['active', 'pending', 'suspended'],
      collegeDepartments: [],
      hasAmbiguousCollegeDepartment: false,
      allRoles: [],
      csrfToken: 'test-csrf',
      canManageUsers: false,
    });
    assert.match(html, new RegExp(`status-badge--${status}">${label}`));
    assert.doesNotMatch(html, /action="\/admin\/users\/54\/status"/);
    assert.doesNotMatch(html, /action="\/admin\/users\/54\/role"/);
  }
});

test('an organization officer uploads official minutes with file metadata and audit information', async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, '.uploads');
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sourcePath = path.join(uploadDirectory, randomUUID());
  const pdfContent = Buffer.from('%PDF-1.7 test document');
  await fs.writeFile(sourcePath, pdfContent);
  const { calls, steps } = mockConnection(t);
  let storedDocumentPath;
  t.after(async () => {
    await fs.rm(sourcePath, { force: true });
    if (storedDocumentPath) await fs.rm(path.join(config.documents.storagePath, storedDocumentPath), { force: true });
  });

  const id = await createMeetingMinutes({
    organizationId: 7,
    actorId: 54,
    input: { title: 'Monthly meeting', meetingDate: '2026-06-15' },
    file: {
      path: sourcePath,
      originalname: 'official-minutes.pdf',
      mimetype: 'application/pdf',
      size: pdfContent.length,
    },
  });

  const insert = calls.find(({ sql }) => sql.startsWith('INSERT INTO organization_meeting_minutes'));
  const audit = calls.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  assert.equal(id, 99);
  assert.deepEqual(insert.params.slice(0, 5), [7, 2026, 54, 'Monthly meeting', '2026-06-15']);
  storedDocumentPath = insert.params[5];
  assert.equal(insert.params[6], 'official-minutes.pdf');
  assert.equal(insert.params[7], 'application/pdf');
  assert.equal(insert.params[8], pdfContent.length);
  assert.match(insert.sql, /document_path, original_filename, mime_type, file_size/);
  assert.equal(JSON.parse(audit.params[4]).organizationId, 7);
  assert.deepEqual(steps, ['begin', 'commit', 'release']);
  await fs.access(path.join(config.documents.storagePath, storedDocumentPath));
});

test('active organization members with both permissions can upload minutes regardless of position', async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, '.uploads');
  await fs.mkdir(uploadDirectory, { recursive: true });
  const memberships = [
    { positionTitle: 'Public Relations Officer', membershipRole: 'member' },
    { positionTitle: 'Treasurer', membershipRole: 'member' },
    { positionTitle: 'Auditor', membershipRole: 'officer' },
    { positionTitle: 'Member-at-Large', membershipRole: 'member' },
  ];
  const sourcePaths = [];
  const storedPaths = [];
  t.after(async () => {
    await Promise.all(sourcePaths.map((filePath) => fs.rm(filePath, { force: true })));
    await Promise.all(storedPaths.map((filename) => fs.rm(path.join(config.documents.storagePath, filename), { force: true })));
  });

  for (const [index, membership] of memberships.entries()) {
    const sourcePath = path.join(uploadDirectory, randomUUID());
    sourcePaths.push(sourcePath);
    const pdfContent = Buffer.from('%PDF-1.7 authorized upload');
    await fs.writeFile(sourcePath, pdfContent);
    const { calls } = mockConnection(t, {
      positionTitle: membership.positionTitle,
      membershipRole: membership.membershipRole,
    });

    await createMeetingMinutes({
      organizationId: 7,
      actorId: 54 + index,
      input: { title: `Meeting ${index}`, meetingDate: '2026-06-15' },
      file: {
        path: sourcePath,
        originalname: 'official-minutes.pdf',
        mimetype: 'application/pdf',
        size: pdfContent.length,
      },
    });
    const insert = calls.find(({ sql }) => sql.startsWith('INSERT INTO organization_meeting_minutes'));
    assert.ok(insert, `${membership.positionTitle || membership.membershipRole} should persist the meeting record`);
    storedPaths.push(insert.params[5]);
  }
});

test('minutes upload requires both view and manage permissions', async (t) => {
  const capturedQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    capturedQueries.push({ sql, params });
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(
        params[1] === 'organization.minutes_view' ? ['organization.minutes_view'] : [],
        params
      );
    }
    if (sql.includes('FROM organization_members om')) return [[{
      id: 1,
      membership_role: 'officer',
      position_title: 'Treasurer',
    }]];
    return [[]];
  });

  await assert.rejects(
    verifyMeetingMinutesManage(7, 88),
    (error) => error.status === 403 && /View and manage/.test(error.message)
  );
  assert.deepEqual(
    capturedQueries.filter(({ sql }) => sql.includes('FROM organization_permission_grants'))
      .map(({ params }) => params),
    [[7, 'organization.minutes_view'], [7, 'organization.minutes_manage']]
  );
  assert.ok(capturedQueries.some(({ sql }) =>
    sql.includes('FROM organization_members om') && sql.includes("om.membership_status = 'active'")
  ));
});

test('minutes upload is allowed for an otherwise ineligible position with both permissions', async (t) => {
  const capturedQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    capturedQueries.push({ sql, params });
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(['organization.minutes_view', 'organization.minutes_manage'], params);
    }
    if (sql.includes('FROM organization_members om')) return [[{ id: 1, position_title: 'Treasurer' }]];
    return [[]];
  });

  await assert.doesNotReject(verifyMeetingMinutesManage(7, 88));
  assert.deepEqual(
    capturedQueries.filter(({ sql }) => sql.includes('FROM organization_permission_grants'))
      .map(({ params }) => params),
    [[7, 'organization.minutes_view'], [7, 'organization.minutes_manage']]
  );
});

test('upload is denied when view permission is disabled even if manage permission is enabled', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_members om')) return [[{ id: 1, membership_role: 'president', position_title: 'Treasurer' }]];
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(['organization.minutes_manage'], params);
    }
    return [[]];
  });

  await assert.rejects(
    verifyMeetingMinutesManage(7, 88),
    (error) => error.status === 403,
  );
});

test('meeting-minutes deletion checks manage permission, removes the scoped record and its file transactionally', async (t) => {
  const storageDirectory = loadConfig().documents.storagePath;
  await fs.mkdir(storageDirectory, { recursive: true });
  const storedFilename = `minutes-delete-${randomUUID()}.pdf`;
  const storedFilePath = path.join(storageDirectory, storedFilename);
  await fs.writeFile(storedFilePath, '%PDF-1.7');
  const fake = makeMinutesDeleteConnection({
    minutes: {
      ...sourceMinutes,
      academic_year_id: 2026,
      document_path: storedFilename,
      original_filename: 'official-minutes.pdf',
      file_size: 8,
    },
  });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  try {
    await deleteMeetingMinutes({
      organizationId: 7,
      minutesId: 31,
      actorId: 54,
      ipAddress: '127.0.0.1',
    });

    assert.deepEqual(fake.steps, ['begin', 'commit', 'release']);
    const deleteQuery = fake.calls.find(({ sql }) => sql.startsWith('DELETE FROM organization_meeting_minutes'));
    assert.ok(deleteQuery);
    assert.match(deleteQuery.sql, /WHERE id = \? AND organization_id = \?/);
    assert.deepEqual(deleteQuery.params, [31, 7]);
    assert.deepEqual(
      fake.calls.filter(({ sql }) => sql.includes('FROM organization_permission_grants'))
        .map(({ params }) => params[1]),
      [MINUTES_VIEW, 'organization.minutes_manage']
    );
    const auditQuery = fake.calls.find(({ sql }) => sql.includes('INSERT INTO audit_logs'));
    assert.equal(auditQuery.params[1], 'organization.minutes.deleted');
    await assert.rejects(fs.access(storedFilePath), { code: 'ENOENT' });
  } finally {
    await fs.unlink(storedFilePath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
});

test('meeting-minutes deletion restores the uploaded file when the database rejects deletion', async (t) => {
  const storageDirectory = loadConfig().documents.storagePath;
  await fs.mkdir(storageDirectory, { recursive: true });
  const storedFilename = `minutes-delete-rollback-${randomUUID()}.pdf`;
  const storedFilePath = path.join(storageDirectory, storedFilename);
  await fs.writeFile(storedFilePath, '%PDF-1.7');
  const deleteError = Object.assign(new Error('referenced meeting record'), {
    code: 'ER_ROW_IS_REFERENCED_2',
  });
  const fake = makeMinutesDeleteConnection({
    minutes: {
      ...sourceMinutes,
      document_path: storedFilename,
      original_filename: 'official-minutes.pdf',
    },
    deleteError,
  });
  t.mock.method(pool, 'getConnection', async () => fake.connection);

  try {
    await assert.rejects(
      deleteMeetingMinutes({
        organizationId: 7,
        minutesId: 31,
        actorId: 54,
      }),
      (error) => error.status === 409
    );
    assert.deepEqual(fake.steps, ['begin', 'rollback', 'release']);
    await fs.access(storedFilePath);
  } finally {
    await fs.unlink(storedFilePath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
});

test('other recorded organization positions can view shared minutes without upload access', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(
        params[1] === 'organization.minutes_view' ? ['organization.minutes_view'] : [],
        params
      );
    }
    if (sql.includes('FROM organization_members om')) {
      return [[{
        id: 1,
        membership_role: 'member',
        position_title: 'Auditor',
        can_view: 1,
        can_manage: 0,
      }]];
    }
    if (sql.includes('FROM organization_meeting_minutes m')) return [[sourceMinutes]];
    return [[]];
  });

  const record = await getMeetingMinutes(7, 99, 31);
  assert.equal(record.minutes.id, 31);
  await assert.rejects(verifyMeetingMinutesManage(7, 99), (error) => error.status === 403);
});

test('officers in the same organization can list, open, and download shared meeting records', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(['organization.minutes_view'], params);
    }
    if (sql.includes('FROM organization_members om')) {
      return [[{ id: 1, can_view: 1, can_manage: 0 }]];
    }
    if (sql.includes('FROM organization_meeting_minutes m')) return [[{
      ...sourceMinutes, document_path: 'minutes.pdf', original_filename: 'official-minutes.pdf',
    }]];
    if (sql.includes('FROM organization_meeting_minutes') && sql.includes('document_path')) {
      return [[{
        document_path: 'minutes.pdf',
        original_filename: 'official-minutes.pdf',
        mime_type: 'application/pdf',
      }]];
    }
    return [[]];
  });

  const firstOfficerRecords = await listMeetingMinutes(7, 54);
  const secondOfficerRecords = await listMeetingMinutes(7, 66);
  const firstOfficerMinutes = await getMeetingMinutes(7, 54, 31);
  const secondOfficerDocument = await getMeetingMinutesDocument(7, 66, 31);

  assert.equal(firstOfficerRecords.length, 1);
  assert.equal(secondOfficerRecords.length, 1);
  assert.equal(firstOfficerMinutes.minutes.title, 'Monthly meeting');
  assert.equal(secondOfficerDocument.original_filename, 'official-minutes.pdf');
  assert.ok(queries.filter(({ sql }) => sql.includes('FROM organization_meeting_minutes m')).every(({ params }) => params.at(-1) === 7));
  assert.ok(queries.some(({ sql }) => /om\.membership_status = 'active'/.test(sql)));
  assert.ok(queries.some(({ sql, params }) =>
    sql.includes('FROM organization_permission_grants')
      && sql.includes('organization_id = ?')
      && params[0] === 7
  ));
});

test('authorized Minutes request lists records without repeating route authorization queries', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_meeting_minutes m')) return [[sourceMinutes]];
    throw new Error(`Unexpected Minutes query: ${sql}`);
  });
  const requestContext = {
    currentOrganization: { id: 7 },
    currentUser: { id: 54 },
    currentMembership: { membership_status: 'active' },
    currentOrganizationPermissions: [MINUTES_VIEW],
  };

  const records = await listMeetingMinutesForAuthorizedRequest(7, 54, requestContext);
  assert.equal(records[0].id, sourceMinutes.id);
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0].params, [7]);

  const adminRecords = await listMeetingMinutesForAuthorizedRequest(7, 1, {
    currentOrganization: { id: 7 },
    currentUser: { id: 1 },
    isSystemAdminForOrganization: true,
    currentOrganizationPermissions: [MINUTES_VIEW],
  });
  assert.equal(adminRecords[0].id, sourceMinutes.id);
  assert.equal(queries.length, 2);

  await assert.rejects(
    listMeetingMinutesForAuthorizedRequest(7, 54, {
      ...requestContext,
      currentOrganizationPermissions: [],
    }),
    (error) => error.status === 403
  );
  assert.equal(queries.length, 2);
});

test('Minutes records and System Admin academic years are queried concurrently', async (t) => {
  const started = new Set();
  let resolveMinutes;
  let resolveYears;
  t.mock.method(pool, 'execute', (sql) => {
    if (sql.includes('FROM organization_meeting_minutes m')) {
      started.add('minutes');
      return new Promise((resolve) => { resolveMinutes = () => resolve([[sourceMinutes]]); });
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      started.add('academicYears');
      return new Promise((resolve) => {
        resolveYears = () => resolve([[{ id: 2026, name: '2026-2027' }]]);
      });
    }
    throw new Error(`Unexpected Minutes controller query: ${sql}`);
  });
  const req = {
    currentOrganization: { id: 7, name: 'Council' },
    currentUser: { id: 1 },
    currentOrganizationPermissions: [MINUTES_VIEW],
    isSystemAdminForOrganization: true,
    isPresidentAuthority: false,
    currentMembership: null,
    originalUrl: '/organizations/7/minutes',
  };
  const res = {
    renderPage: (view, locals) => ({ view, locals }),
  };
  let nextError;
  const responsePromise = organizationWorkspaceController.showMeetingMinutes(
    req,
    res,
    (error) => { nextError = error; }
  );
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(started, new Set(['minutes', 'academicYears']));
  resolveMinutes();
  resolveYears();
  const response = await responsePromise;

  assert.equal(nextError, undefined);
  assert.equal(response.view, 'organization/minutes');
  assert.equal(response.locals.minutes[0].id, sourceMinutes.id);
  assert.deepEqual(response.locals.academicYears, [{ id: 2026, name: '2026-2027' }]);
});

test('System Admin can view and upload minutes from historical meetings without membership', async (t) => {
  const historicalMinutes = {
    ...sourceMinutes,
    meeting_date: new Date('2023-02-15T00:00:00Z'),
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }]];
    if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) return [[{ id: 7 }]];
    if (sql.includes('FROM organization_meeting_minutes m')) return [[historicalMinutes]];
    return [[]];
  });
  const records = await listMeetingMinutes(7, 54);
  assert.equal(records[0].id, historicalMinutes.id);
  assert.equal(records[0].meeting_date.toISOString().slice(0, 10), '2023-02-15');

  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, '.uploads');
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sourcePath = path.join(uploadDirectory, randomUUID());
  const pdfContent = Buffer.from('%PDF-1.7 historical minutes');
  await fs.writeFile(sourcePath, pdfContent);
  const { calls, steps } = mockConnection(t, { systemAdmin: true });
  let storedDocumentPath;
  t.after(async () => {
    await fs.rm(sourcePath, { force: true });
    if (storedDocumentPath) await fs.rm(path.join(config.documents.storagePath, storedDocumentPath), { force: true });
  });

  const id = await createMeetingMinutes({
    organizationId: 7,
    actorId: 54,
    input: { title: 'Archived meeting', meetingDate: '2023-02-15', academicYearId: '2023' },
    file: {
      path: sourcePath,
      originalname: 'archived-minutes.pdf',
      mimetype: 'application/pdf',
      size: pdfContent.length,
    },
  });
  const insert = calls.find(({ sql }) => sql.startsWith('INSERT INTO organization_meeting_minutes'));
  assert.equal(id, 99);
  assert.equal(insert.params[4], '2023-02-15');
  storedDocumentPath = insert.params[5];
  assert.equal(calls.some(({ sql }) => sql.includes('FROM organization_members om')), false);
  assert.deepEqual(steps, ['begin', 'commit', 'release']);
});

test('the meeting document route serves the same organization file to two officers and denies another organization', async (t) => {
  const config = loadConfig();
  const storedFilename = `${randomUUID()}.pdf`;
  const filePath = path.join(config.documents.storagePath, storedFilename);
  await fs.writeFile(filePath, '%PDF-1.7 shared meeting minutes');
  let currentUserId = 54;
  t.after(() => fs.rm(filePath, { force: true }));

  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      const userId = Number(params[2]);
      return [[{
        id: 1,
        position_id: 3,
        position_title: userId === 77 ? 'Auditor' : 'Officer',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return Number(params[0]) === 7 && [54, 66, 77].includes(currentUserId)
        ? organizationGrantRows(['organization.minutes_view'], params)
        : [[]];
    }
    if (sql.includes('FROM organizations WHERE id')) {
      const organizationId = Number(params[0]);
      return [[{
        id: organizationId,
        name: organizationId === 7 ? 'Council' : 'SSC',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id, om.position_title')) {
      const organizationId = Number(params[0]);
      const userId = Number(params[1]);
      const isMember = (organizationId === 7 && [54, 66, 77].includes(userId))
        || (organizationId === 8 && userId === 88);
      return [isMember ? [{
        organization_id: organizationId,
        user_id: userId,
        membership_status: 'active',
        membership_role: userId === 77 ? 'member' : 'officer',
        position_title: userId === 77 ? 'Auditor' : 'Officer',
        organization_status: 'active',
      }] : []];
    }
    if (sql.includes('FROM organization_members om')) {
      const userId = Number(params[2]);
      return [[{
        id: 1,
        can_view: 1,
        can_manage: 0,
      }]];
    }
    if (sql.includes('FROM organization_meeting_minutes m')) {
      return [[{
        ...sourceMinutes,
        organization_id: 7,
        document_path: storedFilename,
        original_filename: 'official-minutes.pdf',
        mime_type: 'application/pdf',
        file_size: 31,
        creator_name: 'Minutes Uploader',
        created_at: new Date('2026-06-16T09:00:00Z'),
        updated_at: new Date('2026-06-16T09:00:00Z'),
      }]];
    }
    if (sql.includes('FROM organization_meeting_minutes') && sql.includes('document_path')) {
      return [[{
        document_path: storedFilename,
        original_filename: 'official-minutes.pdf',
        mime_type: 'application/pdf',
      }]];
    }
    return [[]];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: currentUserId,
      accountStatus: 'active',
      roles: [],
      permissions: currentUserId === 88 ? [] : ['organization.minutes_view'],
    };
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use('/organizations', require('../routes/organization-workspace.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  for (const userId of [54, 66, 77]) {
    currentUserId = userId;
    const listResponse = await request(app).get('/organizations/7/minutes');
    assert.equal(listResponse.status, 200);
    assert.equal(listResponse.body.locals.minutes.length, 1);
    assert.equal(listResponse.body.locals.canViewMinutes, true);
    const openResponse = await request(app).get('/organizations/7/minutes/31/document');
    assert.equal(openResponse.status, 200);
    assert.equal(openResponse.headers['content-type'], 'application/pdf');
    assert.match(openResponse.headers['content-disposition'], /inline; filename="official-minutes\.pdf"/);
    assert.match(openResponse.body.toString(), /shared meeting minutes/);
    const downloadResponse = await request(app).get('/organizations/7/minutes/31/document/download');
    assert.equal(downloadResponse.status, 200);
    assert.match(downloadResponse.headers['content-disposition'], /attachment; filename="?official-minutes\.pdf"?/);
  }

  currentUserId = 88;
  const crossOrganizationResponse = await request(app).get('/organizations/7/minutes/31/document');
  assert.equal(crossOrganizationResponse.status, 403);
});

test('an officer from another organization and a regular student cannot access minutes without permission', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_permission_grants')) return [[]];
    if (sql.includes('FROM organization_members om')) {
      return Number(params[3]) === 99
        ? [[{ id: 1, can_view: 0, can_manage: 0 }]]
        : [[]];
    }
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    return [[]];
  });

  await assert.rejects(listMeetingMinutes(7, 88), (error) => error.status === 403);
  await assert.rejects(getMeetingMinutesDocument(7, 99, 31), (error) => error.status === 403);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_meeting_minutes m')), false);
  assert.equal(queries.some(({ sql }) => sql.includes('FROM organization_meeting_minutes') && sql.includes('document_path')), false);
});

test('an explicitly authorized non-officer can access minutes through the existing permission system', async (t) => {
  const accessQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_permission_grants')) {
      accessQueries.push({ sql, params });
      return organizationGrantRows(['organization.minutes_view'], params);
    }
    if (sql.includes('FROM organization_members om')) {
      return [[{ id: 1, can_view: 1, can_manage: 0 }]];
    }
    if (sql.includes('FROM organization_meeting_minutes m')) return [[sourceMinutes]];
    return [[]];
  });

  const record = await getMeetingMinutes(7, 99, 31);

  assert.equal(record.minutes.id, 31);
  assert.deepEqual(accessQueries.map(({ params }) => params), [
    [7, 'organization.minutes_view'],
    [7, 'organization.minutes_manage'],
  ]);
  assert.match(accessQueries[0].sql, /organization_id = \?/);
});

test('minutes upload denies users without active organization membership before inserting', async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, '.uploads');
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sourcePath = path.join(uploadDirectory, randomUUID());
  await fs.writeFile(sourcePath, '%PDF-1.7 denied upload');
  const { calls, steps } = mockConnection(t, { allowAccess: false });
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    return [[]];
  });
  t.after(() => fs.rm(sourcePath, { force: true }));

  await assert.rejects(createMeetingMinutes({
    organizationId: 7,
    actorId: 54,
    input: { title: 'Monthly meeting', meetingDate: '2026-06-15' },
    file: {
      path: sourcePath,
      originalname: 'official-minutes.pdf',
      mimetype: 'application/pdf',
      size: 22,
    },
  }), (error) => error.status === 403);
  assert.equal(calls.some(({ sql }) => sql.startsWith('INSERT INTO organization_meeting_minutes')), false);
  assert.deepEqual(steps, ['begin', 'rollback', 'release']);
  await assert.rejects(fs.access(sourcePath));
});

test('minutes upload rejects a file whose content does not match its declared PDF type', async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, '.uploads');
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sourcePath = path.join(uploadDirectory, randomUUID());
  await fs.writeFile(sourcePath, 'not a PDF');
  const { steps } = mockConnection(t);
  t.after(() => fs.rm(sourcePath, { force: true }));

  await assert.rejects(createMeetingMinutes({
    organizationId: 7,
    actorId: 54,
    input: { title: 'Monthly meeting', meetingDate: '2026-06-15' },
    file: {
      path: sourcePath,
      originalname: 'fake-minutes.pdf',
      mimetype: 'application/pdf',
      size: 9,
    },
  }), { status: 400, message: /valid PDF or DOCX/ });
  assert.deepEqual(steps, []);
  await assert.rejects(fs.access(sourcePath));
});

test('organization settings endpoints are removed for active members', async (t) => {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{ id: 1, position_id: 3, position_title: 'Officer', position_is_active: 1 }]];
    }
    if (sql.includes('FROM organizations WHERE id')) {
      return [[{ id: Number(params[0]), organization_status: 'active', name: 'Council' }]];
    }
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id, om.position_title')) {
      return [[{ organization_id: 7, user_id: 54, membership_status: 'active', membership_role: 'officer' }]];
    }
    return [[]];
  });
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = { id: 54, accountStatus: 'active', roles: [], permissions: ['organization.branding_manage'] };
    req.session = {};
    next();
  });
  app.use('/organizations', require('../routes/organization-workspace.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const getSettings = await request(app).get('/organizations/7/settings');
  const postSettings = await request(app).post('/organizations/7/settings').type('form').send({ name: 'Changed' });
  assert.equal(getSettings.status, 404);
  assert.equal(postSettings.status, 404);
});

test('direct HTTP requests cannot bypass minutes or branding permission checks', async (t) => {
  const organizations = new Map([
    [7, { id: 7, name: 'Council', organization_status: 'active' }],
    [8, { id: 8, name: 'SSC', organization_status: 'active' }],
  ]);
  const accessChecks = [];
  const membershipStatus = 'active';
  let currentPermissions = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{ id: 1, position_id: 3, position_title: 'Officer', position_is_active: 1 }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(currentPermissions, params);
    }
    if (sql.includes('FROM organizations WHERE id')) return [[organizations.get(Number(params[0]))].filter(Boolean)];
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id, om.position_title')) {
      const orgId = Number(params[0]);
      return orgId === 7
        ? [[{ organization_id: 7, user_id: 54, membership_status: membershipStatus, membership_role: 'member' }]]
        : [[]];
    }
    if (sql.includes('INSERT INTO audit_logs')) {
      accessChecks.push(params);
      return [{ affectedRows: 1 }];
    }
    return [[]];
  });
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = { id: 54, accountStatus: 'active', roles: [], permissions: currentPermissions };
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use('/organizations', require('../routes/organization-workspace.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const deniedList = await request(app).get('/organizations/7/minutes').set('Accept', 'application/json');
  const deniedDetail = await request(app).get('/organizations/7/minutes/31').set('Accept', 'application/json');
  const deniedCreate = await request(app).post('/organizations/7/minutes').type('form').send({ title: 'x' });
  const deniedEdit = await request(app).get('/organizations/7/minutes/31/edit').set('Accept', 'application/json');
  const deniedCorrection = await request(app).get('/organizations/7/minutes/31/correct').set('Accept', 'application/json');
  const deniedUpdate = await request(app).post('/organizations/7/minutes/31/update').type('form').send({ content: 'x' });
  const deniedBranding = await request(app).post('/organizations/7/branding/logo').type('form');
  const deniedCalendar = await request(app).get('/organizations/7/calendar').set('Accept', 'application/json');
  const crossOrganization = await request(app).get('/organizations/8/minutes').set('Accept', 'application/json');
  const unavailableMinutesDelete = await request(app).post('/organizations/7/minutes/31/delete').type('form');

  for (const response of [deniedList, deniedDetail, deniedCreate, deniedBranding, deniedCalendar, crossOrganization]) {
    assert.equal(response.status, 403);
  }
  assert.equal(deniedEdit.status, 404);
  assert.equal(deniedCorrection.status, 404);
  assert.equal(deniedUpdate.status, 404);
  assert.equal(unavailableMinutesDelete.status, 403);
  currentPermissions = ['organization.document_manage'];
  const documentPermissionCannotManageBranding = await request(app).post('/organizations/7/branding/logo').type('form');
  assert.equal(documentPermissionCannotManageBranding.status, 403);

  const adminApp = express();
  adminApp.use(express.urlencoded({ extended: false }));
  adminApp.use((req, res, next) => {
    req.currentUser = { id: 1, accountStatus: 'active', roles: ['system_admin'], permissions: [] };
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode).json({ view, locals });
    next();
  });
  adminApp.use('/admin', require('../routes/admin.routes'));
  adminApp.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));
  const rejectedPermissionAssignment = await request(adminApp)
    .post('/admin/users/54/permissions')
    .set('Accept', 'application/json')
    .type('form')
    .send({ permissions: SYSTEM_PERMISSION_KEYS });
  assert.equal(rejectedPermissionAssignment.status, 403);
  assert.match(
    rejectedPermissionAssignment.body.message,
    /System permissions are determined by the System Admin role and cannot be assigned individually/,
  );

  const adminUserList = await request(adminApp).get('/admin/users').set('Accept', 'application/json');
  const adminOrganizationList = await request(adminApp).get('/admin/organizations').set('Accept', 'application/json');
  assert.equal(adminUserList.status, 200);
  assert.equal(adminOrganizationList.status, 200);

  const forgedUserApp = express();
  forgedUserApp.use(express.urlencoded({ extended: false }));
  forgedUserApp.use((req, res, next) => {
    req.currentUser = {
      id: 9,
      accountStatus: 'active',
      roles: ['student'],
      permissions: SYSTEM_PERMISSION_KEYS,
    };
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode).json({ view, locals });
    next();
  });
  forgedUserApp.use('/admin', require('../routes/admin.routes'));
  forgedUserApp.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));
  const forgedPermissionGrant = await request(forgedUserApp)
    .post('/admin/users/1/permissions')
    .set('Accept', 'application/json')
    .type('form')
    .send({ permissions: SYSTEM_PERMISSION_KEYS });
  assert.equal(forgedPermissionGrant.status, 403);
  assert.ok(accessChecks.length >= 5);
});

test('minutes upload page and route authorization depend on permissions, not position titles', async (t) => {
  const queries = [];
  let positionTitle = 'Secretary';
  let membershipRole = 'officer';
  let assignedPermissions = ['organization.minutes_view', 'organization.minutes_manage'];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: positionTitle ? 3 : null,
        position_title: positionTitle,
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return organizationGrantRows(assignedPermissions, params);
    }
    if (sql.includes('FROM organizations WHERE id')) {
      return [[{ id: Number(params[0]), name: 'Council', organization_status: 'active' }]];
    }
    if (sql.includes('SELECT om.id, om.organization_id, om.user_id, om.position_title')) {
      return [[{
        organization_id: 7,
        user_id: 54,
        membership_status: 'active',
        membership_role: membershipRole,
        position_title: positionTitle,
      }]];
    }
    if (sql.includes('FROM organization_members om')) {
      return [[{
        id: 1,
        position_title: positionTitle,
        can_view: Number(assignedPermissions.includes('organization.minutes_view')),
        can_manage: Number(assignedPermissions.includes('organization.minutes_manage')),
      }]];
    }
    return [[]];
  });
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 54, accountStatus: 'active', roles: [], permissions: assignedPermissions };
    req.session = {};
    res.renderPage = (view, locals) => res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use('/organizations', require('../routes/organization-workspace.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const page = await request(app).get('/organizations/7/minutes/new');
  assert.equal(page.status, 302);
  assert.equal(page.headers.location, '/organizations/7/minutes?upload=1');
  assert.ok(queries.some(({ sql }) => sql.includes("om.membership_status = 'active'")));
  const uploadPage = await request(app).get('/organizations/7/minutes?upload=1');
  assert.equal(uploadPage.status, 200);
  assert.equal(uploadPage.body.view, 'organization/minutes');
  assert.equal(uploadPage.body.locals.canManageMinutes, true);
  assert.equal(uploadPage.body.locals.uploadModalOpen, true);

  positionTitle = 'Public Relations Officer';
  membershipRole = 'officer';
  assignedPermissions = ['organization.minutes_view', 'organization.minutes_manage'];
  const otherPositionPage = await request(app).get('/organizations/7/minutes');
  assert.equal(otherPositionPage.status, 200);
  assert.equal(otherPositionPage.body.view, 'organization/minutes');
  assert.equal(otherPositionPage.body.locals.canManageMinutes, true);
  assert.deepEqual(otherPositionPage.body.locals.extraStyles, ['/css/organization-minutes.css']);
  const otherPositionForm = await request(app).get('/organizations/7/minutes/new');
  assert.equal(otherPositionForm.status, 302);
  assert.equal(otherPositionForm.headers.location, '/organizations/7/minutes?upload=1');

  positionTitle = 'Treasurer';
  membershipRole = 'member';
  assignedPermissions = ['organization.minutes_view'];
  const otherOfficerNewPage = await request(app).get('/organizations/7/minutes/new');
  assert.equal(otherOfficerNewPage.status, 403);
  const directUpload = await request(app)
    .post('/organizations/7/minutes')
    .field('title', 'Unauthorized upload')
    .field('meetingDate', '2026-06-15');
  assert.equal(directUpload.status, 403);

  assignedPermissions = ['organization.minutes_manage'];
  assert.equal((await request(app).get('/organizations/7/minutes')).status, 403);
  assert.equal((await request(app).get('/organizations/7/minutes/new')).status, 403);
  assert.equal(
    (await request(app).post('/organizations/7/minutes').field('title', 'Unauthorized upload').field('meetingDate', '2026-06-15')).status,
    403,
  );

  assert.equal((await request(app).get('/organizations/7/minutes/31/edit')).status, 404);
  assert.equal((await request(app).post('/organizations/7/minutes/31/update')).status, 404);
  assert.equal((await request(app).get('/organizations/7/minutes/31/correct')).status, 404);
  assert.equal((await request(app).post('/organizations/7/minutes/31/delete')).status, 403);
});

test('meeting minutes uploads render inside a permission-gated modal with restored errors', async () => {
  const html = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'minutes.ejs'),
    {
      organization: { id: 7, name: 'Council' },
      minutes: [],
      canManageMinutes: true,
      isSystemAdmin: true,
      academicYears: [{ id: 2026, name: '2026-2027', is_active: 1 }],
      maxFileBytes: 10 * 1024 * 1024,
      csrfToken: 'test-token',
      uploadModalOpen: true,
      uploadValues: { title: 'Board Meeting', meetingDate: '2026-06-15', academicYearId: '2026' },
      uploadErrors: { minutesDocument: 'Choose a PDF or DOCX file.' },
    }
  );
  assert.match(html, /data-open-organization-upload[\s\S]*aria-controls="organization-minutes-upload"/);
  assert.match(html, /id="organization-minutes-upload"[\s\S]*data-open-on-load="true"/);
  assert.match(html, /action="\/organizations\/7\/minutes"[\s\S]*enctype="multipart\/form-data"/);
  assert.match(html, /name="title"[^>]*value="Board Meeting"/);
  assert.match(html, /name="meetingDate"[^>]*value="2026-06-15"/);
  assert.match(html, /name="academicYearId"[\s\S]*value="2026"/);
  assert.match(html, /name="minutesDocument"[\s\S]*accept="\.pdf,\.docx/);
  assert.match(html, /Choose a PDF or DOCX file\./);
  assert.match(html, /data-organization-upload-filename/);
  assert.match(html, /data-close-organization-upload/);

  const readOnlyHtml = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'minutes.ejs'),
    {
      organization: { id: 7, name: 'Council' },
      minutes: [],
      canManageMinutes: false,
      isSystemAdmin: false,
      academicYears: [],
      maxFileBytes: 10 * 1024 * 1024,
      csrfToken: 'test-token',
    }
  );
  assert.doesNotMatch(readOnlyHtml, /organization-minutes-upload|Upload Minutes|Upload first minutes/);
});

test('workspace navigation and minutes render from the existing organization context', async () => {
  const common = {
    organization: { id: 7, name: 'Council', organization_status: 'active' },
    membership: { membership_role: 'officer' },
    currentUser: { id: 54, roles: [], permissions: ['organization.minutes_view', 'organization.minutes_manage'] },
    canViewEvents: true,
    canViewDocuments: true,
    canViewMinutes: true,
    canManageMinutes: true,
    canManageBranding: false,
    activeNav: 'workspace-minutes',
    csrfToken: 'test-csrf',
    maxFileBytes: 10 * 1024 * 1024,
  };
  const nav = await ejs.renderFile(path.join(root, 'views', 'organization', 'partials', 'nav.ejs'), common);
  assert.match(nav, /<p class="workspace-nav__section-title">Overview<\/p>/);
  assert.doesNotMatch(nav, /PAGE NAVIGATOR|Council|officer/);
  assert.match(nav, /href="\/organizations\/7\/minutes" aria-current="page"/);
  assert.match(nav, /Dashboard[\s\S]*?Calendar[\s\S]*?Documents[\s\S]*?Minutes[\s\S]*?Org\. Directory/);
  assert.doesNotMatch(nav, /Settings|\/settings/);
  const calendar = await ejs.renderFile(path.join(root, 'views', 'organization', 'calendar.ejs'), {
    ...common,
    activeNav: 'workspace-calendar',
    events: [{
      id: 8, title: 'Council assembly', start_at: new Date('2026-06-15T10:00:00Z'),
      end_at: new Date('2026-06-15T11:00:00Z'), calendar_date: '2026-06-15',
      poster_path: null, location: 'Campus', status: 'published',
    }],
    month: '2026-06',
    view: 'month',
    displayType: 'all',
    taskStatus: '',
    taskPriority: '',
    taskAssignee: '',
    taskAssignees: [],
    calendarTasks: [],
    previousMonth: '2026-05',
    nextMonth: '2026-07',
    canCreateEvent: false,
    cells: buildCalendarCells('2026-06', [{
      id: 8, title: 'Council assembly', start_at: new Date('2026-06-15T10:00:00Z'),
      calendar_date: '2026-06-15', poster_path: null, status: 'published',
    }]),
  });
  assert.match(calendar, /Organization Calendar/);
  assert.match(calendar, /Council assembly/);
  assert.equal((calendar.match(/class="governance-calendar__weekday"/g) || []).length, 7);
  assert.match(calendar, /organization-calendar__view-switcher/);
  assert.match(calendar, /organization-calendar__pagination/);
  assert.doesNotMatch(calendar, /class="workspace-nav"/);
  const emptyCalendar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'calendar.ejs'),
    {
      ...common,
      events: [],
      month: '2026-06',
      view: 'month',
      previousMonth: '2026-05',
      nextMonth: '2026-07',
      canCreateEvent: false,
      cells: buildCalendarCells('2026-06', []),
    }
  );
  assert.match(emptyCalendar, /class="organization-calendar__empty-state" role="status"/);
  assert.match(
    emptyCalendar,
    /<i class="nav-icon"\s+data-lucide="calendar-days"\s+aria-hidden="true"\s+focusable="false"><\/i>/
  );
  assert.match(emptyCalendar, /No events available yet for this month\./);
  const taskCalendarLocals = {
    ...common,
    activeNav: 'workspace-calendar',
    canManageRegistrations: true,
    currentAcademicYearId: 2026,
    events: [{
      id: 8, organization_id: 7, title: 'Council assembly', start_at: new Date('2026-06-15T10:00:00Z'),
      calendar_date: '2026-06-15', location: 'Campus', status: 'published',
      academic_year_id: 2026,
    }],
    calendarTasks: [{
      id: 41, title: 'Prepare agenda', status: 'completed', priority: 'normal',
      due_at: new Date('2026-06-15T12:00:00Z'), calendar_date: '2026-06-15',
      assignee_name: 'Officer', isOverdue: false, isCompleted: true,
    }],
    displayType: 'all',
    taskStatus: 'completed',
    taskPriority: '',
    taskAssignee: '',
    taskAssignees: [],
    month: '2026-06',
    view: 'list',
    previousMonth: '2026-05',
    nextMonth: '2026-07',
    canCreateEvent: false,
    cells: buildCalendarCells('2026-06', []),
  };
  const taskCalendar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'calendar.ejs'),
    taskCalendarLocals
  );
  assert.doesNotMatch(taskCalendar, /name="type"|data-calendar-filter|data-calendar-auto-submit|>Display<\/span>|<option[^>]*>All<\/option>|<option[^>]*>Events<\/option>/);
  assert.doesNotMatch(taskCalendar, /Task status|Task priority|Assigned officer|organization-task|My Tasks/);
  assert.doesNotMatch(taskCalendar, /type="month"|Show calendar/);
  assert.match(taskCalendar, /organization-calendar__view-switcher/);
  assert.match(taskCalendar, />Today</);
  assert.match(taskCalendar, /organization-calendar__pagination/);
  assert.match(taskCalendar, /href="\/organizations\/7\/calendar\?month=2026-05&view=list&week=2026-06-01"/);
  assert.match(taskCalendar, /Council assembly/);
  assert.match(taskCalendar, /<a class="button button--secondary button--small" href="\/organizations\/7\/events\/8">Details<\/a>/);
  assert.doesNotMatch(taskCalendar, />Edit Event<\/button>/);
  assert.match(taskCalendar, /Manage Registrations/);
  const taskMonthCalendar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'calendar.ejs'),
    {
      ...taskCalendarLocals,
      view: 'month',
      cells: buildCalendarCells('2026-06', [
        { id: 8, organization_id: 7, title: 'Council assembly', start_at: new Date('2026-06-15T10:00:00Z'), calendar_date: '2026-06-15', status: 'published', academic_year_id: 2026, itemType: 'event' },
        { ...taskCalendarLocals.calendarTasks[0], itemType: 'task' },
      ]),
    }
  );
  assert.match(taskMonthCalendar, /Council assembly/);
  assert.match(taskMonthCalendar, /class="governance-calendar__item organization-calendar__event-card organization-calendar__month-event" href="\/organizations\/7\/events\/8"/);
  assert.doesNotMatch(taskMonthCalendar, /organization-calendar__card-actions|>Details<\/a>/);
  assert.doesNotMatch(taskMonthCalendar, /href="\/organizations\/7\/events\/8\/registrations">Manage registrations/);
  const taskWeekCalendar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'calendar.ejs'),
    {
      ...taskCalendarLocals,
      view: 'week',
      cells: buildCalendarWeekCells('2026-06-15', [{
        id: 8,
        title: 'Council assembly',
        start_at: new Date('2026-06-15T10:00:00Z'),
        calendar_date: '2026-06-15',
        status: 'published',
        academic_year_id: 2026,
        itemType: 'event',
      }]),
    }
  );
  assert.match(taskWeekCalendar, /<a class="organization-calendar__card-action" href="\/organizations\/7\/events\/8">Details<\/a>/);
  assert.doesNotMatch(taskWeekCalendar, /href="\/organizations\/7\/events\/8\/registrations">Manage registrations/);
  const eventsOnlyCalendar = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'calendar.ejs'),
    {
      ...taskCalendarLocals,
      displayType: 'events',
      calendarTasks: [],
    }
  );
  assert.match(eventsOnlyCalendar, /Council assembly/);
  assert.doesNotMatch(eventsOnlyCalendar, /Prepare agenda/);
  const detail = await ejs.renderFile(path.join(root, 'views', 'organization', 'minutes-detail.ejs'), {
    ...common,
    minutes: {
      ...sourceMinutes,
      organization_id: 7,
      creator_name: 'Officer',
      created_at: new Date(),
      document_path: 'minutes.pdf',
      original_filename: 'official-minutes.pdf',
      file_size: 1024,
    },
  });
  assert.match(detail, /Uploaded by Officer/);
  assert.match(detail, /official-minutes\.pdf/);
  assert.match(detail, /Open minutes/);
  assert.match(detail, /Download minutes/);
  assert.doesNotMatch(detail, /Initial record/);
  const meetings = await ejs.renderFile(path.join(root, 'views', 'organization', 'minutes.ejs'), {
    ...common,
    isSystemAdmin: true,
    academicYears: [{ id: 2026, name: '2026-2027' }],
    minutes: [{
      id: 31,
      title: 'Council meeting',
      meeting_date: '2026-06-15',
      created_at: new Date('2026-06-16T10:00:00Z'),
      academic_year_id: 2026,
      document_path: 'stored.pdf',
      original_filename: 'official-minutes-with-a-deliberately-long-filename.pdf',
      creator_name: 'Minutes Uploader',
      correction_of_id: null,
    }],
  });
  assert.match(meetings, /Uploaded by|Minutes Uploader/);
  assert.match(meetings, /Upload official minutes/);
  assert.match(meetings, /class="organization-minutes__main-row"/);
  assert.match(meetings, /class="organization-minutes__information"/);
  assert.match(meetings, /class="organization-minutes__actions"/);
  assert.match(meetings, /Open<\/span>/);
  assert.match(meetings, /Download<\/span>/);
  for (const icon of ['external-link', 'download', 'trash-2']) {
    assert.equal((meetings.match(new RegExp(`data-lucide="${icon}"`, 'g')) || []).length, 1);
  }
  assert.match(meetings, /\/organizations\/7\/minutes\/31\/delete/);
  assert.match(meetings, /data-confirm-title="Delete this meeting record\?"/);
  assert.match(meetings, /title="official-minutes-with-a-deliberately-long-filename\.pdf"/);
  assert.match(meetings, /class="organization-minutes__year-row"/);
  assert.match(meetings, /name="academicYearId"/);
  assert.match(meetings, /data-adaptive-pagination-footer/);
  assert.match(meetings, /data-adaptive-pagination-label="meetings"/);
  assert.match(meetings, /data-meeting-minutes-search/);
  assert.match(meetings, /placeholder="Search meeting minutes"/);
  assert.match(meetings, /data-meeting-search-text="Council meeting official-minutes-with-a-deliberately-long-filename\.pdf 2026-06-15 June 15, 2026 Minutes Uploader/);
  assert.match(meetings, /data-meeting-minutes-empty hidden>No meeting minutes match your search\./);
  assert.match(meetings, /data-searchable-meeting-minute/);
  assert.doesNotMatch(meetings, /View details|\/edit|\/correct|Add correction/);
  assert.doesNotMatch(meetings, /data-meeting-minutes-search-results/);

  const officerMeetings = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'minutes.ejs'),
    {
      ...common,
      isSystemAdmin: false,
      academicYears: [],
      minutes: [{
        id: 31,
        title: 'Council meeting',
        meeting_date: '2026-06-15',
        document_path: 'stored.pdf',
        original_filename: 'official-minutes.pdf',
        creator_name: 'Minutes Uploader',
      }],
    }
  );
  assert.doesNotMatch(officerMeetings, /Academic year|academicYearId|resources\/minutes\/31\/academic-year/);

  const minutesStyles = await fs.readFile(
    path.join(root, 'public', 'css', 'organization-minutes.css'),
    'utf8'
  );
  assert.match(minutesStyles, /organization-minutes__main-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*justify-content:\s*space-between/s);
  assert.match(minutesStyles, /organization-minutes__information\s*\{[^}]*flex:\s*1;[^}]*min-width:\s*0/s);
  assert.match(minutesStyles, /text-overflow:\s*ellipsis/);
  assert.match(minutesStyles, /organization-minutes__actions\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.match(minutesStyles, /organization-minutes__footer > \.adaptive-table-pagination\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between/s);
  assert.match(minutesStyles, /@media \(max-width: 640px\)[\s\S]*organization-minutes__main-row[\s\S]*min-width:\s*560px/);
  const readOnlyMeetings = await ejs.renderFile(
    path.join(root, 'views', 'organization', 'minutes.ejs'),
    { ...common, canManageMinutes: false, minutes: [] }
  );
  assert.doesNotMatch(readOnlyMeetings, /Upload official minutes|Upload first minutes/);
  const uploadForm = await ejs.renderFile(path.join(root, 'views', 'organization', 'minutes-form.ejs'), {
    ...common,
    values: { title: 'Council meeting', meetingDate: '2026-06-15' },
    errors: {},
    maxFileBytes: 10485760,
  });
  assert.match(uploadForm, /Upload Official Meeting Minutes/);
  assert.match(uploadForm, /name="title"/);
  assert.match(uploadForm, /name="meetingDate"/);
  assert.match(uploadForm, /name="minutesDocument" type="file"/);
  assert.match(uploadForm, /accept="\.pdf,\.docx/);
  assert.doesNotMatch(uploadForm, /textarea|participants|correctionReason|name="content"/i);
});

test('workspace navigation hides permission-gated modules even for organization leaders', async () => {
  const nav = path.join(root, 'views', 'organization', 'partials', 'nav.ejs');
  const organization = { id: 7 };
  const membership = { membership_role: 'president' };
  const hiddenHtml = await ejs.renderFile(nav, {
    organization,
    membership,
    activeNav: null,
    locals: {
      canViewEvents: false,
      canViewDocuments: false,
      canViewMinutes: false,
      canManageMinutes: true,
      canManageMembers: false,
      organizationWorkspaceContext: { draftCount: 0 },
    },
  });
  assert.match(hiddenHtml, /Dashboard/);
  assert.match(hiddenHtml, /Org\. Directory/);
  assert.doesNotMatch(hiddenHtml, /All Events|Calendar|Documents|Minutes|Drafts/);

  const visibleHtml = await ejs.renderFile(nav, {
    organization,
    membership,
    activeNav: null,
    locals: {
      canViewEvents: true,
      canViewDocuments: true,
      canViewMinutes: true,
      canManageMinutes: false,
      canManageMembers: false,
      organizationWorkspaceContext: { draftCount: 0 },
    },
  });
  assert.match(visibleHtml, /All Events/);
  assert.match(visibleHtml, /Calendar/);
  assert.match(visibleHtml, /Documents/);
  assert.match(visibleHtml, /Minutes/);
});

test('meeting minutes live search debounces and restores records when cleared', async () => {
  const searchScript = await fs.readFile(
    path.join(root, 'public', 'js', 'organization-minutes-search.js'),
    'utf8',
  );
  const minutes = [
    { dataset: { meetingSearchText: 'council meeting official-minutes.pdf 2026-06-15 june 15, 2026 minutes uploader' }, hidden: false },
    { dataset: { meetingSearchText: 'budget committee budget-record.docx 2026-05-02 may 2, 2026 finance officer' }, hidden: false },
  ];
  const listeners = {};
  const search = {
    value: '',
    addEventListener(event, callback) {
      listeners[event] = callback;
    },
  };
  const emptyState = { hidden: true };
  let timerId = 0;
  const timers = new Map();
  const context = {
    document: {
      addEventListener: (_event, callback) => callback(),
      querySelector: (selector) => ({
        '[data-meeting-minutes-search]': search,
        '[data-meeting-minutes-empty]': emptyState,
      })[selector] || null,
      querySelectorAll: (selector) =>
        selector === '[data-searchable-meeting-minute]' ? minutes : [],
    },
    clearTimeout: (id) => timers.delete(id),
    setTimeout: (callback, delay) => {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
  };
  vm.runInNewContext(searchScript, context);

  search.value = 'council';
  listeners.input();
  assert.deepEqual(minutes.map((minute) => minute.hidden), [false, false]);
  assert.equal(timers.get(timerId).delay, 300);
  timers.get(timerId).callback();
  assert.deepEqual(minutes.map((minute) => minute.hidden), [false, true]);
  assert.equal(emptyState.hidden, true);

  search.value = '2026-05-02';
  listeners.input();
  timers.get(timerId).callback();
  assert.deepEqual(minutes.map((minute) => minute.hidden), [true, false]);

  search.value = 'no matching minutes';
  listeners.input();
  timers.get(timerId).callback();
  assert.deepEqual(minutes.map((minute) => minute.hidden), [true, true]);
  assert.equal(emptyState.hidden, false);

  search.value = '';
  listeners.input();
  timers.get(timerId).callback();
  assert.deepEqual(minutes.map((minute) => minute.hidden), [false, false]);
  assert.equal(emptyState.hidden, true);
});

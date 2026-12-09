const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  designatePresidentAuthority,
  endPresidentAuthorityTerm,
  getActivePresidentAuthority,
  listPresidentAuthorityHistory,
  replacePresidentAuthority,
  revokeActiveAuthoritiesForMembership,
  revokePresidentAuthority,
} = require('../services/organization-president-authority.service');

function createDatabase({
  isAdmin = true,
  organizationActive = true,
  academicYearExists = true,
  membershipExists = true,
  userActive = true,
  membershipId = 31,
  membershipOrganizationId = 7,
  membershipUserId = 17,
  assignmentExists = true,
  assignmentId = 41,
  assignmentOrganizationId = 7,
  assignmentAcademicYearId = 12,
  assignmentUserId = 17,
  assignmentPositionId = 8,
  positionActive = true,
  activeAuthorities = [],
  failInsert = null,
  failAudit = null,
} = {}) {
  const state = {
    authorities: activeAuthorities.map((authority) => ({ ...authority })),
    audits: [],
    nextId: 20,
  };
  let lockChain = Promise.resolve();
  const queries = [];
  let connectionCount = 0;

  function snapshot() {
    return {
      authorities: state.authorities.map((authority) => ({ ...authority })),
      audits: state.audits.map((audit) => ({ ...audit })),
      nextId: state.nextId,
    };
  }

  function restore(saved) {
    state.authorities = saved.authorities;
    state.audits = saved.audits;
    state.nextId = saved.nextId;
  }

  async function getConnection() {
    connectionCount += 1;
    let unlock = null;
    let savedState = null;
    let transaction = false;
    return {
      async beginTransaction() {
        transaction = true;
      },
      async execute(sql, params = []) {
        queries.push({ sql, params: [...params] });
        if (sql.includes("r.name = 'system_admin'")) {
          return [isAdmin ? [{ 1: 1 }] : [], []];
        }
        if (sql.includes('FROM organizations') && sql.includes('WHERE id = ?')
          && !sql.includes('organization_status')) {
          return [[{ id: params[0] }], []];
        }
        if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
          let release;
          const next = new Promise((resolve) => { release = resolve; });
          const previous = lockChain;
          lockChain = previous.then(() => next);
          await previous;
          unlock = release;
          savedState = snapshot();
          return [organizationActive ? [{ id: params[0] }] : [], []];
        }
        if (sql.includes('FROM organization_year_catalog yc')) {
          return [academicYearExists ? [{ id: params[1] }] : [], []];
        }
        if (sql.includes('FROM organization_members om')) {
          const requiresActiveUser = sql.includes("u.account_status = 'active'");
          const validMembership = membershipExists
            && (!requiresActiveUser || userActive)
            && Number(params[0]) === Number(membershipId)
            && Number(params[1]) === Number(membershipOrganizationId)
            && Number(params[2]) === Number(membershipUserId);
          return [validMembership ? [{ id: params[0] }] : [], []];
        }
        if (sql.includes('FROM organization_year_members')) {
          const validAssignment = assignmentExists
            && Number(params[0]) === Number(assignmentId)
            && Number(params[1]) === Number(assignmentOrganizationId)
            && Number(params[2]) === Number(assignmentAcademicYearId)
            && Number(params[3]) === Number(assignmentUserId);
          return [validAssignment
            ? [{ id: params[0], position_id: assignmentPositionId }]
            : [], []];
        }
        if (sql.includes('FROM organization_year_positions')) {
          const validPosition = positionActive
            && Number(params[0]) === Number(assignmentPositionId)
            && Number(params[1]) === Number(assignmentOrganizationId)
            && Number(params[2]) === Number(assignmentAcademicYearId);
          return [validPosition ? [{ id: params[0] }] : [], []];
        }
        if (sql.includes('FROM organization_president_authorities')
          && sql.includes('membership_id = ? AND user_id = ?')
          && sql.includes('ended_at IS NULL AND revoked_at IS NULL')) {
          return [state.authorities.filter((authority) =>
            Number(authority.organization_id) === Number(params[0])
            && Number(authority.membership_id) === Number(params[1])
            && Number(authority.user_id) === Number(params[2])
            && authority.ended_at === null
            && authority.revoked_at === null
          ).map((authority) => ({ ...authority })), []];
        }
        if (sql.includes('FROM organization_president_authorities')
          && sql.includes('ended_at IS NULL AND revoked_at IS NULL')) {
          return [state.authorities.filter((authority) =>
            Number(authority.organization_id) === Number(params[0])
            && Number(authority.academic_year_id) === Number(params[1])
            && authority.ended_at === null
            && authority.revoked_at === null
          ).map((authority) => ({ ...authority })), []];
        }
        if (sql.includes('UPDATE organization_president_authorities')) {
          const isRevocation = sql.includes('SET revoked_at');
          const [actorOrId, reasonOrOrganization, idOrYear, organizationOrUndefined, yearOrUndefined] = params;
          const id = isRevocation ? idOrYear : actorOrId;
          const organizationId = isRevocation ? organizationOrUndefined : reasonOrOrganization;
          const academicYearId = isRevocation ? yearOrUndefined : idOrYear;
          const authority = state.authorities.find((item) =>
            Number(item.id) === Number(id)
            && Number(item.organization_id) === Number(organizationId)
            && Number(item.academic_year_id) === Number(academicYearId)
            && item.ended_at === null
            && item.revoked_at === null
          );
          if (!authority) return [{ affectedRows: 0 }, []];
          if (isRevocation) {
            authority.revoked_at = '2026-12-06 01:00:00';
            authority.revoked_by = actorOrId;
            authority.replacement_reason = reasonOrOrganization;
          } else {
            authority.ended_at = '2026-12-06 01:00:00';
          }
          return [{ affectedRows: 1 }, []];
        }
        if (sql.includes('INSERT INTO organization_president_authorities')) {
          if (failInsert) throw failInsert;
          if (state.authorities.some((authority) =>
            Number(authority.organization_id) === Number(params[0])
            && Number(authority.academic_year_id) === Number(params[1])
            && authority.ended_at === null
            && authority.revoked_at === null
          )) {
            const error = new Error('duplicate active scope');
            error.code = 'ER_DUP_ENTRY';
            throw error;
          }
          const authority = {
            id: state.nextId++,
            organization_id: params[0],
            academic_year_id: params[1],
            membership_id: params[2],
            assignment_id: params[3],
            user_id: params[4],
            designated_by: params[5],
            designated_at: '2026-12-06 01:00:00',
            ended_at: null,
            revoked_at: null,
            revoked_by: null,
            replacement_reason: null,
          };
          state.authorities.push(authority);
          return [{ insertId: authority.id }, []];
        }
        if (sql.includes('INSERT INTO audit_logs')) {
          if (failAudit) throw failAudit;
          state.audits.push({
            actorUserId: params[0],
            action: params[1],
            targetType: params[2],
            targetId: params[3],
            details: params[4],
          });
          return [{ insertId: state.audits.length }, []];
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      async commit() {
        transaction = false;
        if (unlock) unlock();
        unlock = null;
      },
      async rollback() {
        if (transaction && savedState) restore(savedState);
        transaction = false;
        if (unlock) unlock();
        unlock = null;
      },
      release() {
        if (unlock) unlock();
        unlock = null;
      },
    };
  }

  return {
    state,
    queries,
    getConnection,
    get connectionCount() { return connectionCount; },
  };
}

function installDatabaseMock(t, options) {
  const database = createDatabase(options);
  t.mock.method(pool, 'getConnection', database.getConnection);
  return database;
}

const validDesignation = {
  organizationId: 7,
  academicYearId: 12,
  membershipId: 31,
  assignmentId: 41,
  userId: 17,
  actorId: 1,
};

function activeAuthority(overrides = {}) {
  return {
    id: 9,
    organization_id: 7,
    academic_year_id: 12,
    membership_id: 30,
    assignment_id: 40,
    user_id: 16,
    designated_by: 1,
    designated_at: '2026-01-01 09:00:00',
    ended_at: null,
    revoked_at: null,
    revoked_by: null,
    replacement_reason: null,
    ...overrides,
  };
}

test('designates a validated participant and records an audit event atomically', async (t) => {
  const database = installDatabaseMock(t);

  const id = await designatePresidentAuthority(validDesignation);

  assert.equal(id, 20);
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.authorities[0].user_id, 17);
  assert.equal(database.state.authorities[0].designated_by, 1);
  assert.deepEqual(database.state.audits.map(({ action }) => action), [
    'admin.organization_president_authority_designated',
  ]);
  assert.ok(database.queries.some(({ sql }) => sql.includes('organization_year_positions')
    && sql.includes('is_active = 1')));
  assert.ok(database.queries.some(({ sql }) => sql.includes('organization_year_catalog')
    && sql.includes('organization_academic_years')));
});

test('rejects inactive System Admin actors before writing a designation', async (t) => {
  const database = installDatabaseMock(t, { isAdmin: false });

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { name: 'OrganizationPresidentAuthorityError', status: 403 }
  );
  assert.equal(database.state.authorities.length, 0);
  assert.equal(database.state.audits.length, 0);
});

test('rejects inactive organizations and unavailable academic years', async (t) => {
  const inactiveOrganization = installDatabaseMock(t, { organizationActive: false });
  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 404, message: /Organization not found or inactive/ }
  );
  assert.equal(inactiveOrganization.state.authorities.length, 0);

  const unavailableYear = installDatabaseMock(t, { academicYearExists: false });
  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 404, message: /Academic year is not available/ }
  );
  assert.equal(unavailableYear.state.authorities.length, 0);
});

test('rejects invalid membership, assignment, and inactive or missing position', async (t) => {
  const invalidMembership = installDatabaseMock(t, { membershipExists: false });
  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 404, message: /active organization member/ }
  );
  assert.equal(invalidMembership.state.authorities.length, 0);

  const invalidAssignment = installDatabaseMock(t, { assignmentExists: false });
  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 409, message: /valid academic-year assignment/ }
  );
  assert.equal(invalidAssignment.state.authorities.length, 0);

  const inactivePosition = installDatabaseMock(t, { positionActive: false });
  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 409, message: /active position/ }
  );
  assert.equal(inactivePosition.state.authorities.length, 0);
});

test('rejects inactive user accounts', async (t) => {
  const database = installDatabaseMock(t, { userActive: false });

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 404, message: /active organization member with an active account/ }
  );
  const membershipQuery = database.queries.find(({ sql }) =>
    sql.includes('FROM organization_members om')
  );
  assert.match(membershipQuery.sql, /u\.account_status = 'active'/);
  assert.equal(database.state.authorities.length, 0);
});

test('rejects an assignment that does not match the selected member and academic year', async (t) => {
  const database = installDatabaseMock(t, {
    assignmentUserId: 18,
    assignmentAcademicYearId: 13,
  });

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 409, message: /valid academic-year assignment/ }
  );
  const assignmentQuery = database.queries.find(({ sql }) =>
    sql.includes('FROM organization_year_members')
  );
  assert.deepEqual(assignmentQuery.params, [
    validDesignation.assignmentId,
    validDesignation.organizationId,
    validDesignation.academicYearId,
    validDesignation.userId,
  ]);
  assert.equal(database.state.authorities.length, 0);
});

test('rejects a second active designation for the same organization and year', async (t) => {
  const database = installDatabaseMock(t, {
    activeAuthorities: [activeAuthority()],
  });

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 409, message: /already exists/ }
  );
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.audits.length, 0);
});

test('maps a database unique-scope conflict to a conflict response', async (t) => {
  const duplicateError = new Error('duplicate active scope');
  duplicateError.code = 'ER_DUP_ENTRY';
  const database = installDatabaseMock(t, { failInsert: duplicateError });

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    { status: 409, message: /active President Authority already exists/ }
  );
  assert.equal(database.state.authorities.length, 0);
  assert.equal(database.state.audits.length, 0);
});

test('rejects invalid and malformed IDs before acquiring a database connection', async (t) => {
  const database = installDatabaseMock(t);
  const invalidInputs = [
    () => designatePresidentAuthority({ ...validDesignation, organizationId: '7x' }),
    () => designatePresidentAuthority({ ...validDesignation, actorId: '-1' }),
    () => getActivePresidentAuthority({
      organizationId: Number.MAX_SAFE_INTEGER + 1,
      academicYearId: 12,
    }),
    () => listPresidentAuthorityHistory({ organizationId: 7, academicYearId: '12x' }),
    () => replacePresidentAuthority({
      ...validDesignation,
      currentAuthorityId: '09',
    }),
    () => revokePresidentAuthority({
      organizationId: 7,
      academicYearId: 12,
      authorityId: '1.2',
      actorId: 1,
    }),
  ];

  for (const invoke of invalidInputs) {
    await assert.rejects(invoke, {
      name: 'OrganizationPresidentAuthorityError',
      message: /valid/,
    });
  }
  assert.equal(database.connectionCount, 0);
});

test('replaces the active designation while preserving the previous record', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, { activeAuthorities: [previous] });

  const newId = await replacePresidentAuthority({
    ...validDesignation,
    currentAuthorityId: previous.id,
    replacementReason: 'Annual election',
  });

  assert.equal(newId, 20);
  assert.equal(database.state.authorities.length, 2);
  assert.equal(database.state.authorities[0].id, previous.id);
  assert.equal(database.state.authorities[0].revoked_by, validDesignation.actorId);
  assert.equal(database.state.authorities[0].replacement_reason, 'Annual election');
  assert.equal(database.state.authorities[1].user_id, validDesignation.userId);
  assert.equal(database.state.authorities.filter((authority) =>
    authority.ended_at === null && authority.revoked_at === null
  ).length, 1);
  assert.deepEqual(database.state.audits.map(({ action }) => action), [
    'admin.organization_president_authority_replaced',
  ]);
});

test('rolls back replacement when the new designation insert fails', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, {
    activeAuthorities: [previous],
    failInsert: new Error('insert failed'),
  });

  await assert.rejects(
    replacePresidentAuthority({
      ...validDesignation,
      currentAuthorityId: previous.id,
      replacementReason: 'Annual election',
    }),
    /insert failed/
  );
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, null);
  assert.equal(database.state.audits.length, 0);
});

test('rolls back designation when audit logging fails', async (t) => {
  const database = installDatabaseMock(t, {
    failAudit: new Error('audit insert failed'),
  });
  t.mock.method(console, 'error', () => {});

  await assert.rejects(
    designatePresidentAuthority(validDesignation),
    /audit insert failed/
  );
  assert.equal(database.state.authorities.length, 0);
  assert.equal(database.state.audits.length, 0);
});

test('rolls back replacement when audit logging fails', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, {
    activeAuthorities: [previous],
    failAudit: new Error('audit insert failed'),
  });
  t.mock.method(console, 'error', () => {});

  await assert.rejects(
    replacePresidentAuthority({
      ...validDesignation,
      currentAuthorityId: previous.id,
      replacementReason: 'Annual election',
    }),
    /audit insert failed/
  );
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.authorities[0].id, previous.id);
  assert.equal(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, null);
  assert.equal(database.state.audits.length, 0);
});

test('replacement with an invalid participant preserves the previous active designation', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, {
    activeAuthorities: [previous],
    assignmentUserId: 18,
  });

  await assert.rejects(
    replacePresidentAuthority({
      ...validDesignation,
      currentAuthorityId: previous.id,
    }),
    { status: 409, message: /valid academic-year assignment/ }
  );
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.authorities[0].id, previous.id);
  assert.equal(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, null);
  assert.equal(database.state.audits.length, 0);
});

test('revokes an active authority without deleting its history', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, { activeAuthorities: [previous] });

  const result = await revokePresidentAuthority({
    organizationId: 7,
    academicYearId: 12,
    authorityId: previous.id,
    actorId: 1,
    replacementReason: 'Membership ended',
  });

  assert.equal(result, previous.id);
  assert.equal(database.state.authorities.length, 1);
  assert.notEqual(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, 1);
  assert.equal(database.state.authorities[0].ended_at, null);
  assert.equal(database.state.audits[0].action, 'admin.organization_president_authority_revoked');
});

test('revokes every active authority for a removed member inside the caller transaction', async (t) => {
  const database = installDatabaseMock(t, {
    activeAuthorities: [
      activeAuthority({ id: 9, membership_id: 31, user_id: 17 }),
      activeAuthority({ id: 10, academic_year_id: 13, membership_id: 31, user_id: 17 }),
      activeAuthority({ id: 11, membership_id: 32, user_id: 18 }),
    ],
  });
  const connection = await database.getConnection();
  await connection.beginTransaction();

  const revokedIds = await revokeActiveAuthoritiesForMembership({
    connection,
    organizationId: 7,
    membershipId: 31,
    userId: 17,
    actorId: 1,
  });
  await connection.commit();
  connection.release();

  assert.deepEqual(revokedIds, [9, 10]);
  assert.equal(database.connectionCount, 1);
  assert.deepEqual(database.state.authorities.map(({ id, revoked_by }) => [id, revoked_by]), [
    [9, 1],
    [10, 1],
    [11, null],
  ]);
  assert.deepEqual(database.state.audits.map(({ targetId, action }) => [targetId, action]), [
    ['9', 'admin.organization_president_authority_revoked'],
    ['10', 'admin.organization_president_authority_revoked'],
  ]);
});

test('rolls back revocation when audit logging fails', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, {
    activeAuthorities: [previous],
    failAudit: new Error('audit insert failed'),
  });
  t.mock.method(console, 'error', () => {});

  await assert.rejects(
    revokePresidentAuthority({
      organizationId: 7,
      academicYearId: 12,
      authorityId: previous.id,
      actorId: 1,
    }),
    /audit insert failed/
  );
  assert.equal(database.state.authorities.length, 1);
  assert.equal(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, null);
  assert.equal(database.state.audits.length, 0);
});

test('normal term completion sets ended_at and leaves revocation fields empty', async (t) => {
  const previous = activeAuthority();
  const database = installDatabaseMock(t, { activeAuthorities: [previous] });

  await endPresidentAuthorityTerm({
    organizationId: 7,
    academicYearId: 12,
    authorityId: previous.id,
    actorId: 1,
  });

  assert.notEqual(database.state.authorities[0].ended_at, null);
  assert.equal(database.state.authorities[0].revoked_at, null);
  assert.equal(database.state.authorities[0].revoked_by, null);
  assert.equal(database.state.audits[0].action, 'admin.organization_president_authority_ended');
});

test('serializes competing designations and leaves one active record', async (t) => {
  const database = installDatabaseMock(t);
  const results = await Promise.allSettled([
    designatePresidentAuthority(validDesignation),
    designatePresidentAuthority(validDesignation),
  ]);

  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.equal(rejected.reason.status, 409);
  assert.equal(database.state.authorities.length, 1);
  assert.ok(database.queries.filter(({ sql }) =>
    sql.includes('FROM organizations') && sql.includes('FOR UPDATE')
  ).length === 2);
});

test('reads the active designation and historical designation records by scope', async (t) => {
  const database = installDatabaseMock(t);
  const history = [
    { id: 1, organization_id: 7, academic_year_id: 12 },
    { id: 2, organization_id: 7, academic_year_id: 11 },
    { id: 3, organization_id: 8, academic_year_id: 12 },
  ];
  t.mock.method(pool, 'execute', async (sql, params) => {
    database.queries.push({ sql, params });
    if (sql.includes('FROM organization_president_authorities a')
      && sql.includes('ended_at IS NULL AND a.revoked_at IS NULL')) {
      return [[{ id: 9, organization_id: params[0], academic_year_id: params[1] }], []];
    }
    if (sql.includes('FROM organization_president_authorities a')
      && sql.includes('ORDER BY a.academic_year_id DESC')) {
      return [history.filter((row) =>
        Number(row.organization_id) === Number(params[0])
        && Number(row.academic_year_id) === Number(params[1])
      ), []];
    }
    throw new Error(`Unexpected pool query: ${sql}`);
  });

  assert.deepEqual(
    await getActivePresidentAuthority({ organizationId: 7, academicYearId: 12 }),
    { id: 9, organization_id: 7, academic_year_id: 12 }
  );
  assert.deepEqual(
    await listPresidentAuthorityHistory({ organizationId: 7, academicYearId: 12 }),
    [{ id: 1, organization_id: 7, academic_year_id: 12 }]
  );
  const historyQuery = database.queries.find(({ sql }) =>
    sql.includes('ORDER BY a.academic_year_id DESC')
  );
  assert.match(historyQuery.sql, /WHERE a\.organization_id = \?[\s\S]*AND a\.academic_year_id = \?/);
  assert.deepEqual(historyQuery.params, [7, 12]);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const {
  registerForEvent,
  cancelRegistration,
  RegistrationError,
} = require('../services/event-registration.service');

function futureEvent(overrides = {}) {
  const now = Date.now();
  return {
    id: 41,
    organization_id: 7,
    title: 'Student Forum',
    status: 'published',
    start_at: new Date(now + 2 * 60 * 60 * 1000),
    end_at: new Date(now + 3 * 60 * 60 * 1000),
    registration_opens_at: new Date(now - 60 * 60 * 1000),
    registration_closes_at: new Date(now + 60 * 60 * 1000),
    capacity: 20,
    waitlist_enabled: 1,
    registration_required: 0,
    ...overrides,
  };
}

function createConnection({ event = futureEvent(), registrations = [], activeCount = 0 } = {}) {
  const statements = [];
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async execute(sql, parameters = []) {
      statements.push({ sql, parameters });
      if (sql.includes('FROM events e')) return [[event]];
      if (sql.includes('FROM events WHERE id =')) return [[event]];
      if (sql.includes('SELECT id, status FROM event_registrations')) return [registrations];
      if (sql.includes('SELECT COUNT(*) AS active_count')) return [[{ active_count: activeCount }]];
      if (sql.includes('FROM organization_members om')) return [[]];
      return [{ insertId: 1, affectedRows: 1 }];
    },
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
  };
  return {
    connection,
    statements,
    wasRolledBack: () => rolledBack,
  };
}

test('direct registration is rejected when no registration timeframe is configured', async (t) => {
  const mock = createConnection({
    event: futureEvent({
      registration_opens_at: null,
      registration_closes_at: null,
      registration_required: 1,
    }),
  });
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  await assert.rejects(
    registerForEvent(41, 27),
    (error) => error instanceof RegistrationError && error.statusCode === 409,
  );
  assert.equal(mock.wasRolledBack(), true);
  assert.equal(mock.statements.some(({ sql }) => sql.includes('INSERT INTO event_registrations')), false);
  assert.equal(mock.statements.some(({ sql }) => sql.includes('event_interests')), false);
});

test('a configured timeframe requires registration even if the stored flag says otherwise', async (t) => {
  const mock = createConnection();
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  const result = await registerForEvent(41, 27);

  assert.equal(result.status, 'registered');
  assert.ok(mock.statements.some(({ sql }) => sql.includes("VALUES (?, ?, 'registered'")));
  assert.equal(mock.statements.some(({ sql }) => sql.includes("'waitlisted'")), false);
});

test('a full event rejects registration without creating or changing a waitlist record', async (t) => {
  const mock = createConnection({
    event: futureEvent({ capacity: 1 }),
    activeCount: 1,
  });
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  await assert.rejects(
    registerForEvent(41, 27),
    (error) => error instanceof RegistrationError
      && error.statusCode === 409
      && error.message === 'This activity is fully booked.',
  );
  assert.equal(mock.wasRolledBack(), true);
  assert.equal(mock.statements.some(({ sql }) => /INSERT INTO event_registrations/.test(sql)), false);
  assert.equal(mock.statements.some(({ sql }) => /UPDATE event_registrations/.test(sql)), false);
  assert.equal(mock.statements.some(({ sql }) => /waitlisted|waitlist_position/.test(sql)), false);
});

test('a legacy waitlisted registration cannot be reactivated or rewritten online', async (t) => {
  const mock = createConnection({
    registrations: [{ id: 91, status: 'waitlisted' }],
  });
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  await assert.rejects(
    registerForEvent(41, 27),
    (error) => error instanceof RegistrationError && error.statusCode === 409,
  );
  assert.equal(mock.statements.some(({ sql }) => /INSERT INTO event_registrations|UPDATE event_registrations/.test(sql)), false);
});

test('legacy waitlisted records cannot be changed through the cancellation endpoint', async (t) => {
  const mock = createConnection({
    registrations: [{ id: 91, status: 'waitlisted' }],
  });
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  await assert.rejects(
    cancelRegistration(41, 27),
    (error) => error instanceof RegistrationError && error.statusCode === 409,
  );
  assert.equal(mock.statements.some(({ sql }) => /UPDATE event_registrations/.test(sql)), false);
});

test('cancelling a confirmed registration does not promote or modify legacy waitlist rows', async (t) => {
  const mock = createConnection({
    registrations: [{ id: 91, status: 'registered' }],
  });
  t.mock.method(pool, 'getConnection', async () => mock.connection);

  const result = await cancelRegistration(41, 27);

  assert.equal(result.previousStatus, 'registered');
  assert.ok(mock.statements.some(({ sql }) => /UPDATE event_registrations/.test(sql)));
  assert.equal(mock.statements.some(({ sql }) => /waitlisted|waitlist_position/.test(sql)), false);
});

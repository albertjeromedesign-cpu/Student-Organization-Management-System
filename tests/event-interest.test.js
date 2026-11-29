const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const {
  EventInterestError,
  setEventInterest,
} = require('../services/event-interest.service');

function fakeConnection(event) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  return {
    statements,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
    async beginTransaction() {},
    async execute(sql, parameters) {
      statements.push({ sql, parameters });
      if (sql.includes('FROM events e')) return [[event]];
      return [{ affectedRows: 1 }];
    },
    async commit() { committed = true; },
    async rollback() { rolledBack = true; },
    release() {},
  };
}

test('a student can mark a published event as interested with a unique per-user record', async (t) => {
  const connection = fakeConnection({
    id: 41,
    title: 'Campus workshop',
    status: 'published',
    end_at: new Date(Date.now() + 60 * 60 * 1000),
    is_publicly_visible: 1,
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await setEventInterest(41, 27, true);

  assert.deepEqual(result, { interested: true, eventTitle: 'Campus workshop' });
  assert.equal(connection.committed, true);
  assert.equal(connection.rolledBack, false);
  const insert = connection.statements.find(({ sql }) => sql.includes('INSERT INTO event_interests'));
  assert.deepEqual(insert.parameters, [41, 27]);
  assert.match(insert.sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(connection.statements.some(({ sql }) => sql.includes('event_registrations')), false);
});

test('removing interest is allowed for an event that is no longer available', async (t) => {
  const connection = fakeConnection({
    id: 41,
    title: 'Campus workshop',
    status: 'completed',
    end_at: new Date(Date.now() - 60 * 60 * 1000),
    is_publicly_visible: 0,
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await setEventInterest(41, 27, false);

  assert.deepEqual(result, { interested: false, eventTitle: 'Campus workshop' });
  assert.equal(connection.committed, true);
  const removal = connection.statements.find(({ sql }) => sql.includes('DELETE FROM event_interests'));
  assert.deepEqual(removal.parameters, [41, 27]);
});

test('a student cannot add interest to a cancelled event', async (t) => {
  const connection = fakeConnection({
    id: 41,
    title: 'Campus workshop',
    status: 'cancelled',
    end_at: new Date(Date.now() + 60 * 60 * 1000),
    is_publicly_visible: 1,
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    setEventInterest(41, 27, true),
    (error) => error instanceof EventInterestError && error.statusCode === 409,
  );
  assert.equal(connection.committed, false);
  assert.equal(connection.rolledBack, true);
  assert.equal(connection.statements.some(({ sql }) => sql.includes('INSERT INTO event_interests')), false);
});

test('a student cannot add interest to an expired event', async (t) => {
  const connection = fakeConnection({
    id: 41,
    title: 'Campus workshop',
    status: 'published',
    end_at: new Date(Date.now() - 60 * 60 * 1000),
    is_publicly_visible: 1,
  });
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    setEventInterest(41, 27, true),
    (error) => error instanceof EventInterestError && error.statusCode === 409,
  );
  assert.equal(connection.rolledBack, true);
  assert.equal(connection.statements.some(({ sql }) => sql.includes('INSERT INTO event_interests')), false);
});

test('interest updates reject invalid intent before opening a database connection', async (t) => {
  t.mock.method(pool, 'getConnection', async () => {
    throw new Error('Database connection should not be requested.');
  });

  await assert.rejects(
    setEventInterest(41, 27, '1'),
    (error) => error instanceof EventInterestError && error.statusCode === 400,
  );
});

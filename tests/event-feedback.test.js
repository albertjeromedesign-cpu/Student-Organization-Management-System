const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pool, closePool } = require('../config/database');
const {
  EventFeedbackError,
  listEventFeedback,
  submitEventFeedback,
} = require('../services/event-feedback.service');

function createConnection({
  eventRows = [{ id: 8, status: 'completed' }],
  registrationRows = [{ id: 21 }],
  existingRows = [],
  insertError = null,
} = {}) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  let released = false;
  const connection = {
    async beginTransaction() {},
    async commit() {
      committed = true;
    },
    async rollback() {
      rolledBack = true;
    },
    release() {
      released = true;
    },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM events')) return [eventRows];
      if (sql.includes('FROM event_registrations')) return [registrationRows];
      if (sql.includes('FROM event_feedback')) return [existingRows];
      if (sql.includes('INSERT INTO event_feedback')) {
        if (insertError) throw insertError;
        return [{ insertId: 55 }];
      }
      throw new Error(`Unexpected SQL in event feedback test: ${sql}`);
    },
  };
  return {
    connection,
    statements,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
    get released() { return released; },
  };
}

test('a registered user can submit one feedback entry for a completed event', async (t) => {
  const db = createConnection();
  t.mock.method(pool, 'getConnection', async () => db.connection);

  const result = await submitEventFeedback({
    eventId: '8',
    userId: 27,
    rating: '5',
    reviewText: '  A thoughtful event.  ',
  });

  assert.deepEqual(result, { id: 55 });
  assert.equal(db.committed, true);
  assert.equal(db.rolledBack, false);
  assert.equal(db.released, true);
  assert.match(db.statements[0].sql, /FROM events WHERE id = \? AND deleted_at IS NULL FOR UPDATE/);
  assert.match(db.statements[1].sql, /status = 'registered'/);
  assert.deepEqual(db.statements[1].params, [8, 27]);
  assert.deepEqual(db.statements[3].params, [8, 27, 5, 'A thoughtful event.']);
});

test('feedback submission rejects invalid ratings and empty or oversized reviews before database access', async (t) => {
  t.mock.method(pool, 'getConnection', async () => {
    throw new Error('Invalid feedback should not reach the database.');
  });

  for (const input of [
    { rating: '0', reviewText: 'Review' },
    { rating: '6', reviewText: 'Review' },
    { rating: '2.5', reviewText: 'Review' },
    { rating: '3', reviewText: '   ' },
    { rating: '3', reviewText: 'x'.repeat(2001) },
  ]) {
    await assert.rejects(
      submitEventFeedback({ eventId: 8, userId: 27, ...input }),
      (error) => error instanceof EventFeedbackError && error.statusCode === 400
    );
  }
});

test('feedback submission rejects a missing event', async (t) => {
  const db = createConnection({ eventRows: [] });
  t.mock.method(pool, 'getConnection', async () => db.connection);

  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError && error.statusCode === 404
  );
  assert.equal(db.rolledBack, true);
  assert.equal(db.released, true);
});

test('feedback submission rejects users without a registered status', async (t) => {
  const unregisteredDb = createConnection({ registrationRows: [] });
  t.mock.method(pool, 'getConnection', async () => unregisteredDb.connection);
  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError
      && error.message === 'Only registered participants can rate and review this event.'
  );
  assert.equal(unregisteredDb.statements.some(({ sql }) => sql.includes('INSERT INTO event_feedback')), false);
  assert.equal(unregisteredDb.rolledBack, true);
  assert.equal(unregisteredDb.released, true);
});

test('feedback submission requires the official completed status and rejects duplicates', async (t) => {
  const unfinishedDb = createConnection({ eventRows: [{ id: 8, status: 'published' }] });
  const cancelledDb = createConnection({ eventRows: [{ id: 8, status: 'cancelled' }] });
  const duplicateDb = createConnection({ existingRows: [{ id: 41 }] });
  const connections = [unfinishedDb, cancelledDb, duplicateDb];
  let connectionIndex = 0;
  t.mock.method(pool, 'getConnection', async () => connections[connectionIndex++].connection);
  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError && error.statusCode === 409
  );
  assert.equal(unfinishedDb.statements.some(({ sql }) => sql.includes('INSERT INTO event_feedback')), false);

  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError
      && error.message === 'Feedback is unavailable because this event was cancelled.'
  );
  assert.equal(cancelledDb.statements.some(({ sql }) => sql.includes('INSERT INTO event_feedback')), false);

  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError
      && error.message === 'You have already submitted feedback for this event.'
  );
  assert.equal(duplicateDb.statements.some(({ sql }) => sql.includes('INSERT INTO event_feedback')), false);
});

test('the unique database constraint also rejects concurrent duplicate submissions', async (t) => {
  const duplicateError = new Error('Duplicate');
  duplicateError.code = 'ER_DUP_ENTRY';
  const db = createConnection({ insertError: duplicateError });
  t.mock.method(pool, 'getConnection', async () => db.connection);

  await assert.rejects(
    submitEventFeedback({ eventId: 8, userId: 27, rating: '4', reviewText: 'Review' }),
    (error) => error instanceof EventFeedbackError && error.statusCode === 409
  );
  assert.equal(db.rolledBack, true);
  assert.equal(db.released, true);
});

test('public feedback includes a safe display name and marks the signed-in user own entry', async (t) => {
  let executedSql;
  t.mock.method(pool, 'execute', async (sql, params) => {
    executedSql = sql;
    assert.deepEqual(params, [8]);
    return [[{
      id: 41,
      user_id: 27,
      rating: 4,
      review_text: 'Well organized.',
      created_at: new Date('2026-11-20T10:00:00.000Z'),
      participant_name: 'Alex Student',
    }]];
  });

  const feedback = await listEventFeedback(8, 27);
  assert.equal(feedback[0].participantName, 'Alex Student');
  assert.equal(feedback[0].isOwnFeedback, true);
  assert.equal(feedback[0].reviewText, 'Well organized.');
  assert.doesNotMatch(executedSql, /student_id|email/);
});

test('the schema enforces one feedback entry per event and user', () => {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
  const migration = fs.readFileSync(
    path.join(__dirname, '..', 'database', 'migrations', '042_event_feedback.sql'),
    'utf8'
  );
  for (const sql of [schema, migration]) {
    assert.match(sql, /UNIQUE KEY `uq_event_feedback_event_user` \(`event_id`, `user_id`\)/);
    assert.match(sql, /CHECK \(`rating` BETWEEN 1 AND 5\)/);
  }
});

test.after(async () => {
  await closePool();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const {
  registerForEvent,
  RegistrationError,
} = require('../services/event-registration.service');

test('direct registration is rejected when an event does not require registration', async (t) => {
  const statements = [];
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async execute(sql, parameters) {
      statements.push({ sql, parameters });
      if (sql.includes('FROM events e')) {
        return [[{
          id: 41,
          status: 'published',
          registration_required: 0,
          start_at: new Date(Date.now() + 60 * 60 * 1000),
          end_at: new Date(Date.now() + 2 * 60 * 60 * 1000),
        }]];
      }
      return [[]];
    },
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    registerForEvent(41, 27),
    (error) => error instanceof RegistrationError && error.statusCode === 409,
  );
  assert.equal(rolledBack, true);
  assert.equal(statements.some(({ sql }) => sql.includes('INSERT INTO event_registrations')), false);
  assert.equal(statements.some(({ sql }) => sql.includes('event_interests')), false);
});

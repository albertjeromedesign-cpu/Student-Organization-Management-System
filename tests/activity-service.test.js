const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, closePool } = require('../config/database');
const { getActivityById } = require('../services/activity.service');

test('a registered user can open a cancelled activity notice without exposing it publicly', async (t) => {
  let executedQuery;
  let queryParameters;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    executedQuery = query;
    queryParameters = parameters;
    return [[{
      id: 41,
      status: 'cancelled',
      start_at: new Date('2026-11-01T09:00:00.000Z'),
      end_at: new Date('2026-11-01T10:00:00.000Z'),
      capacity: 20,
      registered_count: 0,
      waitlisted_count: 0,
      user_registration_status: 'cancelled',
    }]];
  });

  const event = await getActivityById(41, { currentUserId: 27 });

  assert.equal(event.status, 'cancelled');
  assert.equal(event.availability.canRegister, false);
  assert.match(executedQuery, /e\.status = 'cancelled' AND EXISTS/);
  assert.match(executedQuery, /own_registration\.user_id = \?/);
  assert.deepEqual(queryParameters, [27, 27, 27, 41, 27]);
});

test('anonymous activity detail lookups only include published activities', async (t) => {
  let executedQuery;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    executedQuery = query;
    assert.deepEqual(parameters, [41]);
    return [[]];
  });

  assert.equal(await getActivityById(41), null);
  assert.match(executedQuery, /e\.status = 'published'/);
  assert.doesNotMatch(executedQuery, /e\.status = 'cancelled'/);
});

test.after(async () => {
  await closePool();
});

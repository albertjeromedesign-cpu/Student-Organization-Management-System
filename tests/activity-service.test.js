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
  assert.match(executedQuery, /e\.status = 'cancelled' AND \(/);
  assert.match(executedQuery, /own_registration\.user_id = \?/);
  assert.match(executedQuery, /own_interest\.user_id = \?/);
  assert.deepEqual(queryParameters, [27, 27, 27, 27, 41, 27, 27]);
});

test('anonymous activity detail lookups include published and completed activities, but not cancelled ones', async (t) => {
  let executedQuery;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    executedQuery = query;
    assert.deepEqual(parameters, [41]);
    return [[]];
  });

  assert.equal(await getActivityById(41), null);
  assert.match(executedQuery, /e\.status IN \('published', 'completed'\)/);
  assert.doesNotMatch(executedQuery, /e\.status = 'cancelled'/);
});

test('an officially completed event is unavailable for new registrations even before its end time', async (t) => {
  const futureStart = new Date(Date.now() + 60 * 60 * 1000);
  const futureEnd = new Date(Date.now() + 2 * 60 * 60 * 1000);
  t.mock.method(pool, 'execute', async () => [[{
    id: 41,
    status: 'completed',
    start_at: futureStart,
    end_at: futureEnd,
    capacity: 20,
    registered_count: 0,
    waitlisted_count: 0,
  }]]);

  const event = await getActivityById(41);

  assert.equal(event.availability.isCompleted, true);
  assert.equal(event.availability.canRegister, false);
});

test('activities configured without registration show no registration availability', async () => {
  const { computeEventAvailability } = require('../services/activity.service');
  const availability = computeEventAvailability({
    registration_required: 0,
    status: 'published',
    start_at: new Date(Date.now() + 60 * 60 * 1000),
    end_at: new Date(Date.now() + 2 * 60 * 60 * 1000),
    capacity: 20,
    registered_count: 0,
  });

  assert.equal(availability.registrationRequired, false);
  assert.equal(availability.canRegister, false);
  assert.equal(availability.badge, 'No Registration Required');
});

test.after(async () => {
  await closePool();
});

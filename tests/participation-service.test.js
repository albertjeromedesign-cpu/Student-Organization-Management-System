const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const { getUserParticipation } = require('../services/participation.service');
const { showParticipation } = require('../controllers/participation.controller');

test('participation query selects only the valid action for each registration configuration', async (t) => {
  let executedSql;
  let parameters;
  const rows = [
    { event_id: 10, participation_status: 'Registered' },
    { event_id: 11, participation_status: 'Interested' },
  ];
  t.mock.method(pool, 'execute', async (sql, values) => {
    executedSql = sql;
    parameters = values;
    return [rows];
  });

  assert.deepEqual(await getUserParticipation(42), rows);
  assert.deepEqual(parameters, [42, 42]);
  assert.match(executedSql, /WHEN er\.id IS NOT NULL THEN 'Registered'/);
  assert.match(executedSql, /NOT \(e\.registration_opens_at IS NOT NULL AND e\.registration_closes_at IS NOT NULL\) AND ei\.id IS NOT NULL/);
  assert.match(executedSql, /er\.status = 'registered'/);
  assert.match(executedSql, /e\.status IN \('published', 'completed'\)/);
  assert.match(executedSql, /EVENT_PUBLICATION_VISIBILITY_CONDITION|event_approved_proposal_documents/);
  assert.doesNotMatch(executedSql, /event_attendance|attendance_status|checked_in_at/i);
});

test('participation controller always uses the authenticated session user ID', async (t) => {
  let parameters;
  t.mock.method(pool, 'execute', async (_sql, values) => {
    parameters = values;
    return [[]];
  });
  let rendered;
  let nextError;

  await showParticipation(
    { currentUser: { id: 42 }, query: { userId: '99' } },
    { renderPage: (view, locals) => { rendered = { view, locals }; } },
    (error) => { nextError = error; },
  );

  assert.equal(nextError, undefined);
  assert.deepEqual(parameters, [42, 42]);
  assert.equal(rendered.view, 'student/participation');
  assert.deepEqual(rendered.locals.participationRecords, []);
});

test('participation query rejects an invalid user ID', async (t) => {
  t.mock.method(pool, 'execute', async () => {
    throw new Error('Database should not be queried for an invalid user ID.');
  });

  await assert.rejects(getUserParticipation('not-a-user'), TypeError);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const { showParticipation } = require('../controllers/participation.controller');

test('standalone My Events controller uses the authenticated user and loads its page assets', async (t) => {
  let statement;
  t.mock.method(pool, 'execute', async (sql, values) => {
    statement = { sql, values };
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
  assert.deepEqual(statement.values, [42, 42, 42, 42, 42]);
  assert.match(statement.sql, /event_attendance_records/);
  assert.equal(rendered.view, 'student/participation');
  assert.deepEqual(rendered.locals.myEventsData, {
    events: [],
    summary: { totalEvents: 0, registered: 0, attended: 0 },
  });
  assert.deepEqual(rendered.locals.extraStyles, ['/css/student-my-events.css']);
  assert.deepEqual(rendered.locals.extraScripts, ['/js/student-my-events.js']);
});

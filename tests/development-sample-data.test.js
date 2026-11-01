const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const { seedDevelopmentSampleData, seedEvents } = require('../database/seed');

test('event and development sample seeders do not write database records', async (t) => {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    throw new Error('Event sample seeding must not query or write the database.');
  });

  await assert.doesNotReject(seedEvents());
  await assert.doesNotReject(seedDevelopmentSampleData(false));
  await assert.doesNotReject(seedDevelopmentSampleData(true));
  assert.deepEqual(queries, []);
});

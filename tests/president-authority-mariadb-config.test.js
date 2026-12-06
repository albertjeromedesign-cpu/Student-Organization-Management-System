const assert = require('node:assert/strict');
const test = require('node:test');
const { readTestDatabaseConfig } = require('./helpers/president-authority-mariadb-config');

const dedicatedSettings = {
  ORBIT_MARIADB_TEST_DATABASE: 'orbit_president_authority_test',
  ORBIT_MARIADB_TEST_HOST: '127.0.0.1',
  ORBIT_MARIADB_TEST_USER: 'orbit_test_user',
  ORBIT_MARIADB_TEST_PASSWORD: 'test-password',
  ORBIT_MARIADB_TEST_CONFIRM: 'YES',
};

test('MariaDB integration configuration is disabled without explicit settings', () => {
  assert.equal(readTestDatabaseConfig({}), null);
});

test('MariaDB integration configuration preserves dedicated test database support', () => {
  assert.deepEqual(readTestDatabaseConfig(dedicatedSettings), {
    mode: 'dedicated',
    database: 'orbit_president_authority_test',
    host: '127.0.0.1',
    port: '3306',
    user: 'orbit_test_user',
    password: 'test-password',
  });
});

test('local database mode requires the exact opt-in and database name', () => {
  const localSettings = {
    ...dedicatedSettings,
    DB_NAME: 'cspc_orbit',
    ALLOW_LOCAL_DB_INTEGRATION_TESTS: 'true',
    ORBIT_MARIADB_TEST_DATABASE: 'cspc_orbit_local',
  };
  assert.equal(readTestDatabaseConfig(localSettings).mode, 'local');
  assert.throws(
    () => readTestDatabaseConfig({
      ...localSettings,
      ALLOW_LOCAL_DB_INTEGRATION_TESTS: 'TRUE',
    }),
    /ALLOW_LOCAL_DB_INTEGRATION_TESTS=true/,
  );
  assert.throws(
    () => readTestDatabaseConfig({
      ...localSettings,
      ORBIT_MARIADB_TEST_DATABASE: 'cspc_orbit_local_test',
    }),
    /requires ORBIT_MARIADB_TEST_DATABASE=cspc_orbit_local/,
  );
  assert.throws(
    () => readTestDatabaseConfig({
      ...dedicatedSettings,
      ORBIT_MARIADB_TEST_DATABASE: 'cspc_orbit_local',
    }),
    /ALLOW_LOCAL_DB_INTEGRATION_TESTS=true/,
  );
});

test('integration database configuration rejects production and remote hosts', () => {
  assert.throws(
    () => readTestDatabaseConfig({
      ...dedicatedSettings,
      NODE_ENV: 'production',
    }),
    /cannot run with NODE_ENV=production/,
  );
  assert.throws(
    () => readTestDatabaseConfig({
      ...dedicatedSettings,
      ORBIT_MARIADB_TEST_HOST: 'db.example.com',
    }),
    /loopback MariaDB host/,
  );
});

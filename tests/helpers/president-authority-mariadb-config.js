const LOCAL_DATABASE_NAME = 'cspc_orbit_local';
const REQUIRED_ENV = [
  'ORBIT_MARIADB_TEST_DATABASE',
  'ORBIT_MARIADB_TEST_HOST',
  'ORBIT_MARIADB_TEST_USER',
  'ORBIT_MARIADB_TEST_CONFIRM',
];

function readTestDatabaseConfig(environment = process.env) {
  const database = (environment.ORBIT_MARIADB_TEST_DATABASE || '').trim();
  const localMode = environment.ALLOW_LOCAL_DB_INTEGRATION_TESTS !== undefined
    || database === LOCAL_DATABASE_NAME;
  const configured = REQUIRED_ENV.some((key) => Boolean(environment[key]));

  if (!localMode && !configured) return null;
  if ((environment.NODE_ENV || '').toLowerCase() === 'production') {
    throw new Error('President Authority integration tests cannot run with NODE_ENV=production.');
  }

  if (localMode) {
    if (environment.ALLOW_LOCAL_DB_INTEGRATION_TESTS !== 'true') {
      throw new Error('Set ALLOW_LOCAL_DB_INTEGRATION_TESTS=true to opt in to local database testing.');
    }
    if (database !== LOCAL_DATABASE_NAME) {
      throw new Error(`Local database testing requires ORBIT_MARIADB_TEST_DATABASE=${LOCAL_DATABASE_NAME}.`);
    }
  } else if (!/^[a-zA-Z0-9_]+_test$/.test(database)
    || /^(cspc_orbit|u255427762_orbit)$/i.test(database)) {
    throw new Error('ORBIT_MARIADB_TEST_DATABASE must be a dedicated database name ending in _test.');
  }

  for (const key of REQUIRED_ENV) {
    if (!environment[key]) {
      throw new Error(`Set ${key} to explicitly configure the MariaDB integration database.`);
    }
  }
  if (environment.ORBIT_MARIADB_TEST_CONFIRM !== 'YES') {
    throw new Error('Set ORBIT_MARIADB_TEST_CONFIRM=YES to acknowledge the configured integration database.');
  }

  const host = environment.ORBIT_MARIADB_TEST_HOST.trim();
  if (!['localhost', '127.0.0.1', '::1'].includes(host.toLowerCase())) {
    throw new Error('President Authority integration tests only connect to a loopback MariaDB host.');
  }

  const port = environment.ORBIT_MARIADB_TEST_PORT || '3306';
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error('ORBIT_MARIADB_TEST_PORT must be a valid TCP port.');
  }

  return {
    mode: localMode ? 'local' : 'dedicated',
    database,
    host,
    port,
    user: environment.ORBIT_MARIADB_TEST_USER.trim(),
    password: environment.ORBIT_MARIADB_TEST_PASSWORD || '',
  };
}

module.exports = { LOCAL_DATABASE_NAME, readTestDatabaseConfig };

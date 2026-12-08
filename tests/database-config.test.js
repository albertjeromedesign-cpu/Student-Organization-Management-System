const test = require('node:test');
const assert = require('node:assert/strict');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');

const envModulePath = require.resolve('../config/env');
const databaseModulePath = require.resolve('../config/database');
const environmentKeys = [
  'NODE_ENV',
  'PORT',
  'TRUST_PROXY',
  'DB_HOST',
  'DB_PORT',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME',
  'DB_CONNECTION_LIMIT',
  'DB_SSL',
  'DB_SSL_CA',
  'SESSION_SECRET',
  'FILE_STORAGE_BACKEND',
  'UPLOAD_STORAGE_PATH',
  'ORG_DOCUMENT_STORAGE_PATH',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_PRIVATE_BUCKET',
  'R2_PUBLIC_BUCKET',
  'R2_PUBLIC_BASE_URL',
];

const baseEnvironment = {
  NODE_ENV: 'production',
  DB_HOST: 'mysql.invalid',
  DB_PORT: '3306',
  DB_USER: 'test_user',
  DB_PASSWORD: 'test_password',
  DB_NAME: 'orbit_test',
  SESSION_SECRET: 'test-session-secret-'.repeat(2),
  FILE_STORAGE_BACKEND: 'filesystem',
  UPLOAD_STORAGE_PATH: 'C:\\cspc-orbit-persistent\\uploads',
  ORG_DOCUMENT_STORAGE_PATH: 'C:\\cspc-orbit-persistent\\organization-documents',
};

function loadFreshEnvModule() {
  const originalDotenvConfig = dotenv.config;
  dotenv.config = () => ({ parsed: {} });
  delete require.cache[envModulePath];

  try {
    return require(envModulePath);
  } finally {
    dotenv.config = originalDotenvConfig;
  }
}

function withEnvironment(overrides, callback) {
  const previous = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  const environment = { ...baseEnvironment, ...overrides };

  for (const key of environmentKeys) {
    if (environment[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = environment[key];
    }
  }

  try {
    return callback();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function capturePoolOptions(overrides) {
  return withEnvironment(overrides, () => {
    loadFreshEnvModule();
    const originalCreatePool = mysql.createPool;
    let options;
    mysql.createPool = (poolOptions) => {
      options = poolOptions;
      return {};
    };
    delete require.cache[databaseModulePath];

    try {
      require(databaseModulePath);
      return options;
    } finally {
      mysql.createPool = originalCreatePool;
      delete require.cache[databaseModulePath];
    }
  });
}

test('database pool configuration', async (t) => {
  await t.test('production MySQL pool uses verified TLS and a connection limit of five', () => {
    const options = capturePoolOptions({ DB_CONNECTION_LIMIT: undefined });

    assert.deepEqual(options.ssl, { rejectUnauthorized: true });
    assert.equal(options.connectionLimit, 5);
  });

  await t.test('production MySQL pool passes an optional CA certificate to TLS', () => {
    const ca = '-----BEGIN CERTIFICATE-----\ntest-ca\n-----END CERTIFICATE-----';
    const options = capturePoolOptions({ DB_SSL_CA: ca, DB_CONNECTION_LIMIT: undefined });

    assert.equal(options.ssl.rejectUnauthorized, true);
    assert.equal(options.ssl.ca, ca);
  });

  await t.test('production rejects a connection limit other than five', () => {
    withEnvironment({ DB_CONNECTION_LIMIT: '10' }, () => {
      const { loadConfig, ConfigError } = loadFreshEnvModule();
      assert.throws(() => loadConfig(), ConfigError);
    });
  });

  await t.test('development MySQL pool uses the selected database and remains non-TLS by default', () => {
    const options = capturePoolOptions({
      NODE_ENV: 'development',
      DB_CONNECTION_LIMIT: undefined,
      DB_SSL: undefined,
      DB_SSL_CA: undefined,
    });

    assert.equal(options.database, 'orbit_test');
    assert.equal(options.ssl, undefined);
    assert.equal(options.connectionLimit, 5);
  });

  await t.test('development can opt into verified MySQL TLS', () => {
    const options = capturePoolOptions({
      NODE_ENV: 'development',
      DB_SSL: 'true',
    });

    assert.equal(options.ssl.rejectUnauthorized, true);
  });
});

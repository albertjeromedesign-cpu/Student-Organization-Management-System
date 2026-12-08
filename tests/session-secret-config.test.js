const test = require('node:test');
const assert = require('node:assert/strict');
const dotenv = require('dotenv');

const envModulePath = require.resolve('../config/env');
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
  FILE_STORAGE_BACKEND: 'filesystem',
  UPLOAD_STORAGE_PATH: 'C:\\cspc-orbit-persistent\\uploads',
  ORG_DOCUMENT_STORAGE_PATH: 'C:\\cspc-orbit-persistent\\organization-documents',
};

function withEnvironment(overrides, callback) {
  const previous = new Map(environmentKeys.map((key) => [key, process.env[key]]));
  const environment = { ...baseEnvironment, ...overrides };

  for (const key of environmentKeys) {
    if (environment[key] === undefined) delete process.env[key];
    else process.env[key] = environment[key];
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

function assertProductionConfigError(overrides) {
  withEnvironment({ ...overrides, NODE_ENV: 'production' }, () => {
    const { loadConfig, ConfigError } = loadFreshEnvModule();
    assert.throws(() => loadConfig(), ConfigError);
  });
}

test('production SESSION_SECRET validation', async (t) => {
  await t.test('rejects a missing secret', () => {
    assertProductionConfigError({ SESSION_SECRET: undefined });
  });

  await t.test('rejects a secret shorter than 32 characters', () => {
    assertProductionConfigError({ SESSION_SECRET: 'short' });
  });

  await t.test('rejects the unchanged development fallback', () => {
    const developmentFallback = withEnvironment(
      { NODE_ENV: 'development', SESSION_SECRET: undefined },
      () => loadFreshEnvModule().loadConfig().session.secret
    );

    assertProductionConfigError({ SESSION_SECRET: developmentFallback });
  });

  await t.test('rejects the example placeholder pattern', () => {
    const examplePlaceholder = `dev_session_secret_${'placeholder'.repeat(3)}`;
    assertProductionConfigError({ SESSION_SECRET: examplePlaceholder });
  });

  await t.test('accepts a sufficiently long non-default secret', () => {
    const sessionSecret = `production-test-${'A7'.repeat(20)}`;
    const config = withEnvironment(
      { SESSION_SECRET: sessionSecret },
      () => loadFreshEnvModule().loadConfig()
    );

    assert.equal(config.session.secret, sessionSecret);
  });

  await t.test('retains the development fallback and accepts development secrets', () => {
    const fallbackConfig = withEnvironment(
      { NODE_ENV: 'development', SESSION_SECRET: undefined },
      () => loadFreshEnvModule().loadConfig()
    );
    const customConfig = withEnvironment(
      { NODE_ENV: 'development', SESSION_SECRET: 'local-secret' },
      () => loadFreshEnvModule().loadConfig()
    );

    assert.equal(fallbackConfig.isProduction, false);
    assert.ok(fallbackConfig.session.secret.length >= 32);
    assert.equal(customConfig.session.secret, 'local-secret');
  });
});

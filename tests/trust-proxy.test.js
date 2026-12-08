const test = require('node:test');
const assert = require('node:assert/strict');
const dotenv = require('dotenv');

const envModulePath = require.resolve('../config/env');
const environmentKeys = [
  'NODE_ENV',
  'TRUST_PROXY',
  'RAILWAY_ENVIRONMENT_NAME',
  'DB_HOST',
  'DB_USER',
  'DB_NAME',
  'SESSION_SECRET',
  'FILE_STORAGE_BACKEND',
  'UPLOAD_STORAGE_PATH',
  'ORG_DOCUMENT_STORAGE_PATH',
];

const baseEnvironment = {
  NODE_ENV: 'production',
  DB_HOST: 'mysql.invalid',
  DB_USER: 'test_user',
  DB_NAME: 'orbit_test',
  SESSION_SECRET: 'x'.repeat(40),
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

function readTrustProxy(overrides) {
  return withEnvironment(overrides, () => loadFreshEnvModule().loadConfig().trustProxy);
}

test('trust proxy configuration', async (t) => {
  await t.test('production enables proxy trust regardless of TRUST_PROXY', () => {
    assert.equal(readTrustProxy({ TRUST_PROXY: undefined }), true);
    assert.equal(readTrustProxy({ TRUST_PROXY: 'false' }), true);
  });

  await t.test('Railway enables proxy trust when NODE_ENV is unset', () => {
    assert.equal(
      readTrustProxy({
        NODE_ENV: undefined,
        TRUST_PROXY: undefined,
        RAILWAY_ENVIRONMENT_NAME: 'production',
      }),
      true
    );
  });

  await t.test('development does not enable proxy trust by default', () => {
    assert.equal(readTrustProxy({ NODE_ENV: 'development', TRUST_PROXY: undefined }), false);
  });

  await t.test('development preserves explicit proxy-trust opt-in', () => {
    assert.equal(readTrustProxy({ NODE_ENV: 'development', TRUST_PROXY: 'true' }), true);
    assert.equal(readTrustProxy({ NODE_ENV: 'development', TRUST_PROXY: '1' }), true);
  });
});

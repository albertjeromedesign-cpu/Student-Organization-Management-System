const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const dotenv = require('dotenv');
const createUploadStaticMiddleware = require('../middleware/upload-static');
const {
  storeOrganizationImage,
  removeOrganizationImage,
} = require('../utils/organization-branding');
const {
  storeEventPoster,
  removeEventPoster,
} = require('../utils/event-poster');

function loadConfigWithEnvironment(overrides) {
  const envModulePath = require.resolve('../config/env');
  const keys = [
    'NODE_ENV', 'DB_HOST', 'DB_USER', 'DB_NAME', 'DB_PASSWORD', 'SESSION_SECRET',
    'FILE_STORAGE_BACKEND', 'UPLOAD_STORAGE_PATH', 'ORG_DOCUMENT_STORAGE_PATH',
    'GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_OAUTH_REDIRECT_URI',
    'GOOGLE_OAUTH_ALLOWED_DOMAINS',
  ];
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  const originalDotenvConfig = dotenv.config;
  dotenv.config = () => ({ parsed: {} });
  delete require.cache[envModulePath];
  try {
    return require(envModulePath).loadConfig();
  } finally {
    dotenv.config = originalDotenvConfig;
    delete require.cache[envModulePath];
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('production upload storage must be outside the application release', () => {
  const base = {
    NODE_ENV: 'production',
    DB_HOST: 'mysql.invalid',
    DB_USER: 'test_user',
    DB_NAME: 'orbit_test',
    DB_PASSWORD: '',
    SESSION_SECRET: 'production-test-session-secret-' + 'x'.repeat(20),
    FILE_STORAGE_BACKEND: 'filesystem',
    ORG_DOCUMENT_STORAGE_PATH: path.join(path.parse(process.cwd()).root, 'cspc-orbit-persistent', 'documents'),
    GOOGLE_OAUTH_REDIRECT_URI: 'https://csporbit.site/auth/google/callback',
    GOOGLE_OAUTH_ALLOWED_DOMAINS: 'cspc.edu.ph',
  };

  const persistent = path.join(path.parse(process.cwd()).root, 'cspc-orbit-persistent', 'uploads');
  const documents = path.join(path.parse(process.cwd()).root, 'cspc-orbit-persistent', 'documents');
  const config = loadConfigWithEnvironment({
    ...base,
    UPLOAD_STORAGE_PATH: persistent,
    ORG_DOCUMENT_STORAGE_PATH: documents,
  });
  assert.equal(config.uploads.storagePath, persistent);
  assert.equal(config.documents.storagePath, documents);

  assert.throws(
    () => loadConfigWithEnvironment({ ...base, UPLOAD_STORAGE_PATH: path.join(process.cwd(), 'public', 'uploads') }),
    /UPLOAD_STORAGE_PATH/
  );
  assert.throws(
    () => loadConfigWithEnvironment({ ...base, UPLOAD_STORAGE_PATH: undefined }),
    /UPLOAD_STORAGE_PATH/
  );
  assert.throws(
    () => loadConfigWithEnvironment({
      ...base,
      UPLOAD_STORAGE_PATH: persistent,
      ORG_DOCUMENT_STORAGE_PATH: path.join(process.cwd(), 'private-storage', 'organization-documents'),
    }),
    /ORG_DOCUMENT_STORAGE_PATH/
  );
  assert.throws(
    () => loadConfigWithEnvironment({
      ...base,
      UPLOAD_STORAGE_PATH: persistent,
      ORG_DOCUMENT_STORAGE_PATH: path.dirname(persistent),
    }),
    /separate, non-overlapping directories/
  );
});

function makePng(width, height) {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png);
  png.write('IHDR', 12, 'ascii');
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

test('public upload paths are served from one configurable persistent root', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-persistent-uploads-'));
  const app = express();
  app.use('/uploads', createUploadStaticMiddleware(root));

  try {
    await fs.mkdir(path.join(root, 'organizations'), { recursive: true });
    await fs.mkdir(path.join(root, 'events'), { recursive: true });
    await fs.writeFile(path.join(root, 'organizations', 'organization.png'), makePng(160, 160));
    await fs.writeFile(path.join(root, 'events', 'event.png'), makePng(160, 90));

    await t.test('organization and event URLs serve persistent files', async () => {
      const [organization, event] = await Promise.all([
        request(app).get('/uploads/organizations/organization.png'),
        request(app).get('/uploads/events/event.png'),
      ]);
      assert.equal(organization.status, 200);
      assert.match(organization.headers['content-type'], /^image\/png/);
      assert.equal(event.status, 200);
      assert.match(event.headers['content-type'], /^image\/png/);
    });

    await t.test('missing persistent upload files return 404', async () => {
      const response = await request(app).get('/uploads/events/missing.png');
      assert.equal(response.status, 404);
    });

    await t.test('both upload handlers write beneath and remove from the selected root', async () => {
      const stage = await fs.mkdtemp(path.join(root, 'stage-'));
      const organizationFile = path.join(stage, 'organization.png');
      const eventFile = path.join(stage, 'event.png');
      await fs.writeFile(organizationFile, makePng(160, 160));
      await fs.writeFile(eventFile, makePng(160, 90));

      const organizationPath = await storeOrganizationImage(organizationFile, '.png', root);
      const eventPath = await storeEventPoster(eventFile, '.png', root);
      assert.match(organizationPath, /^\/uploads\/organizations\/[0-9a-f-]{36}\.png$/i);
      assert.match(eventPath, /^\/uploads\/events\/[0-9a-f-]{36}\.png$/i);
      await fs.access(path.join(root, 'organizations', path.basename(organizationPath)));
      await fs.access(path.join(root, 'events', path.basename(eventPath)));

      await removeOrganizationImage(organizationPath, root);
      await removeEventPoster(eventPath, root);
      await fs.rm(stage, { recursive: true, force: true });
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

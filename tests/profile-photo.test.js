const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const ejs = require('ejs');
const session = require('express-session');
const request = require('supertest');
const test = require('node:test');
const { pool } = require('../config/database');
const { getUserAuthContext } = require('../services/user.service');
const accountController = require('../controllers/account.controller');
const accountRoutes = require('../routes/account.routes');
const { normalizeGoogleProfilePhotoUrl } = require('../utils/google-profile-photo');
const {
  MAX_PROFILE_PHOTO_BYTES,
  PROFILE_PHOTO_DIRECTORY,
  PROFILE_PHOTO_STAGING_DIRECTORY,
  removeProfilePhoto,
  resolveProfilePhotoPath,
  validateProfilePhoto,
} = require('../utils/profile-photo');

function pngHeader(width = 32, height = 32) {
  const image = Buffer.alloc(24);
  image.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  image.write('IHDR', 12, 'ascii');
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  return image;
}

test('profile photo validation checks actual image signatures, dimensions, and the file-size limit', async (t) => {
  const imagePath = path.join(PROFILE_PHOTO_STAGING_DIRECTORY, 'profile-photo-validation-test');
  await fs.mkdir(PROFILE_PHOTO_STAGING_DIRECTORY, { recursive: true });
  t.after(async () => fs.rm(imagePath, { force: true }));

  await fs.writeFile(imagePath, pngHeader());
  assert.deepEqual(
    await validateProfilePhoto({
      path: imagePath,
      originalname: 'portrait.png',
      mimetype: 'image/png',
      size: 24,
    }),
    { mimeType: 'image/png', extension: '.png' }
  );

  await assert.rejects(
    validateProfilePhoto({
      path: imagePath,
      originalname: 'portrait.svg',
      mimetype: 'image/svg+xml',
      size: 24,
    }),
    { status: 400 }
  );
  await assert.rejects(
    validateProfilePhoto({
      path: imagePath,
      originalname: 'portrait.jpg',
      mimetype: 'image/jpeg',
      size: 24,
    }),
    { status: 400 }
  );
  await assert.rejects(
    validateProfilePhoto({
      path: imagePath,
      originalname: 'portrait.png',
      mimetype: 'image/png',
      size: MAX_PROFILE_PHOTO_BYTES + 1,
    }),
    { status: 413 }
  );

  await fs.writeFile(imagePath, pngHeader(7000, 7000));
  await assert.rejects(
    validateProfilePhoto({
      path: imagePath,
      originalname: 'large.png',
      mimetype: 'image/png',
      size: 24,
    }),
    { status: 400 }
  );
});

test('profile photo storage accepts only generated image filenames and removes the stored file', async () => {
  const filename = '429f2248-8507-4d14-a19f-cf6e66399a8f.png';
  const resolved = resolveProfilePhotoPath(filename);
  assert.equal(path.dirname(resolved), PROFILE_PHOTO_DIRECTORY);
  assert.equal(resolveProfilePhotoPath('../outside.png'), null);
  assert.equal(resolveProfilePhotoPath('profile.svg'), null);

  await fs.mkdir(PROFILE_PHOTO_DIRECTORY, { recursive: true });
  await fs.writeFile(resolved, pngHeader());
  await removeProfilePhoto(filename);
  await assert.rejects(fs.access(resolved), { code: 'ENOENT' });
});

test('schema and migration store Google profile photos separately from organization photos', async () => {
  const schema = await fs.readFile(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
  const migration = await fs.readFile(
    path.join(__dirname, '..', 'database', 'migrations', '039_google_profile_photo.sql'),
    'utf8'
  );
  assert.match(schema, /`profile_photo_path` VARCHAR\(80\) NULL/);
  assert.match(schema, /`google_profile_photo_url` TEXT NULL/);
  assert.match(migration, /@has_google_profile_photo_url/);
  assert.match(migration, /ALTER TABLE `users` ADD COLUMN `google_profile_photo_url` TEXT NULL/);
  assert.match(migration, /039_google_profile_photo/);
  assert.match(migration, /after each successful Google authentication/);
});

test('Google profile URLs are limited to HTTPS Google-hosted images', () => {
  assert.equal(
    normalizeGoogleProfilePhotoUrl('https://lh3.googleusercontent.com/a/photo=s96-c'),
    'https://lh3.googleusercontent.com/a/photo=s96-c'
  );
  assert.equal(normalizeGoogleProfilePhotoUrl('http://lh3.googleusercontent.com/photo'), null);
  assert.equal(normalizeGoogleProfilePhotoUrl('https://attacker.example/photo'), null);
  assert.equal(normalizeGoogleProfilePhotoUrl('javascript:alert(1)'), null);
  assert.equal(normalizeGoogleProfilePhotoUrl(null), null);
});

test('account auth context uses a linked Google photo and defaults for an unlinked account', async (t) => {
  let currentUser = {
    id: 7,
    first_name: 'Morgan',
    middle_name: null,
    last_name: 'Student',
    email: 'morgan@example.test',
    account_status: 'active',
    google_subject: 'google-subject-1',
    google_profile_photo_url: 'https://lh3.googleusercontent.com/a/photo',
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM users WHERE id')) {
      return [[currentUser]];
    }
    return [[]];
  });

  const context = await getUserAuthContext(7);
  assert.equal(context.googleLinked, true);
  assert.equal(context.profilePhotoUrl, 'https://lh3.googleusercontent.com/a/photo');
  assert.deepEqual(context.roles, []);

  currentUser = {
    id: 8,
    first_name: 'Alex',
    middle_name: null,
    last_name: 'Member',
    email: 'alex@example.test',
    account_status: 'active',
    google_subject: null,
    google_profile_photo_url: 'https://lh3.googleusercontent.com/stale',
  };
  const unlinkedContext = await getUserAuthContext(8);
  assert.equal(unlinkedContext.googleLinked, false);
  assert.equal(unlinkedContext.profilePhotoUrl, null);
});

test('Google photo synchronization updates only the matching linked Google subject', async (t) => {
  const { updateGoogleProfilePhoto } = require('../services/user.service');
  let statement;
  t.mock.method(pool, 'execute', async (sql, params) => {
    statement = { sql, params };
    return [{ affectedRows: 1 }];
  });

  await updateGoogleProfilePhoto(
    42,
    'stable-google-subject',
    'https://lh3.googleusercontent.com/account/photo'
  );
  assert.match(statement.sql, /WHERE id = \? AND google_subject = \?/);
  assert.deepEqual(statement.params, [
    'https://lh3.googleusercontent.com/account/photo',
    42,
    'stable-google-subject',
  ]);

  await updateGoogleProfilePhoto(42, 'stable-google-subject', 'https://evil.example/photo');
  assert.equal(statement.params[0], null);
});

test('account profile displays Google-managed photos read-only for an administrator', async (t) => {
  const photoUrl = 'https://lh3.googleusercontent.com/a/photo';
  t.mock.method(pool, 'execute', async () => [[{
    first_name: 'Morgan',
    middle_name: null,
    last_name: 'Administrator',
    student_id: null,
    email: 'morgan@example.test',
    google_subject: 'google-subject-1',
    google_profile_photo_url: photoUrl,
    college_department_name: null,
  }]]);

  let pageLocals;
  await accountController.showProfile(
    { currentUser: { id: 7, roles: ['system_admin'], firstName: 'Morgan', lastName: 'Administrator', googleLinked: true, profilePhotoUrl: photoUrl } },
    { renderPage(_view, locals) { pageLocals = locals; } },
    (error) => { throw error; }
  );
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'student', 'profile.ejs'),
    { ...pageLocals, csrfToken: 'profile-csrf', errors: {} }
  );
  assert.match(html, /Profile photo/);
  assert.match(html, /https:\/\/lh3\.googleusercontent\.com\/a\/photo/);
  assert.match(html, /managed by your Google Account/);
  assert.match(html, /https:\/\/myaccount\.google\.com/);
  assert.doesNotMatch(html, /Upload photo|Change photo|Remove photo|Crop profile photo|type="file"/);
  assert.deepEqual(pageLocals.extraScripts, ['/js/profile-lanyard.js']);
});

test('profile photo mutation endpoints are disabled for authenticated and unauthenticated requests', async () => {
  const app = express();
  app.use(session({
    secret: 'profile-photo-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use('/account', accountRoutes);
  const unauthenticated = await request(app)
    .post('/account/profile/photo')
    .set('Accept', 'application/json');
  assert.equal(unauthenticated.status, 401);

  const authenticatedApp = express();
  authenticatedApp.use((req, _res, next) => {
    req.currentUser = { id: 7 };
    next();
  });
  authenticatedApp.use('/account', accountRoutes);
  const authenticated = request.agent(authenticatedApp);
  for (const endpoint of ['/account/profile/photo', '/account/profile/photo/remove']) {
    const response = await authenticated.post(endpoint).send({ filename: 'forged.png' });
    assert.equal(response.status, 410);
    assert.equal(response.body.status, 'error');
  }
  assert.equal((await authenticated.get('/account/profile-photo/forged.png')).status, 404);
});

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

test('account auth context prioritizes custom photo, then Google photo, then no photo', async (t) => {
  let currentUser = {
    id: 7,
    first_name: 'Morgan',
    middle_name: null,
    last_name: 'Student',
    email: 'morgan@example.test',
    account_status: 'active',
    google_subject: 'google-subject-1',
    google_profile_photo_url: 'https://lh3.googleusercontent.com/a/photo',
    profile_photo_path: '429f2248-8507-4d14-a19f-cf6e66399a8f.png',
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM users u') && sql.includes('LEFT JOIN user_roles')) {
      return [[currentUser]];
    }
    return [[]];
  });

  const context = await getUserAuthContext(7);
  assert.equal(context.googleLinked, true);
  assert.equal(context.profilePhotoPath, currentUser.profile_photo_path);
  assert.equal(context.profilePhotoUrl, `/account/profile-photo/${currentUser.profile_photo_path}`);
  assert.deepEqual(context.roles, []);

  currentUser = {
    id: 8,
    first_name: 'Alex',
    middle_name: null,
    last_name: 'Member',
    email: 'alex@example.test',
    account_status: 'active',
    google_subject: 'google-subject-2',
    google_profile_photo_url: 'https://lh3.googleusercontent.com/google-photo',
    profile_photo_path: null,
  };
  const googlePhotoContext = await getUserAuthContext(8);
  assert.equal(googlePhotoContext.googleLinked, true);
  assert.equal(googlePhotoContext.profilePhotoUrl, 'https://lh3.googleusercontent.com/google-photo');

  currentUser = {
    ...currentUser,
    google_subject: null,
    google_profile_photo_url: 'https://lh3.googleusercontent.com/stale',
  };
  const defaultContext = await getUserAuthContext(9);
  assert.equal(defaultContext.googleLinked, false);
  assert.equal(defaultContext.profilePhotoUrl, null);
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
  assert.doesNotMatch(statement.sql, /profile_photo_path/);
  assert.deepEqual(statement.params, [
    'https://lh3.googleusercontent.com/account/photo',
    42,
    'stable-google-subject',
  ]);

  await updateGoogleProfilePhoto(42, 'stable-google-subject', 'https://evil.example/photo');
  assert.equal(statement.params[0], null);
});

test('custom profile photo updates only the owner and returns the previous stored filename', async (t) => {
  const { updateCustomProfilePhoto } = require('../services/user.service');
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('SELECT profile_photo_path FROM users')) {
        return [[{ profile_photo_path: '429f2248-8507-4d14-a19f-cf6e66399a8f.png' }]];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const previousFilename = await updateCustomProfilePhoto(
    42,
    'a69f2248-8507-4d14-a19f-cf6e66399a8f.webp',
    '127.0.0.1'
  );

  assert.equal(previousFilename, '429f2248-8507-4d14-a19f-cf6e66399a8f.png');
  assert.deepEqual(statements.find(({ sql }) => sql.includes('UPDATE users SET profile_photo_path')).params, [
    'a69f2248-8507-4d14-a19f-cf6e66399a8f.webp',
    42,
  ]);
  await assert.rejects(
    updateCustomProfilePhoto(42, '../forged.png'),
    TypeError
  );
});

test('profile photo selection uses the shared cropper without replacing the current badge preview', async () => {
  const client = await fs.readFile(
    path.join(__dirname, '..', 'client', 'profile-lanyard.js'),
    'utf8'
  );
  const cropper = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-branding.js'),
    'utf8'
  );
  assert.doesNotMatch(client, /data-profile-badge-photo-input|createObjectURL\(file\)/);
  assert.match(client, /photoButton\?\.addEventListener\("click", \(event\) => \{\s*event\.stopPropagation\(\);/);
  assert.match(cropper, /profile:\s*\{\s*width:\s*512,\s*height:\s*512\s*\}/);
  assert.match(cropper, /form\.dataset\.brandingInput\s*\|\|\s*'image'/);
});

test('account profile uses the effective badge photo and renders a separate crop-and-save form', async (t) => {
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
  assert.match(html, /data-profile-photo-url="https:\/\/lh3\.googleusercontent\.com\/a\/photo"/);
  assert.doesNotMatch(html, /managed by your Google Account|https:\/\/myaccount\.google\.com/);
  assert.match(html, /type="file"[^>]*accept="image\/png,image\/jpeg,image\/webp/);
  assert.match(html, /data-branding-crop="profile"[^>]*data-branding-input="profilePhoto"/);
  assert.match(html, /name="profilePhotoOnly" value="true"/);
  assert.match(html, /name="profilePhoto"/);
  assert.doesNotMatch(html, /name="profilePhoto"[^>]*form="student-profile-form"/);
  assert.match(html, /data-branding-dialog/);
  assert.match(html, /data-branding-preview/);
  assert.match(html, />Save Photo<\/button>/);
  assert.match(html, /id="student-profile-form" action="\/account\/profile" method="POST">/);
  assert.match(html, /enctype="multipart\/form-data"/);
  assert.match(html, /aria-label="Change Campus ID photo"/);
  assert.deepEqual(pageLocals.extraScripts, ['/js/profile-lanyard.js', '/js/organization-branding.js']);
  assert.ok(pageLocals.extraStyles.includes('/css/student-profile.css'));
});

test('profile photo serving and upload routes require authentication and cannot fetch another photo', async () => {
  const app = express();
  app.use(session({
    secret: 'profile-photo-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use('/account', accountRoutes);
  const unauthenticated = await request(app)
    .get('/account/profile-photo/429f2248-8507-4d14-a19f-cf6e66399a8f.png')
    .set('Accept', 'application/json');
  assert.equal(unauthenticated.status, 401);

  const authenticatedApp = express();
  authenticatedApp.use((req, _res, next) => {
    req.currentUser = { id: 7, profilePhotoPath: null };
    next();
  });
  authenticatedApp.use('/account', accountRoutes);
  const authenticated = await request(authenticatedApp)
    .get('/account/profile-photo/429f2248-8507-4d14-a19f-cf6e66399a8f.png');
  assert.equal(authenticated.status, 404);
});

test('a submitted custom photo is stored and served back to its owner', async (t) => {
  let savedFilename = null;
  const png = pngHeader();
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.includes('SELECT profile_photo_path FROM users')) {
        return [[{ profile_photo_path: null }]];
      }
      if (sql.includes('UPDATE users SET profile_photo_path')) {
        savedFilename = params[0];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use(session({
    secret: 'profile-photo-upload-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, _res, next) => {
    req.currentUser = {
      id: 7,
      profilePhotoPath: savedFilename,
      firstName: 'Alex',
      lastName: 'Student',
      googleLinked: true,
    };
    req.is = () => false;
    next();
  });
  app.use('/account', accountRoutes);
  t.after(async () => {
    if (savedFilename) await removeProfilePhoto(savedFilename);
  });

  const response = await request(app)
    .post('/account/profile')
    .field('firstName', 'Alex')
    .field('middleName', '')
    .field('lastName', 'Student')
    .field('studentId', '')
    .attach('profilePhoto', png, { filename: 'student.png', contentType: 'image/png' });

  assert.equal(response.status, 302);
  assert.ok(resolveProfilePhotoPath(savedFilename));
  assert.deepEqual(await fs.readFile(resolveProfilePhotoPath(savedFilename)), png);

  const served = await request(app)
    .get(`/account/profile-photo/${savedFilename}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers['content-type'], 'image/png');
});

test('photo-only profile upload stores the cropped file without updating profile fields', async (t) => {
  let savedFilename = null;
  const uploadedCrop = pngHeader(512, 512);
  let profileFieldUpdates = 0;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.includes('SELECT profile_photo_path FROM users')) {
        return [[{ profile_photo_path: null }]];
      }
      if (sql.includes('UPDATE users SET profile_photo_path')) {
        savedFilename = params[0];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('UPDATE users SET first_name')) profileFieldUpdates += 1;
    return [{ affectedRows: 1 }];
  });

  const app = express();
  app.use(session({
    secret: 'profile-photo-only-test-session-secret',
    resave: false,
    saveUninitialized: true,
  }));
  app.use((req, _res, next) => {
    req.currentUser = { id: 7, profilePhotoPath: savedFilename };
    req.is = () => false;
    next();
  });
  app.use('/account', accountRoutes);
  t.after(async () => {
    if (savedFilename) await removeProfilePhoto(savedFilename);
  });

  const response = await request(app)
    .post('/account/profile')
    .field('profilePhotoOnly', 'true')
    .attach('profilePhoto', uploadedCrop, { filename: 'profile-photo.png', contentType: 'image/png' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/account/profile');
  assert.equal(profileFieldUpdates, 0);
  assert.ok(resolveProfilePhotoPath(savedFilename));
  assert.deepEqual(await fs.readFile(resolveProfilePhotoPath(savedFilename)), uploadedCrop);
});

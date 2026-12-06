const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const {
  MAX_ORGANIZATION_IMAGE_BYTES,
  MAX_ORGANIZATION_IMAGE_PIXELS,
  ORGANIZATION_BRANDING_DIRECTORY,
  removeOrganizationImage,
  storeOrganizationImage,
  validateOrganizationImage,
} = require('../utils/organization-branding');
const brandingController = require('../controllers/organization-branding.controller');
const { pool } = require('../config/database');
const { updateOrganizationImage } = require('../services/organization-branding.service');
const organizationsController = require('../controllers/organizations.controller');

function makePng(width, height) {
  const image = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(image);
  image.write('IHDR', 12, 'ascii');
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  return image;
}

function makeRequest({ role, positionTitle, permissions = [], active = true }) {
  return {
    currentMembership: { membership_status: active ? 'active' : 'inactive', membership_role: role, position_title: positionTitle },
    currentUser: { id: 50, permissions },
    currentOrganizationPermissions: permissions,
    currentOrganization: { id: 8 },
    originalUrl: '/organizations/8/branding/logo',
    ip: '127.0.0.1',
  };
}

test('organization image validation accepts supported formats without forcing a crop ratio', async () => {
  assert.equal(MAX_ORGANIZATION_IMAGE_BYTES, 5 * 1024 * 1024);
  assert.equal(MAX_ORGANIZATION_IMAGE_PIXELS, 40000000);
  const directory = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'orbit-branding-'));
  const filePath = path.join(directory, 'square-logo.png');
  await fs.writeFile(filePath, makePng(160, 160));

  try {
    const image = await validateOrganizationImage({
      path: filePath,
      originalname: 'square-logo.png',
      mimetype: 'image/png',
      size: 24,
    });
    assert.deepEqual(
      { width: image.width, height: image.height, extension: image.extension },
      { width: 160, height: 160, extension: '.png' }
    );
    await assert.rejects(
      validateOrganizationImage({
        path: filePath,
        originalname: 'logo.png',
        mimetype: 'image/jpeg',
        size: 24,
      }),
      /Choose a JPG, JPEG, PNG, or WebP/
    );
    await assert.rejects(
      validateOrganizationImage({
        path: filePath,
        originalname: 'logo.png',
        mimetype: 'image/png',
        size: MAX_ORGANIZATION_IMAGE_BYTES + 1,
      }),
      /5 MB or smaller/
    );
    await fs.writeFile(filePath, makePng(7000, 7000));
    await assert.rejects(
      validateOrganizationImage({
        path: filePath,
        originalname: 'huge.png',
        mimetype: 'image/png',
        size: 24,
      }),
      /dimensions are invalid or too large/
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('organization image storage uses generated paths and cleanup rejects unsafe paths', async () => {
  const directory = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'orbit-branding-stage-'));
  const stagedFile = path.join(directory, 'untrusted-filename.png');
  await fs.writeFile(stagedFile, makePng(120, 80));
  let imagePath;

  try {
    imagePath = await storeOrganizationImage(stagedFile, '.png');
    assert.match(imagePath, /^\/uploads\/organizations\/[0-9a-f-]{36}\.png$/i);
    await fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(imagePath)));
    await removeOrganizationImage('/uploads/organizations/../../package.json');
    await removeOrganizationImage(imagePath);
    await assert.rejects(fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(imagePath))), { code: 'ENOENT' });
  } finally {
    if (imagePath) await removeOrganizationImage(imagePath);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('branding authorization uses explicit permission and active membership, not position titles', async () => {
  const originalExecute = pool.execute;
  pool.execute = async () => [[], []];
  const invoke = async (request) => {
    let forwardedError;
    let continued = false;
    await brandingController.requireBrandingPermission(request, {}, (error) => {
      forwardedError = error;
      continued = !error;
    });
    return { forwardedError, continued };
  };

  try {
    assert.equal((await invoke(makeRequest({ role: 'president', positionTitle: 'President' }))).forwardedError.status, 403);
    assert.equal(
      (await invoke(makeRequest({
        role: 'officer',
        positionTitle: 'Public Relations Officer',
        permissions: ['organization.branding_manage'],
      }))).continued,
      true,
    );
    assert.equal(
      (await invoke(makeRequest({
        role: 'member',
        positionTitle: 'Secretary',
        permissions: ['organization.branding_manage'],
      }))).continued,
      true,
    );
    assert.equal(
      (await invoke(makeRequest({
        role: 'member',
        positionTitle: 'Secretary',
        permissions: ['organization.branding_manage'],
        active: false,
      }))).forwardedError.status,
      403,
    );
    assert.equal(
      (await invoke(makeRequest({ role: 'officer', positionTitle: null }))).forwardedError.status,
      403
    );
    const systemAdminRequest = {
      currentMembership: null,
      currentUser: { id: 50, roles: ['system_admin'], accountStatus: 'active' },
      isSystemAdminForOrganization: true,
      currentOrganizationPermissions: ['organization.branding_manage'],
      currentOrganization: { id: 8 },
      params: { organizationId: '8' },
      originalUrl: '/organizations/8/branding/logo',
      ip: '127.0.0.1',
    };
    assert.equal((await invoke(systemAdminRequest)).continued, true);
  } finally {
    pool.execute = originalExecute;
  }
});

test('branding updates commit before safely removing the replaced image', async () => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const previousPath = `/uploads/organizations/${require('node:crypto').randomUUID()}.png`;
  const previousFile = path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(previousPath));
  const steps = [];
  await fs.mkdir(ORGANIZATION_BRANDING_DIRECTORY, { recursive: true });
  await fs.writeFile(previousFile, 'old-image');
  const connection = {
    beginTransaction: async () => steps.push('begin'),
    execute: async (sql, params) => {
      steps.push(sql.startsWith('SELECT') ? 'select' : 'update');
      if (sql.includes("r.name = 'system_admin'")) return [[], []];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }], []];
      }
      if (sql.includes('FROM organization_year_members m')) {
        return [[{
          id: 1,
          position_id: 3,
          position_title: 'Public Relations Officer',
          position_is_active: 1,
        }], []];
      }
      if (sql.includes('FROM organization_permission_grants')) {
        return [[{ permission_key: params[1], effect: 'allow', expires_at: null }], []];
      }
      if (sql.startsWith('SELECT om.id') && sql.includes('FROM organization_members om')) {
        return [[{ id: 1, position_title: 'Public Relations Officer' }], []];
      }
      return sql.startsWith('SELECT') ? [[{ logo_path: previousPath }], []] : [{ affectedRows: 1 }];
    },
    commit: async () => steps.push('commit'),
    rollback: async () => steps.push('rollback'),
    release: () => steps.push('release'),
  };
  pool.execute = async () => [[], []];
  pool.getConnection = async () => connection;

  try {
    await updateOrganizationImage({
      organizationId: 8,
      asset: 'logo',
      imagePath: `/uploads/organizations/${require('node:crypto').randomUUID()}.png`,
      actorId: 50,
      ipAddress: '127.0.0.1',
      permissions: ['organization.branding_manage'],
    });
    assert.equal(steps[0], 'begin');
    assert.ok(steps.indexOf('commit') > steps.indexOf('update'));
    assert.equal(steps.at(-1), 'release');
    assert.equal(steps.includes('rollback'), false);
    await assert.rejects(fs.access(previousFile), { code: 'ENOENT' });
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    await fs.rm(previousFile, { force: true });
  }
});

test('active System Admin can update organization branding without membership or a current-year assignment', async (t) => {
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) return [[{ 1: 1 }], []];
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
        return [[{ id: 8, logo_path: null }], []];
      }
      if (sql.startsWith('UPDATE organizations')) return [{ affectedRows: 1 }, []];
      return [[]];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  };
  pool.execute = async () => [[], []];
  pool.getConnection = async () => connection;
  t.after(() => {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
  });

  await updateOrganizationImage({
    organizationId: 8,
    asset: 'logo',
    imagePath: `/uploads/organizations/${require('node:crypto').randomUUID()}.png`,
    actorId: 50,
    ipAddress: '127.0.0.1',
  });

  assert.ok(statements.some(({ sql }) => sql.startsWith('UPDATE organizations SET logo_path')));
  assert.equal(statements.some(({ sql }) => sql.includes('FROM organization_members')), false);
  assert.equal(statements.some(({ sql }) => sql.includes('organization_year_catalog')), false);
  assert.equal(statements.some(({ sql }) => sql.includes('organization_year_members')), false);
});

test('branding display includes defaults and controls only when enabled', async () => {
  const file = path.join(__dirname, '..', 'views', 'organization', 'partials', 'branding-header.ejs');
  const organization = { id: 8, name: 'Test Organization' };
  const publicHtml = await ejs.renderFile(file, {
    organization,
    canManageBranding: false,
    brandingAction: '',
    csrfToken: 'token',
  });
  assert.match(publicHtml, /organization-logo-placeholder\.svg/);
  assert.match(publicHtml, /organization-cover-placeholder\.svg/);
  assert.doesNotMatch(publicHtml, /Upload (?:logo|cover)/);

  const workspaceHtml = await ejs.renderFile(file, {
    organization,
    canManageBranding: true,
    brandingAction: '/organizations/8/branding',
    csrfToken: 'token',
  });
  assert.match(workspaceHtml, /\/organizations\/8\/branding\/logo/);
  assert.match(workspaceHtml, /\/organizations\/8\/branding\/cover/);
  assert.equal((workspaceHtml.match(/name="image"/g) || []).length, 2);
  assert.equal((workspaceHtml.match(/data-branding-dialog/g) || []).length, 2);
  assert.equal((workspaceHtml.match(/data-branding-preview/g) || []).length, 2);
  assert.equal((workspaceHtml.match(/data-branding-change/g) || []).length, 2);
  assert.equal((workspaceHtml.match(/data-branding-cancel/g) || []).length, 4);
  assert.equal((workspaceHtml.match(/data-alert-icon="error"/g) || []).length, 4);
  assert.doesNotMatch(workspaceHtml, /role="alert" aria-live=/);

  const brandedHtml = await ejs.renderFile(file, {
    organization: {
      ...organization,
      logo_path: '/uploads/organizations/123e4567-e89b-42d3-a456-426614174000.png',
      cover_path: '/uploads/organizations/123e4567-e89b-42d3-a456-426614174001.webp',
    },
    canManageBranding: false,
    brandingAction: '',
    csrfToken: 'token',
  });
  assert.match(brandedHtml, /src="\/uploads\/organizations\/123e4567-e89b-42d3-a456-426614174000\.png"/);
  assert.match(brandedHtml, /src="\/uploads\/organizations\/123e4567-e89b-42d3-a456-426614174001\.webp"/);
});

test('branding crop keeps standard dimensions while profile cover uses compact responsive cropping', async () => {
  const root = path.join(__dirname, '..');
  const [script, styles] = await Promise.all([
    fs.readFile(path.join(root, 'public', 'js', 'organization-branding.js'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8'),
  ]);
  const coverOutput = script.match(/cover:\s*\{\s*width:\s*(\d+),\s*height:\s*(\d+)\s*\}/);
  assert.ok(coverOutput);
  assert.deepEqual([Number(coverOutput[1]), Number(coverOutput[2])], [851, 315]);
  assert.match(script, /logo:\s*\{\s*width:\s*512,\s*height:\s*512\s*\}/);
  assert.match(styles, /\.branding-crop-dialog__stage--logo\s*\{[^}]*aspect-ratio:\s*1;/);
  assert.match(styles, /\.branding-crop-dialog__preview--logo\s*\{[^}]*aspect-ratio:\s*1;/);
  assert.match(styles, /\.branding-crop-dialog__stage--cover\s*\{[^}]*aspect-ratio:\s*851\s*\/\s*315;/);
  assert.match(styles, /\.branding-crop-dialog__preview--cover\s*\{[^}]*aspect-ratio:\s*851\s*\/\s*315;/);
  assert.match(styles, /\.organization-profile-page \.organization-branding__cover\s*\{[^}]*width:\s*100%;[^}]*height:\s*clamp\(150px,\s*24vw,\s*330px\);/);
  assert.match(styles, /\.organization-branding__cover img\s*\{[^}]*object-fit:\s*cover;[^}]*object-position:\s*center;/);
  assert.match(styles, /\.organization-branding__logo\s*\{[^}]*object-fit:\s*cover;/);
});

test('workspace branding controls float inside cover and on lower-right profile edge', async () => {
  const root = path.join(__dirname, '..');
  const file = path.join(root, 'views', 'organization', 'partials', 'branding-header.ejs');
  const styles = await fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const workspaceHtml = await ejs.renderFile(file, {
    organization: { id: 8, name: 'Test Organization' },
    canManageBranding: true,
    brandingAction: '/organizations/8/branding',
    brandingReturnTo: '/organizations/8/workspace',
    compactBrandingControls: true,
    csrfToken: 'test-token',
  });

  assert.match(workspaceHtml, /organization-branding__cover-form[\s\S]*Change Cover/);
  assert.match(workspaceHtml, /organization-branding__cover-button[\s\S]*aria-label="Change organization cover photo"/);
  assert.match(workspaceHtml, /organization-branding__logo-wrapper[\s\S]*organization-branding__logo-button[\s\S]*aria-label="Change organization profile picture"/);
  assert.doesNotMatch(workspaceHtml, /organization-branding__controls/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-branding__cover-form,\s*\.organization-profile-page \.organization-branding__cover-form\s*\{[^}]*position:\s*absolute;[^}]*right:\s*16px;[^}]*bottom:\s*16px;/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-branding__logo-wrapper\s*\{[^}]*position:\s*relative;/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-branding__logo-form,\s*\.organization-profile-page \.organization-branding__logo-form\s*\{[^}]*position:\s*absolute;[^}]*right:\s*-2px;[^}]*bottom:\s*-2px;/);
  assert.match(styles, /\.organization-branding__cover\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*0;/);
  assert.match(styles, /\.workspace-page--with-nav \.organization-branding__identity\s*\{[^}]*position:\s*relative;[^}]*z-index:\s*1;/);
  assert.match(styles, /\.organization-profile-page \.organization-branding__logo-wrapper\s*\{[^}]*position:\s*relative;[^}]*width:\s*120px;[^}]*height:\s*120px;/);
  assert.match(styles, /\.organization-profile-page\s+\.organization-branding__logo-wrapper\s+\.organization-branding__logo\s*\{[^}]*width:\s*100%;[^}]*height:\s*100%;[^}]*margin:\s*0;/);
  assert.match(styles, /@media \(max-width: 1000px\) and \(min-width: 761px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__logo-wrapper\s*\{[^}]*width:\s*104px;[^}]*height:\s*104px;/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__logo-button\s*\{[^}]*width:\s*34px;[^}]*height:\s*34px;/);
  assert.match(styles, /@media \(max-width: 760px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__logo-wrapper\s*\{[^}]*width:\s*72px;[^}]*height:\s*72px;/);
  assert.match(styles, /@media \(max-width: 420px\) \{[\s\S]*?\.organization-profile-page \.organization-branding__logo-wrapper\s*\{[^}]*width:\s*56px;[^}]*height:\s*56px;/);

  const publicProfileView = await fs.readFile(
    path.join(__dirname, '..', 'views', 'student', 'organization-detail.ejs'),
    'utf8'
  );
  assert.match(publicProfileView, /brandingReturnTo:[\s\S]*compactBrandingControls:\s*true/);
  const publicProfileHtml = await ejs.renderFile(file, {
    organization: { id: 8, name: 'Test Organization', description: 'Public profile' },
    canManageBranding: true,
    brandingAction: '/organizations/8/branding',
    brandingReturnTo: '/student/organizations/8',
    compactBrandingControls: true,
    showProfileHeading: true,
    showDirectoryLink: false,
    showProfileJoinAction: false,
    joinEligibilityConfigured: false,
    canApplyToOrganization: false,
    isFollowingOrganization: false,
    csrfToken: 'test-token',
  });
  assert.match(publicProfileHtml, /organization-branding__cover-button[\s\S]*Change Cover/);
  assert.match(publicProfileHtml, /organization-branding__logo-wrapper[\s\S]*organization-branding__logo-button[\s\S]*aria-label="Change organization profile picture"/);
  assert.match(publicProfileHtml, /action="\/organizations\/8\/branding\/cover"/);
  assert.match(publicProfileHtml, /action="\/organizations\/8\/branding\/logo"/);
  assert.doesNotMatch(publicProfileHtml, /organization-branding__controls/);

  const unauthorizedHtml = await ejs.renderFile(file, {
    organization: { id: 8, name: 'Test Organization' },
    canManageBranding: false,
    brandingAction: '',
    brandingReturnTo: '/organizations/8/workspace',
    compactBrandingControls: true,
  });
  assert.match(unauthorizedHtml, /organization-branding__logo-wrapper[\s\S]*organization-branding__logo/);
  assert.doesNotMatch(unauthorizedHtml, /organization-branding__cover-form|organization-branding__logo-form|organization-branding__cover-button|organization-branding__logo-button|data-branding-crop=|data-branding-open|data-branding-dialog|type="file"|organization-branding__controls|organization-branding\.js/);
});

test('profile photo cropper exports a square image with a circular guide and preview', async () => {
  const root = path.join(__dirname, '..');
  const [script, styles] = await Promise.all([
    fs.readFile(path.join(root, 'public', 'js', 'organization-branding.js'), 'utf8'),
    fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8'),
  ]);
  assert.match(script, /profile:\s*\{\s*width:\s*512,\s*height:\s*512\s*\}/);
  assert.match(styles, /\.branding-crop-dialog__stage--profile\s*\{[^}]*aspect-ratio:\s*1;/);
  assert.match(styles, /\.branding-crop-dialog__guide--profile\s*\{[^}]*border-radius:\s*50%;/);
  assert.match(styles, /\.branding-crop-dialog__preview--profile\s*\{[^}]*aspect-ratio:\s*1;[^}]*border-radius:\s*50%;/);
});

test('public organization profile shows branding controls to active members with explicit permission', async (t) => {
  const express = require('express');
  const request = require('supertest');
  const originalExecute = pool.execute;
  let positionTitle = 'Public Relations Officer';
  pool.execute = async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 }], []];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: 3,
        position_title: positionTitle,
        position_is_active: 1,
      }], []];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return [[{ permission_key: 'organization.branding_manage', effect: 'allow', expires_at: null }], []];
    }
    if (sql.startsWith('SELECT om.id') && sql.includes('FROM organization_members om')) {
      return [[{ id: 1 }], []];
    }
    if (sql.includes('FROM organizations o')) {
      return [[{
        id: 8,
        name: 'Test Organization',
        description: 'Council',
        organization_status: 'active',
        membership_applications_open: 1,
        active_members_count: 1,
        user_membership_status: 'active',
        user_position_title: positionTitle,
        upcomingEvents: [],
      }], []];
    }
    return [[], []];
  };
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 50, accountStatus: 'active', roles: ['student'], permissions: ['organization.branding_manage'] };
    res.renderPage = async (view, locals) => {
      const html = await ejs.renderFile(path.join(__dirname, '..', 'views', `${view}.ejs`), {
        ...res.locals,
        ...locals,
      });
      res.send(html);
    };
    res.locals.csrfToken = 'branding-profile-test-token';
    next();
  });
  app.get('/student/organizations/8', (req, res, next) => {
    req.params.id = '8';
    return organizationsController.showOrganizationDetail(req, res, next);
  });
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  try {
    const browser = request(app);
    const assignedMemberHtml = await browser.get('/student/organizations/8').expect(200);
    assert.match(assignedMemberHtml.text, /\/organizations\/8\/branding\/logo/);
    assert.match(assignedMemberHtml.text, /\/organizations\/8\/branding\/cover/);

    positionTitle = 'Secretary';
    const otherAssignedMemberHtml = await browser.get('/student/organizations/8').expect(200);
    assert.match(otherAssignedMemberHtml.text, /\/organizations\/8\/branding\/(?:logo|cover)/);
  } finally {
    pool.execute = originalExecute;
  }
});

test('multipart branding upload validates CSRF, updates only its organization image, and cleans replacements', async () => {
  const express = require('express');
  const session = require('express-session');
  const request = require('supertest');
  const { csrfProtection } = require('../middleware/csrf');
  const originalExecute = pool.execute;
  const originalGetConnection = pool.getConnection;
  const oldLogoPath = `/uploads/organizations/${require('node:crypto').randomUUID()}.png`;
  const oldLogoFile = path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(oldLogoPath));
  const values = { logo_path: oldLogoPath, cover_path: null };
  let actor = {
    id: 51,
    role: 'officer',
    positionTitle: 'Public Relations Officer',
    accountStatus: 'active',
    permissions: ['organization.branding_manage'],
  };
  await fs.mkdir(ORGANIZATION_BRANDING_DIRECTORY, { recursive: true });
  await fs.writeFile(oldLogoFile, 'previous logo');

  pool.execute = async (sql, params = []) => {
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }], []];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 1,
        position_id: (actor.currentYearPositionTitle ?? actor.positionTitle) ? 3 : null,
        position_title: actor.currentYearPositionTitle ?? actor.positionTitle,
        position_is_active: 1,
      }], []];
    }
    if (sql.includes('FROM organization_permission_grants')) {
      return actor.permissions.includes('organization.branding_manage')
        ? [[{ permission_key: 'organization.branding_manage', effect: 'allow', expires_at: null }], []]
        : [[], []];
    }
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: Number(params[0]), organization_status: 'active' }], []];
    }
    if (sql.includes('FROM organization_members om')) {
      if (Number(params[0]) !== 8) return [[], []];
      return [[{
        id: 1,
        organization_id: 8,
        user_id: Number(params[1]),
        membership_status: 'active',
        membership_role: actor.role,
        position_title: actor.membershipPositionTitle ?? actor.positionTitle,
        organization_name: 'Test Organization',
      }], []];
    }
    return [[], []];
  };
  pool.getConnection = async () => ({
    beginTransaction: async () => {},
    execute: async (sql, params) => {
      const column = sql.includes('logo_path') ? 'logo_path' : 'cover_path';
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ id: 2026, name: '2026-2027', start_year: 2026, end_year: 2027 }], []];
      }
      if (sql.includes('FROM organization_year_members m')) {
        return [[{
          id: 1,
          position_id: (actor.currentYearPositionTitle ?? actor.positionTitle) ? 3 : null,
          position_title: actor.currentYearPositionTitle ?? actor.positionTitle,
          position_is_active: 1,
        }], []];
      }
      if (sql.includes('FROM organization_members om')) {
        return [[{
          id: 1,
          position_title: actor.membershipPositionTitle ?? actor.positionTitle,
        }], []];
      }
      if (sql.includes("r.name = 'system_admin'")) return [[], []];
      if (sql.includes('FROM organization_permission_grants')) {
        return actor.permissions.includes('organization.branding_manage')
          ? [[{ permission_key: params[1], effect: 'allow', expires_at: null }], []]
          : [[], []];
      }
      if (sql.startsWith('SELECT')) return [[{ [column]: values[column] }], []];
      values[column] = params[0];
      return [{ affectedRows: 1 }];
    },
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
  });

  const app = express();
  app.use(session({ secret: 'branding-test-secret', resave: false, saveUninitialized: true }));
  app.use((req, res, next) => {
    req.currentUser = actor;
    req.currentMembership = {
      membership_role: actor.role,
      position_title: actor.membershipPositionTitle ?? actor.positionTitle,
    };
    req.currentOrganization = { id: 8 };
    next();
  });
  app.use(csrfProtection);
  app.get('/csrf', (req, res) => res.json({ token: req.csrfToken() }));
  app.use('/organizations', require('../routes/organization-workspace.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  try {
    const browser = request.agent(app);
    const { body: csrf } = await browser.get('/csrf').expect(200);
    await browser
      .post('/organizations/8/branding/logo')
      .field('_csrf', csrf.token)
      .field('returnTo', '/student/organizations/8')
      .attach('image', makePng(140, 140), { filename: 'new-logo.png', contentType: 'image/png' })
      .expect(302)
      .expect('Location', '/student/organizations/8');
    assert.match(values.logo_path, /^\/uploads\/organizations\/[0-9a-f-]{36}\.png$/i);
    await fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(values.logo_path)));
    await assert.rejects(fs.access(oldLogoFile), { code: 'ENOENT' });

    await browser
      .post('/organizations/8/branding/cover')
      .field('_csrf', csrf.token)
      .attach('image', makePng(180, 100), { filename: 'cover.png', contentType: 'image/png' })
      .expect(302)
      .expect('Location', '/organizations/8/workspace');
    assert.match(values.cover_path, /^\/uploads\/organizations\/[0-9a-f-]{36}\.png$/i);
    await fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(values.cover_path)));

    let savedLogoPath = values.logo_path;
    actor = {
      id: 55,
      role: 'officer',
      positionTitle: 'Public Relations Officer',
      accountStatus: 'active',
      currentYearPositionTitle: 'Secretary',
      permissions: ['organization.branding_manage'],
    };
    await browser
      .post('/organizations/8/branding/logo')
      .field('_csrf', csrf.token)
      .attach('image', makePng(180, 100), { filename: 'secretary-position.png', contentType: 'image/png' })
      .expect(302)
      .expect('Location', '/organizations/8/workspace');
    assert.notEqual(values.logo_path, savedLogoPath);
    await assert.rejects(fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(savedLogoPath))), { code: 'ENOENT' });
    savedLogoPath = values.logo_path;

    actor = {
      id: 56,
      role: 'officer',
      positionTitle: 'Secretary',
      accountStatus: 'active',
      currentYearPositionTitle: 'PRO',
      permissions: ['organization.branding_manage'],
    };
    await browser
      .post('/organizations/8/branding/logo')
      .field('_csrf', csrf.token)
      .attach('image', makePng(180, 100), { filename: 'current-pro.png', contentType: 'image/png' })
      .expect(302)
      .expect('Location', '/organizations/8/workspace');
    assert.notEqual(values.logo_path, savedLogoPath);
    await assert.rejects(
      fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(savedLogoPath))),
      { code: 'ENOENT' },
    );

    actor = {
      id: 52,
      role: 'officer',
      positionTitle: 'Vice President for Internal Affairs',
      accountStatus: 'active',
      permissions: ['organization.branding_manage'],
    };
    for (const asset of ['logo', 'cover']) {
      const previousPath = values[asset === 'logo' ? 'logo_path' : 'cover_path'];
      await browser
        .post(`/organizations/8/branding/${asset}`)
        .field('_csrf', csrf.token)
        .attach('image', makePng(180, 100), { filename: `${asset}.png`, contentType: 'image/png' })
        .expect(302)
        .expect('Location', '/organizations/8/workspace');
      assert.notEqual(values[asset === 'logo' ? 'logo_path' : 'cover_path'], previousPath);
      await assert.rejects(fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(previousPath))), { code: 'ENOENT' });
    }

    actor = {
      id: 53,
      role: 'officer',
      positionTitle: 'PRO',
      accountStatus: 'active',
      permissions: [],
    };
    const deniedPath = values.logo_path;
    await browser
      .post('/organizations/8/branding/logo')
      .field('_csrf', csrf.token)
      .attach('image', makePng(180, 100), { filename: 'ungranted.png', contentType: 'image/png' })
      .expect(403);
    assert.equal(values.logo_path, deniedPath);

    actor = {
      ...actor,
      id: 54,
      permissions: ['organization.branding_manage'],
    };
    for (const asset of ['logo', 'cover']) {
      const valueKey = asset === 'logo' ? 'logo_path' : 'cover_path';
      const previousPath = values[valueKey];
      await browser
        .post(`/organizations/8/branding/${asset}`)
        .field('_csrf', csrf.token)
        .attach('image', makePng(180, 100), { filename: `replacement-${asset}.png`, contentType: 'image/png' })
        .expect(302)
        .expect('Location', '/organizations/8/workspace');
      assert.notEqual(values[valueKey], previousPath);
      await fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(values[valueKey])));
      await assert.rejects(
        fs.access(path.join(ORGANIZATION_BRANDING_DIRECTORY, path.basename(previousPath))),
        { code: 'ENOENT' },
      );
    }

    await browser
      .post('/organizations/9/branding/cover')
      .set('Accept', 'application/json')
      .field('_csrf', csrf.token)
      .attach('image', makePng(140, 90), { filename: 'cover.png', contentType: 'image/png' })
      .expect(403);
    assert.match(values.cover_path, /^\/uploads\/organizations\/[0-9a-f-]{36}\.png$/i);
  } finally {
    pool.execute = originalExecute;
    pool.getConnection = originalGetConnection;
    if (values.logo_path) await removeOrganizationImage(values.logo_path);
    if (values.cover_path) await removeOrganizationImage(values.cover_path);
    await fs.rm(oldLogoFile, { force: true });
  }
});

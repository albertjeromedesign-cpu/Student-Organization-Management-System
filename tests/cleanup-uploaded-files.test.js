const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  collectUploadFiles,
  discoverPreviousReleaseRoots,
  parseArguments,
  runCleanup,
} = require('../scripts/cleanup-uploaded-files');

const schema = {
  event_approved_proposal_documents: ['event_id', 'document_id'],
  organization_documents: ['id', 'stored_filename'],
  organization_post_images: ['id', 'image_path'],
  organizations: ['id', 'logo_path', 'cover_path'],
  events: ['id', 'poster_path'],
  organization_posts: ['id', 'image_path'],
  users: ['id', 'profile_photo_path', 'google_profile_photo_url'],
  organization_year_members: ['id', 'profile_image_path'],
  organization_meeting_minutes: ['id', 'document_path', 'original_filename', 'mime_type', 'file_size'],
};

const recordCounts = {
  event_approved_proposal_documents: 2,
  organization_documents: 3,
  organization_post_images: 4,
  organizations: 2,
  events: 1,
  organization_posts: 1,
  users: 1,
  organization_year_members: 1,
  organization_meeting_minutes: 2,
};

function createFakePool() {
  const statements = [];
  const connection = {
    beginTransaction: async () => statements.push('BEGIN'),
    commit: async () => statements.push('COMMIT'),
    rollback: async () => statements.push('ROLLBACK'),
    release: () => statements.push('RELEASE'),
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('information_schema.COLUMNS')) {
        return [
          Object.entries(schema).flatMap(([TABLE_NAME, columns]) =>
            columns.map((COLUMN_NAME) => ({ TABLE_NAME, COLUMN_NAME }))
          ),
          [],
        ];
      }
      if (sql.startsWith('SELECT COUNT(*)')) {
        const table = sql.match(/FROM `([^`]+)`/)[1];
        return [[{ record_count: recordCounts[table] || 0 }], []];
      }
      const table = sql.match(/(?:UPDATE|DELETE FROM) `([^`]+)`/)[1];
      return [{ affectedRows: recordCounts[table] || 0 }, []];
    },
  };
  return {
    statements,
    pool: { getConnection: async () => connection },
  };
}

async function createFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-upload-cleanup-'));
  const applicationRoot = path.join(root, 'release');
  const legacy = path.join(applicationRoot, 'public', 'uploads');
  const persistent = path.join(root, 'persistent', 'uploads');
  const documents = path.join(root, 'private', 'organization-documents');
  await Promise.all([
    fs.mkdir(path.join(legacy, 'organizations'), { recursive: true }),
    fs.mkdir(path.join(persistent, 'events'), { recursive: true }),
    fs.mkdir(path.join(documents, '.uploads', 'event-posters'), { recursive: true }),
    fs.mkdir(path.join(documents, 'profile-photos'), { recursive: true }),
    fs.mkdir(path.join(documents, 'unrelated-directory'), { recursive: true }),
  ]);
  await Promise.all([
    fs.writeFile(path.join(legacy, 'organizations', 'legacy.jpg'), 'legacy'),
    fs.writeFile(path.join(persistent, 'events', 'poster.jpg'), 'persistent'),
    fs.writeFile(path.join(documents, 'document.pdf'), 'document'),
    fs.writeFile(path.join(documents, '.uploads', 'event-posters', 'staged.tmp'), 'staged'),
    fs.writeFile(path.join(documents, 'profile-photos', 'profile.png'), 'profile'),
    fs.writeFile(path.join(documents, 'unrelated-directory', 'keep.txt'), 'keep'),
  ]);
  return {
    root,
    applicationRoot,
    legacy,
    persistent,
    documents,
    config: {
      isProduction: true,
      db: { database: 'orbit_production' },
      fileStorage: { backend: 'filesystem' },
      uploads: { storagePath: persistent },
      documents: { storagePath: documents },
    },
  };
}

test('cleanup command requires explicit execution and database confirmation', () => {
  assert.deepEqual(parseArguments(['--dry-run']), { execute: false, confirmation: '' });
  assert.deepEqual(parseArguments([
    '--execute', '--confirm-production', 'orbit_production',
  ]), { execute: true, confirmation: 'orbit_production' });
  assert.throws(() => parseArguments(['--execute']), /requires both/);
  assert.throws(() => parseArguments(['--confirm-production', 'orbit_production']), /requires both/);
  assert.throws(() => parseArguments([
    '--dry-run', '--execute', '--confirm-production', 'orbit_production',
  ]), /Choose either/);
});

test('Hostinger release discovery includes only the approved upload paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-hbuilds-cleanup-'));
  const builds = path.join(root, 'hbuilds');
  const current = path.join(builds, 'current', 'nodejs');
  const previous = path.join(builds, 'build-previous', 'nodejs');
  await Promise.all([
    fs.mkdir(path.join(current, 'public', 'uploads'), { recursive: true }),
    fs.mkdir(path.join(previous, 'public', 'uploads'), { recursive: true }),
    fs.mkdir(path.join(previous, 'private-storage', 'organization-documents', '.uploads'), { recursive: true }),
    fs.mkdir(path.join(previous, 'unrelated'), { recursive: true }),
  ]);
  try {
    const roots = await discoverPreviousReleaseRoots(current);
    assert.ok(roots.some((item) => item.path === path.join(previous, 'public', 'uploads')));
    assert.ok(roots.some((item) => item.path === path.join(previous, 'private-storage', 'organization-documents')));
    assert.ok(!roots.some((item) => item.path.includes('unrelated')));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('dry run reports file and row counts without changing files or database', async () => {
  const fixture = await createFixture();
  const { pool, statements } = createFakePool();
  const logs = [];
  try {
    const result = await runCleanup({
      pool,
      config: fixture.config,
      applicationRoot: fixture.applicationRoot,
      logger: (line) => logs.push(line),
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.files, 5);
    assert.ok(logs.some((line) => line.includes('Files to remove: 5')));
    assert.ok(logs.some((line) => line.includes('organization_documents: 3 row(s) to delete rows')));
    assert.ok(statements.includes('ROLLBACK'));
    assert.ok(!statements.includes('COMMIT'));
    assert.ok(!statements.some((sql) => typeof sql === 'string' && /^(UPDATE|DELETE)/.test(sql)));
    await fs.access(path.join(fixture.persistent, 'events', 'poster.jpg'));
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('confirmed production cleanup updates only file references and removes files inside approved roots', async () => {
  const fixture = await createFixture();
  const { pool, statements } = createFakePool();
  try {
    const result = await runCleanup({
      pool,
      config: fixture.config,
      execute: true,
      confirmation: 'orbit_production',
      applicationRoot: fixture.applicationRoot,
      logger: () => {},
    });

    assert.equal(result.files, 5);
    assert.ok(statements.includes('COMMIT'));
    assert.ok(!statements.includes('ROLLBACK'));
    assert.ok(statements.some((sql) => sql.startsWith('DELETE FROM `organization_documents`')));
    assert.ok(statements.some((sql) => sql.startsWith('DELETE FROM `organization_post_images`')));
    assert.ok(statements.some((sql) => sql.startsWith('UPDATE `organizations` SET `logo_path` = NULL, `cover_path` = NULL')));
    assert.ok(statements.some((sql) => sql.startsWith('UPDATE `events` SET `poster_path` = NULL')));
    assert.ok(!statements.some((sql) => /^DELETE FROM `(organizations|events|users|organization_posts)`/.test(sql)));

    await assert.rejects(fs.access(path.join(fixture.legacy, 'organizations', 'legacy.jpg')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(fixture.persistent, 'events', 'poster.jpg')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(fixture.documents, 'document.pdf')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(fixture.documents, '.uploads', 'event-posters', 'staged.tmp')), { code: 'ENOENT' });
    await assert.rejects(fs.access(path.join(fixture.documents, 'profile-photos', 'profile.png')), { code: 'ENOENT' });
    await fs.access(path.join(fixture.documents, 'unrelated-directory', 'keep.txt'));
    await fs.access(fixture.legacy);
    await fs.access(fixture.persistent);
    await fs.access(fixture.documents);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('cleanup refuses a production run without matching confirmation or with R2 storage', async () => {
  const fixture = await createFixture();
  let connectionRequested = false;
  const pool = {
    getConnection: async () => {
      connectionRequested = true;
      throw new Error('should not connect');
    },
  };
  try {
    await assert.rejects(
      runCleanup({
        pool,
        config: fixture.config,
        execute: true,
        confirmation: 'wrong_database',
        applicationRoot: fixture.applicationRoot,
        logger: () => {},
      }),
      /exact configured database name/
    );
    assert.equal(connectionRequested, false);

    await assert.rejects(
      runCleanup({
        pool,
        config: { ...fixture.config, fileStorage: { backend: 'r2' } },
        logger: () => {},
      }),
      /R2 objects need a separate approved cleanup procedure/
    );
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

test('cleanup refuses symbolic links under an approved root', async (t) => {
  const fixture = await createFixture();
  const outside = path.join(fixture.root, 'outside.txt');
  const linkPath = path.join(fixture.persistent, 'events', 'outside-link');
  await fs.writeFile(outside, 'must remain');
  try {
    try {
      await fs.symlink(outside, linkPath);
    } catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) {
        t.skip('This platform does not allow creating a symlink in the test environment.');
        return;
      }
      throw error;
    }
    await assert.rejects(
      collectUploadFiles([{
        path: fixture.persistent,
        recursive: true,
        label: 'test',
      }]),
      /symbolic link/
    );
    await fs.access(outside);
  } finally {
    await fs.rm(fixture.root, { recursive: true, force: true });
  }
});

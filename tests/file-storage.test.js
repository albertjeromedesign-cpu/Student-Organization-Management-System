const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} = require('@aws-sdk/client-s3');
const { createFileStorage, PRIVATE_SCOPES, PUBLIC_SCOPES } = require('../services/file-storage');

const R2_CONFIG = Object.freeze({
  accountId: '0123456789abcdef0123456789abcdef',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key',
  privateBucket: 'private-bucket',
  publicBucket: 'public-bucket',
  publicBaseUrl: '',
});

async function createTestStorage(t) {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cspc-file-storage-'));
  t.after(() => fs.rm(temporaryRoot, { recursive: true, force: true }));

  const storageRoot = path.join(temporaryRoot, 'private');
  const publicRoot = path.join(temporaryRoot, 'public', 'uploads');
  return {
    storage: createFileStorage({ storageRoot, publicRoot }),
    temporaryRoot,
    storageRoot,
    publicRoot,
  };
}

function createR2TestStorage(send) {
  const commands = [];
  const client = {
    send: async (command) => {
      commands.push(command);
      return send(command);
    },
  };
  return {
    storage: createFileStorage({ backend: 'r2', r2Config: R2_CONFIG, r2Client: client }),
    commands,
  };
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function createSymlinkOrSkip(t, target, linkPath, type) {
  try {
    await fs.symlink(target, linkPath, type);
    return true;
  } catch (error) {
    const unavailableCodes = new Set([
      'EACCES',
      'ENOSYS',
      'ENOTSUP',
      'EOPNOTSUPP',
      'EPERM',
    ]);
    const windowsSymlinkUnavailable = process.platform === 'win32' && error.code === 'UNKNOWN';
    if (unavailableCodes.has(error.code) || windowsSymlinkUnavailable) {
      t.skip(`The platform or permissions prevent symlink creation (${error.code}).`);
      return false;
    }
    throw error;
  }
}

test('filesystem backend writes, streams, checks, and deletes a file', async (t) => {
  const { storage, temporaryRoot, storageRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  const expected = Buffer.from('file storage round trip');
  await fs.writeFile(sourcePath, expected);

  const key = await storage.put('organization-documents', 'document-1.txt', sourcePath, 'text/plain');
  assert.equal(key, 'document-1.txt');
  assert.equal(await storage.exists('organization-documents', key), true);
  assert.deepEqual(
    await readStream(await storage.getStream('organization-documents', key)),
    expected
  );
  assert.equal(await storage.delete('organization-documents', key), true);
  assert.equal(await storage.exists('organization-documents', key), false);
  await assert.rejects(storage.getStream('organization-documents', key), { code: 'ENOENT' });
  await assert.rejects(fs.access(path.join(storageRoot, key)), { code: 'ENOENT' });
});

test('put does not overwrite or delete an existing object', async (t) => {
  const { storage, temporaryRoot, storageRoot } = await createTestStorage(t);
  const firstSourcePath = path.join(temporaryRoot, 'first.txt');
  const secondSourcePath = path.join(temporaryRoot, 'second.txt');
  const targetPath = path.join(storageRoot, 'existing.txt');
  await fs.writeFile(firstSourcePath, 'first');
  await fs.writeFile(secondSourcePath, 'second');

  await storage.put('minutes', 'existing.txt', firstSourcePath, 'text/plain');
  await assert.rejects(
    storage.put('minutes', 'existing.txt', secondSourcePath, 'text/plain'),
    { code: 'EEXIST' }
  );
  assert.equal(await fs.readFile(targetPath, 'utf8'), 'first');
});

test('only predefined scopes are accepted', async (t) => {
  const { storage, temporaryRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  await fs.writeFile(sourcePath, 'data');

  for (const operation of [
    () => storage.put('unknown', 'file.txt', sourcePath, 'text/plain'),
    () => storage.getStream('unknown', 'file.txt'),
    () => storage.exists('unknown', 'file.txt'),
    () => storage.delete('unknown', 'file.txt'),
    () => storage.put('task-attachments', 'file.txt', sourcePath, 'text/plain'),
    () => storage.getStream('task-attachments', 'file.txt'),
    () => storage.exists('task-attachments', 'file.txt'),
    () => storage.delete('task-attachments', 'file.txt'),
  ]) {
    await assert.rejects(operation, { code: 'ERR_FILE_STORAGE_INVALID_SCOPE' });
  }
  assert.deepEqual(PRIVATE_SCOPES, [
    'organization-documents',
    'minutes',
    'profile-photos',
  ]);
  assert.deepEqual(PUBLIC_SCOPES, ['organizations', 'events']);
});

test('all predefined scopes accept files in their mapped storage locations', async (t) => {
  const { storage, temporaryRoot, storageRoot, publicRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  await fs.writeFile(sourcePath, 'scoped');

  for (const scope of [...PRIVATE_SCOPES, ...PUBLIC_SCOPES]) {
    const key = `${scope}.txt`;
    await storage.put(scope, key, sourcePath, 'text/plain');
    assert.equal(await storage.exists(scope, key), true);

    const expectedRoot = scope === 'profile-photos'
      ? path.join(storageRoot, 'profile-photos')
      : PRIVATE_SCOPES.includes(scope)
        ? storageRoot
        : path.join(publicRoot, scope);
    assert.equal(await fs.readFile(path.join(expectedRoot, key), 'utf8'), 'scoped');
  }
});

test('path traversal, absolute, encoded, and separator-based keys are rejected', async (t) => {
  const { storage, temporaryRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  const outsidePath = path.join(temporaryRoot, 'outside.txt');
  await fs.writeFile(sourcePath, 'source');
  await fs.writeFile(outsidePath, 'keep');

  const invalidKeys = [
    '../outside.txt',
    '..\\outside.txt',
    '/outside.txt',
    '\\outside.txt',
    'C:\\outside.txt',
    'C:/outside.txt',
    '%2e%2e%2foutside.txt',
    '.',
    '..',
    '',
  ];
  for (const key of invalidKeys) {
    await assert.rejects(
      storage.put('organization-documents', key, sourcePath, 'text/plain'),
      { code: 'ERR_FILE_STORAGE_INVALID_KEY' }
    );
    await assert.rejects(storage.getStream('organization-documents', key), {
      code: 'ERR_FILE_STORAGE_INVALID_KEY',
    });
    await assert.rejects(storage.exists('organization-documents', key), {
      code: 'ERR_FILE_STORAGE_INVALID_KEY',
    });
    await assert.rejects(storage.delete('organization-documents', key), {
      code: 'ERR_FILE_STORAGE_INVALID_KEY',
    });
  }
  assert.equal(await fs.readFile(outsidePath, 'utf8'), 'keep');
});

test('missing files are reported without treating deletion as successful', async (t) => {
  const { storage, temporaryRoot, storageRoot } = await createTestStorage(t);
  const missingSource = path.join(temporaryRoot, 'missing-source.txt');

  assert.equal(await storage.exists('minutes', 'missing.txt'), false);
  assert.equal(await storage.delete('minutes', 'missing.txt'), false);
  await assert.rejects(storage.getStream('minutes', 'missing.txt'), { code: 'ENOENT' });
  await assert.rejects(
    storage.put('minutes', 'not-written.txt', missingSource, 'text/plain'),
    { code: 'ENOENT' }
  );
  await assert.rejects(fs.access(path.join(storageRoot, 'not-written.txt')), { code: 'ENOENT' });
});

test('private and public scopes use separate locations and cannot escape their roots', async (t) => {
  const { storage, temporaryRoot, storageRoot, publicRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  await fs.writeFile(sourcePath, 'private');

  await storage.put('organization-documents', 'same-key.txt', sourcePath, 'text/plain');
  await fs.writeFile(sourcePath, 'public');
  await storage.put('organizations', 'same-key.txt', sourcePath, 'text/plain');

  const privatePath = path.join(storageRoot, 'same-key.txt');
  const publicPath = path.join(publicRoot, 'organizations', 'same-key.txt');
  assert.notEqual(privatePath, publicPath);
  assert.equal(await fs.readFile(privatePath, 'utf8'), 'private');
  assert.equal(await fs.readFile(publicPath, 'utf8'), 'public');
  const privateContent = await readStream(await storage.getStream('organization-documents', 'same-key.txt'));
  const publicContent = await readStream(await storage.getStream('organizations', 'same-key.txt'));
  assert.equal(privateContent.toString(), 'private');
  assert.equal(publicContent.toString(), 'public');
});

test('symlinked scope directories are rejected without writing outside their configured roots', async (t) => {
  const { storage, temporaryRoot, storageRoot, publicRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  const outsideRoot = path.join(temporaryRoot, 'outside');
  await fs.writeFile(sourcePath, 'source');
  await fs.mkdir(storageRoot, { recursive: true });
  await fs.mkdir(publicRoot, { recursive: true });
  await fs.mkdir(outsideRoot);

  const scopeLinks = [
    ['profile-photos', path.join(storageRoot, 'profile-photos')],
    ['organizations', path.join(publicRoot, 'organizations')],
    ['events', path.join(publicRoot, 'events')],
  ];
  for (const [scope, linkPath] of scopeLinks) {
    const outsidePath = path.join(outsideRoot, `${scope}.txt`);
    await fs.writeFile(outsidePath, 'outside');
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    if (!await createSymlinkOrSkip(t, outsideRoot, linkPath, symlinkType)) return;

    await assert.rejects(storage.put(scope, 'leaked.txt', sourcePath, 'text/plain'), {
      code: 'ERR_FILE_STORAGE_INVALID_PATH',
    });
    await assert.rejects(storage.exists(scope, 'leaked.txt'), {
      code: 'ERR_FILE_STORAGE_INVALID_PATH',
    });
    await assert.rejects(storage.getStream(scope, 'leaked.txt'), {
      code: 'ERR_FILE_STORAGE_INVALID_PATH',
    });
    await assert.rejects(storage.delete(scope, 'leaked.txt'), {
      code: 'ERR_FILE_STORAGE_INVALID_PATH',
    });
    await assert.rejects(fs.access(path.join(outsideRoot, 'leaked.txt')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(outsidePath, 'utf8'), 'outside');
  }
});

test('symlinked file targets are rejected and never read, overwritten, or deleted', async (t) => {
  const { storage, temporaryRoot, storageRoot } = await createTestStorage(t);
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  const outsidePath = path.join(temporaryRoot, 'outside.txt');
  const symlinkPath = path.join(storageRoot, 'linked.txt');
  await fs.writeFile(sourcePath, 'replacement');
  await fs.writeFile(outsidePath, 'keep');
  await fs.mkdir(storageRoot, { recursive: true });

  if (!await createSymlinkOrSkip(t, outsidePath, symlinkPath, 'file')) return;

  for (const operation of [
    () => storage.put('organization-documents', 'linked.txt', sourcePath, 'text/plain'),
    () => storage.exists('organization-documents', 'linked.txt'),
    () => storage.getStream('organization-documents', 'linked.txt'),
    () => storage.delete('organization-documents', 'linked.txt'),
  ]) {
    await assert.rejects(operation, { code: 'ERR_FILE_STORAGE_INVALID_PATH' });
  }
  assert.equal(await fs.readFile(outsidePath, 'utf8'), 'keep');
  assert.equal((await fs.lstat(symlinkPath)).isSymbolicLink(), true);
});

test('R2 backend uploads local files with the configured bucket, key, and content type', async (t) => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cspc-r2-storage-'));
  t.after(() => fs.rm(temporaryRoot, { recursive: true, force: true }));
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  const contents = Buffer.from('R2 upload body');
  await fs.writeFile(sourcePath, contents);

  let uploadedContents;
  const { storage, commands } = createR2TestStorage(async (command) => {
    assert.ok(command instanceof PutObjectCommand);
    uploadedContents = await readStream(command.input.Body);
    return {};
  });

  assert.equal(await storage.put('minutes', 'meeting.txt', sourcePath, 'text/plain'), 'meeting.txt');
  assert.deepEqual(uploadedContents, contents);
  assert.equal(commands[0].input.Bucket, R2_CONFIG.privateBucket);
  assert.equal(commands[0].input.Key, 'meeting.txt');
  assert.equal(commands[0].input.ContentType, 'text/plain');
  assert.equal(commands[0].input.ContentLength, contents.length);
});

test('R2 backend returns the object response as a readable stream', async () => {
  const expected = Buffer.from('R2 stream');
  const { storage, commands } = createR2TestStorage(async (command) => {
    assert.ok(command instanceof GetObjectCommand);
    return { Body: Readable.from([expected]) };
  });

  assert.deepEqual(
    await readStream(await storage.getStream('organization-documents', 'report.pdf')),
    expected
  );
  assert.equal(commands[0].input.Bucket, R2_CONFIG.privateBucket);
  assert.equal(commands[0].input.Key, 'report.pdf');
});

test('R2 backend maps every scope to its configured private or public bucket', async () => {
  const { storage, commands } = createR2TestStorage(async (command) => {
    assert.ok(command instanceof HeadObjectCommand);
    return {};
  });

  for (const scope of [...PRIVATE_SCOPES, ...PUBLIC_SCOPES]) {
    assert.equal(await storage.exists(scope, 'mapped.txt'), true);
  }
  assert.deepEqual(
    commands.map((command) => command.input.Bucket),
    [
      R2_CONFIG.privateBucket,
      R2_CONFIG.privateBucket,
      R2_CONFIG.privateBucket,
      R2_CONFIG.publicBucket,
      R2_CONFIG.publicBucket,
    ]
  );
});

test('R2 backend reports missing objects for existence, retrieval, and deletion', async () => {
  const missingError = Object.assign(new Error('not found'), {
    name: 'NotFound',
    $metadata: { httpStatusCode: 404 },
  });
  const { storage, commands } = createR2TestStorage(async () => {
    throw missingError;
  });

  assert.equal(await storage.exists('events', 'missing.jpg'), false);
  assert.equal(await storage.delete('events', 'missing.jpg'), false);
  await assert.rejects(storage.getStream('events', 'missing.jpg'), { code: 'ENOENT' });
  assert.equal(commands.length, 3);
  assert.ok(commands.every((command) => command instanceof HeadObjectCommand
    || command instanceof GetObjectCommand));
});

test('R2 backend preserves strict scope and object-key validation', async () => {
  const { storage, commands } = createR2TestStorage(async () => {
    throw new Error('No request should be sent for invalid input.');
  });

  await assert.rejects(storage.getStream('unknown', 'file.txt'), {
    code: 'ERR_FILE_STORAGE_INVALID_SCOPE',
  });
  await assert.rejects(storage.getStream('minutes', '../file.txt'), {
    code: 'ERR_FILE_STORAGE_INVALID_KEY',
  });
  await assert.rejects(storage.exists('minutes', 'C:\\file.txt'), {
    code: 'ERR_FILE_STORAGE_INVALID_KEY',
  });
  await assert.rejects(storage.delete('minutes', '..'), {
    code: 'ERR_FILE_STORAGE_INVALID_KEY',
  });
  assert.equal(commands.length, 0);
});

test('R2 backend deletes existing objects and reports success', async () => {
  const { storage, commands } = createR2TestStorage(async () => ({}));

  assert.equal(await storage.delete('organizations', 'logo.png'), true);
  assert.equal(commands.length, 2);
  assert.ok(commands[0] instanceof HeadObjectCommand);
  assert.ok(commands[1] instanceof DeleteObjectCommand);
  assert.equal(commands[0].input.Bucket, R2_CONFIG.publicBucket);
  assert.equal(commands[1].input.Bucket, R2_CONFIG.publicBucket);
});

test('R2 backend fails initialization when configuration is incomplete', () => {
  assert.throws(
    () => createFileStorage({ backend: 'r2', r2Config: {} }),
    { code: 'ERR_FILE_STORAGE_CONFIG' }
  );
});

test('R2 service errors are sanitized and do not expose credentials', async (t) => {
  const temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cspc-r2-storage-'));
  t.after(() => fs.rm(temporaryRoot, { recursive: true, force: true }));
  const sourcePath = path.join(temporaryRoot, 'source.txt');
  await fs.writeFile(sourcePath, 'body');
  const { storage } = createR2TestStorage(async () => {
    throw new Error('request included test-secret-key');
  });

  await assert.rejects(
    storage.put('organization-documents', 'report.txt', sourcePath, 'text/plain'),
    (error) => {
      assert.equal(error.code, 'ERR_FILE_STORAGE_R2');
      assert.doesNotMatch(error.message, /test-secret-key/);
      return true;
    }
  );
});

const fs = require('node:fs/promises');
const fsNative = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} = require('@aws-sdk/client-s3');
const { loadConfig } = require('../config/env');

const PRIVATE_SCOPES = Object.freeze([
  'organization-documents',
  'minutes',
  'task-attachments',
  'profile-photos',
]);
const PUBLIC_SCOPES = Object.freeze(['organizations', 'events']);
const STORAGE_SCOPES = Object.freeze([...PRIVATE_SCOPES, ...PUBLIC_SCOPES]);
const VALID_SCOPES = new Set(STORAGE_SCOPES);
const OBJECT_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/;
const R2_REQUIRED_CONFIG = Object.freeze([
  ['accountId', 'R2_ACCOUNT_ID'],
  ['accessKeyId', 'R2_ACCESS_KEY_ID'],
  ['secretAccessKey', 'R2_SECRET_ACCESS_KEY'],
  ['privateBucket', 'R2_PRIVATE_BUCKET'],
  ['publicBucket', 'R2_PUBLIC_BUCKET'],
]);

function storageError(code, message) {
  return Object.assign(new Error(message), { code });
}

function validateScope(scope) {
  if (typeof scope !== 'string' || !VALID_SCOPES.has(scope)) {
    throw storageError('ERR_FILE_STORAGE_INVALID_SCOPE', 'Unsupported file storage scope.');
  }
}

function validateKey(key) {
  if (
    typeof key !== 'string'
    || !OBJECT_KEY_PATTERN.test(key)
    || key === '.'
    || key === '..'
  ) {
    throw storageError('ERR_FILE_STORAGE_INVALID_KEY', 'Invalid file storage key.');
  }
}

function isWithinRoot(root, target) {
  const relativePath = path.relative(root, target);
  return relativePath !== ''
    && relativePath !== '..'
    && !relativePath.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relativePath);
}

function isSameOrWithinRoot(root, target) {
  return path.relative(root, target) === '' || isWithinRoot(root, target);
}

function createFilesystemStorage({
  storageRoot = loadConfig().documents.storagePath,
  publicRoot = path.resolve(__dirname, '..', 'public', 'uploads'),
} = {}) {
  const privateRoot = path.resolve(storageRoot);
  const resolvedPublicRoot = path.resolve(publicRoot);
  const scopeDirectories = Object.freeze({
    'organization-documents': { base: privateRoot, directory: privateRoot },
    minutes: { base: privateRoot, directory: privateRoot },
    'task-attachments': { base: privateRoot, directory: privateRoot },
    'profile-photos': { base: privateRoot, directory: path.join(privateRoot, 'profile-photos') },
    organizations: { base: resolvedPublicRoot, directory: path.join(resolvedPublicRoot, 'organizations') },
    events: { base: resolvedPublicRoot, directory: path.join(resolvedPublicRoot, 'events') },
  });

  function getScopeDirectory(scope) {
    validateScope(scope);
    return scopeDirectories[scope];
  }

  function resolveLocation(scope, key) {
    validateKey(key);

    const location = getScopeDirectory(scope);
    if (!isSameOrWithinRoot(location.base, location.directory)) {
      throw storageError('ERR_FILE_STORAGE_PATH_ESCAPE', 'Storage scope escapes its configured root.');
    }
    return location;
  }

  function resolveTarget(scopeRoot, key) {
    const target = path.resolve(scopeRoot, key);
    if (!isWithinRoot(scopeRoot, target)) {
      throw storageError('ERR_FILE_STORAGE_PATH_ESCAPE', 'File storage key escapes its scope root.');
    }
    return target;
  }

  async function resolveScopeDirectory(scope, create = false) {
    const { base, directory } = getScopeDirectory(scope);
    if (create) await fs.mkdir(base, { recursive: true });

    let baseStats;
    try {
      baseStats = await fs.lstat(base);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }
    if (!baseStats.isDirectory() && !baseStats.isSymbolicLink()) {
      throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Configured storage root is not a directory.');
    }

    const realBase = await fs.realpath(base);
    const realBaseStats = await fs.stat(realBase);
    if (!realBaseStats.isDirectory()) {
      throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Configured storage root is not a directory.');
    }

    const relativeDirectory = path.relative(base, directory);
    if (relativeDirectory === '') return realBase;

    let currentDirectory = realBase;
    for (const segment of relativeDirectory.split(path.sep)) {
      currentDirectory = path.join(currentDirectory, segment);
      let directoryStats;
      try {
        directoryStats = await fs.lstat(currentDirectory);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
        if (!create) return null;
        await fs.mkdir(currentDirectory);
        directoryStats = await fs.lstat(currentDirectory);
      }

      if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
        throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Storage scope directory must not be a symlink.');
      }
      currentDirectory = await fs.realpath(currentDirectory);
      if (!isWithinRoot(realBase, currentDirectory)) {
        throw storageError('ERR_FILE_STORAGE_PATH_ESCAPE', 'Storage scope escapes its configured root.');
      }
    }
    return currentDirectory;
  }

  async function inspectFile(scope, key) {
    resolveLocation(scope, key);
    const root = await resolveScopeDirectory(scope);
    if (!root) return null;
    const target = resolveTarget(root, key);
    let stats;
    try {
      stats = await fs.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    }

    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Storage target is not a regular file.');
    }

    const realTarget = await fs.realpath(target);
    if (!isWithinRoot(root, realTarget)) {
      throw storageError('ERR_FILE_STORAGE_PATH_ESCAPE', 'Resolved file escapes its scope root.');
    }
    return { root, target, stats };
  }

  async function put(scope, key, localFilePath, contentType) {
    resolveLocation(scope, key);
    if (typeof localFilePath !== 'string' || !path.isAbsolute(localFilePath)) {
      throw new TypeError('The source file path must be absolute.');
    }
    if (typeof contentType !== 'string' || !contentType.trim()) {
      throw new TypeError('A content type is required.');
    }

    const root = await resolveScopeDirectory(scope, true);
    const target = resolveTarget(root, key);
    await inspectFile(scope, key);

    const temporaryPath = path.join(root, `.file-storage-${randomUUID()}.tmp`);
    let temporaryCreated = false;
    let targetCreated = false;
    try {
      await fs.copyFile(localFilePath, temporaryPath, fsNative.constants.COPYFILE_EXCL);
      temporaryCreated = true;
      await fs.link(temporaryPath, target);
      targetCreated = true;
      await fs.unlink(temporaryPath);
      temporaryCreated = false;
      return key;
    } catch (error) {
      const cleanupErrors = [];
      if (temporaryCreated || error.code !== 'EEXIST') {
        try {
          await fs.unlink(temporaryPath);
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') cleanupErrors.push(cleanupError);
        }
      }
      if (targetCreated) {
        try {
          await fs.unlink(target);
        } catch (cleanupError) {
          if (cleanupError.code !== 'ENOENT') cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length) {
        throw new AggregateError(
          [error, ...cleanupErrors],
          'File write failed and its incomplete output could not be fully cleaned up.',
          { cause: error }
        );
      }
      throw error;
    }
  }

  async function getStream(scope, key) {
    const file = await inspectFile(scope, key);
    if (!file) {
      throw Object.assign(new Error('File not found.'), { code: 'ENOENT' });
    }

    const noFollow = typeof fsNative.constants.O_NOFOLLOW === 'number'
      ? fsNative.constants.O_NOFOLLOW
      : 0;
    let handle;
    try {
      handle = await fs.open(file.target, fsNative.constants.O_RDONLY | noFollow);
      const openedStats = await handle.stat();
      if (
        !openedStats.isFile()
        || openedStats.dev !== file.stats.dev
        || openedStats.ino !== file.stats.ino
      ) {
        throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Opened storage target is not the validated regular file.');
      }
      return handle.createReadStream();
    } catch (error) {
      if (handle) {
        try {
          await handle.close();
        } catch (closeError) {
          throw new AggregateError(
            [error, closeError],
            'File open failed and its handle could not be closed.',
            { cause: error }
          );
        }
      }
      if (error.code === 'ELOOP') {
        throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'Storage target must not be a symlink.');
      }
      throw error;
    }
  }

  async function exists(scope, key) {
    return (await inspectFile(scope, key)) !== null;
  }

  async function deleteFile(scope, key) {
    const file = await inspectFile(scope, key);
    if (!file) return false;
    await fs.unlink(file.target);
    return true;
  }

  return Object.freeze({
    put,
    getStream,
    exists,
    delete: deleteFile,
  });
}

function getR2Configuration(configuration) {
  const config = configuration || {};
  const missingVariables = R2_REQUIRED_CONFIG
    .filter(([property]) => typeof config[property] !== 'string' || !config[property].trim())
    .map(([, variable]) => variable);
  if (missingVariables.length) {
    throw storageError(
      'ERR_FILE_STORAGE_CONFIG',
      `R2 storage configuration is incomplete: ${missingVariables.join(', ')}.`
    );
  }
  if (!/^[A-Za-z0-9-]+$/.test(config.accountId)) {
    throw storageError('ERR_FILE_STORAGE_CONFIG', 'R2_ACCOUNT_ID contains invalid characters.');
  }
  return config;
}

function isMissingR2Object(error) {
  const codes = error ? [error.name, error.Code, error.code] : [];
  const statusCode = error && error.$metadata && error.$metadata.httpStatusCode;
  return codes.includes('NoSuchKey')
    || codes.includes('NotFound')
    || (statusCode === 404 && !codes.includes('NoSuchBucket'));
}

function translateR2Error(error, operation) {
  if (isMissingR2Object(error)) {
    return storageError('ENOENT', 'File not found.');
  }
  return storageError('ERR_FILE_STORAGE_R2', `R2 ${operation} failed.`);
}

function createR2Storage({ configuration, client } = {}) {
  const config = getR2Configuration(configuration);
  const s3Client = client || new S3Client({
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    region: 'auto',
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });

  function getObjectLocation(scope, key) {
    validateScope(scope);
    validateKey(key);
    return {
      Bucket: PRIVATE_SCOPES.includes(scope) ? config.privateBucket : config.publicBucket,
      Key: key,
    };
  }

  async function put(scope, key, localFilePath, contentType) {
    const location = getObjectLocation(scope, key);
    if (typeof localFilePath !== 'string' || !path.isAbsolute(localFilePath)) {
      throw new TypeError('The source file path must be absolute.');
    }
    if (typeof contentType !== 'string' || !contentType.trim()) {
      throw new TypeError('A content type is required.');
    }

    const sourceStats = await fs.stat(localFilePath);
    if (!sourceStats.isFile()) {
      throw storageError('ERR_FILE_STORAGE_INVALID_PATH', 'The source path is not a regular file.');
    }
    const body = fsNative.createReadStream(localFilePath);
    try {
      await s3Client.send(new PutObjectCommand({
        ...location,
        Body: body,
        ContentLength: sourceStats.size,
        ContentType: contentType,
      }));
      return key;
    } catch (error) {
      body.destroy();
      throw translateR2Error(error, 'put');
    }
  }

  async function getStream(scope, key) {
    const location = getObjectLocation(scope, key);
    try {
      const response = await s3Client.send(new GetObjectCommand(location));
      if (!response.Body || typeof response.Body.pipe !== 'function') {
        throw storageError('ERR_FILE_STORAGE_INVALID_RESPONSE', 'R2 returned an invalid object stream.');
      }
      return response.Body;
    } catch (error) {
      if (error && error.code === 'ERR_FILE_STORAGE_INVALID_RESPONSE') throw error;
      throw translateR2Error(error, 'get');
    }
  }

  async function exists(scope, key) {
    const location = getObjectLocation(scope, key);
    try {
      await s3Client.send(new HeadObjectCommand(location));
      return true;
    } catch (error) {
      if (isMissingR2Object(error)) return false;
      throw translateR2Error(error, 'exists');
    }
  }

  async function deleteFile(scope, key) {
    const location = getObjectLocation(scope, key);
    try {
      await s3Client.send(new HeadObjectCommand(location));
    } catch (error) {
      if (isMissingR2Object(error)) return false;
      throw translateR2Error(error, 'delete');
    }

    try {
      await s3Client.send(new DeleteObjectCommand(location));
      return true;
    } catch (error) {
      if (isMissingR2Object(error)) return false;
      throw translateR2Error(error, 'delete');
    }
  }

  return Object.freeze({
    put,
    getStream,
    exists,
    delete: deleteFile,
  });
}

function createFileStorage(options = {}) {
  const config = options.config || loadConfig();
  const backend = options.backend || config.fileStorage.backend;
  if (backend === 'filesystem') {
    return createFilesystemStorage({
      storageRoot: options.storageRoot || config.documents.storagePath,
      publicRoot: options.publicRoot,
    });
  }
  if (backend === 'r2') {
    return createR2Storage({
      configuration: options.r2Config || config.fileStorage.r2,
      client: options.r2Client,
    });
  }
  throw storageError('ERR_FILE_STORAGE_BACKEND', 'Unsupported file storage backend.');
}

const defaultStorage = createFileStorage();

module.exports = Object.freeze({
  ...defaultStorage,
  createFileStorage,
  PRIVATE_SCOPES,
  PUBLIC_SCOPES,
  STORAGE_SCOPES,
});

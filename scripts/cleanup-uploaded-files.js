const fs = require('node:fs/promises');
const path = require('node:path');
const { loadConfig } = require('../config/env');

const CONFIRMATION_PREFIX = 'CSPC-ORBIT-UPLOAD-CLEANUP';

const DATABASE_ACTIONS = Object.freeze([
  { table: 'event_approved_proposal_documents', type: 'delete' },
  { table: 'organization_documents', type: 'delete' },
  { table: 'organization_post_images', type: 'delete' },
  { table: 'organization_task_attachments', type: 'delete', optional: true },
  { table: 'organizations', type: 'clear', columns: ['logo_path', 'cover_path'] },
  { table: 'events', type: 'clear', columns: ['poster_path'] },
  { table: 'organization_posts', type: 'clear', columns: ['image_path'] },
  { table: 'users', type: 'clear', columns: ['profile_photo_path'] },
  { table: 'organization_year_members', type: 'clear', columns: ['profile_image_path'] },
  {
    table: 'organization_meeting_minutes',
    type: 'clear',
    columns: ['document_path', 'original_filename', 'mime_type', 'file_size'],
  },
  { table: 'event_proposals', type: 'clear', columns: ['poster_path'], optional: true },
]);

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function getCleanupRoots({ applicationRoot, uploadStoragePath, documentsStoragePath }) {
  const candidates = [
    { path: path.join(applicationRoot, 'public', 'uploads'), recursive: true, label: 'legacy public/uploads' },
    {
      path: path.join(applicationRoot, 'private-storage', 'organization-documents'),
      recursive: false,
      children: ['.uploads', 'profile-photos'],
      label: 'legacy private-storage/organization-documents',
    },
    { path: uploadStoragePath, recursive: true, label: 'UPLOAD_STORAGE_PATH' },
    {
      path: documentsStoragePath,
      recursive: false,
      children: ['.uploads', 'profile-photos'],
      label: 'ORG_DOCUMENT_STORAGE_PATH',
    },
  ];
  const rootsByPath = new Map();
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate.path);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    const existing = rootsByPath.get(key);
    if (existing) {
      existing.recursive = existing.recursive || candidate.recursive;
      existing.children = [...new Set([...(existing.children || []), ...(candidate.children || [])])];
      existing.label += ` + ${candidate.label}`;
    } else {
      rootsByPath.set(key, { ...candidate, path: resolved });
    }
  }
  return [...rootsByPath.values()];
}

async function discoverPreviousReleaseRoots(applicationRoot) {
  const resolvedAppRoot = path.resolve(applicationRoot);
  if (path.basename(resolvedAppRoot).toLowerCase() !== 'nodejs') return [];
  const buildsRoot = path.dirname(path.dirname(resolvedAppRoot));
  if (path.basename(buildsRoot).toLowerCase() !== 'hbuilds') return [];

  const buildsStats = await fs.lstat(buildsRoot).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!buildsStats || buildsStats.isSymbolicLink() || !buildsStats.isDirectory()) return [];

  const roots = [];
  for (const entry of await fs.readdir(buildsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const releaseRoot = path.join(buildsRoot, entry.name, 'nodejs');
    const releaseStats = await fs.lstat(releaseRoot).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!releaseStats || releaseStats.isSymbolicLink() || !releaseStats.isDirectory()) continue;
    roots.push(
      { path: path.join(releaseRoot, 'public', 'uploads'), recursive: true, label: `${entry.name} legacy public/uploads` },
      {
        path: path.join(releaseRoot, 'private-storage', 'organization-documents'),
        recursive: false,
        children: ['.uploads', 'profile-photos'],
        label: `${entry.name} legacy private organization files`,
      }
    );
  }
  return roots;
}

async function deduplicateRoots(roots) {
  const rootsByPath = new Map();
  for (const root of roots) {
    const resolved = path.resolve(root.path);
    const canonical = await fs.realpath(resolved).catch((error) => {
      if (error.code === 'ENOENT') return resolved;
      throw error;
    });
    const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    const existing = rootsByPath.get(key);
    if (existing) {
      existing.recursive = existing.recursive || root.recursive;
      existing.children = [...new Set([...(existing.children || []), ...(root.children || [])])];
      existing.label += ` + ${root.label}`;
    } else {
      rootsByPath.set(key, { ...root, path: resolved, canonical });
    }
  }
  return [...rootsByPath.values()];
}

async function collectRegularFiles(rootPath, recursive, knownChildren = []) {
  const files = [];

  async function walk(directory, recurse) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }

    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      const stats = await fs.lstat(entryPath);
      if (stats.isSymbolicLink()) {
        throw new Error('Upload cleanup stopped because an approved upload location contains a symbolic link.');
      }
      if (stats.isDirectory()) {
        if (recurse) await walk(entryPath, true);
        continue;
      }
      if (!stats.isFile()) {
        throw new Error('Upload cleanup stopped because an approved upload location contains a non-file entry.');
      }
      files.push(entryPath);
    }
  }

  const rootStats = await fs.lstat(rootPath).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!rootStats) return files;
  if (!rootStats.isDirectory()) {
    if (rootStats.isSymbolicLink()) {
      throw new Error('Upload cleanup stopped because an approved upload root is a symbolic link.');
    }
    throw new Error('Upload cleanup stopped because an approved upload root is not a real directory.');
  }

  const canonicalRoot = await fs.realpath(rootPath);
  await walk(canonicalRoot, recursive);
  for (const child of knownChildren) {
    const childPath = path.join(canonicalRoot, child);
    const childStats = await fs.lstat(childPath).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!childStats) continue;
    if (childStats.isSymbolicLink() || !childStats.isDirectory()) {
      throw new Error('Upload cleanup stopped because an approved upload subdirectory is not a real directory.');
    }
    await walk(childPath, true);
  }

  return files;
}

async function collectUploadFiles(roots) {
  const files = new Set();
  for (const root of roots) {
    const rootFiles = await collectRegularFiles(root.path, root.recursive, root.children);
    const canonicalRoot = root.canonical || await fs.realpath(root.path);
    for (const file of rootFiles) {
      if (!isWithin(canonicalRoot, path.resolve(file))) {
        throw new Error('Upload cleanup stopped because a discovered file escaped its approved root.');
      }
      files.add(path.resolve(file));
    }
  }
  return [...files];
}

async function discoverDatabaseActions(connection) {
  const [rows] = await connection.execute(
    `SELECT TABLE_NAME, COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()`
  );
  const columnsByTable = new Map();
  for (const row of rows) {
    if (!columnsByTable.has(row.TABLE_NAME)) columnsByTable.set(row.TABLE_NAME, new Set());
    columnsByTable.get(row.TABLE_NAME).add(row.COLUMN_NAME);
  }

  return DATABASE_ACTIONS.flatMap((action) => {
    const columns = columnsByTable.get(action.table);
    if (!columns) return [];
    if (action.type === 'delete') return [{ ...action, columns: [] }];
    const availableColumns = action.columns.filter((column) => columns.has(column));
    if (!availableColumns.length) return [];
    return [{ ...action, columns: availableColumns }];
  });
}

function whereAnyColumnPresent(columns) {
  return columns.map((column) => `\`${column}\` IS NOT NULL`).join(' OR ');
}

async function countAffectedRecords(connection, actions) {
  const planned = [];
  for (const action of actions) {
    const where = action.type === 'delete' ? '1 = 1' : whereAnyColumnPresent(action.columns);
    const [rows] = await connection.execute(
      `SELECT COUNT(*) AS record_count FROM \`${action.table}\` WHERE ${where}`
    );
    planned.push({ ...action, recordCount: Number(rows[0].record_count) });
  }
  return planned;
}

function printReport({ files, actions, roots, logger }) {
  logger('Upload cleanup plan (no files or database rows changed yet):');
  for (const root of roots) {
    logger(`- ${root.label}: ${root.path}`);
  }
  logger(`- Files to remove: ${files.length}`);
  for (const action of actions) {
    const operation = action.type === 'delete'
      ? 'delete rows'
      : `clear ${action.columns.join(', ')}`;
    logger(`- ${action.table}: ${action.recordCount} row(s) to ${operation}`);
  }
}

async function applyDatabaseActions(connection, actions) {
  for (const action of actions) {
    if (action.recordCount === 0) continue;
    if (action.type === 'delete') {
      const [result] = await connection.execute(`DELETE FROM \`${action.table}\``);
      if (Number(result.affectedRows) !== action.recordCount) {
        throw new Error(`Database row count changed during cleanup for ${action.table}; transaction rolled back.`);
      }
      continue;
    }
    const assignments = action.columns.map((column) => `\`${column}\` = NULL`).join(', ');
    const [result] = await connection.execute(
      `UPDATE \`${action.table}\` SET ${assignments} WHERE ${whereAnyColumnPresent(action.columns)}`
    );
    if (Number(result.affectedRows) !== action.recordCount) {
      throw new Error(`Database row count changed during cleanup for ${action.table}; transaction rolled back.`);
    }
  }
}

async function removeFiles(files, roots) {
  let removed = 0;
  const failures = new Map();
  const canonicalRoots = await Promise.all(roots.map(async (root) => ({
    ...root,
    canonical: root.canonical || await fs.realpath(root.path),
  })));
  for (const file of files) {
    const root = canonicalRoots.find((candidate) => isWithin(candidate.canonical, path.resolve(file)));
    if (!root) throw new Error('Upload cleanup refused to remove a file outside the approved roots.');

    const stats = await fs.lstat(file);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('Upload cleanup stopped because a planned file changed type before removal.');
    }
    const realFile = await fs.realpath(file);
    if (!isWithin(root.canonical, realFile)) {
      throw new Error('Upload cleanup refused to remove a file that resolves outside its approved root.');
    }
    try {
      await fs.unlink(file);
      removed += 1;
    } catch (error) {
      const code = error.code || 'UNKNOWN';
      failures.set(code, (failures.get(code) || 0) + 1);
    }
  }
  if (failures.size) {
    const failed = [...failures.values()].reduce((total, count) => total + count, 0);
    const reasons = [...failures.entries()].map(([code, count]) => `${code}: ${count}`).join(', ');
    throw new Error(`Database cleanup committed; ${removed} file(s) removed and ${failed} file(s) could not be removed (${reasons}). Re-run after resolving filesystem permissions.`);
  }
  return removed;
}

async function runCleanup({
  pool,
  config,
  execute = false,
  confirmation = '',
  logger = console.log,
  applicationRoot = path.resolve(__dirname, '..'),
}) {
  if (config.fileStorage.backend !== 'filesystem') {
    throw new Error('Cleanup supports filesystem uploads only; no changes were made. R2 objects need a separate approved cleanup procedure.');
  }
  if (execute && (!config.isProduction || confirmation !== config.db.database)) {
    throw new Error('Execution requires production mode and the exact configured database name as confirmation.');
  }

  const roots = getCleanupRoots({
    applicationRoot,
    uploadStoragePath: config.uploads.storagePath,
    documentsStoragePath: config.documents.storagePath,
  });
  roots.push(...await discoverPreviousReleaseRoots(applicationRoot));
  const approvedRoots = await deduplicateRoots(roots);
  const files = await collectUploadFiles(approvedRoots);
  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    await connection.beginTransaction();
    transactionOpen = true;
    const availableActions = await discoverDatabaseActions(connection);
    const actions = await countAffectedRecords(connection, availableActions);
    printReport({ files, actions, roots: approvedRoots, logger });

    if (!execute) {
      await connection.rollback();
      transactionOpen = false;
      logger('Dry run complete. No database rows or files were changed.');
      return { dryRun: true, files: files.length, actions };
    }

    await applyDatabaseActions(connection, actions);
    await connection.commit();
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const removedFiles = await removeFiles(files, approvedRoots);
  logger(`Cleanup complete: ${removedFiles} file(s) removed; database cleanup committed.`);
  return { dryRun: false, files: removedFiles, actions: [] };
}

function parseArguments(args) {
  let execute = false;
  let dryRun = false;
  let confirmation = '';
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (args[index] === '--execute') {
      execute = true;
      continue;
    }
    if (args[index] === '--confirm-production' && args[index + 1]) {
      confirmation = args[index + 1];
      index += 1;
      continue;
    }
    throw new Error('Usage: npm run db:cleanup-uploads -- [--dry-run] or --execute --confirm-production <exact-database-name>');
  }
  if (execute !== Boolean(confirmation)) {
    throw new Error('Destructive execution requires both --execute and --confirm-production <exact-database-name>.');
  }
  if (execute && dryRun) {
    throw new Error('Choose either --dry-run or --execute, not both.');
  }
  return { execute, confirmation };
}

async function main(args = process.argv.slice(2)) {
  try {
    const options = parseArguments(args);
    const config = loadConfig();
    const { pool, closePool } = require('../config/database');
    try {
      await runCleanup({ pool, config, ...options });
    } finally {
      await closePool();
    }
  } catch (error) {
    console.error(`Upload cleanup failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  collectUploadFiles,
  discoverPreviousReleaseRoots,
  deduplicateRoots,
  getCleanupRoots,
  parseArguments,
  runCleanup,
};

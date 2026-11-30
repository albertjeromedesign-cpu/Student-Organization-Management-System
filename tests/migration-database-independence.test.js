const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const migrationsDirectory = path.join(root, 'database/migrations');
const migrationFiles = fs.readdirSync(migrationsDirectory)
  .filter((filename) => filename.endsWith('.sql'))
  .sort();

test('all SQL migrations use the currently selected database', () => {
  assert.ok(migrationFiles.length > 0, 'migration files should be present');

  for (const filename of migrationFiles) {
    const migration = fs.readFileSync(path.join(migrationsDirectory, filename), 'utf8');

    assert.doesNotMatch(
      migration,
      /^\s*USE\s+[`'"]?[A-Za-z0-9_]+[`'"]?\s*;/im,
      `${filename} must not switch the selected database`,
    );
    assert.doesNotMatch(
      migration,
      /\b(?:cspc_orbit|u255427762_orbit)\b/i,
      `${filename} must not depend on a specific database name`,
    );
  }
});

test('Hostinger fresh-install schema does not select or name a production database', () => {
  const schema = fs.readFileSync(
    path.join(root, 'database/hostinger-schema.sql'),
    'utf8',
  );

  assert.doesNotMatch(schema, /^\s*USE\b/im);
  assert.doesNotMatch(schema, /^\s*CREATE\s+DATABASE\b/im);
  assert.doesNotMatch(schema, /\bu255427762_orbit\b/i);
});

test('standalone upgrade SQL uses the currently selected database', () => {
  const upgrade = fs.readFileSync(
    path.join(root, 'database/production-upgrade-045-registration-required.sql'),
    'utf8',
  );

  assert.doesNotMatch(upgrade, /^\s*USE\b/im);
  assert.doesNotMatch(upgrade, /\b(?:cspc_orbit|u255427762_orbit)\b/i);
  assert.match(upgrade, /TABLE_SCHEMA = DATABASE\(\)/);
});

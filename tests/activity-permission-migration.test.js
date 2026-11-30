const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const migrationKey = '050_remove_activity_planning_permissions';
const retiredPermissions = [
  'organization.activity_view',
  'organization.activity_create',
  'organization.activity_edit',
  'organization.activity_delete',
  'organization.activity_submit',
  'organization.activity_cancel',
];

test('activity permission migration deletes only the six retired direct grants', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database/migrations/050_remove_activity_planning_permissions.sql'),
    'utf8'
  );
  const deleteStatements = [...migration.matchAll(/DELETE\s+FROM\s+`user_permissions`[\s\S]*?;/gi)]
    .map((match) => match[0]);

  assert.equal(deleteStatements.length, 1);
  const deleteStatement = deleteStatements[0];
  const permissionList = deleteStatement.match(/WHERE\s+`permission_key`\s+IN\s*\(([\s\S]*?)\)\s*;/i);
  assert.ok(permissionList, 'the deletion must use an exact permission-key allowlist');
  assert.deepEqual(
    [...permissionList[1].matchAll(/'([^']+)'/g)].map((match) => match[1]),
    retiredPermissions
  );
  assert.doesNotMatch(deleteStatement, /\bLIKE\b|%/i);
  assert.doesNotMatch(migration, /\b(?:ALTER|DROP|TRUNCATE|UPDATE)\b/i);

  const referencedTables = [...migration.matchAll(
    /(?:CREATE TABLE IF NOT EXISTS|DELETE FROM|INSERT IGNORE INTO)\s+`([^`]+)`/gi
  )].map((match) => match[1]);
  assert.deepEqual([...new Set(referencedTables)].sort(), ['schema_migrations', 'user_permissions']);
  assert.match(migration, new RegExp(`VALUES \\('${migrationKey}'\\)`));
});

test('fresh-install schemas record the activity permission migration as applied', () => {
  for (const filename of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, filename), 'utf8');
    assert.match(schema, new RegExp(migrationKey), `${filename} should include ${migrationKey}`);
  }
});

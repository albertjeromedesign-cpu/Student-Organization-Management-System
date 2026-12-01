const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');

test('join eligibility migration defaults existing organizations to All Students and preserves council restrictions', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '052_organization_join_eligibility.sql'),
    'utf8'
  );

  assert.match(migration, /ENUM\(''all_students'', ''department_only''\) NOT NULL DEFAULT ''all_students''/);
  assert.match(migration, /join_department_id` INT NULL/);
  assert.match(migration, /REFERENCES `organizations` \(`id`\) ON DELETE RESTRICT/);
  assert.match(migration, /SET `join_eligibility` = 'department_only',\s*`join_department_id` = `id`/);
  assert.match(migration, /WHERE `organization_type` = 'college_council'/);
  assert.doesNotMatch(
    migration,
    /\b(?:organization_members|membership_applications)\b|DELETE\s+FROM|TRUNCATE|DROP\s+TABLE/i
  );
});

test('fresh schemas define matching join eligibility fields, index, and self-reference', () => {
  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, relativePath), 'utf8');
    assert.match(schema, /`join_eligibility` ENUM\('all_students', 'department_only'\) NOT NULL DEFAULT 'all_students'/);
    assert.match(schema, /`join_department_id` INT NULL/);
    assert.match(schema, /INDEX `idx_organizations_join_department_id` \(`join_department_id`\)/);
    assert.match(schema, /CONSTRAINT `fk_organizations_join_department`[\s\S]*?REFERENCES `organizations` \(`id`\) ON DELETE RESTRICT/);
    assert.match(schema, /VALUES \('052_organization_join_eligibility'\)/);
    assert.doesNotMatch(schema, /`organization_type`|`idx_orgs_type`/);
    assert.match(schema, /VALUES \('053_remove_organization_type'\)/);
    assert.doesNotMatch(schema, /`organization_code`/);
    assert.match(schema, /VALUES \('054_remove_organization_code'\)/);
  }
});

test('organization-code migration removes only the column and exact matching name suffixes', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '054_remove_organization_code.sql'),
    'utf8'
  );

  assert.match(migration, /COLUMN_NAME = 'organization_code'/);
  assert.match(migration, /BINARY RIGHT\(`name`[\s\S]*BINARY CONCAT/);
  assert.match(migration, /ALTER TABLE `organizations` DROP COLUMN `organization_code`/);
  assert.match(migration, /VALUES \('054_remove_organization_code'\)/);
  assert.doesNotMatch(migration, /DELETE\s+FROM|TRUNCATE|DROP\s+TABLE/i);
});

test('council seeds initialize department-only restrictions without resetting existing settings', () => {
  const seed = fs.readFileSync(path.join(root, 'database', 'seed.js'), 'utf8');
  const seedFunction = seed.slice(seed.indexOf('async function seedCouncilOrganizations()'));

  assert.match(seedFunction, /org\.joinEligibility/);
  assert.doesNotMatch(seedFunction, /organization_type|org\.type/);
  assert.match(seedFunction, /join_eligibility, join_department_id/);
  assert.match(seedFunction, /join_department_id = id/);
  assert.doesNotMatch(seedFunction, /ON DUPLICATE KEY UPDATE[^;]*join_eligibility/i);
});

test('organization type removal migration safely drops only its index and column', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '053_remove_organization_type.sql'),
    'utf8'
  );

  assert.match(migration, /TABLE_NAME = 'organizations'[\s\S]*INDEX_NAME = 'idx_orgs_type'/);
  assert.match(migration, /ALTER TABLE `organizations` DROP INDEX `idx_orgs_type`/);
  assert.match(migration, /COLUMN_NAME = 'organization_type'/);
  assert.match(migration, /ALTER TABLE `organizations` DROP COLUMN `organization_type`/);
  assert.match(migration, /VALUES \('053_remove_organization_type'\)/);
  assert.doesNotMatch(migration, /DELETE\s+FROM|TRUNCATE|DROP\s+TABLE/i);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const migrationPath = path.join(root, 'database/migrations/062_explicit_president_authority.sql');

function read(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), 'utf8');
}

function presidentTableDefinition(sql) {
  const start = sql.indexOf('CREATE TABLE IF NOT EXISTS `organization_president_authorities`');
  assert.notEqual(start, -1);
  const end = sql.indexOf(') ENGINE=InnoDB', start);
  assert.notEqual(end, -1);
  return sql.slice(start, end + ') ENGINE=InnoDB'.length);
}

test('President Authority migration has the required fresh-table structure', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');
  const table = presidentTableDefinition(migration);

  assert.match(table, /`designated_by` BIGINT NOT NULL/);
  assert.match(table, /`ended_at` DATETIME NULL/);
  assert.match(table, /`revoked_at` DATETIME NULL/);
  assert.match(table, /`revoked_by` BIGINT NULL/);
  assert.match(table, /`replacement_reason` VARCHAR\(255\) NULL/);
  assert.match(table, /CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `organization_id` ELSE NULL END/);
  assert.match(table, /CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `academic_year_id` ELSE NULL END/);
  assert.match(table, /UNIQUE KEY `uq_org_president_authority_active_scope`[\s\S]*?\(`active_organization_id`, `active_academic_year_id`\)/);
  assert.match(table, /INDEX `idx_org_president_authority_history`[\s\S]*?\(`organization_id`, `academic_year_id`, `designated_at`, `ended_at`, `revoked_at`\)/);
  assert.match(table, /FOREIGN KEY \(`membership_id`, `organization_id`, `user_id`\)[\s\S]*?REFERENCES `organization_members` \(`id`, `organization_id`, `user_id`\)/);
  assert.match(table, /FOREIGN KEY \(`assignment_id`, `organization_id`, `academic_year_id`, `user_id`\)[\s\S]*?REFERENCES `organization_year_members`[\s\S]*?\(`id`, `organization_id`, `academic_year_id`, `user_id`\)/);
  assert.match(table, /FOREIGN KEY \(`designated_by`\)[\s\S]*?ON DELETE RESTRICT/);
  assert.match(table, /FOREIGN KEY \(`revoked_by`\)[\s\S]*?ON DELETE RESTRICT/);
  assert.doesNotMatch(table, /membership_role|position_title/i);
});

test('Migration 062 safely upgrades earlier and partially applied installations', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');

  assert.match(migration, /ADD COLUMN `ended_at` DATETIME NULL AFTER `designated_at`/);
  assert.match(migration, /historical President Authority rows have NULL designated_by/);
  assert.match(migration, /MODIFY `designated_by` BIGINT NOT NULL/);
  assert.match(migration, /DROP INDEX `uq_org_president_authority_active_scope`/);
  assert.match(migration, /DROP COLUMN `active_organization_id`/);
  assert.match(migration, /DROP COLUMN `active_academic_year_id`/);
  assert.match(migration, /idx_org_president_authority_history/);
  assert.match(migration, /org_member_scope_drop_stmt|org_year_member_scope_drop_stmt/);
  assert.match(migration, /duplicate active President Authority rows/);
  assert.match(migration, /both ended and revoked/);
  assert.match(migration, /INSERT IGNORE INTO `schema_migrations`[\s\S]*?062_explicit_president_authority/);
  assert.doesNotMatch(migration, /DROP TABLE|TRUNCATE|DELETE\s+FROM\s+`organization_president_authorities`/i);
  assert.doesNotMatch(migration, /^\s*USE\s+/im);
  assert.doesNotMatch(migration, /\bcspc_orbit\b|\bu255427762_orbit\b/i);
});

test('assignment eligibility uses real organization-year schema fields', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');
  const canonical = read('database/schema.sql');
  const hostinger = read('database/hostinger-schema.sql');

  for (const sql of [migration, canonical, hostinger]) {
    assert.match(sql, /ym\.position_id IS NOT NULL/);
    assert.match(sql, /yp\.is_active = 1/);
    assert.match(sql, /ym\.academic_year_id = NEW\.academic_year_id/);
    assert.match(sql, /ym\.organization_id = om\.organization_id/);
    assert.match(sql, /ym\.user_id = om\.user_id/);
    assert.match(sql, /om\.membership_status = 'active'/);
    assert.match(sql, /o\.organization_status = 'active'/);
    assert.match(sql, /u\.account_status = 'active'/);
  }

  assert.doesNotMatch(migration, /ym\.is_listed|assignment_status|assignment_status_field/i);
});

test('lifecycle triggers enforce finalization, immutability, and re-election', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');

  assert.match(migration, /A new President Authority designation must start active/);
  assert.match(migration, /NEW\.id <=> OLD\.id[\s\S]*NEW\.organization_id <=> OLD\.organization_id/);
  assert.match(migration, /NEW\.designated_by <=> OLD\.designated_by/);
  assert.match(migration, /NEW\.designated_at <=> OLD\.designated_at/);
  assert.match(migration, /Ended or revoked President Authority records cannot be modified/);
  assert.match(migration, /cannot be both ended and revoked/);
  assert.match(migration, /ended_at cannot be earlier than designated_at/);
  assert.match(migration, /revoked_at cannot be earlier than designated_at/);
  assert.match(migration, /Normal term completion cannot contain revocation fields/);
  assert.match(migration, /Early revocation requires a revoked_by System Admin/);
  assert.match(migration, /Replacement reason is only valid during early revocation/);
  assert.match(migration, /r\.name = 'system_admin'/);
});

test('canonical schemas and migration use identical President Authority definitions', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');
  const canonical = read('database/schema.sql');
  const hostinger = read('database/hostinger-schema.sql');

  for (const sql of [canonical, hostinger]) {
    assert.match(sql, /`designated_by` BIGINT NOT NULL/);
    assert.match(sql, /`ended_at` DATETIME NULL/);
    assert.match(sql, /`revoked_at` DATETIME NULL/);
    assert.match(sql, /`revoked_by` BIGINT NULL/);
    assert.match(sql, /CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `organization_id` ELSE NULL END/);
    assert.match(sql, /CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `academic_year_id` ELSE NULL END/);
    assert.match(sql, /INDEX `idx_org_president_authority_history`[\s\S]*?\(`organization_id`, `academic_year_id`, `designated_at`, `ended_at`, `revoked_at`\)/);
    assert.match(sql, /FOREIGN KEY \(`designated_by`\)[\s\S]*?ON DELETE RESTRICT/);
    assert.match(sql, /FOREIGN KEY \(`revoked_by`\)[\s\S]*?ON DELETE RESTRICT/);
    assert.match(sql, /CREATE TRIGGER `tr_org_president_authority_insert_eligibility`/);
    assert.match(sql, /CREATE TRIGGER `tr_org_president_authority_update_lifecycle`/);
  }

  assert.match(canonical, /VALUES \('062_explicit_president_authority'\)/);
  assert.match(hostinger, /VALUES \('062_explicit_president_authority'\)/);
  assert.doesNotMatch(migration, /INSERT INTO `organization_president_authorities`|INSERT IGNORE INTO `organization_president_authorities`/i);
});

test('rerun safeguards and MariaDB migration syntax are present', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');

  assert.match(migration, /CREATE TABLE IF NOT EXISTS `organization_president_authorities`/);
  assert.match(migration, /DROP PROCEDURE IF EXISTS `sp_org_president_authority_062_preflight`/);
  assert.match(migration, /CALL `sp_org_president_authority_062_preflight`\(\)/);
  assert.match(migration, /DROP PROCEDURE `sp_org_president_authority_062_preflight`/);
  assert.match(migration, /DROP TRIGGER IF EXISTS `tr_org_president_authority_insert_eligibility`/);
  assert.match(migration, /DROP TRIGGER IF EXISTS `tr_org_president_authority_update_lifecycle`/);
  assert.match(migration, /DELIMITER \$\$[\s\S]*?DELIMITER ;/);
  assert.doesNotMatch(migration, /CREATE\s+(UNIQUE\s+)?INDEX/);
});

test('fresh Migration 062 establishes both composite scope indexes before the President table', () => {
  const migration = read('database/migrations/062_explicit_president_authority.sql');
  const presidentTablePosition = migration.indexOf(
    'CREATE TABLE IF NOT EXISTS `organization_president_authorities`',
  );
  const memberIndexPosition = migration.indexOf(
    'ALTER TABLE `organization_members` ADD UNIQUE KEY `uq_org_member_scope`',
  );
  const yearIndexPosition = migration.indexOf(
    'ALTER TABLE `organization_year_members` ADD UNIQUE KEY `uq_org_year_member_scope`',
  );

  assert.ok(memberIndexPosition > -1);
  assert.ok(yearIndexPosition > -1);
  assert.ok(memberIndexPosition < presidentTablePosition);
  assert.ok(yearIndexPosition < presidentTablePosition);

  assert.match(
    migration,
    /SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id'[\s\S]*SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id'[\s\S]*SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'user_id'/,
  );
  assert.match(
    migration,
    /SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id'[\s\S]*SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id'[\s\S]*SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'academic_year_id'[\s\S]*SEQ_IN_INDEX = 4 AND COLUMN_NAME = 'user_id'/,
  );
  assert.match(
    migration,
    /INDEX_NAME <> 'uq_org_member_scope'[\s\S]*GROUP BY INDEX_NAME[\s\S]*HAVING COUNT\(\*\) = 3/,
  );
  assert.match(
    migration,
    /INDEX_NAME <> 'uq_org_year_member_scope'[\s\S]*GROUP BY INDEX_NAME[\s\S]*HAVING COUNT\(\*\) = 4/,
  );
});

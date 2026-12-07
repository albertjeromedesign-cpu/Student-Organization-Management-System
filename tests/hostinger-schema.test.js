const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { SYSTEM_ROLES } = require('../config/system-roles');

const root = path.join(__dirname, '..');
const hostingerSchemaPath = path.join(root, 'database/hostinger-schema.sql');

test('Hostinger fresh schema targets the selected database and seeds only canonical roles', () => {
  const schema = fs.readFileSync(hostingerSchemaPath, 'utf8');

  assert.doesNotMatch(schema, /^\s*CREATE\s+DATABASE\b/im);
  assert.doesNotMatch(schema, /^\s*USE\b/im);
  assert.match(schema, /Fresh-install schema only/);
  assert.match(schema, /VALUES \('058_organization_year_assignment_history'\)/);
  const roleInsert = schema.match(
    /INSERT IGNORE INTO `roles` \(`name`, `description`\) VALUES([\s\S]*?);/,
  );
  assert.ok(roleInsert, 'the canonical role catalog should be inserted');
  const seededRoles = [...roleInsert[1].matchAll(/\('([^']+)', '([^']+)'\)/g)]
    .map(([, name, description]) => ({ name, description }));
  assert.deepEqual(seededRoles, SYSTEM_ROLES);
  assert.doesNotMatch(schema, /INSERT\s+INTO\s+`users`|INSERT\s+INTO\s+`organizations`/i);

  for (const obsoleteTable of [
    'event_feedback',
    'event_evaluation_forms',
    'event_proposals',
    'organization_tasks',
    'organization_task_history',
    'organization_task_attachments',
  ]) {
    assert.doesNotMatch(
      schema,
      new RegExp(`CREATE TABLE IF NOT EXISTS \`${obsoleteTable}\``, 'i'),
      `${obsoleteTable} must not be in the fresh schema`,
    );
  }

  for (const requiredTable of [
    'organization_documents',
    'organization_meeting_minutes',
    'organization_academic_years',
    'organization_year_catalog',
    'organization_position_templates',
    'organization_year_positions',
    'organization_year_members',
    'organization_year_member_assignment_history',
    'user_permissions',
    'organization_permission_grants',
    'organization_member_permission_overrides',
    'event_interests',
    'audit_logs',
    'sessions',
  ]) {
    assert.match(
      schema,
      new RegExp(`CREATE TABLE IF NOT EXISTS \`${requiredTable}\``),
      `${requiredTable} must be present in the fresh schema`,
    );
  }
});

test('member permission override migration is repeatable and matches both canonical schemas', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '057_member_permission_overrides.sql'),
    'utf8',
  );
  const tablePattern = /CREATE TABLE IF NOT EXISTS `organization_member_permission_overrides` \([\s\S]*?\) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;/;
  const migrationTable = migration.match(tablePattern);
  assert.ok(migrationTable, 'migration should create the member permission override table');
  assert.match(migration, /UNIQUE KEY `uq_member_permission_override` \(`membership_id`, `permission_key`\)/);
  assert.match(migration, /INDEX `idx_member_permission_override_expiry` \(`membership_id`, `permission_key`, `expires_at`\)/);
  assert.match(migration, /FOREIGN KEY \(`membership_id`\) REFERENCES `organization_members` \(`id`\) ON DELETE CASCADE/);
  assert.match(migration, /FOREIGN KEY \(`granted_by`\) REFERENCES `users` \(`id`\) ON DELETE SET NULL/);
  assert.match(migration, /FOREIGN KEY \(`updated_by`\) REFERENCES `users` \(`id`\) ON DELETE SET NULL/);
  assert.match(migration, /INSERT IGNORE INTO `schema_migrations`[\s\S]*?057_member_permission_overrides/);
  assert.doesNotMatch(
    migration,
    /^\s*(?:DROP\s+TABLE|DELETE\s+FROM|TRUNCATE(?:\s|;)|UPDATE\s+\w)/im,
  );

  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, relativePath), 'utf8');
    const schemaTable = schema.match(tablePattern);
    assert.ok(schemaTable, `${relativePath} should create the member permission override table`);
    assert.equal(schemaTable[0], migrationTable[0], `${relativePath} table definition should match the migration`);
    assert.match(schema, /VALUES \('057_member_permission_overrides'\)/);
  }
});

test('assignment history migration is repeatable and matches both canonical schemas', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '058_organization_year_assignment_history.sql'),
    'utf8',
  );
  assert.match(migration, /CREATE TABLE IF NOT EXISTS `organization_year_member_assignment_history`/);
  assert.match(migration, /`change_type` ENUM\('reassigned', 'unassigned'\) NOT NULL/);
  assert.match(migration, /INSERT IGNORE INTO `schema_migrations`[\s\S]*?058_organization_year_assignment_history/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE\s+FROM|TRUNCATE/i);

  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, relativePath), 'utf8');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `organization_year_member_assignment_history`/);
    assert.match(schema, /VALUES \('058_organization_year_assignment_history'\)/);
  }
});

test('fresh schemas avoid redundant secondary indexes already covered by unique keys', () => {
  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, relativePath), 'utf8');

    for (const redundantIndex of [
      'idx_users_email',
      'idx_users_student_id',
      'idx_orgs_code',
      'idx_user_permissions_user',
      'idx_attendance_event',
      'idx_events_slug',
    ]) {
      assert.doesNotMatch(
        schema,
        new RegExp(`(?:INDEX|KEY) \`${redundantIndex}\``),
        `${relativePath} should not create redundant ${redundantIndex}`,
      );
    }
  }
});

test('production 045 upgrade is scoped, additive, and non-destructive', () => {
  const upgrade = fs.readFileSync(
    path.join(root, 'database/production-upgrade-045-registration-required.sql'),
    'utf8',
  );

  assert.doesNotMatch(upgrade, /^\s*USE\b|CREATE\s+DATABASE/i);
  assert.doesNotMatch(upgrade, /\b(?:cspc_orbit|u255427762_orbit)\b/i);
  assert.match(upgrade, /TABLE_SCHEMA = DATABASE\(\)/);
  assert.match(upgrade, /ADD COLUMN `registration_required` TINYINT\(1\) NOT NULL DEFAULT 1/);
  assert.match(upgrade, /CREATE TABLE IF NOT EXISTS `event_interests`/);
  assert.match(upgrade, /VALUES \('045_event_interest_and_registration_requirement'\)/);
  assert.doesNotMatch(
    upgrade,
    /^\s*(?:DROP\b|TRUNCATE\b|DELETE\s+FROM\b|UPDATE\s+\w)/im,
  );
  assert.doesNotMatch(upgrade, /INSERT\s+INTO\s+`?(?:users|organizations)`?/i);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const migrationPath = path.join(root, 'database/migrations/065_event_attendance_system.sql');
const migration = fs.readFileSync(migrationPath, 'utf8');
const qrPersistenceMigrationPath = path.join(root, 'database/migrations/067_persist_event_attendance_qr_data.sql');
const qrPersistenceMigration = fs.readFileSync(qrPersistenceMigrationPath, 'utf8');

function createTableBlock(sql, tableName) {
  const escapedName = tableName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = sql.match(new RegExp(
    `CREATE TABLE IF NOT EXISTS \`\\s*${escapedName}\\s*\`\\s*\\([\\s\\S]*?\\) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`,
  ));
  assert.ok(match, `Expected CREATE TABLE for ${tableName}`);
  return match[0].replace(/\s+/g, ' ').trim();
}

test('attendance migration is additive, repeatable, and records its migration key', () => {
  assert.doesNotMatch(migration, /\bDROP\s+TABLE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
  assert.match(migration, /information_schema\.COLUMNS[\s\S]*?COLUMN_NAME = 'attendance_enabled'/);
  assert.match(migration, /information_schema\.COLUMNS[\s\S]*?COLUMN_NAME = 'attendance_frequency'/);
  assert.match(
    migration,
    /AND NOT EXISTS \([\s\S]*?session_key` = 'legacy-event'[\s\S]*?\);/,
    'rerunning the migration should not re-enable attendance users intentionally disabled',
  );
  assert.match(migration, /INSERT IGNORE INTO `event_attendance_sessions`/);
  assert.match(migration, /INSERT IGNORE INTO `event_attendance_records`/);
  assert.match(migration, /VALUES \('065_event_attendance_system'\)/);
});

test('attendance migration retains unique keys and restrictive history foreign keys', () => {
  assert.match(migration, /UNIQUE KEY `uq_event_attendance_session_key` \(`event_id`, `session_key`\)/);
  assert.match(migration, /UNIQUE KEY `uq_event_attendance_record_session_user` \(`session_id`, `user_id`\)/);
  assert.match(migration, /UNIQUE KEY `uq_event_attendance_record_legacy` \(`legacy_attendance_id`\)/);
  assert.match(migration, /CONSTRAINT `fk_event_attendance_sessions_event`[\s\S]*?ON DELETE RESTRICT/);
  assert.match(migration, /CONSTRAINT `fk_event_attendance_records_session`[\s\S]*?ON DELETE RESTRICT/);
});

test('QR persistence migration adds only the nullable encrypted payload column', () => {
  assert.doesNotMatch(qrPersistenceMigration, /\bDROP\s+TABLE\b|\bDELETE\s+FROM\b|\bTRUNCATE\b/i);
  assert.match(qrPersistenceMigration, /information_schema\.COLUMNS[\s\S]*?COLUMN_NAME = 'qr_data_ciphertext'/);
  assert.match(qrPersistenceMigration, /ADD COLUMN `qr_data_ciphertext` MEDIUMBLOB NULL/);
  assert.match(qrPersistenceMigration, /VALUES \('067_persist_event_attendance_qr_data'\)/);
});

test('canonical schemas match migration attendance table definitions', () => {
  const tables = [
    'event_attendance_sessions',
    'event_attendance_records',
  ];
  for (const relativePath of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, relativePath), 'utf8');
    for (const tableName of tables) {
      assert.equal(
        createTableBlock(schema, tableName),
        createTableBlock(migration, tableName),
        `${relativePath} definition for ${tableName} should match migration 065`,
      );
    }
    const qrTokenSchema = createTableBlock(schema, 'event_attendance_qr_tokens');
    const qrTokenSchemaAtMigration065 = qrTokenSchema.replace(
      '`token_hash` CHAR(64) NOT NULL, `qr_data_ciphertext` MEDIUMBLOB NULL,',
      '`token_hash` CHAR(64) NOT NULL,',
    );
    assert.equal(
      qrTokenSchemaAtMigration065,
      createTableBlock(migration, 'event_attendance_qr_tokens'),
      `${relativePath} QR-token definition should differ from migration 065 only by the persistence column`,
    );
    assert.match(qrTokenSchema, /`qr_data_ciphertext` MEDIUMBLOB NULL/);
    assert.match(schema, /VALUES \('065_event_attendance_system'\)/);
    assert.match(schema, /VALUES \('067_persist_event_attendance_qr_data'\)/);
  }
});

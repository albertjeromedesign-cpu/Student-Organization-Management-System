-- Store an encrypted copy of the active QR image so page loads can restore it.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_event_attendance_qr_data = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_attendance_qr_tokens'
    AND COLUMN_NAME = 'qr_data_ciphertext'
);
SET @ddl = IF(@has_event_attendance_qr_data = 0,
  'ALTER TABLE `event_attendance_qr_tokens` ADD COLUMN `qr_data_ciphertext` MEDIUMBLOB NULL AFTER `token_hash`',
  'SELECT 1');
PREPARE event_attendance_qr_data_stmt FROM @ddl;
EXECUTE event_attendance_qr_data_stmt;
DEALLOCATE PREPARE event_attendance_qr_data_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('067_persist_event_attendance_qr_data');

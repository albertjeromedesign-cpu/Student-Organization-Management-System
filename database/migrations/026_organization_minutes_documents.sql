USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_minutes_document_path = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_meeting_minutes'
    AND COLUMN_NAME = 'document_path'
);
SET @ddl = IF(@has_minutes_document_path = 0,
  'ALTER TABLE `organization_meeting_minutes` ADD COLUMN `document_path` VARCHAR(500) NULL AFTER `content`',
  'SELECT 1');
PREPARE minutes_document_path_stmt FROM @ddl;
EXECUTE minutes_document_path_stmt;
DEALLOCATE PREPARE minutes_document_path_stmt;

SET @has_minutes_original_filename = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_meeting_minutes'
    AND COLUMN_NAME = 'original_filename'
);
SET @ddl = IF(@has_minutes_original_filename = 0,
  'ALTER TABLE `organization_meeting_minutes` ADD COLUMN `original_filename` VARCHAR(255) NULL AFTER `document_path`',
  'SELECT 1');
PREPARE minutes_original_filename_stmt FROM @ddl;
EXECUTE minutes_original_filename_stmt;
DEALLOCATE PREPARE minutes_original_filename_stmt;

SET @has_minutes_mime_type = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_meeting_minutes'
    AND COLUMN_NAME = 'mime_type'
);
SET @ddl = IF(@has_minutes_mime_type = 0,
  'ALTER TABLE `organization_meeting_minutes` ADD COLUMN `mime_type` VARCHAR(127) NULL AFTER `original_filename`',
  'SELECT 1');
PREPARE minutes_mime_type_stmt FROM @ddl;
EXECUTE minutes_mime_type_stmt;
DEALLOCATE PREPARE minutes_mime_type_stmt;

SET @has_minutes_file_size = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_meeting_minutes'
    AND COLUMN_NAME = 'file_size'
);
SET @ddl = IF(@has_minutes_file_size = 0,
  'ALTER TABLE `organization_meeting_minutes` ADD COLUMN `file_size` BIGINT UNSIGNED NULL AFTER `mime_type`',
  'SELECT 1');
PREPARE minutes_file_size_stmt FROM @ddl;
EXECUTE minutes_file_size_stmt;
DEALLOCATE PREPARE minutes_file_size_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('026_organization_minutes_documents');

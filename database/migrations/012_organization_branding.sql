-- Add organization profile and cover image paths without changing existing records.
-- Safe to rerun.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_logo_path = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'logo_path'
);
SET @ddl = IF(@has_logo_path = 0,
  'ALTER TABLE `organizations` ADD COLUMN `logo_path` VARCHAR(500) NULL AFTER `description`',
  'SELECT 1');
PREPARE organization_logo_stmt FROM @ddl;
EXECUTE organization_logo_stmt;
DEALLOCATE PREPARE organization_logo_stmt;

SET @has_cover_path = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'cover_path'
);
SET @ddl = IF(@has_cover_path = 0,
  'ALTER TABLE `organizations` ADD COLUMN `cover_path` VARCHAR(500) NULL AFTER `logo_path`',
  'SELECT 1');
PREPARE organization_cover_stmt FROM @ddl;
EXECUTE organization_cover_stmt;
DEALLOCATE PREPARE organization_cover_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('012_organization_branding');

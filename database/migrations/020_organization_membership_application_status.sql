-- Store membership application availability per organization.
-- Existing organizations remain open by default.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_membership_applications_open = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'membership_applications_open'
);
SET @ddl = IF(@has_membership_applications_open = 0,
  'ALTER TABLE `organizations` ADD COLUMN `membership_applications_open` TINYINT(1) NOT NULL DEFAULT 1 AFTER `cover_path`',
  'SELECT 1');
PREPARE organization_membership_applications_open_stmt FROM @ddl;
EXECUTE organization_membership_applications_open_stmt;
DEALLOCATE PREPARE organization_membership_applications_open_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('020_organization_membership_application_status');

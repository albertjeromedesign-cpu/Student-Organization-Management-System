CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_organization_type_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND INDEX_NAME = 'idx_orgs_type'
);
SET @ddl = IF(@has_organization_type_index > 0,
  'ALTER TABLE `organizations` DROP INDEX `idx_orgs_type`',
  'SELECT 1');
PREPARE organizations_type_index_stmt FROM @ddl;
EXECUTE organizations_type_index_stmt;
DEALLOCATE PREPARE organizations_type_index_stmt;

SET @has_organization_type_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'organization_type'
);
SET @ddl = IF(@has_organization_type_column > 0,
  'ALTER TABLE `organizations` DROP COLUMN `organization_type`',
  'SELECT 1');
PREPARE organizations_type_column_stmt FROM @ddl;
EXECUTE organizations_type_column_stmt;
DEALLOCATE PREPARE organizations_type_column_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('053_remove_organization_type');

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_organization_code_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'organization_code'
);

SET @ddl = IF(@has_organization_code_column > 0,
  'UPDATE `organizations`
   SET `name` = LEFT(`name`, CHAR_LENGTH(`name`) - CHAR_LENGTH(`organization_code`) - 3)
   WHERE CHAR_LENGTH(`name`) > CHAR_LENGTH(`organization_code`) + 3
     AND BINARY RIGHT(`name`, CHAR_LENGTH(`organization_code`) + 3)
         = BINARY CONCAT('' ('', `organization_code`, '')'')',
  'SELECT 1');
PREPARE organizations_name_cleanup_stmt FROM @ddl;
EXECUTE organizations_name_cleanup_stmt;
DEALLOCATE PREPARE organizations_name_cleanup_stmt;

SET @ddl = IF(@has_organization_code_column > 0,
  'ALTER TABLE `organizations` DROP COLUMN `organization_code`',
  'SELECT 1');
PREPARE organizations_code_column_stmt FROM @ddl;
EXECUTE organizations_code_column_stmt;
DEALLOCATE PREPARE organizations_code_column_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('054_remove_organization_code');

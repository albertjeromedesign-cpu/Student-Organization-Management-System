CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_deleted_user_status = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'account_status'
    AND COLUMN_TYPE LIKE '%deleted%'
);
SET @ddl = IF(@has_deleted_user_status = 0,
  'ALTER TABLE `users` MODIFY COLUMN `account_status` ENUM(''active'', ''pending'', ''suspended'', ''deleted'') NOT NULL DEFAULT ''active''',
  'SELECT 1');
PREPARE deleted_user_status_stmt FROM @ddl;
EXECUTE deleted_user_status_stmt;
DEALLOCATE PREPARE deleted_user_status_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('069_soft_delete_user_accounts');

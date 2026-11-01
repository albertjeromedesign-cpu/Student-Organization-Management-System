-- Associate accounts with an existing College Council organization as their department.
-- Department values are sourced from active organizations of type college_council.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_college_department_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'college_department_id'
);
SET @ddl = IF(@has_college_department_id = 0,
  'ALTER TABLE `users` ADD COLUMN `college_department_id` INT NULL AFTER `account_status`',
  'SELECT 1');
PREPARE users_college_department_column_stmt FROM @ddl;
EXECUTE users_college_department_column_stmt;
DEALLOCATE PREPARE users_college_department_column_stmt;

SET @has_college_department_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND INDEX_NAME = 'idx_users_college_department'
);
SET @ddl = IF(@has_college_department_index = 0,
  'CREATE INDEX `idx_users_college_department` ON `users` (`college_department_id`)',
  'SELECT 1');
PREPARE users_college_department_index_stmt FROM @ddl;
EXECUTE users_college_department_index_stmt;
DEALLOCATE PREPARE users_college_department_index_stmt;

SET @has_users_college_department_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND CONSTRAINT_NAME = 'fk_users_college_department'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_users_college_department_fk = 0,
  'ALTER TABLE `users` ADD CONSTRAINT `fk_users_college_department` FOREIGN KEY (`college_department_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE users_college_department_fk_stmt FROM @ddl;
EXECUTE users_college_department_fk_stmt;
DEALLOCATE PREPARE users_college_department_fk_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('022_user_college_department');

-- Support named college-council positions and demo usernames without changing existing accounts.
-- Apply after the existing account-deletion migration. Safe to rerun.
USE cspc_orbit;

SET @has_username = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'username'
);
SET @ddl = IF(@has_username = 0,
  'ALTER TABLE `users` ADD COLUMN `username` VARCHAR(80) NULL AFTER `student_id`',
  'SELECT 1');
PREPARE username_column_stmt FROM @ddl;
EXECUTE username_column_stmt;
DEALLOCATE PREPARE username_column_stmt;

SET @has_username_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'uq_users_username'
);
SET @ddl = IF(@has_username_index = 0,
  'CREATE UNIQUE INDEX `uq_users_username` ON `users` (`username`)',
  'SELECT 1');
PREPARE username_index_stmt FROM @ddl;
EXECUTE username_index_stmt;
DEALLOCATE PREPARE username_index_stmt;

SET @has_position_title = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_members' AND COLUMN_NAME = 'position_title'
);
SET @ddl = IF(@has_position_title = 0,
  'ALTER TABLE `organization_members` ADD COLUMN `position_title` VARCHAR(100) NULL AFTER `membership_role`',
  'SELECT 1');
PREPARE position_title_column_stmt FROM @ddl;
EXECUTE position_title_column_stmt;
DEALLOCATE PREPARE position_title_column_stmt;

SET @has_position_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_members' AND INDEX_NAME = 'uq_org_member_position'
);
SET @ddl = IF(@has_position_index = 0,
  'CREATE UNIQUE INDEX `uq_org_member_position` ON `organization_members` (`organization_id`, `position_title`)',
  'SELECT 1');
PREPARE position_title_index_stmt FROM @ddl;
EXECUTE position_title_index_stmt;
DEALLOCATE PREPARE position_title_index_stmt;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('015_college_council_position_accounts');

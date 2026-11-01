-- Store one profile photo reference per account, shared across all assigned roles.
-- Safe to rerun and preserves all existing account data.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_profile_photo_path = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'profile_photo_path'
);
SET @ddl = IF(@has_profile_photo_path = 0,
  'ALTER TABLE `users` ADD COLUMN `profile_photo_path` VARCHAR(80) NULL AFTER `account_status`',
  'SELECT 1');
PREPARE users_profile_photo_column_stmt FROM @ddl;
EXECUTE users_profile_photo_column_stmt;
DEALLOCATE PREPARE users_profile_photo_column_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('037_user_profile_photos');

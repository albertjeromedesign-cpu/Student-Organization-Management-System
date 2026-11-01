-- Store the latest validated Google profile photo URL for linked accounts.
-- The URL is refreshed after each successful Google authentication.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_google_profile_photo_url = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'google_profile_photo_url'
);
SET @ddl = IF(@has_google_profile_photo_url = 0,
  'ALTER TABLE `users` ADD COLUMN `google_profile_photo_url` TEXT NULL AFTER `google_subject`',
  'SELECT 1');
PREPARE users_google_profile_photo_stmt FROM @ddl;
EXECUTE users_google_profile_photo_stmt;
DEALLOCATE PREPARE users_google_profile_photo_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('039_google_profile_photo');

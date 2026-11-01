-- Add nullable Google OpenID Connect subject IDs for securely linked accounts.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_google_subject = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'google_subject'
);
SET @ddl = IF(@has_google_subject = 0,
  'ALTER TABLE `users` ADD COLUMN `google_subject` VARCHAR(255) NULL AFTER `email`',
  'SELECT 1');
PREPARE users_google_subject_column_stmt FROM @ddl;
EXECUTE users_google_subject_column_stmt;
DEALLOCATE PREPARE users_google_subject_column_stmt;

SET @has_google_subject_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND INDEX_NAME = 'uq_users_google_subject'
);
SET @ddl = IF(@has_google_subject_index = 0,
  'ALTER TABLE `users` ADD UNIQUE KEY `uq_users_google_subject` (`google_subject`)',
  'SELECT 1');
PREPARE users_google_subject_index_stmt FROM @ddl;
EXECUTE users_google_subject_index_stmt;
DEALLOCATE PREPARE users_google_subject_index_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('038_google_oauth_subject');

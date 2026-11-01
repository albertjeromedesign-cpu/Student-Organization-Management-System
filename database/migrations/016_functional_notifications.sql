-- Add safe deep links and optional idempotency keys to notifications.
-- Existing notification records remain valid and retain their existing targets.
USE cspc_orbit;

SET @has_destination_path = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'destination_path'
);
SET @ddl = IF(@has_destination_path = 0,
  'ALTER TABLE `notifications` ADD COLUMN `destination_path` VARCHAR(500) NULL AFTER `target_id`',
  'SELECT 1');
PREPARE notification_destination_stmt FROM @ddl;
EXECUTE notification_destination_stmt;
DEALLOCATE PREPARE notification_destination_stmt;

SET @has_dedupe_key = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'dedupe_key'
);
SET @ddl = IF(@has_dedupe_key = 0,
  'ALTER TABLE `notifications` ADD COLUMN `dedupe_key` VARCHAR(191) NULL AFTER `destination_path`',
  'SELECT 1');
PREPARE notification_dedupe_stmt FROM @ddl;
EXECUTE notification_dedupe_stmt;
DEALLOCATE PREPARE notification_dedupe_stmt;

SET @has_dedupe_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND INDEX_NAME = 'uq_notifications_dedupe_key'
);
SET @ddl = IF(@has_dedupe_index = 0,
  'CREATE UNIQUE INDEX `uq_notifications_dedupe_key` ON `notifications` (`dedupe_key`)',
  'SELECT 1');
PREPARE notification_dedupe_index_stmt FROM @ddl;
EXECUTE notification_dedupe_index_stmt;
DEALLOCATE PREPARE notification_dedupe_index_stmt;

SET @has_navigation_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND INDEX_NAME = 'idx_notifications_user_read_created'
);
SET @ddl = IF(@has_navigation_index = 0,
  'CREATE INDEX `idx_notifications_user_read_created` ON `notifications` (`user_id`, `read_at`, `created_at`)',
  'SELECT 1');
PREPARE notification_navigation_index_stmt FROM @ddl;
EXECUTE notification_navigation_index_stmt;
DEALLOCATE PREPARE notification_navigation_index_stmt;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('016_functional_notifications');

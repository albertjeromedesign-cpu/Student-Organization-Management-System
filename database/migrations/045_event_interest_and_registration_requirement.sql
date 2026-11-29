-- Add optional registration requirements and per-student event interest.
-- Existing events retain registration by default.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_events_registration_required = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME = 'registration_required'
);
SET @ddl = IF(@has_events_registration_required = 0,
  'ALTER TABLE `events` ADD COLUMN `registration_required` TINYINT(1) NOT NULL DEFAULT 1 AFTER `waitlist_enabled`',
  'SELECT 1');
PREPARE events_registration_required_stmt FROM @ddl;
EXECUTE events_registration_required_stmt;
DEALLOCATE PREPARE events_registration_required_stmt;

CREATE TABLE IF NOT EXISTS `event_interests` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_interests_event_user` (`event_id`, `user_id`),
  INDEX `idx_event_interests_user` (`user_id`),
  CONSTRAINT `fk_event_interests_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_interests_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('045_event_interest_and_registration_requirement');

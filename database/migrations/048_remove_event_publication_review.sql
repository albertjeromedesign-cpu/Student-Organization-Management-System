USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DELETE FROM `user_permissions`
WHERE `permission_key` = 'system.event_publication_review';

UPDATE `events`
SET `status` = 'draft'
WHERE `status` IN ('pending_approval', 'rejected') AND `deleted_at` IS NULL;

ALTER TABLE `events`
MODIFY COLUMN `status` ENUM('draft', 'published', 'cancelled', 'completed') NOT NULL DEFAULT 'draft';

SET @has_publication_approved_at = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME = 'publication_approved_at'
);
SET @ddl = IF(@has_publication_approved_at = 1,
  'ALTER TABLE `events` DROP COLUMN `publication_approved_at`',
  'SELECT 1');
PREPARE drop_event_publication_approved_at FROM @ddl;
EXECUTE drop_event_publication_approved_at;
DEALLOCATE PREPARE drop_event_publication_approved_at;

DELETE FROM `event_review_history`
WHERE `action` IN (
  'submitted_for_publication',
  'publication_approved',
  'publication_returned'
);

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('048_remove_event_publication_review');

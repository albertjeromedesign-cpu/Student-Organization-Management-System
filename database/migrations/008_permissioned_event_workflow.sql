-- Adds an organization-scoped event lifecycle alongside the existing activity proposal workflow.
-- Apply after 007_event_posters.sql. Safe to rerun.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @event_workflow_original_sql_mode = @@SESSION.sql_mode;
SET SESSION sql_mode = REPLACE(REPLACE(@@SESSION.sql_mode, 'NO_ZERO_DATE', ''), 'NO_ZERO_IN_DATE', '');

SET @has_event_creator_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'created_by'
);
SET @ddl = IF(@has_event_creator_column = 0,
  'ALTER TABLE `events` ADD COLUMN `created_by` BIGINT NULL AFTER `organization_id`',
  'SELECT 1');
PREPARE event_workflow_stmt FROM @ddl;
EXECUTE event_workflow_stmt;
DEALLOCATE PREPARE event_workflow_stmt;

SET @has_event_deleted_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'deleted_at'
);
SET @ddl = IF(@has_event_deleted_column = 0,
  'ALTER TABLE `events` ADD COLUMN `deleted_at` TIMESTAMP NULL DEFAULT NULL',
  'SELECT 1');
PREPARE event_workflow_stmt FROM @ddl;
EXECUTE event_workflow_stmt;
DEALLOCATE PREPARE event_workflow_stmt;

SET @has_event_creator_fk = (
  SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND CONSTRAINT_NAME = 'fk_events_creator'
);
SET @ddl = IF(@has_event_creator_fk = 0,
  'ALTER TABLE `events` ADD CONSTRAINT `fk_events_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE event_workflow_stmt FROM @ddl;
EXECUTE event_workflow_stmt;
DEALLOCATE PREPARE event_workflow_stmt;

ALTER TABLE `events`
  MODIFY COLUMN `status` ENUM('draft', 'pending_approval', 'published', 'rejected', 'cancelled', 'completed') NOT NULL DEFAULT 'draft';

SET @has_proposal_deleted_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'deleted_at'
);
SET @ddl = IF(@has_proposal_deleted_column = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `deleted_at` DATETIME NULL AFTER `poster_path`',
  'SELECT 1');
PREPARE event_workflow_stmt FROM @ddl;
EXECUTE event_workflow_stmt;
DEALLOCATE PREPARE event_workflow_stmt;

SET SESSION sql_mode = @event_workflow_original_sql_mode;

CREATE TABLE IF NOT EXISTS `event_review_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action` VARCHAR(50) NOT NULL,
  `comment` VARCHAR(1000) NULL,
  `previous_status` VARCHAR(40) NULL,
  `new_status` VARCHAR(40) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_event_review_history_org` (`organization_id`, `event_id`, `created_at`),
  CONSTRAINT `fk_event_review_history_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_review_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_review_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('008_permissioned_event_workflow');

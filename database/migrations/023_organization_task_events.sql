USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_task_event_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND COLUMN_NAME = 'event_id'
);
SET @ddl = IF(@has_task_event_id = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `event_id` BIGINT NULL AFTER `created_by`',
  'SELECT 1');
PREPARE task_event_column_stmt FROM @ddl;
EXECUTE task_event_column_stmt;
DEALLOCATE PREPARE task_event_column_stmt;

SET @has_task_event_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND INDEX_NAME = 'idx_org_tasks_event'
);
SET @ddl = IF(@has_task_event_index = 0,
  'ALTER TABLE `organization_tasks` ADD INDEX `idx_org_tasks_event` (`event_id`, `organization_id`)',
  'SELECT 1');
PREPARE task_event_index_stmt FROM @ddl;
EXECUTE task_event_index_stmt;
DEALLOCATE PREPARE task_event_index_stmt;

SET @has_task_event_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND CONSTRAINT_NAME = 'fk_org_tasks_event_org' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_task_event_fk = 0,
  'ALTER TABLE `organization_tasks` ADD CONSTRAINT `fk_org_tasks_event_org` FOREIGN KEY (`event_id`, `organization_id`) REFERENCES `events` (`id`, `organization_id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE task_event_fk_stmt FROM @ddl;
EXECUTE task_event_fk_stmt;
DEALLOCATE PREPARE task_event_fk_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('023_organization_task_events');

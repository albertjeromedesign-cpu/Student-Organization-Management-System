USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `organization_tasks`
  MODIFY COLUMN `status` ENUM(
    'todo',
    'in_progress',
    'pending_verification',
    'verified_complete',
    'needs_more_work',
    'completed',
    'cancelled'
  ) NOT NULL DEFAULT 'todo';

SET @has_task_verified_by = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND COLUMN_NAME = 'verified_by'
);
SET @ddl = IF(@has_task_verified_by = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `verified_by` BIGINT NULL AFTER `completed_at`',
  'SELECT 1');
PREPARE task_verified_by_column_stmt FROM @ddl;
EXECUTE task_verified_by_column_stmt;
DEALLOCATE PREPARE task_verified_by_column_stmt;

SET @has_task_verified_at = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND COLUMN_NAME = 'verified_at'
);
SET @ddl = IF(@has_task_verified_at = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `verified_at` DATETIME NULL AFTER `verified_by`',
  'SELECT 1');
PREPARE task_verified_at_column_stmt FROM @ddl;
EXECUTE task_verified_at_column_stmt;
DEALLOCATE PREPARE task_verified_at_column_stmt;

SET @has_task_revision_reason = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND COLUMN_NAME = 'revision_reason'
);
SET @ddl = IF(@has_task_revision_reason = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `revision_reason` VARCHAR(2000) NULL AFTER `verified_at`',
  'SELECT 1');
PREPARE task_revision_reason_column_stmt FROM @ddl;
EXECUTE task_revision_reason_column_stmt;
DEALLOCATE PREPARE task_revision_reason_column_stmt;

SET @has_task_verified_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND CONSTRAINT_NAME = 'fk_org_tasks_verified_by' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_task_verified_by_fk = 0,
  'ALTER TABLE `organization_tasks` ADD CONSTRAINT `fk_org_tasks_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE task_verified_by_fk_stmt FROM @ddl;
EXECUTE task_verified_by_fk_stmt;
DEALLOCATE PREPARE task_verified_by_fk_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('025_organization_task_verification');

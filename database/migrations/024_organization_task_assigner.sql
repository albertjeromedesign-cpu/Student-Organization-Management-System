USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_task_assigned_by = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks' AND COLUMN_NAME = 'assigned_by'
);
SET @ddl = IF(@has_task_assigned_by = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `assigned_by` BIGINT NULL AFTER `created_by`',
  'SELECT 1');
PREPARE task_assigned_by_column_stmt FROM @ddl;
EXECUTE task_assigned_by_column_stmt;
DEALLOCATE PREPARE task_assigned_by_column_stmt;

SET @has_task_assigned_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND CONSTRAINT_NAME = 'fk_org_tasks_assigned_by' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_task_assigned_by_fk = 0,
  'ALTER TABLE `organization_tasks` ADD CONSTRAINT `fk_org_tasks_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE task_assigned_by_fk_stmt FROM @ddl;
EXECUTE task_assigned_by_fk_stmt;
DEALLOCATE PREPARE task_assigned_by_fk_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('024_organization_task_assigner');

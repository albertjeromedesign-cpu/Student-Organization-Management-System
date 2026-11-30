-- Permanently remove the retired Organization Tasks tables.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `organization_task_attachments`;
DROP TABLE IF EXISTS `organization_task_history`;
DROP TABLE IF EXISTS `organization_tasks`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('051_remove_organization_tasks');

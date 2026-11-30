-- Remove direct grants for the retired Organization Activity Planning module.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DELETE FROM `user_permissions`
WHERE `permission_key` IN (
  'organization.activity_view',
  'organization.activity_create',
  'organization.activity_edit',
  'organization.activity_delete',
  'organization.activity_submit',
  'organization.activity_cancel'
);

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('050_remove_activity_planning_permissions');

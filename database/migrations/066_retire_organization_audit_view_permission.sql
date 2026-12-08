-- Retire only organization-level Audit Logs permission assignments.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DELETE FROM `user_permissions`
WHERE `permission_key` = 'organization.audit_view';

DELETE FROM `organization_permission_grants`
WHERE `permission_key` = 'organization.audit_view';

DELETE FROM `organization_member_permission_overrides`
WHERE `permission_key` = 'organization.audit_view';

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('066_retire_organization_audit_view_permission');

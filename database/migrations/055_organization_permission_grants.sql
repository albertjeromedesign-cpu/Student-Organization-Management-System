CREATE TABLE IF NOT EXISTS `organization_permission_grants` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `effect` ENUM('allow', 'deny') NOT NULL,
  `expires_at` DATETIME NULL,
  `granted_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_by` BIGINT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_permission_effect` (`organization_id`, `permission_key`, `effect`),
  INDEX `idx_org_permission_grants_org_key_expiry` (`organization_id`, `permission_key`, `expires_at`),
  CONSTRAINT `fk_org_permission_grants_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_permission_grants_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_permission_grants_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('055_organization_permission_grants');

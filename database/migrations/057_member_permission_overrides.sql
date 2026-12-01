CREATE TABLE IF NOT EXISTS `organization_member_permission_overrides` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `membership_id` BIGINT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `effect` ENUM('allow', 'deny') NOT NULL,
  `expires_at` DATETIME NULL,
  `granted_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_member_permission_override` (`membership_id`, `permission_key`),
  INDEX `idx_member_permission_override_expiry` (`membership_id`, `permission_key`, `expires_at`),
  CONSTRAINT `fk_member_permission_override_membership`
    FOREIGN KEY (`membership_id`) REFERENCES `organization_members` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_permission_override_grantor`
    FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_member_permission_override_updater`
    FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('057_member_permission_overrides');

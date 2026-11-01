-- Track which organization is using each shared academic-year record.
-- Existing yearly position/member records are preserved and linked to their organization/year.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `organization_year_catalog` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `display_name` VARCHAR(20) NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_year_catalog_scope` (`organization_id`, `academic_year_id`),
  CONSTRAINT `fk_organization_year_catalog_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_year_catalog_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_year_catalog_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_organization_year_catalog_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `organization_year_catalog` (`organization_id`, `academic_year_id`)
SELECT `organization_id`, `academic_year_id` FROM `organization_year_positions`
UNION
SELECT `organization_id`, `academic_year_id` FROM `organization_year_members`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('034_organization_year_catalog');

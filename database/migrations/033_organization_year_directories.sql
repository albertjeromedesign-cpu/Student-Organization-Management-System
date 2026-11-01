-- Academic-year-specific organization directories and optional member photos.
-- No existing membership is backfilled: historical assignments must be entered explicitly.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `organization_academic_years` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(20) NOT NULL,
  `start_year` SMALLINT UNSIGNED NOT NULL,
  `end_year` SMALLINT UNSIGNED NOT NULL,
  `created_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_academic_year_name` (`name`),
  UNIQUE KEY `uq_organization_academic_year_range` (`start_year`, `end_year`),
  CONSTRAINT `chk_organization_academic_year_range` CHECK (`end_year` = `start_year` + 1),
  CONSTRAINT `fk_organization_academic_year_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_positions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `title` VARCHAR(100) NOT NULL,
  `sort_order` INT UNSIGNED NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_year_position_title` (`organization_id`, `academic_year_id`, `title`),
  UNIQUE KEY `uq_org_year_position_scope` (`id`, `organization_id`, `academic_year_id`),
  INDEX `idx_org_year_positions_order` (`organization_id`, `academic_year_id`, `is_active`, `sort_order`),
  CONSTRAINT `fk_org_year_position_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_position_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_members` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `position_id` BIGINT NULL,
  `profile_image_path` VARCHAR(500) NULL,
  `is_listed` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_year_member` (`organization_id`, `academic_year_id`, `user_id`),
  INDEX `idx_org_year_members_sort` (`organization_id`, `academic_year_id`, `position_id`),
  CONSTRAINT `fk_org_year_member_position_scope`
    FOREIGN KEY (`position_id`, `organization_id`, `academic_year_id`)
    REFERENCES `organization_year_positions` (`id`, `organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_year_member_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('033_organization_year_directories');

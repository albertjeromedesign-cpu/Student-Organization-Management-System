CREATE TABLE IF NOT EXISTS `organization_year_member_assignment_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `prior_assignment_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `user_id` BIGINT NULL,
  `member_name` VARCHAR(255) NULL,
  `position_id` BIGINT NULL,
  `position_title` VARCHAR(100) NULL,
  `change_type` ENUM('reassigned', 'unassigned') NOT NULL,
  `changed_by` BIGINT NULL,
  `changed_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_org_year_assignment_history` (`organization_id`, `academic_year_id`, `prior_assignment_id`),
  CONSTRAINT `fk_org_year_assignment_history_org`
    FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_assignment_history_year`
    FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_assignment_history_actor`
    FOREIGN KEY (`changed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('058_organization_year_assignment_history');

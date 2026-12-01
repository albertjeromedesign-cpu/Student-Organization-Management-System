CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `organization_year_positions`
  ADD COLUMN `membership_role` ENUM('member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser') NULL DEFAULT NULL AFTER `title`;

ALTER TABLE `events`
  ADD COLUMN `academic_year_id` BIGINT NULL AFTER `organization_id`,
  ADD INDEX `idx_events_org_year` (`organization_id`, `academic_year_id`, `deleted_at`),
  ADD CONSTRAINT `fk_events_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT;

ALTER TABLE `organization_documents`
  ADD COLUMN `academic_year_id` BIGINT NULL AFTER `organization_id`,
  ADD INDEX `idx_org_documents_org_year` (`organization_id`, `academic_year_id`, `archived_at`),
  ADD CONSTRAINT `fk_org_documents_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT;

ALTER TABLE `organization_meeting_minutes`
  ADD COLUMN `academic_year_id` BIGINT NULL AFTER `organization_id`,
  ADD INDEX `idx_org_minutes_org_year_date` (`organization_id`, `academic_year_id`, `meeting_date`),
  ADD CONSTRAINT `fk_org_minutes_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('056_historical_resource_academic_years');

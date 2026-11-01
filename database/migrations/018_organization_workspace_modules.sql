-- Organization profile contacts and scoped meeting minutes.
-- Safe to rerun; does not grant any new permissions or remove records.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_contact_email = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'contact_email'
);
SET @ddl = IF(@has_contact_email = 0,
  'ALTER TABLE `organizations` ADD COLUMN `contact_email` VARCHAR(254) NULL AFTER `description`',
  'SELECT 1');
PREPARE organization_contact_email_stmt FROM @ddl;
EXECUTE organization_contact_email_stmt;
DEALLOCATE PREPARE organization_contact_email_stmt;

SET @has_contact_phone = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'contact_phone'
);
SET @ddl = IF(@has_contact_phone = 0,
  'ALTER TABLE `organizations` ADD COLUMN `contact_phone` VARCHAR(40) NULL AFTER `contact_email`',
  'SELECT 1');
PREPARE organization_contact_phone_stmt FROM @ddl;
EXECUTE organization_contact_phone_stmt;
DEALLOCATE PREPARE organization_contact_phone_stmt;

SET @has_website_url = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'website_url'
);
SET @ddl = IF(@has_website_url = 0,
  'ALTER TABLE `organizations` ADD COLUMN `website_url` VARCHAR(2048) NULL AFTER `contact_phone`',
  'SELECT 1');
PREPARE organization_website_url_stmt FROM @ddl;
EXECUTE organization_website_url_stmt;
DEALLOCATE PREPARE organization_website_url_stmt;

SET @has_address = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'address'
);
SET @ddl = IF(@has_address = 0,
  'ALTER TABLE `organizations` ADD COLUMN `address` VARCHAR(500) NULL AFTER `website_url`',
  'SELECT 1');
PREPARE organization_address_stmt FROM @ddl;
EXECUTE organization_address_stmt;
DEALLOCATE PREPARE organization_address_stmt;

CREATE TABLE IF NOT EXISTS `organization_meeting_minutes` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `created_by` BIGINT NULL,
  `title` VARCHAR(255) NOT NULL,
  `meeting_date` DATE NOT NULL,
  `content` TEXT NOT NULL,
  `correction_of_id` BIGINT NULL,
  `correction_reason` VARCHAR(2000) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_minutes_org_date` (`organization_id`, `meeting_date`),
  INDEX `idx_org_minutes_correction` (`correction_of_id`),
  CONSTRAINT `fk_org_minutes_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_minutes_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_minutes_corrected_record` FOREIGN KEY (`correction_of_id`) REFERENCES `organization_meeting_minutes` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('018_organization_workspace_modules');

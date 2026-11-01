-- Phase 5: SSC governance and proposal review
-- Apply after 004_organization_workspace.sql. Safe to rerun.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `academic_periods` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL UNIQUE,
  `start_date` DATE NOT NULL,
  `end_date` DATE NOT NULL,
  `status` ENUM('planned', 'active', 'closed') NOT NULL DEFAULT 'planned',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_academic_period_dates` (`start_date`, `end_date`, `status`),
  CONSTRAINT `chk_academic_period_dates` CHECK (`end_date` >= `start_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ssc_governance_scopes` (
  `user_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `scope_status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
  `granted_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `organization_id`),
  INDEX `idx_ssc_scopes_org_status` (`organization_id`, `scope_status`),
  CONSTRAINT `fk_ssc_scope_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ssc_scope_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ssc_scope_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `activity_compliance_requirements` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(150) NOT NULL,
  `description` VARCHAR(1000) NOT NULL,
  `requirement_type` ENUM('pre_event', 'post_event') NOT NULL DEFAULT 'pre_event',
  `is_required` TINYINT(1) NOT NULL DEFAULT 1,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_compliance_requirement_name` (`name`, `requirement_type`),
  INDEX `idx_compliance_requirement_active` (`requirement_type`, `is_active`, `is_required`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_period_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'academic_period_id'
);
SET @ddl = IF(@has_period_column = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `academic_period_id` BIGINT NULL AFTER `organization_id`',
  'SELECT 1');
PREPARE phase5_stmt FROM @ddl;
EXECUTE phase5_stmt;
DEALLOCATE PREPARE phase5_stmt;

SET @has_period_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND INDEX_NAME = 'idx_proposals_period_status'
);
SET @ddl = IF(@has_period_index = 0,
  'ALTER TABLE `event_proposals` ADD INDEX `idx_proposals_period_status` (`academic_period_id`, `status`)',
  'SELECT 1');
PREPARE phase5_stmt FROM @ddl;
EXECUTE phase5_stmt;
DEALLOCATE PREPARE phase5_stmt;

SET @has_period_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals'
    AND CONSTRAINT_NAME = 'fk_proposals_academic_period' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_period_fk = 0,
  'ALTER TABLE `event_proposals` ADD CONSTRAINT `fk_proposals_academic_period` FOREIGN KEY (`academic_period_id`) REFERENCES `academic_periods` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE phase5_stmt FROM @ddl;
EXECUTE phase5_stmt;
DEALLOCATE PREPARE phase5_stmt;

CREATE TABLE IF NOT EXISTS `proposal_compliance_items` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `requirement_id` BIGINT NOT NULL,
  `document_id` BIGINT NULL,
  `status` ENUM('not_submitted', 'submitted', 'accepted', 'revision_requested') NOT NULL DEFAULT 'not_submitted',
  `organization_note` VARCHAR(1000) NULL,
  `review_note` VARCHAR(1000) NULL,
  `submitted_by` BIGINT NULL,
  `submitted_at` DATETIME NULL,
  `reviewed_by` BIGINT NULL,
  `reviewed_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_proposal_compliance_requirement` (`proposal_id`, `requirement_id`),
  INDEX `idx_proposal_compliance_scope` (`organization_id`, `status`, `proposal_id`),
  CONSTRAINT `fk_proposal_compliance_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_requirement` FOREIGN KEY (`requirement_id`) REFERENCES `activity_compliance_requirements` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_document` FOREIGN KEY (`document_id`) REFERENCES `organization_documents` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_submitter` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_compliance_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `activity_compliance_requirements`
  (`name`, `description`, `requirement_type`, `is_required`, `is_active`)
VALUES
  ('Activity program or schedule', 'Submit an organization-visible PDF or image of the proposed activity program or schedule for SSC review.', 'pre_event', 1, 1);

DROP TEMPORARY TABLE IF EXISTS `phase5_legacy_review_proposals`;
CREATE TEMPORARY TABLE `phase5_legacy_review_proposals` AS
SELECT p.id, p.organization_id
FROM `event_proposals` p
WHERE p.status IN ('submitted', 'under_review', 'revision_requested', 'approved')
  AND NOT EXISTS (
    SELECT 1 FROM `proposal_compliance_items` existing
    WHERE existing.proposal_id = p.id
  );

INSERT IGNORE INTO `proposal_compliance_items` (`proposal_id`, `organization_id`, `requirement_id`)
SELECT p.id, p.organization_id, r.id
FROM `phase5_legacy_review_proposals` p
CROSS JOIN `activity_compliance_requirements` r
WHERE r.requirement_type = 'pre_event' AND r.is_active = 1;
DROP TEMPORARY TABLE `phase5_legacy_review_proposals`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('005_ssc_governance');

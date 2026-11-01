-- Staged, explicitly assigned event-proposal approval workflow.
-- Apply after 012_organization_branding.sql. Safe to rerun; preserves all proposal data.
USE cspc_orbit;

SET @has_proposed_budget = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'proposed_budget'
);
SET @ddl = IF(@has_proposed_budget = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `proposed_budget` DECIMAL(12,2) NULL AFTER `expected_participants`',
  'SELECT 1');
PREPARE proposal_budget_stmt FROM @ddl;
EXECUTE proposal_budget_stmt;
DEALLOCATE PREPARE proposal_budget_stmt;

SET @has_event_scope = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'event_scope'
);
SET @ddl = IF(@has_event_scope = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `event_scope` VARCHAR(40) NOT NULL DEFAULT ''organization'' AFTER `workflow_category`',
  'SELECT 1');
PREPARE proposal_scope_stmt FROM @ddl;
EXECUTE proposal_scope_stmt;
DEALLOCATE PREPARE proposal_scope_stmt;

SET @has_responsible_officers = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'responsible_officers'
);
SET @ddl = IF(@has_responsible_officers = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `responsible_officers` TEXT NULL AFTER `requirements`',
  'SELECT 1');
PREPARE proposal_officers_stmt FROM @ddl;
EXECUTE proposal_officers_stmt;
DEALLOCATE PREPARE proposal_officers_stmt;

SET @has_approval_stage = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'current_review_stage'
);
SET @ddl = IF(@has_approval_stage = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `current_review_stage` VARCHAR(32) NULL AFTER `status`',
  'SELECT 1');
PREPARE proposal_stage_stmt FROM @ddl;
EXECUTE proposal_stage_stmt;
DEALLOCATE PREPARE proposal_stage_stmt;

SET @has_ssc_required = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'ssc_approval_required'
);
SET @ddl = IF(@has_ssc_required = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `ssc_approval_required` TINYINT(1) NOT NULL DEFAULT 0 AFTER `current_review_stage`',
  'SELECT 1');
PREPARE proposal_ssc_stmt FROM @ddl;
EXECUTE proposal_ssc_stmt;
DEALLOCATE PREPARE proposal_ssc_stmt;

SET @has_saso_required = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'saso_approval_required'
);
SET @ddl = IF(@has_saso_required = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `saso_approval_required` TINYINT(1) NOT NULL DEFAULT 1 AFTER `ssc_approval_required`',
  'SELECT 1');
PREPARE proposal_saso_stmt FROM @ddl;
EXECUTE proposal_saso_stmt;
DEALLOCATE PREPARE proposal_saso_stmt;

SET @has_review_queue_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND INDEX_NAME = 'idx_proposals_review_queue'
);
SET @ddl = IF(@has_review_queue_index = 0,
  'CREATE INDEX `idx_proposals_review_queue` ON `event_proposals` (`status`, `current_review_stage`, `submitted_at`)',
  'SELECT 1');
PREPARE proposal_review_queue_index_stmt FROM @ddl;
EXECUTE proposal_review_queue_index_stmt;
DEALLOCATE PREPARE proposal_review_queue_index_stmt;

ALTER TABLE `event_proposals`
  MODIFY COLUMN `status` ENUM(
    'draft', 'submitted', 'under_review', 'revision_requested',
    'pending_head_review', 'pending_adviser_review', 'pending_ssc_review', 'pending_saso_review', 'pending_policy_review',
    'approved', 'rejected', 'cancelled'
  ) NOT NULL DEFAULT 'draft';

SET @has_review_stage = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_review_history' AND COLUMN_NAME = 'stage_key'
);
SET @ddl = IF(@has_review_stage = 0,
  'ALTER TABLE `proposal_review_history` ADD COLUMN `stage_key` VARCHAR(32) NULL AFTER `action`',
  'SELECT 1');
PREPARE proposal_history_stage_stmt FROM @ddl;
EXECUTE proposal_history_stage_stmt;
DEALLOCATE PREPARE proposal_history_stage_stmt;

SET @has_actor_role = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_review_history' AND COLUMN_NAME = 'actor_role'
);
SET @ddl = IF(@has_actor_role = 0,
  'ALTER TABLE `proposal_review_history` ADD COLUMN `actor_role` VARCHAR(80) NULL AFTER `stage_key`',
  'SELECT 1');
PREPARE proposal_history_role_stmt FROM @ddl;
EXECUTE proposal_history_role_stmt;
DEALLOCATE PREPARE proposal_history_role_stmt;

SET @has_saso_workflow = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_category_workflows' AND COLUMN_NAME = 'saso_review_required'
);
SET @ddl = IF(@has_saso_workflow = 0,
  'ALTER TABLE `proposal_category_workflows` ADD COLUMN `saso_review_required` TINYINT(1) NOT NULL DEFAULT 1 AFTER `decision_record_required`',
  'SELECT 1');
PREPARE proposal_saso_workflow_stmt FROM @ddl;
EXECUTE proposal_saso_workflow_stmt;
DEALLOCATE PREPARE proposal_saso_workflow_stmt;

SET @has_policy_authority = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'proposal_category_workflows' AND COLUMN_NAME = 'ssc_request_authority_required'
);
SET @ddl = IF(@has_policy_authority = 0,
  'ALTER TABLE `proposal_category_workflows` ADD COLUMN `ssc_request_authority_required` TINYINT(1) NOT NULL DEFAULT 0 AFTER `saso_review_required`',
  'SELECT 1');
PREPARE proposal_policy_authority_stmt FROM @ddl;
EXECUTE proposal_policy_authority_stmt;
DEALLOCATE PREPARE proposal_policy_authority_stmt;

UPDATE `activity_compliance_requirements`
SET `description` = 'Submit an organization-visible PDF or image of the proposed activity program or schedule for the assigned approval-stage review.'
WHERE `name` = 'Activity program or schedule'
  AND `requirement_type` = 'pre_event';

CREATE TABLE IF NOT EXISTS `proposal_category_ssc_scopes` (
  `category` VARCHAR(100) NOT NULL,
  `event_scope` VARCHAR(40) NOT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`category`, `event_scope`),
  CONSTRAINT `fk_proposal_ssc_scope_category` FOREIGN KEY (`category`) REFERENCES `proposal_category_workflows` (`category`) ON DELETE CASCADE,
  CONSTRAINT `fk_proposal_ssc_scope_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_stage_assignments` (
  `assignment_scope` VARCHAR(120) NOT NULL PRIMARY KEY,
  `organization_id` INT NULL,
  `stage_key` ENUM('council_head', 'council_adviser', 'ssc', 'saso', 'ssc_policy') NOT NULL,
  `primary_user_id` BIGINT NULL,
  `alternate_user_id` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposal_stage_org` (`organization_id`, `stage_key`),
  CONSTRAINT `fk_proposal_stage_assignment_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_stage_primary` FOREIGN KEY (`primary_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_stage_alternate` FOREIGN KEY (`alternate_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_stage_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `proposal_stage_assignments`
  MODIFY COLUMN `stage_key` ENUM('council_head', 'council_adviser', 'ssc', 'saso', 'ssc_policy') NOT NULL;

CREATE TABLE IF NOT EXISTS `event_proposal_participants` (
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`proposal_id`, `organization_id`),
  CONSTRAINT `fk_proposal_participants_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_proposal_participants_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('013_staged_event_proposal_approvals');

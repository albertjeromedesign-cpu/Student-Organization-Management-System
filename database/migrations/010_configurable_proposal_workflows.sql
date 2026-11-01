-- Configurable category routing and staged proposal review.
-- Apply after 009_user_permissions.sql. Safe to rerun.
USE cspc_orbit;

SET @has_workflow_category = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'workflow_category'
);
SET @ddl = IF(@has_workflow_category = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `workflow_category` VARCHAR(100) NOT NULL DEFAULT ''General'' AFTER `category`',
  'SELECT 1');
PREPARE workflow_category_stmt FROM @ddl;
EXECUTE workflow_category_stmt;
DEALLOCATE PREPARE workflow_category_stmt;

CREATE TABLE IF NOT EXISTS `proposal_category_workflows` (
  `category` VARCHAR(100) NOT NULL PRIMARY KEY,
  `review_permission_key` VARCHAR(100) NOT NULL,
  `final_approval_permission_key` VARCHAR(100) NOT NULL DEFAULT 'organization.proposal_approve',
  `finance_review_required` TINYINT(1) NOT NULL DEFAULT 0,
  `decision_record_required` TINYINT(1) NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposal_workflow_permission` (`review_permission_key`, `is_active`),
  CONSTRAINT `fk_proposal_workflow_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `proposal_category_workflows`
  (`category`, `review_permission_key`, `finance_review_required`, `decision_record_required`)
VALUES
  ('General', 'organization.proposal_review', 0, 1),
  ('Internal Activity', 'organization.proposal_review_internal', 0, 1),
  ('External Partnership', 'organization.proposal_review_external', 0, 1),
  ('Inter-Organization Activity', 'organization.proposal_review_external', 0, 1),
  ('Budget Request', 'organization.proposal_review_finance', 1, 1);

INSERT IGNORE INTO `user_permissions` (`user_id`, `permission_key`, `granted_by`, `granted_at`)
SELECT ur.user_id, 'system.permission_manage', NULL, CURRENT_TIMESTAMP
FROM `user_roles` ur
INNER JOIN `roles` r ON r.id = ur.role_id
WHERE r.name = 'system_admin';

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('010_configurable_proposal_workflows');

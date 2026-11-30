-- Permanently retire proposal workflow data and its exclusive schema structures.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_user_permissions = (
  SELECT COUNT(*) FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_permissions'
);
SET @ddl = IF(@has_user_permissions = 0,
  'SELECT 1',
  'DELETE FROM `user_permissions` WHERE `permission_key` LIKE ''organization.proposal%''');
PREPARE retire_proposal_permissions_stmt FROM @ddl;
EXECUTE retire_proposal_permissions_stmt;
DEALLOCATE PREPARE retire_proposal_permissions_stmt;

SET @has_events_proposal_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND CONSTRAINT_NAME = 'fk_events_proposal'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_events_proposal_fk = 0,
  'SELECT 1',
  'ALTER TABLE `events` DROP FOREIGN KEY `fk_events_proposal`');
PREPARE drop_events_proposal_fk_stmt FROM @ddl;
EXECUTE drop_events_proposal_fk_stmt;
DEALLOCATE PREPARE drop_events_proposal_fk_stmt;

SET @has_events_proposal_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND INDEX_NAME = 'idx_events_proposal_id'
);
SET @ddl = IF(@has_events_proposal_index = 0,
  'SELECT 1',
  'ALTER TABLE `events` DROP INDEX `idx_events_proposal_id`');
PREPARE drop_events_proposal_index_stmt FROM @ddl;
EXECUTE drop_events_proposal_index_stmt;
DEALLOCATE PREPARE drop_events_proposal_index_stmt;

SET @has_events_proposal_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME = 'proposal_id'
);
SET @ddl = IF(@has_events_proposal_column = 0,
  'SELECT 1',
  'ALTER TABLE `events` DROP COLUMN `proposal_id`');
PREPARE drop_events_proposal_column_stmt FROM @ddl;
EXECUTE drop_events_proposal_column_stmt;
DEALLOCATE PREPARE drop_events_proposal_column_stmt;

DROP TABLE IF EXISTS `proposal_compliance_items`;
DROP TABLE IF EXISTS `event_proposal_participants`;
DROP TABLE IF EXISTS `proposal_category_ssc_scopes`;
DROP TABLE IF EXISTS `proposal_review_history`;
DROP TABLE IF EXISTS `proposal_stage_assignments`;
DROP TABLE IF EXISTS `proposal_category_workflows`;
DROP TABLE IF EXISTS `event_proposals`;
DROP TABLE IF EXISTS `activity_compliance_requirements`;
-- These governance periods and scopes only supported the retired proposal-review stages.
DROP TABLE IF EXISTS `ssc_governance_scopes`;
DROP TABLE IF EXISTS `academic_periods`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('049_remove_proposal_workflow_schema');

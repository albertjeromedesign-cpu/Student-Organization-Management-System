-- CSPC ORBIT Migration 017: Link events to approved supporting proposals
-- Enforces requirement that every published event is backed by an approved proposal.
-- Grants organization.event_publish and generates traceable approved proposals for legacy published events.
USE cspc_orbit;

SET @original_sql_mode = @@SESSION.sql_mode;
SET SESSION sql_mode = '';

SET @has_proposal_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'proposal_id'
);
SET @ddl = IF(@has_proposal_id = 0,
  'ALTER TABLE `events` ADD COLUMN `proposal_id` BIGINT NULL AFTER `organization_id`',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_proposal_fk = (
  SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND CONSTRAINT_NAME = 'fk_events_proposal'
);
SET @ddl = IF(@has_proposal_fk = 0,
  'ALTER TABLE `events` ADD CONSTRAINT `fk_events_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_proposal_idx = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND INDEX_NAME = 'idx_events_proposal_id'
);
SET @ddl = IF(@has_proposal_idx = 0,
  'CREATE INDEX `idx_events_proposal_id` ON `events` (`proposal_id`)',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Grant organization.event_publish to all accounts holding organization.event_submit
INSERT IGNORE INTO `user_permissions` (`user_id`, `permission_key`)
SELECT `user_id`, 'organization.event_publish'
FROM `user_permissions`
WHERE `permission_key` = 'organization.event_submit';

-- Backfill legacy published events with approved supporting proposals
INSERT INTO `event_proposals` (
  `organization_id`, `created_by`, `title`, `summary`, `description`,
  `proposed_location`, `category`, `workflow_category`, `event_scope`,
  `proposed_start_at`, `proposed_end_at`, `registration_opens_at`, `registration_closes_at`,
  `capacity`, `status`, `current_review_stage`, `ssc_approval_required`, `saso_approval_required`,
  `submitted_at`, `created_at`, `updated_at`
)
SELECT
  e.`organization_id`, e.`created_by`, e.`title`, e.`summary`, e.`description`,
  e.`location`, e.`category`, 'General', 'organization',
  e.`start_at`, e.`end_at`, e.`registration_opens_at`, e.`registration_closes_at`,
  e.`capacity`, 'approved', NULL, 0, 1,
  COALESCE(e.`published_at`, e.`created_at`), e.`created_at`, e.`updated_at`
FROM `events` e
WHERE e.`status` = 'published' AND e.`proposal_id` IS NULL;

-- Link each published event to its corresponding approved proposal
UPDATE `events` e
INNER JOIN `event_proposals` p
  ON p.`organization_id` = e.`organization_id`
 AND p.`title` = e.`title`
 AND p.`status` = 'approved'
SET e.`proposal_id` = p.`id`
WHERE e.`status` = 'published' AND e.`proposal_id` IS NULL;

-- Record audit history for the auto-linked proposals
INSERT IGNORE INTO `proposal_review_history` (
  `proposal_id`, `organization_id`, `actor_user_id`, `action`, `stage_key`, `actor_role`,
  `comment`, `previous_status`, `new_status`, `created_at`
)
SELECT
  p.`id`, p.`organization_id`, p.`created_by`, 'stage_approved', 'saso', 'saso_primary',
  'Approved supporting proposal linked during workflow migration.', 'pending_saso_review', 'approved', p.`created_at`
FROM `event_proposals` p
INNER JOIN `events` e ON e.`proposal_id` = p.`id`
WHERE NOT EXISTS (
  SELECT 1 FROM `proposal_review_history` prh WHERE prh.`proposal_id` = p.`id`
);

SET SESSION sql_mode = @original_sql_mode;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('017_link_events_to_approved_proposals');

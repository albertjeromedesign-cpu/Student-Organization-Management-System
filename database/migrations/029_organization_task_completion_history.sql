USE cspc_orbit;

SET @has_task_submission_version = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND COLUMN_NAME = 'submission_version'
);
SET @ddl = IF(@has_task_submission_version = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `submission_version` INT UNSIGNED NOT NULL DEFAULT 0 AFTER `revision_reason`',
  'SELECT 1');
PREPARE task_submission_version_column_stmt FROM @ddl;
EXECUTE task_submission_version_column_stmt;
DEALLOCATE PREPARE task_submission_version_column_stmt;

CREATE TABLE IF NOT EXISTS `organization_task_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `task_id` BIGINT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `event_type` VARCHAR(32) NOT NULL,
  `submission_version` INT UNSIGNED NULL,
  `note` TEXT NULL,
  `revision_reason` VARCHAR(2000) NULL,
  `previous_status` VARCHAR(32) NULL,
  `new_status` VARCHAR(32) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_task_history_task_created` (`task_id`, `created_at`, `id`),
  INDEX `idx_task_history_org` (`organization_id`, `task_id`),
  CONSTRAINT `fk_task_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_task_history_task` FOREIGN KEY (`task_id`) REFERENCES `organization_tasks` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_task_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_task_attachments` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `history_id` BIGINT NOT NULL,
  `stored_filename` VARCHAR(255) NOT NULL UNIQUE,
  `original_filename` VARCHAR(255) NOT NULL,
  `mime_type` VARCHAR(100) NOT NULL,
  `file_size` INT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_task_attachments_history` (`history_id`),
  CONSTRAINT `fk_task_attachments_history` FOREIGN KEY (`history_id`) REFERENCES `organization_task_history` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `organization_task_history`
  (`organization_id`, `task_id`, `actor_user_id`, `event_type`, `note`, `new_status`)
SELECT t.organization_id, t.id, COALESCE(t.assigned_by, t.created_by), 'created',
       'Task created before completion history was enabled.', t.status
FROM `organization_tasks` t
WHERE NOT EXISTS (
  SELECT 1 FROM `organization_task_history` h
  WHERE h.task_id = t.id AND h.event_type = 'created'
);

UPDATE `organization_tasks`
SET `submission_version` = 1
WHERE `submission_version` = 0
  AND `status` IN ('pending_verification', 'needs_more_work', 'verified_complete', 'completed');

INSERT INTO `organization_task_history`
  (`organization_id`, `task_id`, `actor_user_id`, `event_type`, `submission_version`, `note`, `new_status`)
SELECT t.organization_id, t.id, t.assigned_to, 'submitted', 1,
       'Legacy submission (details unavailable).', t.status
FROM `organization_tasks` t
WHERE t.submission_version = 1
  AND t.status IN ('pending_verification', 'needs_more_work', 'verified_complete', 'completed')
  AND NOT EXISTS (
    SELECT 1 FROM `organization_task_history` h
    WHERE h.task_id = t.id AND h.event_type = 'submitted'
      AND h.submission_version = 1
  );

INSERT INTO `organization_task_history`
  (`organization_id`, `task_id`, `actor_user_id`, `event_type`, `submission_version`,
   `revision_reason`, `previous_status`, `new_status`)
SELECT t.organization_id, t.id, t.verified_by, 'revision_requested', 1,
       t.revision_reason, 'pending_verification', 'needs_more_work'
FROM `organization_tasks` t
WHERE t.status = 'needs_more_work'
  AND NOT EXISTS (
    SELECT 1 FROM `organization_task_history` h
    WHERE h.task_id = t.id AND h.event_type = 'revision_requested'
      AND h.submission_version = 1
  );

INSERT INTO `organization_task_history`
  (`organization_id`, `task_id`, `actor_user_id`, `event_type`, `submission_version`,
   `previous_status`, `new_status`)
SELECT t.organization_id, t.id, t.verified_by, 'approved', 1,
       'pending_verification', 'completed'
FROM `organization_tasks` t
WHERE t.status IN ('verified_complete', 'completed')
  AND NOT EXISTS (
    SELECT 1 FROM `organization_task_history` h
    WHERE h.task_id = t.id AND h.event_type = 'approved'
      AND h.submission_version = 1
  );

UPDATE `organization_tasks`
SET `status` = 'completed'
WHERE `status` = 'verified_complete';

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('029_organization_task_completion_history');

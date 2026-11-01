USE cspc_orbit;

SET @has_task_reviewer = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND COLUMN_NAME = 'reviewer_id'
);
SET @ddl = IF(@has_task_reviewer = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `reviewer_id` BIGINT NULL AFTER `assigned_by`',
  'SELECT 1');
PREPARE task_reviewer_column_stmt FROM @ddl;
EXECUTE task_reviewer_column_stmt;
DEALLOCATE PREPARE task_reviewer_column_stmt;

SET @has_task_revision_file_required = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND COLUMN_NAME = 'revision_file_required'
);
SET @ddl = IF(@has_task_revision_file_required = 0,
  'ALTER TABLE `organization_tasks` ADD COLUMN `revision_file_required` TINYINT(1) NOT NULL DEFAULT 0 AFTER `revision_reason`',
  'SELECT 1');
PREPARE task_revision_file_required_column_stmt FROM @ddl;
EXECUTE task_revision_file_required_column_stmt;
DEALLOCATE PREPARE task_revision_file_required_column_stmt;

SET @has_task_reviewer_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_tasks'
    AND CONSTRAINT_NAME = 'fk_org_tasks_reviewer' AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_task_reviewer_fk = 0,
  'ALTER TABLE `organization_tasks` ADD CONSTRAINT `fk_org_tasks_reviewer` FOREIGN KEY (`reviewer_id`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE task_reviewer_fk_stmt FROM @ddl;
EXECUTE task_reviewer_fk_stmt;
DEALLOCATE PREPARE task_reviewer_fk_stmt;

ALTER TABLE `organization_tasks`
  MODIFY COLUMN `priority` ENUM('low', 'normal', 'high', 'urgent') NOT NULL DEFAULT 'normal';

UPDATE `organization_tasks`
SET `reviewer_id` = COALESCE(`assigned_by`, `created_by`)
WHERE `reviewer_id` IS NULL
  AND COALESCE(`assigned_by`, `created_by`) IS NOT NULL
  AND COALESCE(`assigned_by`, `created_by`) <> `assigned_to`;

UPDATE `organization_tasks` t
SET `reviewer_id` = (
  SELECT om.user_id
  FROM `organization_members` om
  INNER JOIN `users` u ON u.id = om.user_id
  WHERE om.organization_id = t.organization_id
    AND om.membership_status = 'active'
    AND u.account_status = 'active'
    AND om.membership_role IN ('officer', 'president')
    AND om.user_id <> t.assigned_to
  ORDER BY om.user_id
  LIMIT 1
)
WHERE t.reviewer_id IS NULL
  AND t.assigned_to IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM `organization_members` om
    INNER JOIN `users` u ON u.id = om.user_id
    WHERE om.organization_id = t.organization_id
      AND om.membership_status = 'active'
      AND u.account_status = 'active'
      AND om.membership_role IN ('officer', 'president')
      AND om.user_id <> t.assigned_to
  );

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('030_organization_task_reviewer_priority');

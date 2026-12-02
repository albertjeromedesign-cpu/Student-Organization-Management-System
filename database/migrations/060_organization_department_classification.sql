-- Separate College Department identity from an organization's join restriction.
-- Backfill legacy self-links, user-referenced departments, and canonical councils,
-- including councils whose join_department_id was already changed.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_organization_college_department = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'is_college_department'
);
SET @ddl = IF(@has_organization_college_department = 0,
  'ALTER TABLE `organizations` ADD COLUMN `is_college_department` TINYINT(1) NOT NULL DEFAULT 0 AFTER `membership_applications_open`',
  'SELECT 1');
PREPARE organizations_college_department_column_stmt FROM @ddl;
EXECUTE organizations_college_department_column_stmt;
DEALLOCATE PREPARE organizations_college_department_column_stmt;

SET @has_organization_college_department_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND INDEX_NAME = 'idx_organizations_college_department_status'
);
SET @ddl = IF(@has_organization_college_department_index = 0,
  'CREATE INDEX `idx_organizations_college_department_status` ON `organizations` (`is_college_department`, `organization_status`)',
  'SELECT 1');
PREPARE organizations_college_department_index_stmt FROM @ddl;
EXECUTE organizations_college_department_index_stmt;
DEALLOCATE PREPARE organizations_college_department_index_stmt;

UPDATE `organizations`
SET `is_college_department` = 1
WHERE NOT EXISTS (
    SELECT 1
    FROM `schema_migrations`
    WHERE `migration_key` = '060_organization_department_classification'
  )
  AND (
    (
      `join_eligibility` = 'department_only'
      AND `join_department_id` = `id`
    )
    OR `name` IN (
      'College of Arts and Sciences – College Student Council',
      'College of Computer Studies – Student Council',
      'College of Engineering and Architecture – College Student Council',
      'College of Health Sciences – Student Council',
      'College of Technological and Developmental Education – College Student Council',
      'College of Tourism, Hospitality and Business Management – College Student Council'
    )
    OR `id` IN (
      SELECT DISTINCT `college_department_id`
      FROM `users`
      WHERE `college_department_id` IS NOT NULL
    )
  );

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('060_organization_department_classification');

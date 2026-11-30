-- Configure whether students from any department or one College Department may apply.
-- Existing College Councils retain their previous department-only behavior.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_organization_join_eligibility = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'join_eligibility'
);
SET @ddl = IF(@has_organization_join_eligibility = 0,
  'ALTER TABLE `organizations` ADD COLUMN `join_eligibility` ENUM(''all_students'', ''department_only'') NOT NULL DEFAULT ''all_students'' AFTER `membership_applications_open`',
  'SELECT 1');
PREPARE organizations_join_eligibility_column_stmt FROM @ddl;
EXECUTE organizations_join_eligibility_column_stmt;
DEALLOCATE PREPARE organizations_join_eligibility_column_stmt;

SET @has_organization_join_department = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND COLUMN_NAME = 'join_department_id'
);
SET @ddl = IF(@has_organization_join_department = 0,
  'ALTER TABLE `organizations` ADD COLUMN `join_department_id` INT NULL AFTER `join_eligibility`',
  'SELECT 1');
PREPARE organizations_join_department_column_stmt FROM @ddl;
EXECUTE organizations_join_department_column_stmt;
DEALLOCATE PREPARE organizations_join_department_column_stmt;

SET @has_organization_join_department_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND INDEX_NAME = 'idx_organizations_join_department_id'
);
SET @ddl = IF(@has_organization_join_department_index = 0,
  'CREATE INDEX `idx_organizations_join_department_id` ON `organizations` (`join_department_id`)',
  'SELECT 1');
PREPARE organizations_join_department_index_stmt FROM @ddl;
EXECUTE organizations_join_department_index_stmt;
DEALLOCATE PREPARE organizations_join_department_index_stmt;

SET @has_organization_join_department_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organizations'
    AND CONSTRAINT_NAME = 'fk_organizations_join_department'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_organization_join_department_fk = 0,
  'ALTER TABLE `organizations` ADD CONSTRAINT `fk_organizations_join_department` FOREIGN KEY (`join_department_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE organizations_join_department_fk_stmt FROM @ddl;
EXECUTE organizations_join_department_fk_stmt;
DEALLOCATE PREPARE organizations_join_department_fk_stmt;

UPDATE `organizations`
SET `join_eligibility` = 'department_only',
    `join_department_id` = `id`
WHERE `organization_type` = 'college_council'
  AND `join_eligibility` = 'all_students'
  AND `join_department_id` IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM `schema_migrations`
    WHERE `migration_key` = '052_organization_join_eligibility'
  );

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('052_organization_join_eligibility');

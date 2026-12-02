SET @has_academic_year_deactivated_id = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_members'
    AND COLUMN_NAME = 'academic_year_deactivated_id'
);
SET @ddl = IF(@has_academic_year_deactivated_id = 0,
  'ALTER TABLE `organization_members` ADD COLUMN `academic_year_deactivated_id` BIGINT NULL AFTER `membership_status`',
  'SELECT 1');
PREPARE organization_member_academic_year_column_stmt FROM @ddl;
EXECUTE organization_member_academic_year_column_stmt;
DEALLOCATE PREPARE organization_member_academic_year_column_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('061_organization_member_academic_year_status');

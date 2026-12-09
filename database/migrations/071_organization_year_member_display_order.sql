SET @has_organization_year_member_display_order = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND COLUMN_NAME = 'display_order'
);
SET @ddl = IF(@has_organization_year_member_display_order = 0,
  'ALTER TABLE `organization_year_members` ADD COLUMN `display_order` INT NOT NULL DEFAULT 0 AFTER `position_id`',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @has_organization_year_member_display_order_index = (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND INDEX_NAME = 'idx_org_year_members_display_order'
);
SET @ddl = IF(@has_organization_year_member_display_order_index = 0,
  'CREATE INDEX `idx_org_year_members_display_order` ON `organization_year_members` (`organization_id`, `academic_year_id`, `display_order`)',
  'SELECT 1');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('071_organization_year_member_display_order');

-- Retain organization-year member history while allowing an account to be deleted.
-- Deleting a user anonymizes the member reference; the directory record remains.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_org_year_member_user_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND CONSTRAINT_NAME = 'fk_org_year_member_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_org_year_member_user_fk > 0,
  'ALTER TABLE `organization_year_members` DROP FOREIGN KEY `fk_org_year_member_user`',
  'SELECT 1');
PREPARE org_year_member_user_fk_drop_stmt FROM @ddl;
EXECUTE org_year_member_user_fk_drop_stmt;
DEALLOCATE PREPARE org_year_member_user_fk_drop_stmt;

ALTER TABLE `organization_year_members` MODIFY `user_id` BIGINT NULL;

SET @has_org_year_member_user_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND CONSTRAINT_NAME = 'fk_org_year_member_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_org_year_member_user_fk = 0,
  'ALTER TABLE `organization_year_members` ADD CONSTRAINT `fk_org_year_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE org_year_member_user_fk_add_stmt FROM @ddl;
EXECUTE org_year_member_user_fk_add_stmt;
DEALLOCATE PREPARE org_year_member_user_fk_add_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('036_preserve_organization_year_member_history');

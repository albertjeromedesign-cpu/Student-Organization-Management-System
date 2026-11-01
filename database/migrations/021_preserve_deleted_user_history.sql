-- Preserve membership application and verified attendance history after account deletion.
-- The account reference is anonymized; the historical organization/event record remains.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_membership_user_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'membership_applications'
    AND CONSTRAINT_NAME = 'fk_mem_app_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_membership_user_fk > 0,
  'ALTER TABLE `membership_applications` DROP FOREIGN KEY `fk_mem_app_user`',
  'SELECT 1');
PREPARE membership_user_fk_drop_stmt FROM @ddl;
EXECUTE membership_user_fk_drop_stmt;
DEALLOCATE PREPARE membership_user_fk_drop_stmt;

ALTER TABLE `membership_applications` MODIFY `user_id` BIGINT NULL;
ALTER TABLE `membership_applications`
  ADD CONSTRAINT `fk_mem_app_user`
  FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL;

SET @has_attendance_user_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_attendance'
    AND CONSTRAINT_NAME = 'fk_attendance_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_attendance_user_fk > 0,
  'ALTER TABLE `event_attendance` DROP FOREIGN KEY `fk_attendance_user`',
  'SELECT 1');
PREPARE attendance_user_fk_drop_stmt FROM @ddl;
EXECUTE attendance_user_fk_drop_stmt;
DEALLOCATE PREPARE attendance_user_fk_drop_stmt;

ALTER TABLE `event_attendance` MODIFY `user_id` BIGINT NULL;
ALTER TABLE `event_attendance`
  ADD CONSTRAINT `fk_attendance_user`
  FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('021_preserve_deleted_user_history');

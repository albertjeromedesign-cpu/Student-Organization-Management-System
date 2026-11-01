-- Allow user deletion to remove event registrations, including registrations
-- created concurrently with the administrator's cleanup.
-- Safe to rerun.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_event_reg_user_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_registrations'
    AND CONSTRAINT_NAME = 'fk_event_reg_user'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_event_reg_user_fk > 0,
  'ALTER TABLE `event_registrations` DROP FOREIGN KEY `fk_event_reg_user`',
  'SELECT 1');
PREPARE event_reg_user_drop_stmt FROM @ddl;
EXECUTE event_reg_user_drop_stmt;
DEALLOCATE PREPARE event_reg_user_drop_stmt;

ALTER TABLE `event_registrations`
  ADD CONSTRAINT `fk_event_reg_user`
  FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('011_cascade_event_registrations');

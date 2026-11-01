USE cspc_orbit;

SET @has_required_event_columns = (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME IN ('title', 'summary', 'description', 'location', 'start_at', 'end_at')
    AND IS_NULLABLE = 'NO'
);
SET @ddl = IF(@has_required_event_columns > 0,
  'ALTER TABLE `events`
     MODIFY COLUMN `title` VARCHAR(255) NULL,
     MODIFY COLUMN `summary` VARCHAR(500) NULL,
     MODIFY COLUMN `description` TEXT NULL,
     MODIFY COLUMN `location` VARCHAR(255) NULL,
     MODIFY COLUMN `start_at` TIMESTAMP NULL DEFAULT NULL,
     MODIFY COLUMN `end_at` TIMESTAMP NULL DEFAULT NULL',
  'SELECT 1');
PREPARE nullable_event_draft_details_stmt FROM @ddl;
EXECUTE nullable_event_draft_details_stmt;
DEALLOCATE PREPARE nullable_event_draft_details_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('031_nullable_event_draft_details');

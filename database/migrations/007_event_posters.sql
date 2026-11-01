-- Phase 7: Optional 16:9 event posters for proposals and published events.
-- Apply after 005_ssc_governance.sql. Safe to rerun.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Preserve legacy zero-date columns while MariaDB performs the additive DDL.
SET @event_poster_original_sql_mode = @@SESSION.sql_mode;
SET SESSION sql_mode = REPLACE(REPLACE(@@SESSION.sql_mode, 'NO_ZERO_DATE', ''), 'NO_ZERO_IN_DATE', '');

SET @has_event_poster_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'poster_path'
);
SET @ddl = IF(@has_event_poster_column = 0,
  'ALTER TABLE `events` ADD COLUMN `poster_path` VARCHAR(500) NULL, ALGORITHM=INSTANT',
  'SELECT 1');
PREPARE event_poster_stmt FROM @ddl;
EXECUTE event_poster_stmt;
DEALLOCATE PREPARE event_poster_stmt;

SET @has_proposal_poster_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'event_proposals' AND COLUMN_NAME = 'poster_path'
);
SET @ddl = IF(@has_proposal_poster_column = 0,
  'ALTER TABLE `event_proposals` ADD COLUMN `poster_path` VARCHAR(500) NULL AFTER `requirements`',
  'SELECT 1');
PREPARE event_poster_stmt FROM @ddl;
EXECUTE event_poster_stmt;
DEALLOCATE PREPARE event_poster_stmt;

SET SESSION sql_mode = @event_poster_original_sql_mode;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('007_event_posters');

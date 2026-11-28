-- Add form and question descriptions required by the evaluation form management API.
-- Apply after 043_event_evaluations.sql. Existing versions remain draft/published as recorded.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_event_evaluation_form_version_title = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_evaluation_form_versions'
    AND COLUMN_NAME = 'title'
);
SET @ddl = IF(@has_event_evaluation_form_version_title = 0,
  'ALTER TABLE `event_evaluation_form_versions` ADD COLUMN `title` VARCHAR(255) NOT NULL DEFAULT ''Event Evaluation'' AFTER `version_number`',
  'SELECT 1');
PREPARE event_evaluation_form_version_title_stmt FROM @ddl;
EXECUTE event_evaluation_form_version_title_stmt;
DEALLOCATE PREPARE event_evaluation_form_version_title_stmt;

SET @has_event_evaluation_form_version_description = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_evaluation_form_versions'
    AND COLUMN_NAME = 'description'
);
SET @ddl = IF(@has_event_evaluation_form_version_description = 0,
  'ALTER TABLE `event_evaluation_form_versions` ADD COLUMN `description` TEXT NULL AFTER `title`',
  'SELECT 1');
PREPARE event_evaluation_form_version_description_stmt FROM @ddl;
EXECUTE event_evaluation_form_version_description_stmt;
DEALLOCATE PREPARE event_evaluation_form_version_description_stmt;

SET @has_event_evaluation_question_description = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_evaluation_questions'
    AND COLUMN_NAME = 'question_description'
);
SET @ddl = IF(@has_event_evaluation_question_description = 0,
  'ALTER TABLE `event_evaluation_questions` ADD COLUMN `question_description` TEXT NULL AFTER `question_text`',
  'SELECT 1');
PREPARE event_evaluation_question_description_stmt FROM @ddl;
EXECUTE event_evaluation_question_description_stmt;
DEALLOCATE PREPARE event_evaluation_question_description_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('044_event_evaluation_details');

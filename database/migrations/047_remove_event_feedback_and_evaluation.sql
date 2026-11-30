USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TABLE IF EXISTS `event_evaluation_answer_options`;
DROP TABLE IF EXISTS `event_evaluation_answers`;
DROP TABLE IF EXISTS `event_evaluation_question_options`;
DROP TABLE IF EXISTS `event_evaluation_questions`;
DROP TABLE IF EXISTS `event_feedback`;
DROP TABLE IF EXISTS `event_evaluation_form_versions`;
DROP TABLE IF EXISTS `event_evaluation_forms`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('047_remove_event_feedback_and_evaluation');

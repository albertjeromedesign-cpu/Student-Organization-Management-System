-- Add versioned event evaluation forms while keeping event_feedback as the submission record.
-- Apply after 042_event_feedback.sql. Existing ratings and comments remain in place.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_evaluation_forms` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `created_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_evaluation_form_event` (`event_id`),
  UNIQUE KEY `uq_event_evaluation_form_event_id` (`event_id`, `id`),
  CONSTRAINT `fk_event_evaluation_forms_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_evaluation_forms_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_evaluation_form_versions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `form_id` BIGINT NOT NULL,
  `version_number` INT UNSIGNED NOT NULL,
  `status` ENUM('draft', 'published') NOT NULL DEFAULT 'draft',
  `created_by` BIGINT NULL,
  `published_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `published_at` TIMESTAMP NULL DEFAULT NULL,
  UNIQUE KEY `uq_event_evaluation_form_version_number` (`form_id`, `version_number`),
  UNIQUE KEY `uq_event_evaluation_form_version_id` (`form_id`, `id`),
  INDEX `idx_event_evaluation_form_version_status` (`form_id`, `status`, `version_number`),
  CONSTRAINT `chk_event_evaluation_form_version_number` CHECK (`version_number` > 0),
  CONSTRAINT `chk_event_evaluation_form_version_published` CHECK (
    (`status` = 'draft' AND `published_at` IS NULL)
    OR (`status` = 'published' AND `published_at` IS NOT NULL)
  ),
  CONSTRAINT `fk_event_evaluation_form_versions_form` FOREIGN KEY (`form_id`) REFERENCES `event_evaluation_forms` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_evaluation_form_versions_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_event_evaluation_form_versions_publisher` FOREIGN KEY (`published_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_evaluation_questions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `form_version_id` BIGINT NOT NULL,
  `legacy_field` ENUM('overall_rating', 'written_comment') NULL,
  `question_type` ENUM(
    'star_rating',
    'linear_scale',
    'multiple_choice',
    'checkboxes',
    'short_answer',
    'paragraph',
    'yes_no',
    'dropdown'
  ) NOT NULL,
  `question_text` TEXT NOT NULL,
  `is_required` TINYINT(1) NOT NULL DEFAULT 0,
  `sort_order` INT UNSIGNED NOT NULL,
  `scale_min` INT NULL,
  `scale_max` INT NULL,
  `scale_min_label` VARCHAR(100) NULL,
  `scale_max_label` VARCHAR(100) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_evaluation_question_order` (`form_version_id`, `sort_order`),
  UNIQUE KEY `uq_event_evaluation_question_version_id` (`form_version_id`, `id`),
  UNIQUE KEY `uq_event_evaluation_question_legacy_field` (`form_version_id`, `legacy_field`),
  INDEX `idx_event_evaluation_questions_version` (`form_version_id`),
  CONSTRAINT `chk_event_evaluation_question_required` CHECK (`is_required` IN (0, 1)),
  CONSTRAINT `chk_event_evaluation_question_scale` CHECK (
    (
      `question_type` IN ('star_rating', 'linear_scale')
      AND `scale_min` IS NOT NULL
      AND `scale_max` IS NOT NULL
      AND `scale_max` > `scale_min`
    )
    OR (
      `question_type` NOT IN ('star_rating', 'linear_scale')
      AND `scale_min` IS NULL
      AND `scale_max` IS NULL
      AND `scale_min_label` IS NULL
      AND `scale_max_label` IS NULL
    )
  ),
  CONSTRAINT `chk_event_evaluation_question_legacy_field` CHECK (
    `legacy_field` IS NULL
    OR (`legacy_field` = 'overall_rating' AND `question_type` = 'star_rating')
    OR (`legacy_field` = 'written_comment' AND `question_type` = 'paragraph')
  ),
  CONSTRAINT `fk_event_evaluation_questions_version` FOREIGN KEY (`form_version_id`) REFERENCES `event_evaluation_form_versions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_evaluation_question_options` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `question_id` BIGINT NOT NULL,
  `option_value` VARCHAR(255) NOT NULL,
  `option_label` VARCHAR(255) NOT NULL,
  `sort_order` INT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_evaluation_question_option_value` (`question_id`, `option_value`),
  UNIQUE KEY `uq_event_evaluation_question_option_order` (`question_id`, `sort_order`),
  UNIQUE KEY `uq_event_evaluation_question_option_id` (`question_id`, `id`),
  CONSTRAINT `fk_event_evaluation_question_options_question` FOREIGN KEY (`question_id`) REFERENCES `event_evaluation_questions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_event_feedback_evaluation_form_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND COLUMN_NAME = 'evaluation_form_id'
);
SET @ddl = IF(@has_event_feedback_evaluation_form_id = 0,
  'ALTER TABLE `event_feedback` ADD COLUMN `evaluation_form_id` BIGINT NULL AFTER `user_id`',
  'SELECT 1');
PREPARE event_feedback_evaluation_form_id_stmt FROM @ddl;
EXECUTE event_feedback_evaluation_form_id_stmt;
DEALLOCATE PREPARE event_feedback_evaluation_form_id_stmt;

SET @has_event_feedback_evaluation_form_version_id = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND COLUMN_NAME = 'evaluation_form_version_id'
);
SET @ddl = IF(@has_event_feedback_evaluation_form_version_id = 0,
  'ALTER TABLE `event_feedback` ADD COLUMN `evaluation_form_version_id` BIGINT NULL AFTER `evaluation_form_id`',
  'SELECT 1');
PREPARE event_feedback_evaluation_form_version_id_stmt FROM @ddl;
EXECUTE event_feedback_evaluation_form_version_id_stmt;
DEALLOCATE PREPARE event_feedback_evaluation_form_version_id_stmt;

SET @has_event_feedback_id_version_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND INDEX_NAME = 'uq_event_feedback_id_version'
);
SET @ddl = IF(@has_event_feedback_id_version_index = 0,
  'ALTER TABLE `event_feedback` ADD UNIQUE KEY `uq_event_feedback_id_version` (`id`, `evaluation_form_version_id`)',
  'SELECT 1');
PREPARE event_feedback_id_version_index_stmt FROM @ddl;
EXECUTE event_feedback_id_version_index_stmt;
DEALLOCATE PREPARE event_feedback_id_version_index_stmt;

SET @has_event_feedback_form_version_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND INDEX_NAME = 'idx_event_feedback_form_version'
);
SET @ddl = IF(@has_event_feedback_form_version_index = 0,
  'ALTER TABLE `event_feedback` ADD INDEX `idx_event_feedback_form_version` (`evaluation_form_id`, `evaluation_form_version_id`)',
  'SELECT 1');
PREPARE event_feedback_form_version_index_stmt FROM @ddl;
EXECUTE event_feedback_form_version_index_stmt;
DEALLOCATE PREPARE event_feedback_form_version_index_stmt;

SET @has_event_feedback_evaluation_reference_check = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND CONSTRAINT_NAME = 'chk_event_feedback_evaluation_reference'
    AND CONSTRAINT_TYPE = 'CHECK'
);
SET @ddl = IF(@has_event_feedback_evaluation_reference_check = 0,
  'ALTER TABLE `event_feedback` ADD CONSTRAINT `chk_event_feedback_evaluation_reference` CHECK ((`evaluation_form_id` IS NULL AND `evaluation_form_version_id` IS NULL) OR (`evaluation_form_id` IS NOT NULL AND `evaluation_form_version_id` IS NOT NULL))',
  'SELECT 1');
PREPARE event_feedback_evaluation_reference_check_stmt FROM @ddl;
EXECUTE event_feedback_evaluation_reference_check_stmt;
DEALLOCATE PREPARE event_feedback_evaluation_reference_check_stmt;

SET @has_event_feedback_evaluation_form_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND CONSTRAINT_NAME = 'fk_event_feedback_evaluation_form'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_event_feedback_evaluation_form_fk = 0,
  'ALTER TABLE `event_feedback` ADD CONSTRAINT `fk_event_feedback_evaluation_form` FOREIGN KEY (`event_id`, `evaluation_form_id`) REFERENCES `event_evaluation_forms` (`event_id`, `id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE event_feedback_evaluation_form_fk_stmt FROM @ddl;
EXECUTE event_feedback_evaluation_form_fk_stmt;
DEALLOCATE PREPARE event_feedback_evaluation_form_fk_stmt;

SET @has_event_feedback_evaluation_version_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_feedback'
    AND CONSTRAINT_NAME = 'fk_event_feedback_evaluation_version'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_event_feedback_evaluation_version_fk = 0,
  'ALTER TABLE `event_feedback` ADD CONSTRAINT `fk_event_feedback_evaluation_version` FOREIGN KEY (`evaluation_form_id`, `evaluation_form_version_id`) REFERENCES `event_evaluation_form_versions` (`form_id`, `id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE event_feedback_evaluation_version_fk_stmt FROM @ddl;
EXECUTE event_feedback_evaluation_version_fk_stmt;
DEALLOCATE PREPARE event_feedback_evaluation_version_fk_stmt;

CREATE TABLE IF NOT EXISTS `event_evaluation_answers` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `feedback_id` BIGINT NOT NULL,
  `form_version_id` BIGINT NOT NULL,
  `question_id` BIGINT NOT NULL,
  `answer_text` TEXT NULL,
  `answer_number` DECIMAL(10, 2) NULL,
  `answer_boolean` TINYINT(1) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_evaluation_answer_feedback_question` (`feedback_id`, `question_id`),
  UNIQUE KEY `uq_event_evaluation_answer_id_question` (`id`, `question_id`),
  INDEX `idx_event_evaluation_answers_question` (`question_id`),
  CONSTRAINT `chk_event_evaluation_answer_boolean` CHECK (`answer_boolean` IS NULL OR `answer_boolean` IN (0, 1)),
  CONSTRAINT `chk_event_evaluation_answer_single_value` CHECK (
    (`answer_text` IS NULL OR `answer_number` IS NULL)
    AND (`answer_text` IS NULL OR `answer_boolean` IS NULL)
    AND (`answer_number` IS NULL OR `answer_boolean` IS NULL)
  ),
  CONSTRAINT `fk_event_evaluation_answers_feedback_version`
    FOREIGN KEY (`feedback_id`, `form_version_id`)
    REFERENCES `event_feedback` (`id`, `evaluation_form_version_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_evaluation_answers_question_version`
    FOREIGN KEY (`form_version_id`, `question_id`)
    REFERENCES `event_evaluation_questions` (`form_version_id`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_evaluation_answer_options` (
  `answer_id` BIGINT NOT NULL,
  `question_id` BIGINT NOT NULL,
  `option_id` BIGINT NOT NULL,
  PRIMARY KEY (`answer_id`, `option_id`),
  INDEX `idx_event_evaluation_answer_options_question` (`question_id`, `option_id`),
  CONSTRAINT `fk_event_evaluation_answer_options_answer`
    FOREIGN KEY (`answer_id`, `question_id`)
    REFERENCES `event_evaluation_answers` (`id`, `question_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_evaluation_answer_options_option`
    FOREIGN KEY (`question_id`, `option_id`)
    REFERENCES `event_evaluation_question_options` (`question_id`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Backfill only the form/version references; rating, review_text, and created_at stay untouched.
INSERT IGNORE INTO `event_evaluation_forms` (`event_id`)
SELECT DISTINCT `event_id`
FROM `event_feedback`;

INSERT INTO `event_evaluation_form_versions`
  (`form_id`, `version_number`, `status`, `published_at`)
SELECT form.`id`, 1, 'published', CURRENT_TIMESTAMP
FROM `event_evaluation_forms` form
WHERE EXISTS (
  SELECT 1
  FROM `event_feedback` feedback
  WHERE feedback.`event_id` = form.`event_id`
)
AND NOT EXISTS (
  SELECT 1
  FROM `event_evaluation_form_versions` version
  WHERE version.`form_id` = form.`id`
    AND version.`version_number` = 1
);

INSERT INTO `event_evaluation_questions`
  (`form_version_id`, `legacy_field`, `question_type`, `question_text`, `is_required`, `sort_order`, `scale_min`, `scale_max`)
SELECT version.`id`, 'overall_rating', 'star_rating', 'Overall rating', 1, 1, 1, 5
FROM `event_evaluation_form_versions` version
WHERE version.`version_number` = 1
  AND version.`status` = 'published'
  AND EXISTS (
    SELECT 1
    FROM `event_feedback` feedback
    INNER JOIN `event_evaluation_forms` form ON form.`event_id` = feedback.`event_id`
    WHERE form.`id` = version.`form_id`
  )
  AND NOT EXISTS (
    SELECT 1
    FROM `event_evaluation_questions` question
    WHERE question.`form_version_id` = version.`id`
      AND question.`legacy_field` = 'overall_rating'
  );

INSERT INTO `event_evaluation_questions`
  (`form_version_id`, `legacy_field`, `question_type`, `question_text`, `is_required`, `sort_order`)
SELECT version.`id`, 'written_comment', 'paragraph', 'Written comment', 1, 2
FROM `event_evaluation_form_versions` version
WHERE version.`version_number` = 1
  AND version.`status` = 'published'
  AND EXISTS (
    SELECT 1
    FROM `event_feedback` feedback
    INNER JOIN `event_evaluation_forms` form ON form.`event_id` = feedback.`event_id`
    WHERE form.`id` = version.`form_id`
  )
  AND NOT EXISTS (
    SELECT 1
    FROM `event_evaluation_questions` question
    WHERE question.`form_version_id` = version.`id`
      AND question.`legacy_field` = 'written_comment'
  );

UPDATE `event_feedback` feedback
INNER JOIN `event_evaluation_forms` form ON form.`event_id` = feedback.`event_id`
INNER JOIN `event_evaluation_form_versions` version
  ON version.`form_id` = form.`id`
 AND version.`version_number` = 1
 AND version.`status` = 'published'
SET feedback.`evaluation_form_id` = COALESCE(feedback.`evaluation_form_id`, form.`id`),
    feedback.`evaluation_form_version_id` = COALESCE(feedback.`evaluation_form_version_id`, version.`id`)
WHERE feedback.`evaluation_form_id` IS NULL
   OR feedback.`evaluation_form_version_id` IS NULL;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('043_event_evaluations');

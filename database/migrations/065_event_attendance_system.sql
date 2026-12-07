-- Add session-based event attendance while retaining all legacy attendance rows.

SET @has_events_attendance_enabled = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME = 'attendance_enabled'
);
SET @ddl = IF(@has_events_attendance_enabled = 0,
  'ALTER TABLE `events` ADD COLUMN `attendance_enabled` TINYINT(1) NOT NULL DEFAULT 0 AFTER `registration_required`',
  'SELECT 1');
PREPARE events_attendance_enabled_stmt FROM @ddl;
EXECUTE events_attendance_enabled_stmt;
DEALLOCATE PREPARE events_attendance_enabled_stmt;

SET @has_events_attendance_frequency = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND COLUMN_NAME = 'attendance_frequency'
);
SET @ddl = IF(@has_events_attendance_frequency = 0,
  'ALTER TABLE `events` ADD COLUMN `attendance_frequency` ENUM(''once_per_event'', ''once_per_day'', ''multiple_per_day'') NOT NULL DEFAULT ''once_per_event'' AFTER `attendance_enabled`',
  'SELECT 1');
PREPARE events_attendance_frequency_stmt FROM @ddl;
EXECUTE events_attendance_frequency_stmt;
DEALLOCATE PREPARE events_attendance_frequency_stmt;

CREATE TABLE IF NOT EXISTS `event_attendance_sessions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `session_key` VARCHAR(40) NOT NULL,
  `session_type` ENUM('event', 'day', 'am', 'pm') NOT NULL,
  `session_date` DATE NULL,
  `scheduled_start_at` DATETIME NOT NULL,
  `scheduled_end_at` DATETIME NOT NULL,
  `status` ENUM('not_started', 'open', 'closed') NOT NULL DEFAULT 'not_started',
  `is_legacy_import` TINYINT(1) NOT NULL DEFAULT 0,
  `opened_at` DATETIME NULL,
  `opened_by_user_id` BIGINT NULL,
  `closed_at` DATETIME NULL,
  `closed_by_user_id` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_attendance_session_key` (`event_id`, `session_key`),
  INDEX `idx_event_attendance_sessions_date` (`event_id`, `session_date`, `status`),
  CONSTRAINT `fk_event_attendance_sessions_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_attendance_sessions_opened_by` FOREIGN KEY (`opened_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_event_attendance_sessions_closed_by` FOREIGN KEY (`closed_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_attendance_qr_tokens` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `session_id` BIGINT NOT NULL,
  `token_hash` CHAR(64) NOT NULL,
  `created_by_user_id` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` DATETIME NULL,
  `revoked_at` DATETIME NULL,
  `revoked_by_user_id` BIGINT NULL,
  UNIQUE KEY `uq_event_attendance_qr_token_hash` (`token_hash`),
  INDEX `idx_event_attendance_qr_tokens_session` (`session_id`, `revoked_at`, `expires_at`),
  CONSTRAINT `fk_event_attendance_qr_tokens_session` FOREIGN KEY (`session_id`) REFERENCES `event_attendance_sessions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_attendance_qr_tokens_created_by` FOREIGN KEY (`created_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_event_attendance_qr_tokens_revoked_by` FOREIGN KEY (`revoked_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_attendance_records` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `session_id` BIGINT NOT NULL,
  `user_id` BIGINT NULL,
  `legacy_attendance_id` BIGINT NULL,
  `attendance_status` ENUM('present', 'absent', 'excused') NOT NULL DEFAULT 'present',
  `checked_in_at` DATETIME NULL,
  `checked_in_by_user_id` BIGINT NULL,
  `check_in_method` ENUM('self_qr', 'staff_scanner', 'legacy') NOT NULL DEFAULT 'self_qr',
  `student_id_snapshot` VARCHAR(50) NULL,
  `first_name_snapshot` VARCHAR(100) NULL,
  `middle_name_snapshot` VARCHAR(100) NULL,
  `last_name_snapshot` VARCHAR(100) NULL,
  `email_snapshot` VARCHAR(255) NULL,
  `department_name_snapshot` VARCHAR(255) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_attendance_record_session_user` (`session_id`, `user_id`),
  UNIQUE KEY `uq_event_attendance_record_legacy` (`legacy_attendance_id`),
  INDEX `idx_event_attendance_records_status` (`session_id`, `attendance_status`, `checked_in_at`),
  INDEX `idx_event_attendance_records_user` (`user_id`, `checked_in_at`),
  CONSTRAINT `fk_event_attendance_records_session` FOREIGN KEY (`session_id`) REFERENCES `event_attendance_sessions` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_attendance_records_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_event_attendance_records_checked_in_by` FOREIGN KEY (`checked_in_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE `events` e
SET e.`attendance_enabled` = 1,
    e.`attendance_frequency` = 'once_per_event'
WHERE EXISTS (
  SELECT 1 FROM `event_attendance` legacy
  WHERE legacy.`event_id` = e.`id`
)
AND NOT EXISTS (
  SELECT 1 FROM `event_attendance_sessions` existing_session
  WHERE existing_session.`event_id` = e.`id`
    AND existing_session.`session_key` = 'legacy-event'
);

INSERT IGNORE INTO `event_attendance_sessions`
  (`event_id`, `session_key`, `session_type`, `session_date`,
   `scheduled_start_at`, `scheduled_end_at`, `status`, `is_legacy_import`)
SELECT
  e.`id`,
  'legacy-event',
  'event',
  DATE(COALESCE(e.`start_at`, MIN(legacy.`checked_in_at`), MIN(legacy.`created_at`))),
  COALESCE(e.`start_at`, MIN(legacy.`checked_in_at`), MIN(legacy.`created_at`)),
  GREATEST(
    COALESCE(e.`end_at`, MAX(legacy.`checked_in_at`), MAX(legacy.`created_at`)),
    COALESCE(e.`start_at`, MIN(legacy.`checked_in_at`), MIN(legacy.`created_at`))
  ),
  'closed',
  1
FROM `events` e
INNER JOIN `event_attendance` legacy ON legacy.`event_id` = e.`id`
GROUP BY e.`id`, e.`start_at`, e.`end_at`;

INSERT IGNORE INTO `event_attendance_records`
  (`session_id`, `user_id`, `legacy_attendance_id`, `attendance_status`,
   `checked_in_at`, `checked_in_by_user_id`, `check_in_method`,
   `student_id_snapshot`, `first_name_snapshot`, `middle_name_snapshot`,
   `last_name_snapshot`, `email_snapshot`, `department_name_snapshot`,
   `created_at`, `updated_at`)
SELECT
  session.`id`,
  legacy.`user_id`,
  legacy.`id`,
  legacy.`attendance_status`,
  legacy.`checked_in_at`,
  legacy.`verified_by`,
  'legacy',
  attendee.`student_id`,
  attendee.`first_name`,
  attendee.`middle_name`,
  attendee.`last_name`,
  attendee.`email`,
  department.`name`,
  legacy.`created_at`,
  legacy.`updated_at`
FROM `event_attendance` legacy
INNER JOIN `event_attendance_sessions` session
  ON session.`event_id` = legacy.`event_id`
  AND session.`session_key` = 'legacy-event'
LEFT JOIN `users` attendee ON attendee.`id` = legacy.`user_id`
LEFT JOIN `organizations` department ON department.`id` = attendee.`college_department_id`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('065_event_attendance_system');

CREATE TABLE IF NOT EXISTS `account_recovery_requests` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `recovery_reference` VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `student_number_snapshot` VARCHAR(50) NOT NULL,
  `status` ENUM('pending_verification', 'approved', 'rejected', 'completed') NOT NULL DEFAULT 'pending_verification',
  `open_student_number` VARCHAR(50)
    GENERATED ALWAYS AS (
      CASE WHEN `status` IN ('pending_verification', 'approved') THEN `student_number_snapshot` ELSE NULL END
    ) STORED,
  `requester_name` VARCHAR(255) NOT NULL,
  `submitted_email` VARCHAR(255) NOT NULL,
  `request_reason` TEXT NOT NULL,
  `user_id` BIGINT NULL,
  `verification_method` VARCHAR(48) NULL,
  `verified_by_user_id` BIGINT NULL,
  `verified_at` DATETIME NULL,
  `approved_at` DATETIME NULL,
  `authorization_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  `authorization_expires_at` DATETIME NULL,
  `authorization_used_at` DATETIME NULL,
  `issued_by_user_id` BIGINT NULL,
  `issued_at` DATETIME NULL,
  `reviewed_by_user_id` BIGINT NULL,
  `reviewed_at` DATETIME NULL,
  `rejection_reason` VARCHAR(1000) NULL,
  `completed_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_account_recovery_reference` (`recovery_reference`),
  UNIQUE KEY `uq_account_recovery_open_student` (`open_student_number`),
  UNIQUE KEY `uq_account_recovery_authorization_hash` (`authorization_hash`),
  INDEX `idx_account_recovery_status_created` (`status`, `created_at`),
  INDEX `idx_account_recovery_user_status` (`user_id`, `status`),
  INDEX `idx_account_recovery_student_reference` (`student_number_snapshot`, `recovery_reference`),
  CONSTRAINT `fk_account_recovery_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_account_recovery_verified_by`
    FOREIGN KEY (`verified_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_account_recovery_issued_by`
    FOREIGN KEY (`issued_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_account_recovery_reviewed_by`
    FOREIGN KEY (`reviewed_by_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('070_ictu_assisted_account_recovery');

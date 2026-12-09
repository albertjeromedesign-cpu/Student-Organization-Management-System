-- CSPC ORBIT database setup (Phase 3: Student Portal)
-- Run once with a MySQL account that has permissions to create databases and tables:
--   mysql -u <your_user> -p < database/schema.sql
-- In Windows PowerShell from the project root:
--   Get-Content .\database\schema.sql | mysql -u <your_user> -p

CREATE DATABASE IF NOT EXISTS cspc_orbit
CHARACTER SET utf8mb4
COLLATE utf8mb4_unicode_ci;

USE cspc_orbit;

-- 1. Sessions table for persistent session storage (express-mysql-session)
CREATE TABLE IF NOT EXISTS `sessions` (
  `session_id` VARCHAR(128) COLLATE utf8mb4_bin NOT NULL,
  `expires` INT(11) UNSIGNED NOT NULL,
  `data` MEDIUMTEXT COLLATE utf8mb4_bin,
  PRIMARY KEY (`session_id`),
  INDEX `idx_sessions_expires` (`expires`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Users table (registered student and administrator accounts)
CREATE TABLE IF NOT EXISTS `users` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `student_id` VARCHAR(50) NULL UNIQUE,
  `username` VARCHAR(80) NULL,
  `first_name` VARCHAR(100) NOT NULL,
  `middle_name` VARCHAR(100) NULL,
  `last_name` VARCHAR(100) NOT NULL,
  `email` VARCHAR(255) NOT NULL UNIQUE,
  `google_subject` VARCHAR(255) NULL,
  `google_profile_photo_url` TEXT NULL,
  `password_hash` VARCHAR(255) NOT NULL,
  `account_status` ENUM('active', 'pending', 'suspended', 'deleted') NOT NULL DEFAULT 'active',
  `profile_photo_path` VARCHAR(80) NULL,
  `college_department_id` INT NULL,
  `email_verified_at` TIMESTAMP NULL DEFAULT NULL,
  `last_login_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_users_username` (`username`),
  UNIQUE KEY `uq_users_google_subject` (`google_subject`),
  INDEX `idx_users_college_department` (`college_department_id`),
  INDEX `idx_users_status` (`account_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Password reset secrets are stored only as SHA-256 token hashes.
CREATE TABLE IF NOT EXISTS `password_reset_tokens` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` BIGINT NOT NULL,
  `token_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `used_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_password_reset_tokens_hash` (`token_hash`),
  INDEX `idx_password_reset_tokens_user_status` (`user_id`, `used_at`, `expires_at`),
  CONSTRAINT `fk_password_reset_tokens_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ICTU-assisted recovery stores references and hashed one-time authorizations only.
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

-- 3. Roles catalog table
CREATE TABLE IF NOT EXISTS `roles` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(50) NOT NULL UNIQUE,
  `description` VARCHAR(255) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `roles` (`name`, `description`) VALUES
  ('student', 'Student member of the CSPC campus community'),
  ('organization_member', 'Active member of a recognized student organization'),
  ('system_admin', 'System administrator responsible for platform management');

-- 4. User roles many-to-many relationship table
CREATE TABLE IF NOT EXISTS `user_roles` (
  `user_id` BIGINT NOT NULL,
  `role_id` INT NOT NULL,
  `assigned_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `assigned_by` BIGINT NULL,
  PRIMARY KEY (`user_id`, `role_id`),
  CONSTRAINT `fk_user_roles_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_roles_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_user_roles_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Organizations table
CREATE TABLE IF NOT EXISTS `organizations` (
  `id` INT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `contact_email` VARCHAR(254) NULL,
  `contact_phone` VARCHAR(40) NULL,
  `website_url` VARCHAR(2048) NULL,
  `address` VARCHAR(500) NULL,
  `logo_path` VARCHAR(500) NULL,
  `cover_path` VARCHAR(500) NULL,
  `membership_applications_open` TINYINT(1) NOT NULL DEFAULT 1,
  `is_college_department` TINYINT(1) NOT NULL DEFAULT 0,
  `join_eligibility` ENUM('all_students', 'department_only') NOT NULL DEFAULT 'all_students',
  `join_department_id` INT NULL,
  `organization_status` ENUM('active', 'inactive', 'pending') NOT NULL DEFAULT 'active',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_orgs_status` (`organization_status`),
  INDEX `idx_organizations_college_department_status` (`is_college_department`, `organization_status`),
  INDEX `idx_organizations_join_department_id` (`join_department_id`),
  CONSTRAINT `fk_organizations_join_department`
    FOREIGN KEY (`join_department_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_users_college_department_column = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'college_department_id'
);
SET @ddl = IF(@has_users_college_department_column = 0,
  'ALTER TABLE `users` ADD COLUMN `college_department_id` INT NULL AFTER `account_status`',
  'SELECT 1');
PREPARE users_college_department_column_stmt FROM @ddl;
EXECUTE users_college_department_column_stmt;
DEALLOCATE PREPARE users_college_department_column_stmt;

SET @has_users_college_department_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND INDEX_NAME = 'idx_users_college_department'
);
SET @ddl = IF(@has_users_college_department_index = 0,
  'CREATE INDEX `idx_users_college_department` ON `users` (`college_department_id`)',
  'SELECT 1');
PREPARE users_college_department_index_stmt FROM @ddl;
EXECUTE users_college_department_index_stmt;
DEALLOCATE PREPARE users_college_department_index_stmt;

SET @has_users_college_department_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND CONSTRAINT_NAME = 'fk_users_college_department'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_users_college_department_fk = 0,
  'ALTER TABLE `users` ADD CONSTRAINT `fk_users_college_department` FOREIGN KEY (`college_department_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE users_college_department_fk_stmt FROM @ddl;
EXECUTE users_college_department_fk_stmt;
DEALLOCATE PREPARE users_college_department_fk_stmt;

-- 6. Organization members table (connects users to organizations with roles & status)
CREATE TABLE IF NOT EXISTS `organization_members` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `membership_role` ENUM('member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser') NOT NULL DEFAULT 'member',
  `position_title` VARCHAR(100) NULL,
  `membership_status` ENUM('pending', 'active', 'rejected', 'inactive') NOT NULL DEFAULT 'active',
  `academic_year_deactivated_id` BIGINT NULL,
  `joined_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_member` (`organization_id`, `user_id`),
  UNIQUE KEY `uq_org_member_scope` (`id`, `organization_id`, `user_id`),
  UNIQUE KEY `uq_org_member_position` (`organization_id`, `position_title`),
  INDEX `idx_org_members_user` (`user_id`),
  INDEX `idx_org_members_status` (`membership_status`),
  CONSTRAINT `fk_org_members_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_members_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_follows` (
  `organization_id` INT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`organization_id`, `user_id`),
  INDEX `idx_organization_follows_user` (`user_id`, `organization_id`),
  CONSTRAINT `fk_organization_follows_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_organization_follows_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Organization member directories are explicitly maintained per academic year.
CREATE TABLE IF NOT EXISTS `organization_academic_years` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(20) NOT NULL,
  `start_year` SMALLINT UNSIGNED NOT NULL,
  `end_year` SMALLINT UNSIGNED NOT NULL,
  `created_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_academic_year_name` (`name`),
  UNIQUE KEY `uq_organization_academic_year_range` (`start_year`, `end_year`),
  CONSTRAINT `chk_organization_academic_year_range` CHECK (`end_year` = `start_year` + 1),
  CONSTRAINT `fk_organization_academic_year_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_catalog` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `display_name` VARCHAR(20) NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 0,
  `active_organization_id` INT GENERATED ALWAYS AS
    (CASE WHEN `is_active` = 1 THEN `organization_id` ELSE NULL END) STORED,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_year_catalog_scope` (`organization_id`, `academic_year_id`),
  UNIQUE KEY `uq_organization_year_catalog_one_active` (`active_organization_id`),
  CONSTRAINT `fk_organization_year_catalog_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_year_catalog_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_year_catalog_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_organization_year_catalog_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_position_templates` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `title` VARCHAR(100) NOT NULL,
  `sort_order` INT UNSIGNED NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_position_template_title` (`organization_id`, `title`),
  INDEX `idx_org_position_template_order` (`organization_id`, `is_active`, `sort_order`),
  CONSTRAINT `fk_org_position_template_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_positions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `title` VARCHAR(100) NOT NULL,
  `membership_role` ENUM('member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser') NULL DEFAULT NULL,
  `sort_order` INT UNSIGNED NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_year_position_title` (`organization_id`, `academic_year_id`, `title`),
  UNIQUE KEY `uq_org_year_position_scope` (`id`, `organization_id`, `academic_year_id`),
  INDEX `idx_org_year_positions_order` (`organization_id`, `academic_year_id`, `is_active`, `sort_order`),
  CONSTRAINT `fk_org_year_position_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_position_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_members` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `user_id` BIGINT NULL,
  `position_id` BIGINT NULL,
  `display_order` INT NOT NULL DEFAULT 0,
  `profile_image_path` VARCHAR(500) NULL,
  `is_listed` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_year_member` (`organization_id`, `academic_year_id`, `user_id`),
  UNIQUE KEY `uq_org_year_member_scope` (`id`, `organization_id`, `academic_year_id`, `user_id`),
  INDEX `idx_org_year_members_sort` (`organization_id`, `academic_year_id`, `position_id`),
  INDEX `idx_org_year_members_display_order` (`organization_id`, `academic_year_id`, `display_order`),
  CONSTRAINT `fk_org_year_member_position_scope`
    FOREIGN KEY (`position_id`, `organization_id`, `academic_year_id`)
    REFERENCES `organization_year_positions` (`id`, `organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_year_member_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_year_member_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_year_member_assignment_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `prior_assignment_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `user_id` BIGINT NULL,
  `member_name` VARCHAR(255) NULL,
  `position_id` BIGINT NULL,
  `position_title` VARCHAR(100) NULL,
  `change_type` ENUM('reassigned', 'unassigned') NOT NULL,
  `changed_by` BIGINT NULL,
  `changed_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_org_year_assignment_history` (`organization_id`, `academic_year_id`, `prior_assignment_id`),
  CONSTRAINT `fk_org_year_assignment_history_org`
    FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_assignment_history_year`
    FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_assignment_history_actor`
    FOREIGN KEY (`changed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_president_authorities` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `membership_id` BIGINT NOT NULL,
  `assignment_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `designated_by` BIGINT NOT NULL,
  `designated_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `ended_at` DATETIME NULL,
  `revoked_at` DATETIME NULL,
  `revoked_by` BIGINT NULL,
  `replacement_reason` VARCHAR(255) NULL,
  `active_organization_id` INT GENERATED ALWAYS AS
    (CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `organization_id` ELSE NULL END) STORED,
  `active_academic_year_id` BIGINT GENERATED ALWAYS AS
    (CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `academic_year_id` ELSE NULL END) STORED,
  UNIQUE KEY `uq_org_president_authority_active_scope`
    (`active_organization_id`, `active_academic_year_id`),
  INDEX `idx_org_president_authority_history`
    (`organization_id`, `academic_year_id`, `designated_at`, `ended_at`, `revoked_at`),
  INDEX `idx_org_president_authority_user` (`organization_id`, `user_id`, `academic_year_id`),
  CONSTRAINT `fk_org_president_authority_org`
    FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_year`
    FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_membership_scope`
    FOREIGN KEY (`membership_id`, `organization_id`, `user_id`)
    REFERENCES `organization_members` (`id`, `organization_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_assignment_scope`
    FOREIGN KEY (`assignment_id`, `organization_id`, `academic_year_id`, `user_id`)
    REFERENCES `organization_year_members`
    (`id`, `organization_id`, `academic_year_id`, `user_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_designated_by`
    FOREIGN KEY (`designated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_president_authority_revoked_by`
    FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TRIGGER IF EXISTS `tr_org_president_authority_insert_eligibility`;
DELIMITER $$
CREATE TRIGGER `tr_org_president_authority_insert_eligibility`
BEFORE INSERT ON `organization_president_authorities`
FOR EACH ROW
BEGIN
  DECLARE eligible_count INT DEFAULT 0;
  IF NEW.ended_at IS NOT NULL OR NEW.revoked_at IS NOT NULL
    OR NEW.revoked_by IS NOT NULL OR NEW.replacement_reason IS NOT NULL THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'A new President Authority designation must start active.';
  END IF;
  IF NEW.designated_by IS NULL THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'A President Authority designation requires a System Admin actor.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM `users` actor
    INNER JOIN `user_roles` ur ON ur.user_id = actor.id
    INNER JOIN `roles` r ON r.id = ur.role_id AND r.name = 'system_admin'
    WHERE actor.id = NEW.designated_by AND actor.account_status = 'active'
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'President Authority must be designated by an active System Admin.';
  END IF;
  SELECT COUNT(*) INTO eligible_count
  FROM `organization_members` om
  INNER JOIN `organizations` o
    ON o.id = om.organization_id AND o.organization_status = 'active'
  INNER JOIN `users` u
    ON u.id = om.user_id AND u.account_status = 'active'
  INNER JOIN `organization_year_members` ym
    ON ym.organization_id = om.organization_id
   AND ym.user_id = om.user_id
   AND ym.id = NEW.assignment_id
   AND ym.academic_year_id = NEW.academic_year_id
  INNER JOIN `organization_year_positions` yp
    ON yp.id = ym.position_id
   AND yp.organization_id = ym.organization_id
   AND yp.academic_year_id = ym.academic_year_id
   AND yp.is_active = 1
  INNER JOIN `organization_year_catalog` yc
    ON yc.organization_id = ym.organization_id
   AND yc.academic_year_id = ym.academic_year_id
  WHERE om.id = NEW.membership_id
    AND om.organization_id = NEW.organization_id
    AND om.user_id = NEW.user_id
    AND om.membership_status = 'active'
    AND ym.position_id IS NOT NULL;
  IF eligible_count <> 1 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'President Authority requires an active membership and valid academic-year assignment.';
  END IF;
END$$
DELIMITER ;

DROP TRIGGER IF EXISTS `tr_org_president_authority_update_lifecycle`;
DELIMITER $$
CREATE TRIGGER `tr_org_president_authority_update_lifecycle`
BEFORE UPDATE ON `organization_president_authorities`
FOR EACH ROW
BEGIN
  IF NOT (NEW.id <=> OLD.id)
    OR NOT (NEW.organization_id <=> OLD.organization_id)
    OR NOT (NEW.academic_year_id <=> OLD.academic_year_id)
    OR NOT (NEW.membership_id <=> OLD.membership_id)
    OR NOT (NEW.assignment_id <=> OLD.assignment_id)
    OR NOT (NEW.user_id <=> OLD.user_id)
    OR NOT (NEW.designated_by <=> OLD.designated_by)
    OR NOT (NEW.designated_at <=> OLD.designated_at)
  THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'President Authority identity and original audit fields are immutable.';
  END IF;

  IF OLD.ended_at IS NOT NULL OR OLD.revoked_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Ended or revoked President Authority records cannot be modified.';
  END IF;

  IF NEW.ended_at IS NOT NULL AND NEW.revoked_at IS NOT NULL THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'President Authority cannot be both ended and revoked.';
  END IF;

  IF NEW.ended_at IS NOT NULL THEN
    IF NEW.ended_at < OLD.designated_at THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'President Authority ended_at cannot be earlier than designated_at.';
    END IF;
    IF NEW.revoked_by IS NOT NULL OR NEW.replacement_reason IS NOT NULL THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'Normal term completion cannot contain revocation fields.';
    END IF;
  END IF;

  IF NEW.revoked_at IS NOT NULL THEN
    IF NEW.ended_at IS NOT NULL THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'President Authority cannot be both ended and revoked.';
    END IF;
    IF NEW.revoked_at < OLD.designated_at THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'President Authority revoked_at cannot be earlier than designated_at.';
    END IF;
    IF NEW.revoked_by IS NULL THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'Early revocation requires a revoked_by System Admin.';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM `users` actor
      INNER JOIN `user_roles` ur ON ur.user_id = actor.id
      INNER JOIN `roles` r ON r.id = ur.role_id AND r.name = 'system_admin'
      WHERE actor.id = NEW.revoked_by AND actor.account_status = 'active'
    ) THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'President Authority must be revoked by an active System Admin.';
    END IF;
  ELSE
    IF NEW.revoked_by IS NOT NULL THEN
      SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'An active President Authority cannot retain revoked_by.';
    END IF;
  END IF;

  IF NEW.ended_at IS NULL AND NEW.revoked_at IS NULL
    AND NEW.replacement_reason IS NOT NULL THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Replacement reason is only valid during early revocation.';
  END IF;
END$$
DELIMITER ;

-- 6b. User permissions table for granular admin and role-based controls
CREATE TABLE IF NOT EXISTS `user_permissions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` BIGINT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `granted_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_user_permission` (`user_id`, `permission_key`),
  INDEX `idx_user_permissions_key` (`permission_key`),
  CONSTRAINT `fk_user_permissions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_permissions_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_permission_grants` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `effect` ENUM('allow', 'deny') NOT NULL,
  `expires_at` DATETIME NULL,
  `granted_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_by` BIGINT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_permission_effect` (`organization_id`, `permission_key`, `effect`),
  INDEX `idx_org_permission_grants_org_key_expiry` (`organization_id`, `permission_key`, `expires_at`),
  CONSTRAINT `fk_org_permission_grants_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_org_permission_grants_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_permission_grants_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_member_permission_overrides` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `membership_id` BIGINT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `effect` ENUM('allow', 'deny') NOT NULL,
  `expires_at` DATETIME NULL,
  `granted_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_member_permission_override` (`membership_id`, `permission_key`),
  INDEX `idx_member_permission_override_expiry` (`membership_id`, `permission_key`, `expires_at`),
  CONSTRAINT `fk_member_permission_override_membership`
    FOREIGN KEY (`membership_id`) REFERENCES `organization_members` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_member_permission_override_grantor`
    FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_member_permission_override_updater`
    FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Audit logs table (security and authorization events)
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `actor_user_id` BIGINT NULL,
  `action` VARCHAR(100) NOT NULL,
  `target_type` VARCHAR(50) NULL,
  `target_id` VARCHAR(50) NULL,
  `details` JSON NULL,
  `ip_address` VARCHAR(45) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_audit_actor` (`actor_user_id`),
  INDEX `idx_audit_action` (`action`),
  INDEX `idx_audit_created` (`created_at`),
  CONSTRAINT `fk_audit_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Organization meeting minutes; change history is appended to audit_logs.
CREATE TABLE IF NOT EXISTS `organization_meeting_minutes` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NULL,
  `created_by` BIGINT NULL,
  `title` VARCHAR(255) NOT NULL,
  `meeting_date` DATE NOT NULL,
  `content` TEXT NOT NULL,
  `document_path` VARCHAR(500) NULL,
  `original_filename` VARCHAR(255) NULL,
  `mime_type` VARCHAR(127) NULL,
  `file_size` BIGINT UNSIGNED NULL,
  `correction_of_id` BIGINT NULL,
  `correction_reason` VARCHAR(2000) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_minutes_org_date` (`organization_id`, `meeting_date`),
  INDEX `idx_org_minutes_org_year_date` (`organization_id`, `academic_year_id`, `meeting_date`),
  INDEX `idx_org_minutes_correction` (`correction_of_id`),
  CONSTRAINT `fk_org_minutes_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_minutes_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_minutes_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_minutes_corrected_record` FOREIGN KEY (`correction_of_id`) REFERENCES `organization_meeting_minutes` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Phase 3: Student Portal Schema Extensions
-- ============================================================================

-- 8. Events table (campus activities published for student discovery)
CREATE TABLE IF NOT EXISTS `events` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NULL,
  `created_by` BIGINT NULL,
  `deleted_at` TIMESTAMP NULL DEFAULT NULL,
  `title` VARCHAR(255) NULL,
  `slug` VARCHAR(255) NOT NULL UNIQUE,
  `summary` VARCHAR(500) NULL,
  `description` TEXT NULL,
  `poster_path` VARCHAR(500) NULL,
  `location` VARCHAR(255) NULL,
  `category` VARCHAR(100) NOT NULL DEFAULT 'General',
  `start_at` TIMESTAMP NULL DEFAULT NULL,
  `end_at` TIMESTAMP NULL DEFAULT NULL,
  `registration_opens_at` TIMESTAMP NULL DEFAULT NULL,
  `registration_closes_at` TIMESTAMP NULL DEFAULT NULL,
  `capacity` INT NULL DEFAULT NULL,
  `waitlist_enabled` TINYINT(1) NOT NULL DEFAULT 1,
  `registration_required` TINYINT(1) NOT NULL DEFAULT 1,
  `attendance_enabled` TINYINT(1) NOT NULL DEFAULT 0,
  `attendance_frequency` ENUM('once_per_event', 'once_per_day', 'multiple_per_day') NOT NULL DEFAULT 'once_per_event',
  `status` ENUM('draft', 'published', 'cancelled', 'completed') NOT NULL DEFAULT 'draft',
  `published_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_events_status` (`status`),
  INDEX `idx_events_published_at` (`published_at`),
  INDEX `idx_events_start_at` (`start_at`),
  INDEX `idx_events_org` (`organization_id`),
  INDEX `idx_events_org_year` (`organization_id`, `academic_year_id`, `deleted_at`),
  UNIQUE KEY `uq_events_id_org` (`id`, `organization_id`),
  INDEX `idx_events_category` (`category`),
  CONSTRAINT `fk_events_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_events_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_events_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_collaborators` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_collaborator` (`event_id`, `organization_id`),
  INDEX `idx_event_collaborators_org` (`organization_id`, `event_id`),
  CONSTRAINT `fk_event_collaborators_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_collaborators_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_review_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action` VARCHAR(50) NOT NULL,
  `comment` VARCHAR(1000) NULL,
  `previous_status` VARCHAR(40) NULL,
  `new_status` VARCHAR(40) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_event_review_history_org` (`organization_id`, `event_id`, `created_at`),
  CONSTRAINT `fk_event_review_history_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_review_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_review_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Event registrations table (records and waitlists for events)
CREATE TABLE IF NOT EXISTS `event_registrations` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `status` ENUM('registered', 'waitlisted', 'cancelled') NOT NULL DEFAULT 'registered',
  `registered_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `cancelled_at` TIMESTAMP NULL DEFAULT NULL,
  `waitlist_position` INT NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_user` (`event_id`, `user_id`),
  INDEX `idx_event_reg_user` (`user_id`),
  INDEX `idx_event_reg_status` (`status`),
  INDEX `idx_event_reg_event_status` (`event_id`, `status`),
  INDEX `idx_event_reg_waitlist_pos` (`waitlist_position`),
  CONSTRAINT `fk_event_reg_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_reg_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_interests` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_interests_event_user` (`event_id`, `user_id`),
  INDEX `idx_event_interests_user` (`user_id`),
  CONSTRAINT `fk_event_interests_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_interests_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. Membership applications table (requests to join organizations)
CREATE TABLE IF NOT EXISTS `membership_applications` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `user_id` BIGINT NULL,
  `message` TEXT NULL,
  `status` ENUM('pending', 'approved', 'rejected', 'withdrawn') NOT NULL DEFAULT 'pending',
  `submitted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `reviewed_at` TIMESTAMP NULL DEFAULT NULL,
  `reviewed_by` BIGINT NULL,
  `review_note` TEXT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_mem_app_org_user` (`organization_id`, `user_id`, `status`),
  INDEX `idx_mem_app_user` (`user_id`),
  INDEX `idx_mem_app_status` (`status`),
  CONSTRAINT `fk_mem_app_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_mem_app_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_mem_app_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. Notifications table (student user notifications)
CREATE TABLE IF NOT EXISTS `notifications` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` BIGINT NOT NULL,
  `type` VARCHAR(50) NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `message` TEXT NOT NULL,
  `target_type` VARCHAR(50) NULL,
  `target_id` VARCHAR(50) NULL,
  `destination_path` VARCHAR(500) NULL,
  `dedupe_key` VARCHAR(191) NULL,
  `read_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_notifications_dedupe_key` (`dedupe_key`),
  INDEX `idx_notifications_user` (`user_id`),
  INDEX `idx_notifications_user_read_created` (`user_id`, `read_at`, `created_at`),
  INDEX `idx_notifications_read` (`read_at`),
  INDEX `idx_notifications_created` (`created_at`),
  CONSTRAINT `fk_notifications_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. Event attendance table (official verified participation records)
CREATE TABLE IF NOT EXISTS `event_attendance` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `user_id` BIGINT NULL,
  `attendance_status` ENUM('present', 'absent', 'excused') NOT NULL DEFAULT 'present',
  `checked_in_at` TIMESTAMP NULL DEFAULT NULL,
  `verified_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_attendance` (`event_id`, `user_id`),
  INDEX `idx_attendance_user` (`user_id`),
  INDEX `idx_attendance_status` (`attendance_status`),
  CONSTRAINT `fk_attendance_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_attendance_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_attendance_verifier` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
  `qr_data_ciphertext` MEDIUMBLOB NULL,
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

-- ============================================================================
-- Phase 4: Organization Workspace
-- Existing databases can apply database/migrations/004_organization_workspace.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_documents` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NULL,
  `uploaded_by` BIGINT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `stored_filename` VARCHAR(255) NOT NULL UNIQUE,
  `mime_type` VARCHAR(100) NOT NULL,
  `file_size` INT UNSIGNED NOT NULL,
  `visibility` ENUM('organization', 'leadership') NOT NULL DEFAULT 'organization',
  `category` VARCHAR(32) NULL,
  `description` VARCHAR(1000) NULL,
  `archived_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_documents_org` (`organization_id`, `archived_at`, `created_at`),
  INDEX `idx_org_documents_org_year` (`organization_id`, `academic_year_id`, `archived_at`),
  INDEX `idx_org_documents_public_category` (`organization_id`, `category`, `visibility`, `archived_at`),
  UNIQUE KEY `uq_org_documents_id_org` (`id`, `organization_id`),
  CONSTRAINT `fk_org_documents_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_documents_year_scope` FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_documents_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('056_historical_resource_academic_years');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('057_member_permission_overrides');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('058_organization_year_assignment_history');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('059_organization_active_academic_year');

CREATE TABLE IF NOT EXISTS `event_approved_proposal_documents` (
  `event_id` BIGINT NOT NULL PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `document_id` BIGINT NOT NULL,
  `linked_by` BIGINT NULL,
  `linked_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_event_proposal_document_document` (`document_id`, `organization_id`),
  CONSTRAINT `fk_event_proposal_document_event`
    FOREIGN KEY (`event_id`, `organization_id`) REFERENCES `events` (`id`, `organization_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_proposal_document_document`
    FOREIGN KEY (`document_id`, `organization_id`) REFERENCES `organization_documents` (`id`, `organization_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_proposal_document_actor`
    FOREIGN KEY (`linked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('004_organization_workspace');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('005_ssc_governance');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('013_staged_event_proposal_approvals');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('016_functional_notifications');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('029_organization_task_completion_history');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('030_organization_task_reviewer_priority');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('033_organization_year_directories');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('042_event_feedback');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('045_event_interest_and_registration_requirement');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('047_remove_event_feedback_and_evaluation');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('048_remove_event_publication_review');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('049_remove_proposal_workflow_schema');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('050_remove_activity_planning_permissions');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('051_remove_organization_tasks');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('052_organization_join_eligibility');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('053_remove_organization_type');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('054_remove_organization_code');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('060_organization_department_classification');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('061_organization_member_academic_year_status');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('062_explicit_president_authority');

CREATE TABLE IF NOT EXISTS `organization_posts` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_year_id` BIGINT NOT NULL,
  `author_user_id` BIGINT NULL,
  `content` TEXT NOT NULL,
  `image_path` VARCHAR(500) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `deleted_at` TIMESTAMP NULL DEFAULT NULL,
  INDEX `idx_organization_posts_feed` (`organization_id`, `deleted_at`, `created_at`, `id`),
  INDEX `idx_organization_posts_year` (`organization_id`, `academic_year_id`, `deleted_at`),
  CONSTRAINT `fk_organization_posts_org`
    FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_posts_year`
    FOREIGN KEY (`organization_id`, `academic_year_id`)
    REFERENCES `organization_year_catalog` (`organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_organization_posts_author`
    FOREIGN KEY (`author_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_post_images` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `post_id` BIGINT NOT NULL,
  `image_path` VARCHAR(500) NOT NULL,
  `sort_order` SMALLINT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_post_images_order` (`post_id`, `sort_order`),
  UNIQUE KEY `uq_organization_post_images_path` (`post_id`, `image_path`),
  INDEX `idx_organization_post_images_path` (`image_path`),
  CONSTRAINT `fk_organization_post_images_post`
    FOREIGN KEY (`post_id`) REFERENCES `organization_posts` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_post_likes` (
  `post_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`post_id`, `user_id`),
  INDEX `idx_organization_post_likes_user` (`user_id`, `post_id`),
  CONSTRAINT `fk_organization_post_likes_post`
    FOREIGN KEY (`post_id`) REFERENCES `organization_posts` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_organization_post_likes_user`
    FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('063_organization_posts_feed');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('064_organization_post_images');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('065_event_attendance_system');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('066_retire_organization_audit_view_permission');


INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('067_persist_event_attendance_qr_data');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('068_password_reset_tokens');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('070_ictu_assisted_account_recovery');

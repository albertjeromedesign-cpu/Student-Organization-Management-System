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
  `account_status` ENUM('active', 'pending', 'suspended') NOT NULL DEFAULT 'active',
  `profile_photo_path` VARCHAR(80) NULL,
  `college_department_id` INT NULL,
  `email_verified_at` TIMESTAMP NULL DEFAULT NULL,
  `last_login_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_users_email` (`email`),
  UNIQUE KEY `uq_users_username` (`username`),
  UNIQUE KEY `uq_users_google_subject` (`google_subject`),
  INDEX `idx_users_student_id` (`student_id`),
  INDEX `idx_users_college_department` (`college_department_id`),
  INDEX `idx_users_status` (`account_status`)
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
  `organization_code` VARCHAR(50) NOT NULL UNIQUE,
  `name` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `contact_email` VARCHAR(254) NULL,
  `contact_phone` VARCHAR(40) NULL,
  `website_url` VARCHAR(2048) NULL,
  `address` VARCHAR(500) NULL,
  `logo_path` VARCHAR(500) NULL,
  `cover_path` VARCHAR(500) NULL,
  `membership_applications_open` TINYINT(1) NOT NULL DEFAULT 1,
  `organization_type` VARCHAR(50) NOT NULL DEFAULT 'college_council',
  `organization_status` ENUM('active', 'inactive', 'pending') NOT NULL DEFAULT 'active',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_orgs_code` (`organization_code`),
  INDEX `idx_orgs_status` (`organization_status`),
  INDEX `idx_orgs_type` (`organization_type`)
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
  `joined_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_member` (`organization_id`, `user_id`),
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
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_organization_year_catalog_scope` (`organization_id`, `academic_year_id`),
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
  `profile_image_path` VARCHAR(500) NULL,
  `is_listed` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_org_year_member` (`organization_id`, `academic_year_id`, `user_id`),
  INDEX `idx_org_year_members_sort` (`organization_id`, `academic_year_id`, `position_id`),
  CONSTRAINT `fk_org_year_member_position_scope`
    FOREIGN KEY (`position_id`, `organization_id`, `academic_year_id`)
    REFERENCES `organization_year_positions` (`id`, `organization_id`, `academic_year_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_year` FOREIGN KEY (`academic_year_id`) REFERENCES `organization_academic_years` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_year_member_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_year_member_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_year_member_updater` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6b. User permissions table for granular admin and role-based controls
CREATE TABLE IF NOT EXISTS `user_permissions` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` BIGINT NOT NULL,
  `permission_key` VARCHAR(100) NOT NULL,
  `granted_by` BIGINT NULL,
  `granted_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_user_permission` (`user_id`, `permission_key`),
  INDEX `idx_user_permissions_user` (`user_id`),
  INDEX `idx_user_permissions_key` (`permission_key`),
  CONSTRAINT `fk_user_permissions_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_user_permissions_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_category_workflows` (
  `category` VARCHAR(100) NOT NULL PRIMARY KEY,
  `review_permission_key` VARCHAR(100) NOT NULL,
  `final_approval_permission_key` VARCHAR(100) NOT NULL DEFAULT 'organization.proposal_approve',
  `finance_review_required` TINYINT(1) NOT NULL DEFAULT 0,
  `decision_record_required` TINYINT(1) NOT NULL DEFAULT 0,
  `saso_review_required` TINYINT(1) NOT NULL DEFAULT 1,
  `ssc_request_authority_required` TINYINT(1) NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposal_workflow_permission` (`review_permission_key`, `is_active`),
  CONSTRAINT `fk_proposal_workflow_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `proposal_category_workflows`
  (`category`, `review_permission_key`, `finance_review_required`, `decision_record_required`)
VALUES
  ('General', 'organization.proposal_review', 0, 1),
  ('Internal Activity', 'organization.proposal_review_internal', 0, 1),
  ('External Partnership', 'organization.proposal_review_external', 0, 1),
  ('Inter-Organization Activity', 'organization.proposal_review_external', 0, 1),
  ('Budget Request', 'organization.proposal_review_finance', 1, 1);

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
  INDEX `idx_org_minutes_correction` (`correction_of_id`),
  CONSTRAINT `fk_org_minutes_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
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
  `proposal_id` BIGINT NULL,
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
  `status` ENUM('draft', 'pending_approval', 'published', 'rejected', 'cancelled', 'completed') NOT NULL DEFAULT 'draft',
  `published_at` TIMESTAMP NULL DEFAULT NULL,
  `publication_approved_at` TIMESTAMP NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_events_status` (`status`),
  INDEX `idx_events_published_at` (`published_at`),
  INDEX `idx_events_start_at` (`start_at`),
  INDEX `idx_events_org` (`organization_id`),
  UNIQUE KEY `uq_events_id_org` (`id`, `organization_id`),
  INDEX `idx_events_proposal_id` (`proposal_id`),
  INDEX `idx_events_category` (`category`),
  INDEX `idx_events_slug` (`slug`),
  CONSTRAINT `fk_events_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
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
  `title` VARCHAR(255) NOT NULL DEFAULT 'Event Evaluation',
  `description` TEXT NULL,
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
  `question_description` TEXT NULL,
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

-- 9a. Public feedback submitted by registered participants after an event completes.
CREATE TABLE IF NOT EXISTS `event_feedback` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `event_id` BIGINT NOT NULL,
  `user_id` BIGINT NOT NULL,
  `evaluation_form_id` BIGINT NULL,
  `evaluation_form_version_id` BIGINT NULL,
  `rating` TINYINT UNSIGNED NOT NULL,
  `review_text` TEXT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_event_feedback_event_user` (`event_id`, `user_id`),
  UNIQUE KEY `uq_event_feedback_id_version` (`id`, `evaluation_form_version_id`),
  INDEX `idx_event_feedback_event_created` (`event_id`, `created_at`),
  INDEX `idx_event_feedback_form_version` (`evaluation_form_id`, `evaluation_form_version_id`),
  CONSTRAINT `chk_event_feedback_rating` CHECK (`rating` BETWEEN 1 AND 5),
  CONSTRAINT `chk_event_feedback_evaluation_reference` CHECK (
    (`evaluation_form_id` IS NULL AND `evaluation_form_version_id` IS NULL)
    OR (`evaluation_form_id` IS NOT NULL AND `evaluation_form_version_id` IS NOT NULL)
  ),
  CONSTRAINT `fk_event_feedback_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_feedback_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_event_feedback_evaluation_form` FOREIGN KEY (`event_id`, `evaluation_form_id`) REFERENCES `event_evaluation_forms` (`event_id`, `id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_feedback_evaluation_version` FOREIGN KEY (`evaluation_form_id`, `evaluation_form_version_id`) REFERENCES `event_evaluation_form_versions` (`form_id`, `id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
  INDEX `idx_attendance_event` (`event_id`),
  INDEX `idx_attendance_status` (`attendance_status`),
  CONSTRAINT `fk_attendance_event` FOREIGN KEY (`event_id`) REFERENCES `events` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_attendance_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_attendance_verifier` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- Phase 4: Organization Workspace
-- Existing databases can apply database/migrations/004_organization_workspace.sql.
-- ============================================================================

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Phase 5: Governance periods and explicitly scoped SSC review access.
CREATE TABLE IF NOT EXISTS `academic_periods` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(100) NOT NULL UNIQUE,
  `start_date` DATE NOT NULL,
  `end_date` DATE NOT NULL,
  `status` ENUM('planned', 'active', 'closed') NOT NULL DEFAULT 'planned',
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_academic_period_dates` (`start_date`, `end_date`, `status`),
  CONSTRAINT `chk_academic_period_dates` CHECK (`end_date` >= `start_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ssc_governance_scopes` (
  `user_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `scope_status` ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
  `granted_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`user_id`, `organization_id`),
  INDEX `idx_ssc_scopes_org_status` (`organization_id`, `scope_status`),
  CONSTRAINT `fk_ssc_scope_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ssc_scope_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ssc_scope_grantor` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `activity_compliance_requirements` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `name` VARCHAR(150) NOT NULL,
  `description` VARCHAR(1000) NOT NULL,
  `requirement_type` ENUM('pre_event', 'post_event') NOT NULL DEFAULT 'pre_event',
  `is_required` TINYINT(1) NOT NULL DEFAULT 1,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_compliance_requirement_name` (`name`, `requirement_type`),
  INDEX `idx_compliance_requirement_active` (`requirement_type`, `is_active`, `is_required`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_proposals` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `academic_period_id` BIGINT NULL,
  `created_by` BIGINT NULL,
  `title` VARCHAR(255) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `description` TEXT NOT NULL,
  `proposed_location` VARCHAR(255) NOT NULL,
  `category` VARCHAR(100) NOT NULL DEFAULT 'General',
  `workflow_category` VARCHAR(100) NOT NULL DEFAULT 'General',
  `event_scope` VARCHAR(40) NOT NULL DEFAULT 'organization',
  `proposed_start_at` DATETIME NOT NULL,
  `proposed_end_at` DATETIME NOT NULL,
  `registration_opens_at` DATETIME NULL,
  `registration_closes_at` DATETIME NULL,
  `capacity` INT UNSIGNED NULL,
  `expected_participants` INT UNSIGNED NULL,
  `proposed_budget` DECIMAL(12,2) NULL,
  `objectives` TEXT NULL,
  `requirements` TEXT NULL,
  `responsible_officers` TEXT NULL,
  `poster_path` VARCHAR(500) NULL,
  `deleted_at` DATETIME NULL,
  `status` ENUM('draft', 'submitted', 'under_review', 'revision_requested', 'pending_head_review', 'pending_adviser_review', 'pending_ssc_review', 'pending_saso_review', 'pending_policy_review', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'draft',
  `current_review_stage` VARCHAR(32) NULL,
  `ssc_approval_required` TINYINT(1) NOT NULL DEFAULT 0,
  `saso_approval_required` TINYINT(1) NOT NULL DEFAULT 1,
  `submitted_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposals_org_status` (`organization_id`, `status`, `updated_at`),
  INDEX `idx_proposals_review_queue` (`status`, `current_review_stage`, `submitted_at`),
  INDEX `idx_proposals_period_status` (`academic_period_id`, `status`),
  INDEX `idx_proposals_creator` (`created_by`),
  CONSTRAINT `fk_proposals_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposals_academic_period` FOREIGN KEY (`academic_period_id`) REFERENCES `academic_periods` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposals_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_events_proposal_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'events'
    AND CONSTRAINT_NAME = 'fk_events_proposal'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_events_proposal_fk = 0,
  'ALTER TABLE `events` ADD CONSTRAINT `fk_events_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE SET NULL',
  'SELECT 1');
PREPARE events_proposal_fk_stmt FROM @ddl;
EXECUTE events_proposal_fk_stmt;
DEALLOCATE PREPARE events_proposal_fk_stmt;

CREATE TABLE IF NOT EXISTS `proposal_review_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action` VARCHAR(50) NOT NULL,
  `stage_key` VARCHAR(32) NULL,
  `actor_role` VARCHAR(80) NULL,
  `comment` TEXT NULL,
  `previous_status` VARCHAR(40) NULL,
  `new_status` VARCHAR(40) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_proposal_history_org` (`organization_id`, `proposal_id`, `created_at`),
  CONSTRAINT `fk_proposal_history_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_category_ssc_scopes` (
  `category` VARCHAR(100) NOT NULL,
  `event_scope` VARCHAR(40) NOT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`category`, `event_scope`),
  CONSTRAINT `fk_proposal_ssc_scope_category` FOREIGN KEY (`category`) REFERENCES `proposal_category_workflows` (`category`) ON DELETE CASCADE,
  CONSTRAINT `fk_proposal_ssc_scope_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_stage_assignments` (
  `assignment_scope` VARCHAR(120) NOT NULL PRIMARY KEY,
  `organization_id` INT NULL,
  `stage_key` ENUM('council_head', 'council_adviser', 'ssc', 'saso', 'ssc_policy') NOT NULL,
  `primary_user_id` BIGINT NULL,
  `alternate_user_id` BIGINT NULL,
  `updated_by` BIGINT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposal_stage_org` (`organization_id`, `stage_key`),
  CONSTRAINT `fk_proposal_stage_assignment_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_stage_primary` FOREIGN KEY (`primary_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_stage_alternate` FOREIGN KEY (`alternate_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_stage_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_proposal_participants` (
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`proposal_id`, `organization_id`),
  CONSTRAINT `fk_proposal_participants_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_proposal_participants_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_tasks` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `assigned_to` BIGINT NULL,
  `created_by` BIGINT NULL,
  `assigned_by` BIGINT NULL,
  `reviewer_id` BIGINT NULL,
  `event_id` BIGINT NULL,
  `due_at` DATETIME NULL,
  `priority` ENUM('low', 'normal', 'high', 'urgent') NOT NULL DEFAULT 'normal',
  `status` ENUM('todo', 'in_progress', 'pending_verification', 'verified_complete', 'needs_more_work', 'completed', 'cancelled') NOT NULL DEFAULT 'todo',
  `completed_at` DATETIME NULL,
  `verified_by` BIGINT NULL,
  `verified_at` DATETIME NULL,
  `revision_reason` VARCHAR(2000) NULL,
  `revision_file_required` TINYINT(1) NOT NULL DEFAULT 0,
  `submission_version` INT UNSIGNED NOT NULL DEFAULT 0,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_tasks_org_status` (`organization_id`, `status`, `due_at`),
  INDEX `idx_org_tasks_assignee` (`organization_id`, `assigned_to`, `status`),
  INDEX `idx_org_tasks_event` (`event_id`, `organization_id`),
  CONSTRAINT `fk_org_tasks_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_tasks_assignee` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_reviewer` FOREIGN KEY (`reviewer_id`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_event_org` FOREIGN KEY (`event_id`, `organization_id`) REFERENCES `events` (`id`, `organization_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_task_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `task_id` BIGINT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `event_type` VARCHAR(32) NOT NULL,
  `submission_version` INT UNSIGNED NULL,
  `note` TEXT NULL,
  `revision_reason` VARCHAR(2000) NULL,
  `previous_status` VARCHAR(32) NULL,
  `new_status` VARCHAR(32) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_task_history_task_created` (`task_id`, `created_at`, `id`),
  INDEX `idx_task_history_org` (`organization_id`, `task_id`),
  CONSTRAINT `fk_task_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_task_history_task` FOREIGN KEY (`task_id`) REFERENCES `organization_tasks` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_task_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_task_attachments` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `history_id` BIGINT NOT NULL,
  `stored_filename` VARCHAR(255) NOT NULL UNIQUE,
  `original_filename` VARCHAR(255) NOT NULL,
  `mime_type` VARCHAR(100) NOT NULL,
  `file_size` INT UNSIGNED NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_task_attachments_history` (`history_id`),
  CONSTRAINT `fk_task_attachments_history` FOREIGN KEY (`history_id`) REFERENCES `organization_task_history` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_documents` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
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
  INDEX `idx_org_documents_public_category` (`organization_id`, `category`, `visibility`, `archived_at`),
  UNIQUE KEY `uq_org_documents_id_org` (`id`, `organization_id`),
  CONSTRAINT `fk_org_documents_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_documents_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_compliance_items` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `requirement_id` BIGINT NOT NULL,
  `document_id` BIGINT NULL,
  `status` ENUM('not_submitted', 'submitted', 'accepted', 'revision_requested') NOT NULL DEFAULT 'not_submitted',
  `organization_note` VARCHAR(1000) NULL,
  `review_note` VARCHAR(1000) NULL,
  `submitted_by` BIGINT NULL,
  `submitted_at` DATETIME NULL,
  `reviewed_by` BIGINT NULL,
  `reviewed_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_proposal_compliance_requirement` (`proposal_id`, `requirement_id`),
  INDEX `idx_proposal_compliance_scope` (`organization_id`, `status`, `proposal_id`),
  CONSTRAINT `fk_proposal_compliance_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_requirement` FOREIGN KEY (`requirement_id`) REFERENCES `activity_compliance_requirements` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_document` FOREIGN KEY (`document_id`) REFERENCES `organization_documents` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_compliance_submitter` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_proposal_compliance_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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

INSERT IGNORE INTO `activity_compliance_requirements`
  (`name`, `description`, `requirement_type`, `is_required`, `is_active`)
VALUES
  ('Activity program or schedule', 'Submit an organization-visible PDF or image of the proposed activity program or schedule for the assigned approval-stage review.', 'pre_event', 1, 1);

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
VALUES ('043_event_evaluations');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('044_event_evaluation_details');

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('045_event_interest_and_registration_requirement');

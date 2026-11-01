-- Phase 4: Organization Workspace
-- Safe to rerun; this migration only creates missing tables and records itself.
USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `event_proposals` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `created_by` BIGINT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `summary` VARCHAR(500) NOT NULL,
  `description` TEXT NOT NULL,
  `proposed_location` VARCHAR(255) NOT NULL,
  `category` VARCHAR(100) NOT NULL DEFAULT 'General',
  `proposed_start_at` DATETIME NOT NULL,
  `proposed_end_at` DATETIME NOT NULL,
  `registration_opens_at` DATETIME NULL,
  `registration_closes_at` DATETIME NULL,
  `capacity` INT UNSIGNED NULL,
  `expected_participants` INT UNSIGNED NULL,
  `objectives` TEXT NULL,
  `requirements` TEXT NULL,
  `status` ENUM('draft', 'submitted', 'under_review', 'revision_requested', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'draft',
  `submitted_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_proposals_org_status` (`organization_id`, `status`, `updated_at`),
  INDEX `idx_proposals_creator` (`created_by`),
  CONSTRAINT `fk_proposals_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposals_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `proposal_review_history` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `proposal_id` BIGINT NOT NULL,
  `organization_id` INT NOT NULL,
  `actor_user_id` BIGINT NULL,
  `action` VARCHAR(50) NOT NULL,
  `comment` TEXT NULL,
  `previous_status` VARCHAR(40) NULL,
  `new_status` VARCHAR(40) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_proposal_history_org` (`organization_id`, `proposal_id`, `created_at`),
  CONSTRAINT `fk_proposal_history_proposal` FOREIGN KEY (`proposal_id`) REFERENCES `event_proposals` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_history_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_proposal_history_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_tasks` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `assigned_to` BIGINT NULL,
  `created_by` BIGINT NOT NULL,
  `due_at` DATETIME NULL,
  `priority` ENUM('low', 'normal', 'high') NOT NULL DEFAULT 'normal',
  `status` ENUM('todo', 'in_progress', 'completed', 'cancelled') NOT NULL DEFAULT 'todo',
  `completed_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_tasks_org_status` (`organization_id`, `status`, `due_at`),
  INDEX `idx_org_tasks_assignee` (`organization_id`, `assigned_to`, `status`),
  CONSTRAINT `fk_org_tasks_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_tasks_assignee` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_org_tasks_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `organization_documents` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `uploaded_by` BIGINT NOT NULL,
  `original_filename` VARCHAR(255) NOT NULL,
  `stored_filename` VARCHAR(255) NOT NULL UNIQUE,
  `mime_type` VARCHAR(100) NOT NULL,
  `file_size` INT UNSIGNED NOT NULL,
  `visibility` ENUM('organization', 'leadership') NOT NULL DEFAULT 'organization',
  `description` VARCHAR(1000) NULL,
  `archived_at` DATETIME NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX `idx_org_documents_org` (`organization_id`, `archived_at`, `created_at`),
  CONSTRAINT `fk_org_documents_org` FOREIGN KEY (`organization_id`) REFERENCES `organizations` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_org_documents_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('004_organization_workspace');

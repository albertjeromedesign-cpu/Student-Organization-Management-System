-- Admin-reviewed event publication with an organization-scoped approved proposal file.
-- Apply after 018_organization_workspace_modules.sql. Additive and safe to rerun.
USE cspc_orbit;

SET @has_publication_approved_at = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND COLUMN_NAME = 'publication_approved_at'
);
SET @ddl = IF(@has_publication_approved_at = 0,
  'ALTER TABLE `events` ADD COLUMN `publication_approved_at` TIMESTAMP NULL DEFAULT NULL AFTER `published_at`',
  'SELECT 1');
PREPARE publication_approved_at_stmt FROM @ddl;
EXECUTE publication_approved_at_stmt;
DEALLOCATE PREPARE publication_approved_at_stmt;

SET @has_events_org_unique = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'events' AND INDEX_NAME = 'uq_events_id_org'
);
SET @ddl = IF(@has_events_org_unique = 0,
  'ALTER TABLE `events` ADD UNIQUE INDEX `uq_events_id_org` (`id`, `organization_id`)',
  'SELECT 1');
PREPARE events_org_unique_stmt FROM @ddl;
EXECUTE events_org_unique_stmt;
DEALLOCATE PREPARE events_org_unique_stmt;

SET @has_documents_org_unique = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_documents' AND INDEX_NAME = 'uq_org_documents_id_org'
);
SET @ddl = IF(@has_documents_org_unique = 0,
  'ALTER TABLE `organization_documents` ADD UNIQUE INDEX `uq_org_documents_id_org` (`id`, `organization_id`)',
  'SELECT 1');
PREPARE documents_org_unique_stmt FROM @ddl;
EXECUTE documents_org_unique_stmt;
DEALLOCATE PREPARE documents_org_unique_stmt;

CREATE TABLE IF NOT EXISTS `event_approved_proposal_documents` (
  `event_id` BIGINT NOT NULL PRIMARY KEY,
  `organization_id` INT NOT NULL,
  `document_id` BIGINT NOT NULL UNIQUE,
  `linked_by` BIGINT NULL,
  `linked_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT `fk_event_proposal_document_event`
    FOREIGN KEY (`event_id`, `organization_id`) REFERENCES `events` (`id`, `organization_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_proposal_document_document`
    FOREIGN KEY (`document_id`, `organization_id`) REFERENCES `organization_documents` (`id`, `organization_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_event_proposal_document_actor`
    FOREIGN KEY (`linked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('019_event_publication_review');

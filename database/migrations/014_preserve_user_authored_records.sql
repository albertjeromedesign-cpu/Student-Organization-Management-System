-- Preserve proposals, organization documents, and tasks when their author account is deleted.
-- The account reference becomes NULL; the business record itself remains available.
-- Safe to rerun.
USE cspc_orbit;

SET @has_proposal_creator_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_proposals'
    AND CONSTRAINT_NAME = 'fk_proposals_creator'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_proposal_creator_fk > 0,
  'ALTER TABLE `event_proposals` DROP FOREIGN KEY `fk_proposals_creator`',
  'SELECT 1');
PREPARE proposal_creator_drop_stmt FROM @ddl;
EXECUTE proposal_creator_drop_stmt;
DEALLOCATE PREPARE proposal_creator_drop_stmt;
ALTER TABLE `event_proposals` MODIFY `created_by` BIGINT NULL;
ALTER TABLE `event_proposals`
  ADD CONSTRAINT `fk_proposals_creator`
  FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

SET @has_document_uploader_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_documents'
    AND CONSTRAINT_NAME = 'fk_org_documents_uploader'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_document_uploader_fk > 0,
  'ALTER TABLE `organization_documents` DROP FOREIGN KEY `fk_org_documents_uploader`',
  'SELECT 1');
PREPARE document_uploader_drop_stmt FROM @ddl;
EXECUTE document_uploader_drop_stmt;
DEALLOCATE PREPARE document_uploader_drop_stmt;
ALTER TABLE `organization_documents` MODIFY `uploaded_by` BIGINT NULL;
ALTER TABLE `organization_documents`
  ADD CONSTRAINT `fk_org_documents_uploader`
  FOREIGN KEY (`uploaded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

SET @has_task_creator_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_tasks'
    AND CONSTRAINT_NAME = 'fk_org_tasks_creator'
    AND CONSTRAINT_TYPE = 'FOREIGN KEY'
);
SET @ddl = IF(@has_task_creator_fk > 0,
  'ALTER TABLE `organization_tasks` DROP FOREIGN KEY `fk_org_tasks_creator`',
  'SELECT 1');
PREPARE task_creator_drop_stmt FROM @ddl;
EXECUTE task_creator_drop_stmt;
DEALLOCATE PREPARE task_creator_drop_stmt;
ALTER TABLE `organization_tasks` MODIFY `created_by` BIGINT NULL;
ALTER TABLE `organization_tasks`
  ADD CONSTRAINT `fk_org_tasks_creator`
  FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('014_preserve_user_authored_records');

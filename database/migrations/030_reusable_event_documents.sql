USE cspc_orbit;

SET @has_unique_document_index = (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'event_approved_proposal_documents'
    AND INDEX_NAME = 'document_id'
    AND NON_UNIQUE = 0
);
SET @ddl = IF(@has_unique_document_index > 0,
  'ALTER TABLE `event_approved_proposal_documents` DROP INDEX `document_id`',
  'SELECT 1');
PREPARE reusable_event_document_unique_stmt FROM @ddl;
EXECUTE reusable_event_document_unique_stmt;
DEALLOCATE PREPARE reusable_event_document_unique_stmt;

SET @has_document_organization_index = (
  SELECT COUNT(*)
  FROM (
    SELECT INDEX_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'event_approved_proposal_documents'
    GROUP BY INDEX_NAME
    HAVING SUM(SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'document_id') > 0
       AND SUM(SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id') > 0
  ) existing_indexes
);
SET @ddl = IF(@has_document_organization_index = 0,
  'CREATE INDEX `idx_event_proposal_document_document` ON `event_approved_proposal_documents` (`document_id`, `organization_id`)',
  'SELECT 1');
PREPARE reusable_event_document_index_stmt FROM @ddl;
EXECUTE reusable_event_document_index_stmt;
DEALLOCATE PREPARE reusable_event_document_index_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('030_reusable_event_documents');

USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @has_document_category = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_documents'
    AND COLUMN_NAME = 'category'
);
SET @ddl = IF(@has_document_category = 0,
  'ALTER TABLE `organization_documents` ADD COLUMN `category` VARCHAR(32) NULL AFTER `visibility`',
  'SELECT 1');
PREPARE document_category_stmt FROM @ddl;
EXECUTE document_category_stmt;
DEALLOCATE PREPARE document_category_stmt;

SET @has_document_category_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_documents'
    AND INDEX_NAME = 'idx_org_documents_public_category'
);
SET @ddl = IF(@has_document_category_index = 0,
  'CREATE INDEX `idx_org_documents_public_category` ON `organization_documents` (`organization_id`, `category`, `visibility`, `archived_at`)',
  'SELECT 1');
PREPARE document_category_index_stmt FROM @ddl;
EXECUTE document_category_index_stmt;
DEALLOCATE PREPARE document_category_index_stmt;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('027_organization_document_categories');

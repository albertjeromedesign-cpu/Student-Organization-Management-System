USE cspc_orbit;

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `organization_documents`
  MODIFY COLUMN `stored_filename` VARCHAR(255) NOT NULL;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('028_organization_document_storage_names');

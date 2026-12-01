-- Preflight: resolve every returned organization through the Manage Members UI
-- before applying this migration. This migration deliberately does not choose
-- or rewrite any existing active academic-year values.
-- SELECT organization_id, COUNT(*) AS active_year_count,
--        GROUP_CONCAT(academic_year_id ORDER BY academic_year_id) AS active_year_ids
-- FROM organization_year_catalog
-- WHERE is_active = 1
-- GROUP BY organization_id
-- HAVING COUNT(*) > 1;

ALTER TABLE `organization_year_catalog`
  MODIFY `is_active` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN `active_organization_id` INT GENERATED ALWAYS AS
    (CASE WHEN `is_active` = 1 THEN `organization_id` ELSE NULL END) STORED,
  ADD UNIQUE KEY `uq_organization_year_catalog_one_active` (`active_organization_id`);

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('059_organization_active_academic_year');

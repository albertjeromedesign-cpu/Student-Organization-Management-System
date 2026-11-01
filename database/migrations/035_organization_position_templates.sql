-- Add editable, organization-specific starting position lists.
USE cspc_orbit;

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

-- Use the most recent recorded hierarchy for each organization where available.
INSERT IGNORE INTO `organization_position_templates`
  (`organization_id`, `title`, `sort_order`, `is_active`)
SELECT p.`organization_id`, p.`title`, p.`sort_order`, p.`is_active`
FROM `organization_year_positions` p
INNER JOIN `organization_academic_years` y ON y.`id` = p.`academic_year_id`
WHERE NOT EXISTS (
  SELECT 1
  FROM `organization_year_positions` newer
  INNER JOIN `organization_academic_years` newer_year ON newer_year.`id` = newer.`academic_year_id`
  WHERE newer.`organization_id` = p.`organization_id`
    AND (newer_year.`start_year` > y.`start_year`
      OR (newer_year.`start_year` = y.`start_year` AND newer_year.`id` > y.`id`))
);

-- These defaults are based on the council position lists already defined in database/seed.js.
-- Each organization gets its own editable rows; changes are never shared across councils.
INSERT IGNORE INTO `organization_position_templates`
  (`organization_id`, `title`, `sort_order`, `is_active`)
SELECT o.`id`, defaults.`title`, defaults.`sort_order`, 1
FROM `organizations` o
INNER JOIN (
  SELECT 'SSC' AS `organization_code`, 'SSC President' AS `title`, 1 AS `sort_order`
  UNION ALL SELECT 'SSC', 'Vice President for Internal Affairs', 2
  UNION ALL SELECT 'SSC', 'Vice President for External Affairs', 3
  UNION ALL SELECT 'SSC', 'Executive Secretary', 4
  UNION ALL SELECT 'SSC', 'Chief Finance Officer', 5
  UNION ALL SELECT 'SSC', 'Deputy Finance Officer', 6
  UNION ALL SELECT 'SSC', 'Audit Commissioner', 7
  UNION ALL SELECT 'SSC', 'Business Manager', 8
  UNION ALL SELECT 'SSC', 'Public Relations Officer', 9
  UNION ALL SELECT 'SSC', 'Chief Ethical Standards Officer', 10
) defaults ON defaults.`organization_code` = o.`organization_code`
WHERE NOT EXISTS (
  SELECT 1 FROM `organization_position_templates` t WHERE t.`organization_id` = o.`id`
);

INSERT IGNORE INTO `organization_position_templates`
  (`organization_id`, `title`, `sort_order`, `is_active`)
SELECT o.`id`, defaults.`title`, defaults.`sort_order`, 1
FROM `organizations` o
INNER JOIN (
  SELECT 'Governor' AS `title`, 1 AS `sort_order`
  UNION ALL SELECT 'Vice Governor', 2
  UNION ALL SELECT 'Executive Secretary', 3
  UNION ALL SELECT 'Deputy Secretary', 4
  UNION ALL SELECT 'Chief Finance Officer', 5
  UNION ALL SELECT 'Deputy Finance Officer', 6
  UNION ALL SELECT 'Auditor', 7
  UNION ALL SELECT 'Business Manager', 8
  UNION ALL SELECT 'Public Relations Officer', 9
  UNION ALL SELECT 'Chief Ethical Standards Officer', 10
) defaults
WHERE o.`organization_code` IN ('CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CHS-SC', 'CTDE-CSC', 'CTHBM-CSC')
  AND NOT EXISTS (
    SELECT 1 FROM `organization_position_templates` t WHERE t.`organization_id` = o.`id`
  );

-- For other organization types, use recorded active membership positions instead of inventing titles.
INSERT IGNORE INTO `organization_position_templates`
  (`organization_id`, `title`, `sort_order`, `is_active`)
SELECT recorded.`organization_id`, recorded.`position_title`, recorded.`sort_order`, 1
FROM (
  SELECT om.`organization_id`, om.`position_title`,
         MIN(CASE om.`membership_role`
           WHEN 'president' THEN 1
           WHEN 'vice_president' THEN 2
           WHEN 'secretary' THEN 3
           WHEN 'treasurer' THEN 4
           WHEN 'officer' THEN 5
           ELSE 6
         END) AS `sort_order`
  FROM `organization_members` om
  WHERE om.`membership_status` = 'active'
    AND om.`membership_role` <> 'adviser'
    AND om.`position_title` IS NOT NULL
    AND TRIM(om.`position_title`) <> ''
  GROUP BY om.`organization_id`, om.`position_title`
) recorded
WHERE NOT EXISTS (
  SELECT 1 FROM `organization_position_templates` t
  WHERE t.`organization_id` = recorded.`organization_id`
)
ORDER BY recorded.`organization_id`, recorded.`sort_order`, recorded.`position_title`;

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('035_organization_position_templates');

-- Explicit President Authority is organization- and academic-year-scoped.
-- This migration adds designation history only; it does not infer or seed authorities.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Establish composite referenced indexes before creating President Authority foreign keys.
SET @member_named_exact = (
  SELECT COUNT(*) = 3
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_members'
    AND INDEX_NAME = 'uq_org_member_scope'
    AND NON_UNIQUE = 0
);
SET @member_alternate_exact = (
  SELECT COUNT(*)
  FROM (
    SELECT INDEX_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'organization_members'
      AND NON_UNIQUE = 0
      AND INDEX_NAME <> 'uq_org_member_scope'
    GROUP BY INDEX_NAME
    HAVING COUNT(*) = 3
      AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
      AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
      AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  ) exact_member_indexes
);
SET @member_named_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_members'
    AND INDEX_NAME = 'uq_org_member_scope'
);
SET @member_scope_fk_references_exact = (
  SELECT COUNT(*)
  FROM (
    SELECT CONSTRAINT_NAME
    FROM information_schema.KEY_COLUMN_USAGE
    WHERE REFERENCED_TABLE_SCHEMA = DATABASE()
      AND REFERENCED_TABLE_NAME = 'organization_members'
      AND REFERENCED_COLUMN_NAME IN ('id', 'organization_id', 'user_id')
    GROUP BY CONSTRAINT_NAME
    HAVING COUNT(*) = 3
  ) exact_member_foreign_keys
);
SET @ddl = IF(@member_named_exists > 0 AND @member_named_exact = 0
              AND @member_scope_fk_references_exact = 0,
  'ALTER TABLE `organization_members` DROP INDEX `uq_org_member_scope`',
  'SELECT 1');
PREPARE org_member_scope_drop_stmt FROM @ddl;
EXECUTE org_member_scope_drop_stmt;
DEALLOCATE PREPARE org_member_scope_drop_stmt;
SET @member_named_exact = (
  SELECT COUNT(*) = 3
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_members'
    AND INDEX_NAME = 'uq_org_member_scope'
    AND NON_UNIQUE = 0
);
SET @ddl = IF(@member_named_exact = 0 AND @member_alternate_exact = 0,
  'ALTER TABLE `organization_members` ADD UNIQUE KEY `uq_org_member_scope` (`id`, `organization_id`, `user_id`)',
  'SELECT 1');
PREPARE org_member_scope_add_stmt FROM @ddl;
EXECUTE org_member_scope_add_stmt;
DEALLOCATE PREPARE org_member_scope_add_stmt;

SET @year_member_named_exact = (
  SELECT COUNT(*) = 4
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 4 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND INDEX_NAME = 'uq_org_year_member_scope'
    AND NON_UNIQUE = 0
);
SET @year_member_alternate_exact = (
  SELECT COUNT(*)
  FROM (
    SELECT INDEX_NAME
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'organization_year_members'
      AND NON_UNIQUE = 0
      AND INDEX_NAME <> 'uq_org_year_member_scope'
    GROUP BY INDEX_NAME
    HAVING COUNT(*) = 4
      AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
      AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
      AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
      AND SUM(CASE WHEN SEQ_IN_INDEX = 4 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  ) exact_year_member_indexes
);
SET @year_member_named_exists = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND INDEX_NAME = 'uq_org_year_member_scope'
);
SET @year_member_scope_fk_references_exact = (
  SELECT COUNT(*)
  FROM (
    SELECT CONSTRAINT_NAME
    FROM information_schema.KEY_COLUMN_USAGE
    WHERE REFERENCED_TABLE_SCHEMA = DATABASE()
      AND REFERENCED_TABLE_NAME = 'organization_year_members'
      AND REFERENCED_COLUMN_NAME IN ('id', 'organization_id', 'academic_year_id', 'user_id')
    GROUP BY CONSTRAINT_NAME
    HAVING COUNT(*) = 4
  ) exact_year_member_foreign_keys
);
SET @ddl = IF(@year_member_named_exists > 0 AND @year_member_named_exact = 0
              AND @year_member_scope_fk_references_exact = 0,
  'ALTER TABLE `organization_year_members` DROP INDEX `uq_org_year_member_scope`',
  'SELECT 1');
PREPARE org_year_member_scope_drop_stmt FROM @ddl;
EXECUTE org_year_member_scope_drop_stmt;
DEALLOCATE PREPARE org_year_member_scope_drop_stmt;
SET @year_member_named_exact = (
  SELECT COUNT(*) = 4
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 4 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_year_members'
    AND INDEX_NAME = 'uq_org_year_member_scope'
    AND NON_UNIQUE = 0
);
SET @ddl = IF(@year_member_named_exact = 0 AND @year_member_alternate_exact = 0,
  'ALTER TABLE `organization_year_members` ADD UNIQUE KEY `uq_org_year_member_scope` (`id`, `organization_id`, `academic_year_id`, `user_id`)',
  'SELECT 1');
PREPARE org_year_member_scope_add_stmt FROM @ddl;
EXECUTE org_year_member_scope_add_stmt;
DEALLOCATE PREPARE org_year_member_scope_add_stmt;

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
  INDEX `idx_org_president_authority_user`
    (`organization_id`, `user_id`, `academic_year_id`),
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

-- Add ended_at before preflight checks on earlier Migration 062 installations.
SET @has_ended_at = (
 SELECT COUNT(*) FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'organization_president_authorities'
   AND COLUMN_NAME = 'ended_at'
);
SET @ddl = IF(@has_ended_at = 0,
 'ALTER TABLE `organization_president_authorities` ADD COLUMN `ended_at` DATETIME NULL AFTER `designated_at`',
 'SELECT 1');
PREPARE president_ended_at_stmt FROM @ddl;
EXECUTE president_ended_at_stmt;
DEALLOCATE PREPARE president_ended_at_stmt;

-- Preflight existing installations before changing nullability or uniqueness.
DROP PROCEDURE IF EXISTS `sp_org_president_authority_062_preflight`;
DELIMITER $$
CREATE PROCEDURE `sp_org_president_authority_062_preflight`()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'organization_president_authorities'
      AND COLUMN_NAME = 'designated_by'
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 062 is missing designated_by. Restore the table structure or diagnose the partial migration before retrying.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM `organization_president_authorities`
    WHERE `designated_by` IS NULL
    LIMIT 1
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 062 stopped: historical President Authority rows have NULL designated_by; assign an existing System Admin actor through a reviewed data correction before rerunning.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM `organization_president_authorities`
    WHERE `ended_at` IS NOT NULL AND `revoked_at` IS NOT NULL
    LIMIT 1
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 062 stopped: historical rows are both ended and revoked; diagnose and repair the partial lifecycle data before rerunning.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM `organization_president_authorities`
    WHERE `ended_at` IS NULL AND `revoked_at` IS NULL
    GROUP BY `organization_id`, `academic_year_id`
    HAVING COUNT(*) > 1
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 062 stopped: duplicate active President Authority rows exist for one organization and academic year; resolve them before rerunning.';
  END IF;
END$$
DELIMITER ;
CALL `sp_org_president_authority_062_preflight`();
DROP PROCEDURE `sp_org_president_authority_062_preflight`;

ALTER TABLE `organization_president_authorities`
  MODIFY `designated_by` BIGINT NOT NULL;

-- Rebuild active-scope generated columns and unique index from their actual definitions.
SET @has_active_scope_unique = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'uq_org_president_authority_active_scope'
);
SET @ddl = IF(@has_active_scope_unique > 0,
  'ALTER TABLE `organization_president_authorities` DROP INDEX `uq_org_president_authority_active_scope`',
  'SELECT 1');
PREPARE president_active_unique_drop_stmt FROM @ddl;
EXECUTE president_active_unique_drop_stmt;
DEALLOCATE PREPARE president_active_unique_drop_stmt;

SET @has_active_org_generated = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND COLUMN_NAME = 'active_organization_id'
);
SET @ddl = IF(@has_active_org_generated > 0,
  'ALTER TABLE `organization_president_authorities` DROP COLUMN `active_organization_id`',
  'SELECT 1');
PREPARE president_active_org_drop_stmt FROM @ddl;
EXECUTE president_active_org_drop_stmt;
DEALLOCATE PREPARE president_active_org_drop_stmt;

SET @has_active_year_generated = (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND COLUMN_NAME = 'active_academic_year_id'
);
SET @ddl = IF(@has_active_year_generated > 0,
  'ALTER TABLE `organization_president_authorities` DROP COLUMN `active_academic_year_id`',
  'SELECT 1');
PREPARE president_active_year_drop_stmt FROM @ddl;
EXECUTE president_active_year_drop_stmt;
DEALLOCATE PREPARE president_active_year_drop_stmt;

ALTER TABLE `organization_president_authorities`
  ADD COLUMN `active_organization_id` INT GENERATED ALWAYS AS
    (CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `organization_id` ELSE NULL END) STORED,
  ADD COLUMN `active_academic_year_id` BIGINT GENERATED ALWAYS AS
    (CASE WHEN `ended_at` IS NULL AND `revoked_at` IS NULL THEN `academic_year_id` ELSE NULL END) STORED,
  ADD UNIQUE KEY `uq_org_president_authority_active_scope`
    (`active_organization_id`, `active_academic_year_id`);

-- Validate and rebuild the exact history index and user lookup index.
SET @has_history_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_history'
);
SET @history_index_exact = (
  SELECT COUNT(*) = 5
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'designated_at' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 4 AND COLUMN_NAME = 'ended_at' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 5 AND COLUMN_NAME = 'revoked_at' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_history'
);
SET @ddl = IF(@has_history_index > 0 AND @history_index_exact = 0,
  'ALTER TABLE `organization_president_authorities` DROP INDEX `idx_org_president_authority_history`',
  'SELECT 1');
PREPARE president_history_drop_stmt FROM @ddl;
EXECUTE president_history_drop_stmt;
DEALLOCATE PREPARE president_history_drop_stmt;
SET @has_history_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_history'
);
SET @ddl = IF(@has_history_index = 0,
  'ALTER TABLE `organization_president_authorities` ADD INDEX `idx_org_president_authority_history` (`organization_id`, `academic_year_id`, `designated_at`, `ended_at`, `revoked_at`)',
  'SELECT 1');
PREPARE president_history_add_stmt FROM @ddl;
EXECUTE president_history_add_stmt;
DEALLOCATE PREPARE president_history_add_stmt;

-- Validate and repair the exact user lookup index.
SET @has_user_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_user'
);
SET @user_index_exact = (
  SELECT COUNT(*) = 3
    AND SUM(CASE WHEN SEQ_IN_INDEX = 1 AND COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 2 AND COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN SEQ_IN_INDEX = 3 AND COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_user'
);
SET @ddl = IF(@has_user_index > 0 AND @user_index_exact = 0,
  'ALTER TABLE `organization_president_authorities` DROP INDEX `idx_org_president_authority_user`',
  'SELECT 1');
PREPARE president_user_index_drop_stmt FROM @ddl;
EXECUTE president_user_index_drop_stmt;
DEALLOCATE PREPARE president_user_index_drop_stmt;
SET @has_user_index = (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND INDEX_NAME = 'idx_org_president_authority_user'
);
SET @ddl = IF(@has_user_index = 0,
  'ALTER TABLE `organization_president_authorities` ADD INDEX `idx_org_president_authority_user` (`organization_id`, `user_id`, `academic_year_id`)',
  'SELECT 1');
PREPARE president_user_index_add_stmt FROM @ddl;
EXECUTE president_user_index_add_stmt;
DEALLOCATE PREPARE president_user_index_add_stmt;

-- Validate and repair composite membership and assignment foreign keys.
SET @membership_fk_exact = (
  SELECT COUNT(*) = 3
    AND SUM(CASE WHEN ORDINAL_POSITION = 1 AND COLUMN_NAME = 'membership_id' AND REFERENCED_COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN ORDINAL_POSITION = 2 AND COLUMN_NAME = 'organization_id' AND REFERENCED_COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN ORDINAL_POSITION = 3 AND COLUMN_NAME = 'user_id' AND REFERENCED_COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.KEY_COLUMN_USAGE
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_membership_scope'
    AND REFERENCED_TABLE_NAME = 'organization_members'
);
SET @membership_fk_exists = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_membership_scope'
);
SET @ddl = IF(@membership_fk_exists > 0 AND @membership_fk_exact = 0,
  'ALTER TABLE `organization_president_authorities` DROP FOREIGN KEY `fk_org_president_authority_membership_scope`',
  'SELECT 1');
PREPARE president_membership_fk_drop_stmt FROM @ddl;
EXECUTE president_membership_fk_drop_stmt;
DEALLOCATE PREPARE president_membership_fk_drop_stmt;
SET @membership_fk_exists = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_membership_scope'
);
SET @ddl = IF(@membership_fk_exists = 0,
  'ALTER TABLE `organization_president_authorities` ADD CONSTRAINT `fk_org_president_authority_membership_scope` FOREIGN KEY (`membership_id`, `organization_id`, `user_id`) REFERENCES `organization_members` (`id`, `organization_id`, `user_id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE president_membership_fk_add_stmt FROM @ddl;
EXECUTE president_membership_fk_add_stmt;
DEALLOCATE PREPARE president_membership_fk_add_stmt;

SET @assignment_fk_exact = (
  SELECT COUNT(*) = 4
    AND SUM(CASE WHEN ORDINAL_POSITION = 1 AND COLUMN_NAME = 'assignment_id' AND REFERENCED_COLUMN_NAME = 'id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN ORDINAL_POSITION = 2 AND COLUMN_NAME = 'organization_id' AND REFERENCED_COLUMN_NAME = 'organization_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN ORDINAL_POSITION = 3 AND COLUMN_NAME = 'academic_year_id' AND REFERENCED_COLUMN_NAME = 'academic_year_id' THEN 1 ELSE 0 END) = 1
    AND SUM(CASE WHEN ORDINAL_POSITION = 4 AND COLUMN_NAME = 'user_id' AND REFERENCED_COLUMN_NAME = 'user_id' THEN 1 ELSE 0 END) = 1
  FROM information_schema.KEY_COLUMN_USAGE
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_assignment_scope'
    AND REFERENCED_TABLE_NAME = 'organization_year_members'
);
SET @assignment_fk_exists = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_assignment_scope'
);
SET @ddl = IF(@assignment_fk_exists > 0 AND @assignment_fk_exact = 0,
  'ALTER TABLE `organization_president_authorities` DROP FOREIGN KEY `fk_org_president_authority_assignment_scope`',
  'SELECT 1');
PREPARE president_assignment_fk_drop_stmt FROM @ddl;
EXECUTE president_assignment_fk_drop_stmt;
DEALLOCATE PREPARE president_assignment_fk_drop_stmt;
SET @assignment_fk_exists = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_assignment_scope'
);
SET @ddl = IF(@assignment_fk_exists = 0,
  'ALTER TABLE `organization_president_authorities` ADD CONSTRAINT `fk_org_president_authority_assignment_scope` FOREIGN KEY (`assignment_id`, `organization_id`, `academic_year_id`, `user_id`) REFERENCES `organization_year_members` (`id`, `organization_id`, `academic_year_id`, `user_id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE president_assignment_fk_add_stmt FROM @ddl;
EXECUTE president_assignment_fk_add_stmt;
DEALLOCATE PREPARE president_assignment_fk_add_stmt;

-- Preserve actor foreign-key history; use RESTRICT for both actor references.
SET @has_designated_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_designated_by'
);
SET @designated_by_fk_restrict = (
  SELECT COUNT(*) = 1
  FROM information_schema.REFERENTIAL_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_designated_by'
    AND DELETE_RULE = 'RESTRICT'
);
SET @ddl = IF(@has_designated_by_fk > 0 AND @designated_by_fk_restrict = 0,
  'ALTER TABLE `organization_president_authorities` DROP FOREIGN KEY `fk_org_president_authority_designated_by`',
  'SELECT 1');
PREPARE president_designated_fk_drop_stmt FROM @ddl;
EXECUTE president_designated_fk_drop_stmt;
DEALLOCATE PREPARE president_designated_fk_drop_stmt;
SET @has_designated_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_designated_by'
);
SET @ddl = IF(@has_designated_by_fk = 0,
  'ALTER TABLE `organization_president_authorities` ADD CONSTRAINT `fk_org_president_authority_designated_by` FOREIGN KEY (`designated_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE president_designated_fk_add_stmt FROM @ddl;
EXECUTE president_designated_fk_add_stmt;
DEALLOCATE PREPARE president_designated_fk_add_stmt;

SET @has_revoked_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_revoked_by'
);
SET @revoked_by_fk_restrict = (
  SELECT COUNT(*) = 1
  FROM information_schema.REFERENTIAL_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_revoked_by'
    AND DELETE_RULE = 'RESTRICT'
);
SET @ddl = IF(@has_revoked_by_fk > 0 AND @revoked_by_fk_restrict = 0,
  'ALTER TABLE `organization_president_authorities` DROP FOREIGN KEY `fk_org_president_authority_revoked_by`',
  'SELECT 1');
PREPARE president_revoked_fk_drop_stmt FROM @ddl;
EXECUTE president_revoked_fk_drop_stmt;
DEALLOCATE PREPARE president_revoked_fk_drop_stmt;
SET @has_revoked_by_fk = (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'organization_president_authorities'
    AND CONSTRAINT_NAME = 'fk_org_president_authority_revoked_by'
);
SET @ddl = IF(@has_revoked_by_fk = 0,
  'ALTER TABLE `organization_president_authorities` ADD CONSTRAINT `fk_org_president_authority_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON DELETE RESTRICT',
  'SELECT 1');
PREPARE president_revoked_fk_add_stmt FROM @ddl;
EXECUTE president_revoked_fk_add_stmt;
DEALLOCATE PREPARE president_revoked_fk_add_stmt;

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
    SELECT 1
    FROM `users` actor
    INNER JOIN `user_roles` ur ON ur.user_id = actor.id
    INNER JOIN `roles` r ON r.id = ur.role_id AND r.name = 'system_admin'
    WHERE actor.id = NEW.designated_by
      AND actor.account_status = 'active'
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
      SELECT 1
      FROM `users` actor
      INNER JOIN `user_roles` ur ON ur.user_id = actor.id
      INNER JOIN `roles` r ON r.id = ur.role_id AND r.name = 'system_admin'
      WHERE actor.id = NEW.revoked_by
        AND actor.account_status = 'active'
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

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('062_explicit_president_authority');

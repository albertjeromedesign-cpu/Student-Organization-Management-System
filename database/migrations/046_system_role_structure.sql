-- Consolidate system roles while preserving legacy assignments for audit/recovery.
-- Run with the intended database already selected; this migration does not choose a schema.
-- MySQL commits table/procedure DDL implicitly; only the role-data work is transactional.

CREATE TABLE IF NOT EXISTS `schema_migrations` (
  `migration_key` VARCHAR(100) NOT NULL PRIMARY KEY,
  `applied_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `legacy_system_role_assignments` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `user_id` BIGINT NOT NULL,
  `role_id` INT NOT NULL,
  `role_name` VARCHAR(50) NOT NULL,
  `role_description` VARCHAR(255) NOT NULL,
  `assigned_at` TIMESTAMP NOT NULL,
  `assigned_by` BIGINT NULL,
  `archived_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_legacy_system_role_user_name` (`user_id`, `role_name`),
  INDEX `idx_legacy_system_role_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP PROCEDURE IF EXISTS `apply_046_system_role_structure`;
DELIMITER //
CREATE PROCEDURE `apply_046_system_role_structure`()
BEGIN
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  START TRANSACTION;

  IF EXISTS (
    SELECT 1
    FROM `user_roles` ur
    INNER JOIN `roles` r ON r.id = ur.role_id
    WHERE r.name NOT IN ('student', 'organization_member', 'system_admin')
      AND r.name NOT IN (
        'organization_officer',
        'college_council',
        'campus_council',
        'supreme_student_council',
        'ssc_staff',
        'ssc_admin'
      )
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 046 found unsupported legacy roles; no role data was changed.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM `user_roles` ur
    INNER JOIN `roles` r ON r.id = ur.role_id
    INNER JOIN `legacy_system_role_assignments` archived
      ON archived.user_id = ur.user_id
     AND archived.role_name = r.name
    WHERE r.name IN (
      'organization_officer',
      'college_council',
      'campus_council',
      'supreme_student_council',
      'ssc_staff',
      'ssc_admin'
    )
      AND NOT (
        archived.role_id <=> r.id
        AND archived.role_description <=> r.description
        AND archived.assigned_at <=> ur.assigned_at
        AND archived.assigned_by <=> ur.assigned_by
      )
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 046 found conflicting archived assignment metadata; no role data was changed.';
  END IF;

  INSERT IGNORE INTO `legacy_system_role_assignments`
    (`user_id`, `role_id`, `role_name`, `role_description`, `assigned_at`, `assigned_by`)
  SELECT ur.user_id, r.id, r.name, r.description, ur.assigned_at, ur.assigned_by
  FROM `user_roles` ur
  INNER JOIN `roles` r ON r.id = ur.role_id
  WHERE r.name IN (
    'organization_officer',
    'college_council',
    'campus_council',
    'supreme_student_council',
    'ssc_staff',
    'ssc_admin'
  );

  INSERT IGNORE INTO `roles` (`name`, `description`) VALUES
    ('student', 'Student member of the CSPC campus community'),
    ('organization_member', 'Active member of a recognized student organization'),
    ('system_admin', 'System administrator responsible for platform management');

  -- These explicitly supported legacy organization roles map to student, never system_admin.
  INSERT IGNORE INTO `user_roles` (`user_id`, `role_id`)
  SELECT DISTINCT ur.user_id, student_role.id
  FROM `user_roles` ur
  INNER JOIN `roles` legacy_role ON legacy_role.id = ur.role_id
  INNER JOIN `roles` student_role ON student_role.name = 'student'
  WHERE legacy_role.name IN (
    'organization_officer',
    'college_council',
    'campus_council',
    'supreme_student_council',
    'ssc_staff',
    'ssc_admin'
  );

  INSERT IGNORE INTO `user_roles` (`user_id`, `role_id`)
  SELECT DISTINCT om.user_id, member_role.id
  FROM `organization_members` om
  INNER JOIN `organizations` o ON o.id = om.organization_id
  INNER JOIN `roles` member_role ON member_role.name = 'organization_member'
  WHERE om.membership_status = 'active'
    AND o.organization_status = 'active';

  DELETE ur
  FROM `user_roles` ur
  INNER JOIN `roles` r ON r.id = ur.role_id
  WHERE r.name = 'organization_member'
    AND NOT EXISTS (
      SELECT 1
      FROM `organization_members` om
      INNER JOIN `organizations` o ON o.id = om.organization_id
      WHERE om.user_id = ur.user_id
        AND om.membership_status = 'active'
        AND o.organization_status = 'active'
    );

  DELETE ur
  FROM `user_roles` ur
  INNER JOIN `roles` r ON r.id = ur.role_id
  WHERE r.name NOT IN ('student', 'organization_member', 'system_admin');

  DELETE FROM `roles`
  WHERE `name` NOT IN ('student', 'organization_member', 'system_admin');

  INSERT IGNORE INTO `schema_migrations` (`migration_key`)
  VALUES ('046_system_role_structure');

  COMMIT;
END//
DELIMITER ;

CALL `apply_046_system_role_structure`();
DROP PROCEDURE `apply_046_system_role_structure`;

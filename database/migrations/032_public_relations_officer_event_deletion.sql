USE cspc_orbit;

DELETE up
FROM `user_permissions` up
WHERE up.permission_key = 'organization.event_delete'
  AND NOT EXISTS (
    SELECT 1
    FROM `organization_members` om
    INNER JOIN `users` u ON u.id = om.user_id
    INNER JOIN `organizations` o ON o.id = om.organization_id
    WHERE om.user_id = up.user_id
      AND om.membership_status = 'active'
      AND u.account_status = 'active'
      AND o.organization_status = 'active'
      AND LOWER(TRIM(om.position_title)) = 'public relations officer'
  );

INSERT IGNORE INTO `user_permissions`
  (`user_id`, `permission_key`, `granted_by`, `granted_at`)
SELECT DISTINCT om.user_id, 'organization.event_delete', NULL, CURRENT_TIMESTAMP
FROM `organization_members` om
INNER JOIN `users` u ON u.id = om.user_id
INNER JOIN `organizations` o ON o.id = om.organization_id
WHERE om.membership_status = 'active'
  AND u.account_status = 'active'
  AND o.organization_status = 'active'
  AND LOWER(TRIM(om.position_title)) = 'public relations officer';

INSERT IGNORE INTO `schema_migrations` (`migration_key`)
VALUES ('032_public_relations_officer_event_deletion');

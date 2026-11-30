async function syncOrganizationMemberRole(executor, userId) {
  const safeUserId = Number(userId);
  if (!Number.isSafeInteger(safeUserId) || safeUserId <= 0) {
    throw new TypeError('A valid user ID is required to synchronize organization membership roles.');
  }

  const [roleRows] = await executor.execute(
    "SELECT id FROM roles WHERE name = 'organization_member' LIMIT 1",
  );
  if (!roleRows.length) {
    throw new Error('The organization_member system role is missing; apply the system role migration.');
  }

  const [membershipRows] = await executor.execute(
    `SELECT 1
     FROM organization_members om
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.user_id = ? AND om.membership_status = 'active'
       AND o.organization_status = 'active'
     LIMIT 1`,
    [safeUserId],
  );

  if (membershipRows.length) {
    await executor.execute(
      'INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)',
      [safeUserId, roleRows[0].id],
    );
    return;
  }

  await executor.execute(
    `DELETE ur FROM user_roles ur
     INNER JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ? AND r.name = 'organization_member'`,
    [safeUserId],
  );
}

module.exports = { syncOrganizationMemberRole };

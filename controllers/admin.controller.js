// Admin controller for System Administrator functionality
const { pool } = require('../config/database');
const { logAuditEvent } = require('../services/audit.service');
const { createNotification } = require('../services/notification.service');
const {
  SYSTEM_PERMISSION_KEYS,
  PERMISSION_DETAILS,
  PERMISSION_DEPENDENCIES,
  findPermissionDependencyViolations,
} = require('../config/permission-keys');
const { SYSTEM_ROLE_NAMES } = require('../config/system-roles');
const { userHasPermission } = require('../utils/permissions');
const { removeProfilePhoto } = require('../utils/profile-photo');
const { syncOrganizationMemberRole } = require('../services/system-role.service');
const organizationAcademicYearService = require('../services/organization-academic-year.service');
const { getAdminDashboardAnalytics } = require('../services/admin-dashboard.service');
const { listAuditLogRows } = require('../services/audit-log-query.service');
const {
  MembershipWorkflowError,
  searchOrganizationAccounts,
  createOrganizationMembership,
} = require('../services/admin-organization-members.service');
const {
  getCollegeDepartmentName,
  InvalidCollegeDepartmentError,
  isCollegeDepartmentOrganization,
  listCollegeDepartments,
  validateCollegeDepartmentId,
} = require('../services/college-department.service');

const VALID_ACCOUNT_STATUSES = ['active', 'pending', 'suspended'];
const VALID_MEMBERSHIP_ROLES = ['member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser'];
const VALID_ORGANIZATION_STATUSES = ['active', 'pending', 'inactive'];
const VALID_ORGANIZATION_JOIN_ELIGIBILITY = ['all_students', 'department_only'];
const SYSTEM_ADMIN_PERMISSION = 'system.permission_manage';

function parsePositiveInteger(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  return null;
}

async function parseOrganizationForm(body) {
  const input = body && typeof body === 'object' ? body : {};
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const status = typeof input.status === 'string' ? input.status.trim() : '';
  const joinEligibility = typeof input.joinEligibility === 'string' ? input.joinEligibility.trim() : '';

  if (!name || name.length > 255 || description.length > 65535 ||
      !VALID_ORGANIZATION_STATUSES.includes(status) ||
      !VALID_ORGANIZATION_JOIN_ELIGIBILITY.includes(joinEligibility)) {
    return { error: 'Provide a valid organization name, description, status, and join eligibility.' };
  }

  let joinDepartmentId = null;
  if (joinEligibility === 'department_only') {
    try {
      joinDepartmentId = await validateCollegeDepartmentId(input.joinDepartmentId);
    } catch (error) {
      if (error instanceof InvalidCollegeDepartmentError) {
        return { error: 'Select an active College Department for department-restricted eligibility.' };
      }
      throw error;
    }
  }

  return {
    values: {
      name,
      description,
      status,
      joinEligibility,
      joinDepartmentId,
    },
  };
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function isAjaxRequest(req) {
  return req.get?.('X-Requested-With') === 'XMLHttpRequest';
}

async function withMembershipRoleSync(operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const userId = await operation(connection);
    if (userId) await syncOrganizationMemberRole(connection, userId);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function respondToUserDeletion(req, res, { status = 200, type = 'success', message, redirectUrl = '/admin/users' }) {
  if (isAjaxRequest(req)) {
    return res.status(status).json({
      success: status < 400,
      message,
      redirectUrl: status < 400 ? redirectUrl : undefined,
    });
  }
  setFlash(req, type, message);
  return res.redirect(redirectUrl);
}

async function fetchUserPermissionKeys(userId, executor = pool) {
  const [rows] = await executor.execute(
    `SELECT permission_key FROM user_permissions
     WHERE user_id = ? AND permission_key IN (${SYSTEM_PERMISSION_KEYS.map(() => '?').join(', ')})
     ORDER BY permission_key`,
    [userId, ...SYSTEM_PERMISSION_KEYS]
  );
  return rows.map((row) => row.permission_key);
}

function hasPermission(req, permissionKey) {
  return userHasPermission(req.currentUser, permissionKey);
}

async function hasOtherActivePermissionManagingAdministrator(executor, userId) {
  const [rows] = await executor.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     INNER JOIN user_permissions up ON up.user_id = u.id AND up.permission_key = ?
     WHERE u.account_status = 'active' AND u.id <> ?
     LIMIT 1
     FOR UPDATE`,
    [SYSTEM_ADMIN_PERMISSION, userId]
  );
  return rows.length > 0;
}

async function preservesActiveAdministratorAccess(executor, {
  userId,
  wasAccessManager,
  accountStatus,
  roleNames,
  permissionKeys,
}) {
  if (!wasAccessManager) return true;
  const retainsAccess = accountStatus === 'active' &&
    roleNames.includes('system_admin') &&
    permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
  return retainsAccess || hasOtherActivePermissionManagingAdministrator(executor, userId);
}

async function getUserFull(userId) {
  const [userRows] = await pool.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
  const user = userRows[0];
  if (!user) return null;

  const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [roleRows] = await pool.execute(
    `SELECT r.id, r.name, r.description
     FROM roles r INNER JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = ? AND r.name IN (${roleNamePlaceholders})
       AND (
         r.name <> 'organization_member'
         OR EXISTS (
           SELECT 1 FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ur.user_id
             AND om.membership_status = 'active'
             AND o.organization_status = 'active'
         )
       )
     ORDER BY r.name`,
    [userId, ...SYSTEM_ROLE_NAMES]
  );

  const [membershipRows] = await pool.execute(
    `SELECT om.id AS membership_id, om.organization_id, o.name AS organization_name, om.membership_role, om.position_title, om.membership_status, om.joined_at
     FROM organization_members om
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.user_id = ? ORDER BY o.name`,
    [userId]
  );

  const currentPermissions = await fetchUserPermissionKeys(userId);
  const [departmentRows] = await pool.execute(
    `SELECT name FROM organizations WHERE id = ?`,
    [user.college_department_id]
  );

  return {
    ...user,
    college_department_name: getCollegeDepartmentName({
      name: departmentRows[0]?.name,
    }),
    roles: roleRows,
    roleNames: roleRows.map((row) => row.name),
    memberships: membershipRows,
    permissions: currentPermissions,
  };
}

async function getRoleList() {
  const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT id, name, description FROM roles WHERE name IN (${roleNamePlaceholders}) ORDER BY name`,
    [...SYSTEM_ROLE_NAMES]
  );
  return rows;
}

async function showDashboard(req, res, next) {
  try {
    const canViewAuditLogs = hasPermission(req, 'system.audit_view');
    const [{ stats, departments }, recentAuditLogResult] = await Promise.all([
      getAdminDashboardAnalytics(),
      canViewAuditLogs
        ? listAuditLogRows({ scope: 'system' }, { limit: 5, offset: 0 })
        : Promise.resolve([]),
    ]);
    const canViewUserAdministration = hasPermission(req, 'system.user_manage') || hasPermission(req, 'system.permission_manage');
    const canManageOrganizations = hasPermission(req, 'system.organization_manage');
    const canManagePermissions = hasPermission(req, 'system.permission_manage');
    res.renderPage('admin/dashboard', {
      pageTitle: 'System Administrator Dashboard',
      extraScripts: ['/js/admin-dashboard-departments.js'],
      stats,
      departments,
      recentAuditLogs: recentAuditLogResult,
      canViewUserAdministration,
      canManageOrganizations,
      canManagePermissions,
      canViewAuditLogs,
    });
  } catch (err) {
    next(err);
  }
}

async function listUsers(req, res, next) {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const roleFilter = typeof req.query.role === 'string' ? req.query.role.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    let sql = `
      SELECT u.id, u.first_name, u.last_name, u.username, u.email, u.account_status, u.created_at,
             GROUP_CONCAT(DISTINCT r.name ORDER BY r.name SEPARATOR ', ') AS role_names,
             GROUP_CONCAT(DISTINCT CASE WHEN om.position_title IS NOT NULL
               THEN CONCAT(o.name, ': ', om.position_title) END
               ORDER BY CASE WHEN om.position_title IS NOT NULL
                 THEN CONCAT(o.name, ': ', om.position_title) END SEPARATOR ' | ') AS position_titles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
        AND r.name IN ('student', 'organization_member', 'system_admin')
        AND (
          r.name <> 'organization_member'
          OR EXISTS (
            SELECT 1 FROM organization_members active_om
            INNER JOIN organizations active_o ON active_o.id = active_om.organization_id
            WHERE active_om.user_id = u.id
              AND active_om.membership_status = 'active'
              AND active_o.organization_status = 'active'
          )
        )
      LEFT JOIN organization_members om ON om.user_id = u.id
      LEFT JOIN organizations o ON o.id = om.organization_id
      WHERE 1 = 1
    `;
    const params = [];

    if (search) {
      sql += ' AND (u.email LIKE ? OR u.username LIKE ? OR CONCAT(u.first_name, " ", u.last_name) LIKE ? OR u.student_id LIKE ?)';
      const likeSearch = `%${search}%`;
      params.push(likeSearch, likeSearch, likeSearch, likeSearch);
    }

    if (roleFilter) {
      sql += ' AND r.name = ?';
      params.push(roleFilter);
    }

    if (statusFilter) {
      sql += ' AND u.account_status = ?';
      params.push(statusFilter);
    }

    sql += ' GROUP BY u.id, u.first_name, u.last_name, u.username, u.email, u.account_status, u.created_at ORDER BY u.created_at DESC';

    const [rows] = await pool.execute(sql, params);
    const [roleRows] = await pool.execute('SELECT name FROM roles ORDER BY name');

    res.renderPage('admin/users', {
      pageTitle: 'User Management',
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/admin-user-delete.js'],
      users: rows,
      roleOptions: roleRows,
      filters: { search, role: roleFilter, status: statusFilter },
      accountStatuses: VALID_ACCOUNT_STATUSES,
      canViewUserAdministration: hasPermission(req, 'system.user_manage') || hasPermission(req, 'system.permission_manage'),
      canManageUsers: hasPermission(req, 'system.user_manage'),
    });
  } catch (err) {
    next(err);
  }
}

async function showUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const user = await getUserFull(userId);
    if (!user) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'User Not Found' });
    }

    const [orgRows] = await pool.execute('SELECT id, name FROM organizations ORDER BY name');
    const collegeDepartmentRows = await listCollegeDepartments();
    const [councilAffiliations] = await pool.execute(
      `SELECT DISTINCT o.id
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.user_id = ?
         AND om.membership_status = 'active'
         AND o.organization_status = 'active'
         AND o.is_college_department = 1`,
      [userId]
    );
    const roles = await getRoleList();
    const [permissionRows] = await pool.execute(
      `SELECT permission_key FROM user_permissions
       WHERE user_id = ? AND permission_key IN (${SYSTEM_PERMISSION_KEYS.map(() => '?').join(', ')})
       ORDER BY permission_key`,
      [userId, ...SYSTEM_PERMISSION_KEYS]
    );

    res.renderPage('admin/user-detail', {
      pageTitle: `${user.email} | User Detail`,
      extraScripts: ['/js/admin-user-delete.js', '/js/admin-user-permissions.js'],
      user,
      accountStatuses: VALID_ACCOUNT_STATUSES,
      collegeDepartments: collegeDepartmentRows,
      hasAmbiguousCollegeDepartment: councilAffiliations.length > 1,
      allRoles: roles,
      allOrganizations: orgRows,
      allPermissions: SYSTEM_PERMISSION_KEYS,
      permissionDetails: PERMISSION_DETAILS,
      permissionDependencies: PERMISSION_DEPENDENCIES,
      userPermissions: permissionRows.map((row) => row.permission_key),
      canManageUsers: hasPermission(req, 'system.user_manage'),
      canManagePermissions: hasPermission(req, 'system.permission_manage'),
    });
  } catch (err) {
    next(err);
  }
}

async function updateUserCollegeDepartment(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = parsePositiveInteger(req.params.userId);
    const collegeDepartmentId = parsePositiveInteger(req.body.collegeDepartmentId);
    if (!userId || !collegeDepartmentId) {
      setFlash(req, 'error', 'Select a valid College Department.');
      return res.redirect(`/admin/users/${req.params.userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [departmentRows] = await connection.execute(
      `SELECT id, is_college_department FROM organizations
       WHERE id = ? AND organization_status = 'active'
       FOR UPDATE`,
      [collegeDepartmentId]
    );
    if (!departmentRows.length || !isCollegeDepartmentOrganization(departmentRows[0])) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'The selected College Department does not exist or is inactive.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const [userRows] = await connection.execute(
      'SELECT id, college_department_id FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!userRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }

    await connection.execute(
      'UPDATE users SET college_department_id = ? WHERE id = ?',
      [collegeDepartmentId, userId]
    );
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.college_department.update',
      targetType: 'user',
      targetId: userId,
      details: {
        previousCollegeDepartmentId: userRows[0].college_department_id,
        collegeDepartmentId,
      },
      ipAddress: req.ip,
      connection,
    });

    await connection.commit();
    transactionStarted = false;
    setFlash(req, 'success', 'College Department updated successfully.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (error) {
    if (transactionStarted && connection) {
      await connection.rollback();
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}

async function deleteUser(req, res, next) {
  let connection;
  let transactionStarted = false;
  let deletionUserId = null;
  try {
    const userId = parsePositiveInteger(req.params.userId);
    deletionUserId = userId;
    if (!userId) {
      return respondToUserDeletion(req, res, {
        status: 400,
        type: 'error',
        message: 'Choose a valid user account.',
      });
    }
    if (userId === Number(req.currentUser.id)) {
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot delete your own account from the admin console.',
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [lockedRows] = await connection.execute(
      'SELECT id, email, account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!lockedRows.length) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 404,
        type: 'error',
        message: 'User not found.',
      });
    }

    const [targetRoleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? FOR UPDATE`,
      [userId]
    );
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);
    const roleNames = targetRoleRows.map((row) => row.name);
    const account = lockedRows[0];
    const bootstrapAdminEmail = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
    if (
      bootstrapAdminEmail &&
      String(account.email).toLowerCase() === bootstrapAdminEmail
    ) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'The configured bootstrap System Administrator account is protected and cannot be deleted here.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

    const hasSystemAdminRole = roleNames.includes('system_admin');
    if (hasSystemAdminRole) {
      const [adminRows] = await connection.execute(
        `SELECT u.id
         FROM users u
         INNER JOIN user_roles ur ON ur.user_id = u.id
         INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
         ORDER BY u.id
         FOR UPDATE`
      );
      if (adminRows.length <= 1) {
        await connection.rollback();
        transactionStarted = false;
        return respondToUserDeletion(req, res, {
          status: 409,
          type: 'error',
          message: 'You cannot delete the last remaining System Administrator.',
          redirectUrl: `/admin/users/${userId}`,
        });
      }
    }

    const wasAccessManager = account.account_status === 'active' &&
      hasSystemAdminRole &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    if (wasAccessManager && !(await hasOtherActivePermissionManagingAdministrator(connection, userId))) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot delete the last active System Administrator with system.permission_manage.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

    const [profilePhotoRows] = await connection.execute(
      'SELECT profile_photo_path FROM users WHERE id = ?',
      [userId]
    );

    await connection.execute(
      `DELETE FROM sessions
       WHERE CASE
         WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?
         ELSE 0
       END`,
      [String(userId)]
    );
    await connection.execute('UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id = ?', [userId]);
    await connection.execute('UPDATE event_review_history SET actor_user_id = NULL WHERE actor_user_id = ?', [userId]);
    await connection.execute('UPDATE events SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE organization_documents SET uploaded_by = NULL WHERE uploaded_by = ?', [userId]);
    await connection.execute('UPDATE organization_meeting_minutes SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE event_approved_proposal_documents SET linked_by = NULL WHERE linked_by = ?', [userId]);
    await connection.execute(
      `UPDATE membership_applications
       SET status = 'withdrawn', review_note = 'Applicant account deleted'
       WHERE user_id = ? AND status = 'pending'`,
      [userId]
    );
    await connection.execute('UPDATE membership_applications SET reviewed_by = NULL WHERE reviewed_by = ?', [userId]);
    await connection.execute('UPDATE event_attendance SET verified_by = NULL WHERE verified_by = ?', [userId]);
    await connection.execute('DELETE FROM event_registrations WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE event_attendance SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE membership_applications SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE organization_year_members SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM notifications WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM organization_members WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE user_roles SET assigned_by = NULL WHERE assigned_by = ?', [userId]);
    await connection.execute('UPDATE user_permissions SET granted_by = NULL WHERE granted_by = ?', [userId]);
    await connection.execute('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    const [deleteResult] = await connection.execute('DELETE FROM users WHERE id = ?', [userId]);
    if (Number(deleteResult.affectedRows) !== 1) {
      throw Object.assign(new Error('The selected user account was not deleted.'), {
        code: 'ADMIN_USER_DELETE_NOT_APPLIED',
      });
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.deleted',
      targetType: 'user',
      targetId: userId,
      details: { deletedUserId: userId },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (profilePhotoRows?.[0]?.profile_photo_path) {
      try {
        await removeProfilePhoto(profilePhotoRows[0].profile_photo_path);
      } catch (cleanupError) {
        console.error('[admin] Deleted account profile photo could not be removed.', cleanupError);
      }
    }

    setFlash(req, 'success', 'User deleted successfully.');
    if (isAjaxRequest(req)) {
      return respondToUserDeletion(req, res, {
        message: 'User deleted successfully.',
        redirectUrl: '/admin/users',
      });
    }
    return res.redirect('/admin/users');
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'User deletion failed and its transaction could not be rolled back.'));
      }
    }
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_NO_REFERENCED_ROW_2') {
      console.error('[admin] Account deletion was blocked by a foreign-key constraint.', {
        userId: deletionUserId,
        code: err.code,
      });
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'This account is still referenced by records that cannot be safely removed. No changes were committed.',
      });
    }
    if (err.code === 'ADMIN_USER_DELETE_NOT_APPLIED') {
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'The account was not deleted because it no longer exists. Refresh the user list and try again.',
      });
    }
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR' || err.code === 'ER_BAD_NULL_ERROR') {
      console.error('[admin] Account deletion requires a database migration.', {
        userId: deletionUserId,
        code: err.code,
      });
      return respondToUserDeletion(req, res, {
        status: 503,
        type: 'error',
        message: 'User deletion is unavailable because the database schema is missing a required migration. Contact the database administrator.',
      });
    }
    return next(err);
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

async function updateUserStatus(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const { status } = req.body;
    if (!VALID_ACCOUNT_STATUSES.includes(status)) {
      setFlash(req, 'error', 'Invalid account status.');
      return res.redirect(`/admin/users/${userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }
    const [roleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const roleNames = roleRows.map((row) => row.name);
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);

    const [activeAdminRows] = await connection.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
       WHERE u.account_status = 'active'
       ORDER BY u.id
       FOR UPDATE`
    );
    if (
      status !== 'active' &&
      roleNames.includes('system_admin') &&
      activeAdminRows.length === 1 &&
      Number(activeAdminRows[0].id) === userId
    ) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'You cannot deactivate the last active system administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const wasAccessManager = targetRows[0].account_status === 'active' &&
      roleNames.includes('system_admin') &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: status,
      roleNames,
      permissionKeys,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep at least one active System Administrator with system.permission_manage.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute('UPDATE users SET account_status = ? WHERE id = ?', [status, userId]);
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.status_updated',
      targetType: 'user',
      targetId: userId,
      details: { newStatus: status },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (Number(req.currentUser.id) === userId && status !== 'active') {
      req.session.destroy(() => res.redirect(`/login?account=${encodeURIComponent(status)}`));
      return;
    }

    setFlash(req, 'success', `Account status updated to ${status}.`);
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Account status update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function updateUserRole(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const incoming = Array.isArray(req.body.roles) ? req.body.roles : (req.body.role ? [req.body.role] : []);
    if (!incoming.length || incoming.some((role) => typeof role !== 'string' || !SYSTEM_ROLE_NAMES.includes(role)) ||
        new Set(incoming).size !== incoming.length) {
      setFlash(req, 'error', 'Select valid system roles without duplicates.');
      return res.redirect(`/admin/users/${userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }

    const [allRoles] = await connection.execute('SELECT id, name FROM roles WHERE name IN (?)', [incoming]);
    if (allRoles.length !== incoming.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'One or more selected roles do not exist.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const selectedRoleNames = allRoles.map((role) => role.name);
    const [activeMembershipRows] = await connection.execute(
      `SELECT 1
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.user_id = ? AND om.membership_status = 'active'
         AND o.organization_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [userId]
    );
    if (Boolean(activeMembershipRows.length) !== selectedRoleNames.includes('organization_member')) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(
        req,
        'error',
        activeMembershipRows.length
          ? 'Organization Member is assigned automatically while an active organization membership exists.'
          : 'Organization Member can only be assigned to a user with an active organization membership.'
      );
      return res.redirect(`/admin/users/${userId}`);
    }
    const [currentRoleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const currentRoleNames = currentRoleRows.map((row) => row.name);
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);
    const [activeAdminRows] = await connection.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
       WHERE u.account_status = 'active'
       ORDER BY u.id
       FOR UPDATE`
    );

    if (targetRows[0].account_status === 'active' &&
        currentRoleNames.includes('system_admin') &&
        !selectedRoleNames.includes('system_admin') &&
        activeAdminRows.length === 1 &&
        Number(activeAdminRows[0].id) === userId) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'You cannot remove the last system administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const wasAccessManager = targetRows[0].account_status === 'active' &&
      currentRoleNames.includes('system_admin') &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: targetRows[0].account_status,
      roleNames: selectedRoleNames,
      permissionKeys,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep at least one active System Administrator with system.permission_manage.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    const roleAssignments = allRoles.map((role) => [userId, role.id]);
    if (roleAssignments.length) {
      await connection.execute(
        'INSERT INTO user_roles (user_id, role_id) VALUES ?',
        [roleAssignments]
      );
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.role_updated',
      targetType: 'user',
      targetId: userId,
      details: { roles: selectedRoleNames },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (Number(req.currentUser.id) === userId && !selectedRoleNames.includes('system_admin')) {
      req.session.destroy(() => res.redirect('/login?role_change=applied'));
      return;
    }

    setFlash(req, 'success', 'System roles updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Role update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function updateUserPermissions(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const selectedPermissions = Array.isArray(req.body.permissions) ? req.body.permissions : (req.body.permissions ? [req.body.permissions] : []);
    if (selectedPermissions.some((permissionName) =>
      typeof permissionName !== 'string' || !SYSTEM_PERMISSION_KEYS.includes(permissionName)
    )) {
      setFlash(req, 'error', 'One or more selected permissions are not supported.');
      return res.redirect(`/admin/users/${userId}`);
    }
    const valid = [...new Set(selectedPermissions)];
    const dependencyViolations = findPermissionDependencyViolations(valid);
    if (dependencyViolations.length) {
      const { permission, dependency } = dependencyViolations[0];
      setFlash(req, 'error', `${permission} requires ${dependency}. Select both permissions explicitly.`);
      return res.redirect(`/admin/users/${userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }
    const [currentRoles] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const roleNames = currentRoles.map((row) => row.name);
    const currentPermissions = await fetchUserPermissionKeys(userId, connection);
    const wasAccessManager = targetRows[0].account_status === 'active' &&
      roleNames.includes('system_admin') &&
      currentPermissions.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: targetRows[0].account_status,
      roleNames,
      permissionKeys: valid,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep system.permission_manage assigned to at least one active System Administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute(
      `DELETE FROM user_permissions
       WHERE user_id = ? AND permission_key IN (${SYSTEM_PERMISSION_KEYS.map(() => '?').join(', ')})`,
      [userId, ...SYSTEM_PERMISSION_KEYS]
    );
    if (valid.length) {
      const values = valid.map(() => '(?, ?, ?, CURRENT_TIMESTAMP)').join(', ');
      const params = valid.flatMap((permissionName) => [userId, permissionName, req.currentUser.id]);
      await connection.execute(`INSERT INTO user_permissions (user_id, permission_key, granted_by, granted_at) VALUES ${values}`, params);
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.permissions_updated',
      targetType: 'user',
      targetId: userId,
      details: { permissions: valid },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'User permissions updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Permission update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function addUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const orgId = parsePositiveInteger(req.body.organizationId);
    const role = typeof req.body.role === 'string' ? req.body.role.trim() : '';
    const status = typeof req.body.status === 'string' ? req.body.status.trim() : 'active';

    if (!orgId || !VALID_MEMBERSHIP_ROLES.includes(role)) {
      setFlash(req, 'error', 'Select a valid organization and membership role.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const [userRows] = await pool.execute('SELECT id FROM users WHERE id = ? LIMIT 1', [userId]);
    const [organizationRows] = await pool.execute('SELECT id FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!userRows.length || !organizationRows.length) {
      setFlash(req, 'error', 'Select an existing user and organization.');
      return res.redirect(`/admin/users/${userId}`);
    }

    if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
      setFlash(req, 'error', 'Invalid membership status.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await withMembershipRoleSync(async (connection) => {
      await connection.execute(
        `INSERT INTO organization_members (organization_id, user_id, membership_role, membership_status, joined_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE membership_role = VALUES(membership_role), membership_status = VALUES(membership_status), academic_year_deactivated_id = NULL`,
        [orgId, userId, role, status]
      );
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.added',
        targetType: 'membership',
        details: { userId, organizationId: orgId, role, status },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership added.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function updateUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const membershipId = Number(req.params.membershipId);
    const { role, status } = req.body;
    const updates = [];
    const params = [];

    if (role) {
      if (!VALID_MEMBERSHIP_ROLES.includes(role)) {
        setFlash(req, 'error', 'Invalid membership role.');
        return res.redirect(`/admin/users/${userId}`);
      }
      updates.push('membership_role = ?');
      params.push(role);
    }

    if (status) {
      if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
        setFlash(req, 'error', 'Invalid membership status.');
        return res.redirect(`/admin/users/${userId}`);
      }
      updates.push('membership_status = ?');
      params.push(status);
      updates.push('academic_year_deactivated_id = NULL');
    }

    if (!updates.length) {
      setFlash(req, 'error', 'No membership fields were updated.');
      return res.redirect(`/admin/users/${userId}`);
    }

    params.push(membershipId, userId);
    const sql = `UPDATE organization_members SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`;
    await withMembershipRoleSync(async (connection) => {
      await connection.execute(sql, params);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.updated',
        targetType: 'membership',
        details: { userId, membershipId, role, status },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function removeUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const membershipId = Number(req.params.membershipId);
    await withMembershipRoleSync(async (connection) => {
      await connection.execute('DELETE FROM organization_members WHERE id = ? AND user_id = ?', [membershipId, userId]);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.removed',
        targetType: 'membership',
        details: { userId, membershipId },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership removed.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function listOrganizations(req, res, next) {
  try {
    const [rows] = await pool.execute(
      `SELECT id, name, description, join_eligibility, join_department_id, organization_status
       FROM organizations ORDER BY name`
    );
    const collegeDepartments = await listCollegeDepartments();
    const activeDepartmentIds = new Set(collegeDepartments.map((department) => Number(department.id)));
    const inactiveDepartmentIds = [...new Set(rows
      .filter((organization) => organization.join_eligibility === 'department_only')
      .map((organization) => Number(organization.join_department_id))
      .filter((id) => Number.isSafeInteger(id) && id > 0 && !activeDepartmentIds.has(id)))];

    if (inactiveDepartmentIds.length) {
      const placeholders = inactiveDepartmentIds.map(() => '?').join(', ');
      const [inactiveDepartmentRows] = await pool.execute(
        `SELECT id, name, is_college_department, organization_status
         FROM organizations WHERE id IN (${placeholders})`,
        inactiveDepartmentIds
      );
      inactiveDepartmentRows.forEach((department) => {
        if (!isCollegeDepartmentOrganization(department)) return;
        collegeDepartments.push({
          id: department.id,
          name: getCollegeDepartmentName(department),
          inactive: department.organization_status !== 'active',
        });
      });
    }

    res.renderPage('admin/organizations', {
      pageTitle: 'Organization Management',
      organizations: rows,
      collegeDepartments,
      canManageOrganizations: hasPermission(req, 'system.organization_manage'),
      extraScripts: ['/js/admin-organization-eligibility.js', '/js/admin-organization-edit.js'],
    });
  } catch (err) {
    next(err);
  }
}

async function showCreateOrganizationForm(req, res, next) {
  try {
    const collegeDepartments = await listCollegeDepartments();
    res.renderPage('admin/organization-create', {
      pageTitle: 'Create Organization',
      collegeDepartments,
      extraScripts: ['/js/admin-organization-eligibility.js'],
    });
  } catch (err) {
    next(err);
  }
}

async function createOrganization(req, res, next) {
  try {
    const parsed = await parseOrganizationForm(req.body);
    if (parsed.error) {
      setFlash(req, 'error', parsed.error);
      return res.redirect('/admin/organizations/create');
    }

    const { name, description, status, joinEligibility, joinDepartmentId } = parsed.values;
    await pool.execute(
      `INSERT INTO organizations
       (name, description, organization_status, join_eligibility, join_department_id)
       VALUES (?, ?, ?, ?, ?)`,
      [name, description || '', status, joinEligibility, joinDepartmentId]
    );

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.organization.created',
      targetType: 'organization',
      details: { name, status, joinEligibility, joinDepartmentId },
    });

    setFlash(req, 'success', 'Organization created.');
    return res.redirect('/admin/organizations');
  } catch (err) {
    return next(err);
  }
}

async function updateOrganization(req, res, next) {
  const orgId = parsePositiveInteger(req.params.orgId);
  if (!orgId) {
    if (isAjaxRequest(req)) {
      return res.status(400).json({ success: false, message: 'Invalid organization.' });
    }
    setFlash(req, 'error', 'Invalid organization.');
    return res.redirect('/admin/organizations');
  }

  try {
    const parsed = await parseOrganizationForm(req.body);
    if (parsed.error) {
      if (isAjaxRequest(req)) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      setFlash(req, 'error', parsed.error);
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [orgRows] = await pool.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1',
      [orgId]
    );
    if (!orgRows.length) {
      if (isAjaxRequest(req)) {
        return res.status(404).json({ success: false, message: 'Organization not found.' });
      }
      setFlash(req, 'error', 'Organization not found.');
      return res.redirect('/admin/organizations');
    }

    const { name, description, status, joinEligibility, joinDepartmentId } = parsed.values;
    await pool.execute(
      `UPDATE organizations
       SET name = ?, description = ?, organization_status = ?,
           join_eligibility = ?, join_department_id = ?
       WHERE id = ?`,
      [name, description || '', status, joinEligibility, joinDepartmentId, orgId]
    );

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.organization.updated',
      targetType: 'organization',
      targetId: orgId,
      details: { name, status, joinEligibility, joinDepartmentId },
    });

    if (isAjaxRequest(req)) {
      return res.json({
        success: true,
        organization: {
          id: orgId,
          name,
          description: description || '',
          status,
          joinEligibility,
          joinDepartmentId,
        },
      });
    }

    setFlash(req, 'success', 'Organization settings updated.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    return next(err);
  }
}

async function showOrganization(req, res, next) {
  try {
    const orgId = Number(req.params.orgId);
    const [orgRows] = await pool.execute(
      `SELECT id, name, description, logo_path, cover_path,
              join_eligibility, join_department_id, organization_status, created_at
       FROM organizations WHERE id = ? LIMIT 1`,
      [orgId]
    );
    const organization = orgRows[0];
    if (!organization) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
    }

    const collegeDepartments = await listCollegeDepartments();
    if (
      organization.join_department_id &&
      !collegeDepartments.some((department) => Number(department.id) === Number(organization.join_department_id))
    ) {
      const [savedDepartmentRows] = await pool.execute(
        `SELECT id, name, is_college_department, organization_status
         FROM organizations
         WHERE id = ?
         LIMIT 1`,
        [organization.join_department_id]
      );
      if (savedDepartmentRows.length && isCollegeDepartmentOrganization(savedDepartmentRows[0])) {
        collegeDepartments.push({
          id: savedDepartmentRows[0].id,
          name: getCollegeDepartmentName(savedDepartmentRows[0]),
          inactive: savedDepartmentRows[0].organization_status !== 'active',
        });
      }
    }

    const { academicYear, positions } = await organizationAcademicYearService.listCurrentOrganizationYearPositions(orgId);
    const [members] = await pool.execute(
      `SELECT om.id AS membership_id, u.id AS user_id, CONCAT(u.first_name, ' ', u.last_name) AS full_name,
              u.email, om.membership_role, COALESCE(yearPosition.title, om.position_title) AS position_title,
              om.membership_status
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       LEFT JOIN organization_year_members yearMember
         ON yearMember.organization_id = om.organization_id
         AND yearMember.user_id = om.user_id
         AND yearMember.academic_year_id = ?
       LEFT JOIN organization_year_positions yearPosition
         ON yearPosition.id = yearMember.position_id
         AND yearPosition.organization_id = yearMember.organization_id
         AND yearPosition.academic_year_id = yearMember.academic_year_id
       WHERE om.organization_id = ? ORDER BY u.last_name, u.first_name`,
      [academicYear ? academicYear.id : null, orgId]
    );

    res.renderPage('admin/organization-detail', {
      pageTitle: `${organization.name} | Details`,
      organization,
      members,
      academicYear,
      organizationPositions: positions,
      collegeDepartments,
      membershipRoles: VALID_MEMBERSHIP_ROLES,
      canManageBranding: true,
      brandingAction: `/admin/organizations/${orgId}/branding`,
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/admin-organization-eligibility.js', '/js/admin-organization-member-search.js'],
    });
  } catch (err) {
    next(err);
  }
}

async function searchOrganizationMemberAccounts(req, res, next) {
  try {
    const accounts = await searchOrganizationAccounts({
      organizationId: req.params.orgId,
      query: req.query.q === undefined ? '' : req.query.q,
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ accounts });
  } catch (err) {
    if (err instanceof MembershipWorkflowError) {
      return res.status(err.status).json({ message: err.message });
    }
    return next(err);
  }
}

async function addMembership(req, res, next) {
  try {
    const orgId = parsePositiveInteger(req.params.orgId);
    await createOrganizationMembership({
      organizationId: orgId,
      userId: req.body && req.body.userId,
      positionId: req.body && req.body.positionId,
      actorId: req.currentUser.id,
    });

    setFlash(req, 'success', 'Member added and position assigned.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    if (err instanceof MembershipWorkflowError) {
      const orgId = parsePositiveInteger(req.params.orgId);
      setFlash(req, 'error', err.message);
      return res.redirect(`/admin/organizations/${orgId}`);
    }
    return next(err);
  }
}

async function updateMembership(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const orgId = Number(req.params.orgId);
    const membershipId = Number(req.params.membershipId);
    const role = (req.body.role || '').trim();
    const status = (req.body.status || '').trim();
    const updates = [];
    const params = [];

    if (role) {
      if (!VALID_MEMBERSHIP_ROLES.includes(role)) {
        setFlash(req, 'error', 'Invalid membership role.');
        return res.redirect(`/admin/organizations/${orgId}`);
      }
      updates.push('membership_role = ?');
      params.push(role);
    }

    if (status) {
      if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
        setFlash(req, 'error', 'Invalid membership status.');
        return res.redirect(`/admin/organizations/${orgId}`);
      }
      updates.push('membership_status = ?');
      params.push(status);
      updates.push('academic_year_deactivated_id = NULL');
    }

    if (!updates.length) {
      setFlash(req, 'error', 'No membership updates were supplied.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    params.push(membershipId, orgId);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const [membershipRows] = await connection.execute(
      'SELECT user_id FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE',
      [membershipId, orgId]
    );
    if (membershipRows.length) {
      await connection.execute(
        `UPDATE organization_members SET ${updates.join(', ')} WHERE id = ? AND organization_id = ?`,
        params
      );
      await syncOrganizationMemberRole(connection, membershipRows[0].user_id);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.updated',
        targetType: 'membership',
        details: { organizationId: orgId, membershipId, role, status },
        connection,
      });
    }
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Membership updated.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    if (transactionStarted && connection) await connection.rollback();
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function removeMembership(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const orgId = Number(req.params.orgId);
    const membershipId = Number(req.params.membershipId);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const [membershipRows] = await connection.execute(
      'SELECT user_id FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE',
      [membershipId, orgId]
    );
    if (membershipRows.length) {
      await connection.execute('DELETE FROM organization_members WHERE id = ? AND organization_id = ?', [membershipId, orgId]);
      await syncOrganizationMemberRole(connection, membershipRows[0].user_id);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.removed',
        targetType: 'membership',
        details: { organizationId: orgId, membershipId },
        connection,
      });
    }
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Membership removed.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    if (transactionStarted && connection) {
      await connection.rollback();
      transactionStarted = false;
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function deleteOrganization(req, res, next) {
  let orgId;
  let connection;
  let transactionStarted = false;
  try {
    orgId = Number(req.params.orgId);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [orgRows] = await connection.execute(
      'SELECT id, name, join_department_id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!orgRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Organization not found.');
      return res.redirect('/admin/organizations');
    }

    const [memberRows] = await connection.execute(
      'SELECT id FROM organization_members WHERE organization_id = ? LIMIT 1',
      [orgId]
    );
    if (memberRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Remove all organization memberships before deleting the organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [departmentUsers] = await connection.execute(
      'SELECT id FROM users WHERE college_department_id = ? LIMIT 1',
      [orgId]
    );
    if (departmentUsers.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Reassign users to another College Department before deleting this organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [dependentOrganizations] = await connection.execute(
      'SELECT id FROM organizations WHERE join_department_id = ? AND id <> ? LIMIT 1',
      [orgId, orgId]
    );
    if (dependentOrganizations.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Reassign organizations that use this College Department before deleting it.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [organizationFollows] = await connection.execute(
      'SELECT user_id FROM organization_follows WHERE organization_id = ? LIMIT 1',
      [orgId]
    );
    if (organizationFollows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Remove organization follows before deleting the organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [proposalDocuments] = await connection.execute(
      'SELECT event_id FROM event_approved_proposal_documents WHERE organization_id = ? LIMIT 1',
      [orgId]
    );
    if (proposalDocuments.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Preserve or reassign approved proposal-document links before deleting the organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    if (Number(orgRows[0].join_department_id) === orgId) {
      const [unlinkResult] = await connection.execute(
        'UPDATE organizations SET join_department_id = NULL WHERE id = ? AND join_department_id = ?',
        [orgId, orgId]
      );
      if (unlinkResult.affectedRows !== 1) {
        throw new Error('Unable to remove the organization self-reference before deletion.');
      }
    }

    const [deleteResult] = await connection.execute('DELETE FROM organizations WHERE id = ?', [orgId]);
    if (deleteResult.affectedRows !== 1) {
      throw new Error('Organization deletion did not remove the requested record.');
    }
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.organization.deleted',
      targetType: 'organization',
      targetId: orgId,
      details: { organizationId: orgId, name: orgRows[0].name },
      connection,
    });

    await connection.commit();
    transactionStarted = false;
    setFlash(req, 'success', 'Organization deleted successfully.');
    return res.redirect('/admin/organizations');
  } catch (err) {
    if (transactionStarted && connection) {
      try {
        await connection.rollback();
        transactionStarted = false;
      } catch (rollbackError) {
        console.error('[admin] Organization deletion failed and its transaction could not be rolled back.', {
          organizationId: orgId,
          code: err.code,
          rollbackError: rollbackError.message,
        });
        return next(new AggregateError(
          [err, rollbackError],
          'Organization deletion failed and its transaction could not be rolled back.'
        ));
      }
    }
    if (err.code === 'ER_ROW_IS_REFERENCED_2') {
      const constraintMatch = typeof err.sqlMessage === 'string'
        ? err.sqlMessage.match(/CONSTRAINT [`']([^`']+)[`']/i)
        : null;
      console.error('[admin] Organization deletion was blocked by a foreign-key constraint.', {
        organizationId: orgId,
        code: err.code,
        sqlState: err.sqlState,
        constraintName: err.constraint || constraintMatch?.[1] || null,
      });
      setFlash(req, 'error', 'Related organization records prevent deletion. Preserve or reassign them before trying again.');
      return res.redirect(orgId ? `/admin/organizations/${orgId}` : '/admin/organizations');
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

module.exports = {
  showDashboard,
  listUsers,
  showUser,
  updateUserCollegeDepartment,
  deleteUser,
  updateUserStatus,
  updateUserRole,
  updateUserPermissions,
  addUserMembership,
  updateUserMembership,
  removeUserMembership,
  listOrganizations,
  showCreateOrganizationForm,
  createOrganization,
  updateOrganization,
  showOrganization,
  deleteOrganization,
  searchOrganizationMemberAccounts,
  addMembership,
  updateMembership,
  removeMembership,
};

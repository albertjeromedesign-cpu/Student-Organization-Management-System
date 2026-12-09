// Admin controller for System Administrator functionality
const { pool } = require('../config/database');
const { logAuditEvent } = require('../services/audit.service');
const { createNotification } = require('../services/notification.service');
const { SYSTEM_ROLE_NAMES } = require('../config/system-roles');
const { userHasPermission } = require('../utils/permissions');
const { syncOrganizationMemberRole } = require('../services/system-role.service');
const organizationAcademicYearService = require('../services/organization-academic-year.service');
const presidentAuthorityService = require('../services/organization-president-authority.service');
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
const ACCOUNT_STATUS_FILTERS = [...VALID_ACCOUNT_STATUSES, 'deleted'];
const VALID_ORGANIZATION_STATUSES = ['active', 'pending', 'inactive'];
const VALID_ORGANIZATION_JOIN_ELIGIBILITY = ['all_students', 'department_only'];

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

function respondToUserSettings(req, res, {
  status = 200,
  type = 'success',
  message,
  redirectUrl = `/admin/users/${req.params.userId}`,
  data = {},
}) {
  if (isAjaxRequest(req)) {
    return res.status(status).json({
      success: status < 400,
      message,
      ...data,
      ...(status < 400 && redirectUrl ? { redirectUrl } : {}),
    });
  }
  setFlash(req, type, message);
  return res.redirect(redirectUrl);
}

function hasPermission(req, permissionKey) {
  return userHasPermission(req.currentUser, permissionKey);
}

async function hasOtherActiveSystemAdministrator(executor, userId) {
  const [rows] = await executor.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     WHERE u.account_status = 'active' AND u.id <> ?
     LIMIT 1
     FOR UPDATE`,
    [userId]
  );
  return rows.length > 0;
}

async function getUserDetail(userId) {
  const [userRows] = await pool.execute(
    `SELECT id, first_name, middle_name, last_name, username, email,
            account_status, college_department_id
     FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  const user = userRows[0];
  if (!user) return null;

  const [departmentRows] = await pool.execute(
    `SELECT name FROM organizations WHERE id = ?`,
    [user.college_department_id]
  );

  return {
    ...user,
    fullName: [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(' '),
    college_department_name: getCollegeDepartmentName({
      name: departmentRows[0]?.name,
    }),
  };
}

async function loadUserEditData(userId) {
  const user = await getUserDetail(userId);
  if (!user) return null;

  const [collegeDepartments, councilAffiliations] = await Promise.all([
    listCollegeDepartments(),
    pool.execute(
      `SELECT DISTINCT o.id
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.user_id = ?
         AND om.membership_status = 'active'
         AND o.organization_status = 'active'
         AND o.is_college_department = 1`,
      [userId]
    ),
  ]);
  return {
    user,
    collegeDepartments,
    hasAmbiguousCollegeDepartment: councilAffiliations[0].length > 1,
  };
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
    const canManageUsers = hasPermission(req, 'system.user_manage');
    const canManageOrganizations = hasPermission(req, 'system.organization_manage');
    const canManagePermissions = hasPermission(req, 'system.permission_manage');
    res.renderPage('admin/dashboard', {
      pageTitle: 'System Administrator Dashboard',
      extraScripts: ['/js/admin-dashboard-departments.js'],
      stats,
      departments,
      recentAuditLogs: recentAuditLogResult,
      canViewUserAdministration,
      canManageUsers,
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
      extraScripts: ['/js/admin-user-delete.js', '/js/admin-user-actions.js', '/js/admin-user-edit-modal.js'],
      users: rows,
      roleOptions: roleRows,
      filters: { search, role: roleFilter, status: statusFilter },
      accountStatuses: ACCOUNT_STATUS_FILTERS,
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
    const userEditData = await loadUserEditData(userId);
    if (!userEditData) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'User Not Found' });
    }
    res.renderPage('admin/user-detail', {
      pageTitle: `${userEditData.user.email} | User Detail`,
      extraScripts: ['/js/admin-user-delete.js'],
      ...userEditData,
      accountStatuses: VALID_ACCOUNT_STATUSES,
      canManageUsers: hasPermission(req, 'system.user_manage'),
    });
  } catch (err) {
    next(err);
  }
}

async function getUserEditData(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const userEditData = await loadUserEditData(userId);
    if (!userEditData) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    res.set('Cache-Control', 'no-store');
    return res.json({
      success: true,
      user: {
        id: userEditData.user.id,
        firstName: userEditData.user.first_name,
        middleName: userEditData.user.middle_name,
        lastName: userEditData.user.last_name,
        fullName: [userEditData.user.first_name, userEditData.user.middle_name, userEditData.user.last_name]
          .filter(Boolean)
          .join(' '),
        email: userEditData.user.email,
        accountStatus: userEditData.user.account_status,
        collegeDepartmentId: userEditData.user.college_department_id,
        collegeDepartmentName: userEditData.user.college_department_name,
      },
      collegeDepartments: userEditData.collegeDepartments,
      hasAmbiguousCollegeDepartment: userEditData.hasAmbiguousCollegeDepartment,
      accountStatuses: VALID_ACCOUNT_STATUSES,
      canManageUsers: hasPermission(req, 'system.user_manage'),
    });
  } catch (error) {
    return next(error);
  }
}

async function updateUserCollegeDepartment(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = parsePositiveInteger(req.params.userId);
    const collegeDepartmentId = parsePositiveInteger(req.body.collegeDepartmentId);
    if (!userId || !collegeDepartmentId) {
      return respondToUserSettings(req, res, {
        status: 400,
        type: 'error',
        message: 'Select a valid College Department.',
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [departmentRows] = await connection.execute(
      `SELECT id, name, is_college_department FROM organizations
       WHERE id = ? AND organization_status = 'active'
       FOR UPDATE`,
      [collegeDepartmentId]
    );
    if (!departmentRows.length || !isCollegeDepartmentOrganization(departmentRows[0])) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserSettings(req, res, {
        status: 400,
        type: 'error',
        message: 'The selected College Department does not exist or is inactive.',
      });
    }

    const [userRows] = await connection.execute(
      'SELECT id, college_department_id FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!userRows.length) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserSettings(req, res, {
        status: 404,
        type: 'error',
        message: 'User not found.',
        redirectUrl: '/admin/users',
      });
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
    return respondToUserSettings(req, res, {
      message: 'College Department updated successfully.',
      data: {
        collegeDepartmentId,
        collegeDepartmentName: getCollegeDepartmentName(departmentRows[0]),
      },
    });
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
    const roleNames = targetRoleRows.map((row) => row.name);
    const account = lockedRows[0];
    if (account.account_status === 'deleted') {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'This account has already been deleted.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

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

    const wasActiveSystemAdministrator = account.account_status === 'active' && hasSystemAdminRole;
    if (wasActiveSystemAdministrator && !(await hasOtherActiveSystemAdministrator(connection, userId))) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot delete the last active System Administrator.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

    await connection.execute(
      `DELETE FROM sessions
       WHERE CASE
         WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?
         ELSE 0
       END`,
      [String(userId)]
    );
    await connection.execute('DELETE FROM password_reset_tokens WHERE user_id = ?', [userId]);
    await connection.execute(
      `UPDATE organization_president_authorities
       SET revoked_at = GREATEST(CURRENT_TIMESTAMP, designated_at),
           revoked_by = ?,
           replacement_reason = 'Account deactivated by System Administrator'
       WHERE user_id = ? AND ended_at IS NULL AND revoked_at IS NULL`,
      [req.currentUser.id, userId]
    );
    await connection.execute(
      `UPDATE organization_members
       SET membership_status = 'inactive'
       WHERE user_id = ? AND membership_status = 'active'`,
      [userId]
    );
    await connection.execute(
      `UPDATE membership_applications
       SET status = 'withdrawn', review_note = 'Applicant account deleted'
       WHERE user_id = ? AND status = 'pending'`,
      [userId]
    );
    await connection.execute(
      `UPDATE event_registrations
       SET status = 'cancelled', cancelled_at = CURRENT_TIMESTAMP, waitlist_position = NULL
       WHERE user_id = ? AND status IN ('registered', 'waitlisted')`,
      [userId]
    );
    await connection.execute('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    const [updateResult] = await connection.execute(
      `UPDATE users
       SET account_status = 'deleted'
       WHERE id = ? AND account_status <> 'deleted'`,
      [userId]
    );
    if (Number(updateResult.affectedRows) !== 1) {
      throw Object.assign(new Error('The selected user account was not marked as deleted.'), {
        code: 'ADMIN_USER_DELETE_NOT_APPLIED',
      });
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.deleted',
      targetType: 'user',
      targetId: userId,
      details: { deletedUserId: userId, accountStatus: 'deleted' },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'User account deleted. Historical institutional records have been retained.');
    if (isAjaxRequest(req)) {
      return respondToUserDeletion(req, res, {
        message: 'User account deleted. Historical institutional records have been retained.',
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
      const constraintMatch = typeof err.sqlMessage === 'string'
        ? err.sqlMessage.match(/CONSTRAINT `([^`]+)`/)
        : null;
      console.error('[admin] Account deletion was blocked by a foreign-key constraint.', {
        userId: deletionUserId,
        code: err.code,
        constraint: err.constraint || constraintMatch?.[1] || null,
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
        message: 'The account could not be marked as deleted. Refresh the user list and try again.',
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
      return respondToUserSettings(req, res, {
        status: 400,
        type: 'error',
        message: 'Invalid account status.',
      });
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
      return respondToUserSettings(req, res, {
        status: 404,
        type: 'error',
        message: 'User not found.',
        redirectUrl: '/admin/users',
      });
    }
    if (targetRows[0].account_status === 'deleted') {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserSettings(req, res, {
        status: 409,
        type: 'error',
        message: 'A deleted account cannot be reactivated or have its status changed.',
      });
    }
    const [roleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const roleNames = roleRows.map((row) => row.name);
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
      return respondToUserSettings(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot deactivate the last active system administrator.',
      });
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
      return req.session.destroy((sessionError) => {
        if (sessionError) return next(sessionError);
        const redirectUrl = `/login?account=${encodeURIComponent(status)}`;
        if (isAjaxRequest(req)) {
          return res.json({ success: true, redirectUrl });
        }
        return res.redirect(redirectUrl);
      });
    }

    return respondToUserSettings(req, res, {
      message: `Account status updated to ${status}.`,
      data: { accountStatus: status },
    });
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
    if (incoming.includes('system_admin')) {
      setFlash(req, 'error', 'System Admin access is managed by the existing system-role model and cannot be assigned manually.');
      return res.redirect(`/admin/users/${userId}`);
    }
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
    if (targetRows[0].account_status === 'deleted') {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Roles cannot be changed for a deleted account.');
      return res.redirect(`/admin/users/${userId}`);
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

function updateUserPermissions(req, res) {
  const userId = req.params.userId;
  const message = 'System permissions are determined by the System Admin role and cannot be assigned individually.';
  if (!hasPermission(req, 'system.permission_manage') || req.accepts?.('json')) {
    return res.status(403).json({ success: false, message });
  }
  setFlash(req, 'error', message);
  return res.redirect(`/admin/users/${userId}`);
}

async function addUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const orgId = parsePositiveInteger(req.body.organizationId);
    const status = typeof req.body.status === 'string' ? req.body.status.trim() : 'active';

    if (!orgId) {
      setFlash(req, 'error', 'Select a valid organization.');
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
        `INSERT INTO organization_members (organization_id, user_id, membership_status, joined_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE membership_status = VALUES(membership_status), academic_year_deactivated_id = NULL`,
        [orgId, userId, status]
      );
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.added',
        targetType: 'membership',
        details: { userId, organizationId: orgId, status },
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
    const { status } = req.body;
    const updates = [];
    const params = [];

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
        details: { userId, membershipId, status },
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
      extraScripts: [
        '/js/admin-organization-eligibility.js',
        '/js/admin-organization-edit.js',
        '/js/admin-organization-list.js',
      ],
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

    res.renderPage('admin/organization-detail', {
      pageTitle: `${organization.name} | Details`,
      organization,
      collegeDepartments,
      canManageBranding: true,
      brandingAction: `/admin/organizations/${orgId}/branding`,
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/admin-organization-eligibility.js'],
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
    const result = await createOrganizationMembership({
      organizationId: orgId,
      academicYearId: req.body && req.body.academicYearId,
      userId: req.body && req.body.userId,
      positionId: req.body && req.body.positionId,
      actorId: req.currentUser.id,
    });

    setFlash(req, 'success', result.positionTitle
      ? 'Member added and position assigned.'
      : 'Member added successfully.');
    return res.redirect(`/admin/organizations/${orgId}/members`);
  } catch (err) {
    if (err instanceof MembershipWorkflowError) {
      const orgId = parsePositiveInteger(req.params.orgId);
      setFlash(req, 'error', err.message);
      return res.redirect(`/admin/organizations/${orgId}/members`);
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
    const status = (req.body.status || '').trim();
    const updates = [];
    const params = [];

    if (status) {
      if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
        setFlash(req, 'error', 'Invalid membership status.');
        return res.redirect(`/admin/organizations/${orgId}/members`);
      }
      updates.push('membership_status = ?');
      params.push(status);
      updates.push('academic_year_deactivated_id = NULL');
    }

    if (!updates.length) {
      setFlash(req, 'error', 'No membership updates were supplied.');
      return res.redirect(`/admin/organizations/${orgId}/members`);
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
        details: { organizationId: orgId, membershipId, status },
        connection,
      });
    }
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Membership updated.');
    return res.redirect(`/admin/organizations/${orgId}/members`);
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
    const [organizationRows] = await connection.execute(
      'SELECT id FROM organizations WHERE id = ? LIMIT 1 FOR UPDATE',
      [orgId]
    );
    if (!organizationRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Organization not found.');
      return res.redirect('/admin/organizations');
    }
    const [membershipRows] = await connection.execute(
      `SELECT om.user_id, om.membership_status,
              CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) AS member_name
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.id = ? AND om.organization_id = ?
       FOR UPDATE`,
      [membershipId, orgId]
    );
    if (!membershipRows.length || membershipRows[0].membership_status !== 'active') {
      await connection.commit();
      transactionStarted = false;
      setFlash(req, 'error', 'This member is no longer an active member of this organization.');
      return res.redirect(`/admin/organizations/${orgId}/members`);
    }

    const member = membershipRows[0];
    const revokedAuthorityIds = await presidentAuthorityService.revokeActiveAuthoritiesForMembership({
      connection,
      organizationId: orgId,
      membershipId,
      userId: member.user_id,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });

    const [assignments] = await connection.execute(
      `SELECT ym.id, ym.academic_year_id, ym.position_id,
              p.title AS position_title,
              CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) AS member_name
       FROM organization_year_members ym
       LEFT JOIN organization_year_positions p
         ON p.id = ym.position_id
         AND p.organization_id = ym.organization_id
         AND p.academic_year_id = ym.academic_year_id
       INNER JOIN users u ON u.id = ym.user_id
       WHERE ym.organization_id = ? AND ym.user_id = ? AND ym.position_id IS NOT NULL
       ORDER BY ym.academic_year_id, ym.id
       FOR UPDATE`,
      [orgId, member.user_id]
    );
    const unassignedAssignmentIds = [];
    for (const assignment of assignments) {
      await connection.execute(
        `INSERT INTO organization_year_member_assignment_history
           (prior_assignment_id, organization_id, academic_year_id, user_id,
            member_name, position_id, position_title, change_type, changed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'unassigned', ?)`,
        [
          assignment.id,
          orgId,
          assignment.academic_year_id,
          member.user_id,
          assignment.member_name || member.member_name || null,
          assignment.position_id,
          assignment.position_title || null,
          req.currentUser.id,
        ]
      );
      const [unassignment] = await connection.execute(
        `UPDATE organization_year_members
         SET position_id = NULL, updated_by = ?
         WHERE id = ? AND organization_id = ? AND academic_year_id = ?
           AND user_id = ? AND position_id = ?`,
        [
          req.currentUser.id,
          assignment.id,
          orgId,
          assignment.academic_year_id,
          member.user_id,
          assignment.position_id,
        ]
      );
      if (Number(unassignment.affectedRows) !== 1) {
        throw new Error('An organization-year assignment changed while the member was being removed.');
      }
      unassignedAssignmentIds.push(Number(assignment.id));
    }

    const [deactivation] = await connection.execute(
      `UPDATE organization_members
       SET membership_status = 'inactive', academic_year_deactivated_id = NULL
       WHERE id = ? AND organization_id = ? AND membership_status = 'active'`,
      [membershipId, orgId]
    );
    if (Number(deactivation.affectedRows) !== 1) {
      throw new Error('The active organization membership changed while the member was being removed.');
    }
    await syncOrganizationMemberRole(connection, member.user_id);
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.membership.removed',
      targetType: 'membership',
      targetId: membershipId,
      details: {
        organizationId: orgId,
        membershipId,
        userId: member.user_id,
        unassignedAssignmentIds,
        revokedAuthorityIds,
      },
      ipAddress: req.ip,
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Member successfully removed from the organization.');
    return res.redirect(`/admin/organizations/${orgId}/members`);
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
  getUserEditData,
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

const { pool } = require('../config/database');
const { SYSTEM_ROLE_NAMES } = require('../config/system-roles');
const { SYSTEM_PERMISSION_KEYS } = require('../config/permission-keys');
const { logAuditEvent } = require('./audit.service');
const {
  hashPassword,
  verifyPassword,
  validatePasswordPolicy,
  MAX_PASSWORD_LENGTH,
} = require('../utils/password');
const {
  getCollegeDepartmentName,
  validateCollegeDepartmentId,
} = require('./college-department.service');
const { normalizeGoogleProfilePhotoUrl } = require('../utils/google-profile-photo');
const { resolveProfilePhotoPath } = require('../utils/profile-photo');
const { normalizePersonName } = require('../utils/name');

class PasswordChangeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PasswordChangeError';
    this.code = code;
  }
}

/**
 * Finds an account by email address or username.
 */
async function findUserByEmail(identifier) {
  const [emailRows] = await pool.execute(
    'SELECT * FROM users WHERE email = ? LIMIT 1',
    [identifier]
  );
  if (emailRows.length) return emailRows[0];
  const [usernameRows] = await pool.execute(
    'SELECT * FROM users WHERE username = ? LIMIT 1',
    [identifier]
  );
  return usernameRows[0] || null;
}

async function findUserByExactEmail(email) {
  const [rows] = await pool.execute(
    'SELECT * FROM users WHERE email = ? LIMIT 1',
    [email]
  );
  return rows[0] || null;
}

/**
 * Finds an account by ID.
 */
async function findUserById(id) {
  const [rows] = await pool.execute(
    'SELECT * FROM users WHERE id = ? LIMIT 1',
    [id]
  );
  return rows[0] || null;
}

async function findUserProfileById(id) {
  const [rows] = await pool.execute(
    `SELECT u.*, department.name AS college_department_organization_name
     FROM users u
     LEFT JOIN organizations department ON department.id = u.college_department_id
     WHERE u.id = ? LIMIT 1`,
    [id]
  );
  const user = rows[0] || null;
  if (user) {
    user.college_department_name = getCollegeDepartmentName({
      name: user.college_department_organization_name,
    });
  }
  return user;
}

/**
 * Finds an account by Student ID if provided.
 */
async function findUserByStudentId(studentId) {
  if (!studentId) return null;
  const [rows] = await pool.execute(
    'SELECT * FROM users WHERE student_id = ? LIMIT 1',
    [studentId]
  );
  return rows[0] || null;
}

async function findUserByGoogleSubject(subject) {
  const [rows] = await pool.execute(
    'SELECT * FROM users WHERE google_subject = ? LIMIT 1',
    [subject]
  );
  return rows[0] || null;
}

async function linkGoogleSubjectToUser(userId, subject, ipAddress = null) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT id, google_subject FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!rows.length) {
      const error = new Error('The account could not be found.');
      error.code = 'ACCOUNT_NOT_FOUND';
      throw error;
    }
    if (rows[0].google_subject && rows[0].google_subject !== subject) {
      const error = new Error('A different Google identity is already linked.');
      error.code = 'GOOGLE_IDENTITY_ALREADY_LINKED';
      throw error;
    }
    if (!rows[0].google_subject) {
      await connection.execute(
        'UPDATE users SET google_subject = ?, email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ? AND google_subject IS NULL',
        [subject, userId]
      );
      await logAuditEvent({
        actorUserId: userId,
        action: 'auth.google.linked',
        targetType: 'user',
        targetId: userId,
        ipAddress,
        connection,
      });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function updateGoogleProfilePhoto(userId, subject, photoUrl) {
  const normalizedPhotoUrl = normalizeGoogleProfilePhotoUrl(photoUrl);
  await pool.execute(
    `UPDATE users
     SET google_profile_photo_url = ?
     WHERE id = ? AND google_subject = ?`,
    [normalizedPhotoUrl, userId, subject]
  );
}

async function updateCustomProfilePhoto(userId, filename, ipAddress = null) {
  if (!resolveProfilePhotoPath(filename)) {
    throw new TypeError('Invalid generated profile photo filename.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      'SELECT profile_photo_path FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!rows.length) {
      const error = new Error('The account could not be found.');
      error.code = 'ACCOUNT_NOT_FOUND';
      throw error;
    }

    await connection.execute(
      'UPDATE users SET profile_photo_path = ? WHERE id = ?',
      [filename, userId]
    );
    await logAuditEvent({
      actorUserId: userId,
      action: 'user.profile_photo_updated',
      targetType: 'user',
      targetId: userId,
      ipAddress,
      connection,
    });
    await connection.commit();
    return rows[0].profile_photo_path || null;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function changeUserPassword(userId, {
  currentPassword,
  newPassword,
  confirmPassword,
}, { ipAddress = null } = {}) {
  if (
    typeof currentPassword !== 'string'
    || !currentPassword
    || currentPassword.length > MAX_PASSWORD_LENGTH
  ) {
    throw new PasswordChangeError(
      'INVALID_CURRENT_PASSWORD',
      'The current password is incorrect.'
    );
  }

  const [rows] = await pool.execute(
    'SELECT password_hash FROM users WHERE id = ? LIMIT 1',
    [userId]
  );
  if (!rows.length) {
    throw new PasswordChangeError('ACCOUNT_NOT_FOUND', 'Your account could not be found.');
  }

  const currentHash = rows[0].password_hash;
  if (!await verifyPassword(currentPassword, currentHash)) {
    throw new PasswordChangeError(
      'INVALID_CURRENT_PASSWORD',
      'The current password is incorrect.'
    );
  }

  const passwordCheck = validatePasswordPolicy(newPassword);
  if (!passwordCheck.isValid) {
    throw new PasswordChangeError('INVALID_NEW_PASSWORD', passwordCheck.message);
  }
  if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    throw new PasswordChangeError(
      'PASSWORD_MISMATCH',
      'The new password and confirmation do not match.'
    );
  }
  if (await verifyPassword(newPassword, currentHash)) {
    throw new PasswordChangeError(
      'PASSWORD_UNCHANGED',
      'Choose a new password that is different from your current password.'
    );
  }

  const newHash = await hashPassword(newPassword);
  const [updateResult] = await pool.execute(
    'UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?',
    [newHash, userId, currentHash]
  );
  if (Number(updateResult?.affectedRows) !== 1) {
    throw new PasswordChangeError(
      'PASSWORD_UPDATE_CONFLICT',
      'Your password could not be updated. Refresh the page and try again.'
    );
  }

  await logAuditEvent({
    actorUserId: userId,
    action: 'user.password_changed',
    targetType: 'user',
    targetId: userId,
    ipAddress,
  });
}

/**
 * Creates a new student user in an atomic transaction:
 * 1. Inserts into `users` table
 * 2. Assigns ONLY the 'student' role in `user_roles`
 * 3. Records an audit event
 */
async function createStudentUser({
  firstName,
  middleName,
  lastName,
  email,
  studentId,
  collegeDepartmentId,
  passwordHash,
  googleSubject = null,
  googleProfilePhotoUrl = null,
  ipAddress = null,
}) {
  firstName = normalizePersonName(firstName);
  middleName = normalizePersonName(middleName);
  lastName = normalizePersonName(lastName);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const validCollegeDepartmentId = await validateCollegeDepartmentId(
      collegeDepartmentId,
      connection
    );

    // 1. Insert user
    const [userResult] = await connection.execute(
      `INSERT INTO users (first_name, middle_name, last_name, email, student_id, password_hash, college_department_id, google_subject, google_profile_photo_url, email_verified_at, account_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, IF(? IS NULL, NULL, CURRENT_TIMESTAMP), 'active')`,
      [
        firstName,
        middleName || null,
        lastName,
        email,
        studentId || null,
        passwordHash,
        validCollegeDepartmentId,
        googleSubject,
        normalizeGoogleProfilePhotoUrl(googleProfilePhotoUrl),
        googleSubject,
      ]
    );

    const userId = userResult.insertId;

    // 2. Look up the 'student' role ID
    const [roleRows] = await connection.execute(
      "SELECT id FROM roles WHERE name = 'student' LIMIT 1"
    );

    if (roleRows.length > 0) {
      const studentRoleId = roleRows[0].id;
      await connection.execute(
        'INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)',
        [userId, studentRoleId]
      );
    } else {
      console.warn('[user.service] "student" role not found in database during registration.');
    }

    // 3. Record audit event
    await logAuditEvent({
      actorUserId: userId,
      action: 'auth.register.success',
      targetType: 'user',
      targetId: userId,
      details: { email, studentId: studentId || null, collegeDepartmentId: validCollegeDepartmentId },
      ipAddress,
      connection,
    });

    await connection.commit();

    return {
      id: userId,
      firstName,
      middleName: middleName || null,
      lastName,
      email,
      google_subject: googleSubject,
      studentId: studentId || null,
      collegeDepartmentId: validCollegeDepartmentId,
      accountStatus: 'active',
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Updates the user's last login timestamp.
 */
async function updateLastLogin(userId) {
  try {
    await pool.execute(
      'UPDATE users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?',
      [userId]
    );
  } catch (error) {
    console.error(`[user.service] Failed to update last_login_at for user ${userId}:`, error.message);
  }
}

/**
 * Retrieves the user's assigned role names.
 */
async function getUserRoles(userId) {
  const rolePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT r.name, r.description
     FROM roles r
     INNER JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = ? AND r.name IN (${rolePlaceholders})
       AND (
         r.name <> 'organization_member'
         OR EXISTS (
           SELECT 1
           FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ur.user_id
             AND om.membership_status = 'active'
             AND o.organization_status = 'active'
         )
       )`,
    [userId, ...SYSTEM_ROLE_NAMES]
  );
  return rows;
}

/**
 * Retrieves the user's organization memberships.
 */
async function getUserMemberships(userId) {
  const [rows] = await pool.execute(
    `SELECT
       om.id AS membership_id,
       om.organization_id,
       om.position_title,
       om.membership_status,
       om.joined_at,
       o.name AS organization_name,
       o.logo_path,
       o.organization_status
     FROM organization_members om
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.user_id = ?`,
    [userId]
  );
  return rows;
}

function getActiveOrganizationMemberships(memberships) {
  return memberships.filter((membership) =>
    membership.membership_status === 'active'
    && membership.organization_status === 'active'
  );
}

function countDistinctActiveOrganizationMemberships(memberships) {
  const organizationIds = new Set();
  for (const membership of getActiveOrganizationMemberships(memberships)) {
    const organizationId = Number(membership.organization_id);
    if (Number.isSafeInteger(organizationId) && organizationId > 0) {
      organizationIds.add(organizationId);
    }
  }
  return organizationIds.size;
}

async function getUserAuthRecordAndRoles(userId) {
  const rolePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT
       u.id, u.student_id, u.college_department_id,
       u.first_name, u.middle_name, u.last_name, u.email, u.username,
       u.account_status, u.google_subject, u.profile_photo_path,
       u.google_profile_photo_url, u.email_verified_at, u.last_login_at, u.created_at,
       r.name AS role_name, r.description AS role_description
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r
       ON r.id = ur.role_id
       AND r.name IN (${rolePlaceholders})
       AND (
         r.name <> 'organization_member'
         OR EXISTS (
           SELECT 1
           FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = u.id
             AND om.membership_status = 'active'
             AND o.organization_status = 'active'
         )
       )
     WHERE u.id = ?`,
    [...SYSTEM_ROLE_NAMES, userId]
  );
  if (!rows.length) return null;

  const firstRow = rows[0];
  return {
    user: {
      id: firstRow.id,
      student_id: firstRow.student_id,
      college_department_id: firstRow.college_department_id,
      first_name: firstRow.first_name,
      middle_name: firstRow.middle_name,
      last_name: firstRow.last_name,
      email: firstRow.email,
      username: firstRow.username,
      account_status: firstRow.account_status,
      google_subject: firstRow.google_subject,
      profile_photo_path: firstRow.profile_photo_path,
      google_profile_photo_url: firstRow.google_profile_photo_url,
      email_verified_at: firstRow.email_verified_at,
      last_login_at: firstRow.last_login_at,
      created_at: firstRow.created_at,
    },
    roles: rows
      .filter((row) => row.role_name)
      .map((row) => ({
        name: row.role_name,
        description: row.role_description,
      })),
  };
}

/**
 * Loads a full safe user authentication context (user, roles, memberships).
 * Sensitive fields (password_hash) are omitted.
 */
async function getUserAuthContext(userId) {
  const [authResult, membershipsResult] = await Promise.allSettled([
    getUserAuthRecordAndRoles(userId),
    getUserMemberships(userId),
  ]);
  if (authResult.status === 'rejected') throw authResult.reason;
  if (!authResult.value) return null;
  if (membershipsResult.status === 'rejected') throw membershipsResult.reason;

  const { user, roles } = authResult.value;
  const memberships = membershipsResult.value;
  const permissions = roles.some((role) => role.name === 'system_admin')
    ? [...SYSTEM_PERMISSION_KEYS]
    : [];
  const profilePhotoPath = resolveProfilePhotoPath(user.profile_photo_path)
    ? user.profile_photo_path
    : null;

  return {
    id: user.id,
    studentId: user.student_id,
    collegeDepartmentId: user.college_department_id,
    firstName: user.first_name,
    middleName: user.middle_name,
    lastName: user.last_name,
    fullName: [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(' '),
    email: user.email,
    username: user.username,
    accountStatus: user.account_status,
    googleLinked: Boolean(user.google_subject),
    profilePhotoPath,
    profilePhotoUrl: profilePhotoPath
      ? `/account/profile-photo/${encodeURIComponent(profilePhotoPath)}`
      : user.google_subject
        ? normalizeGoogleProfilePhotoUrl(user.google_profile_photo_url)
        : null,
    emailVerifiedAt: user.email_verified_at,
    lastLoginAt: user.last_login_at,
    createdAt: user.created_at,
    roles: roles.map((r) => r.name),
    roleDetails: roles,
    memberships,
    permissions,
  };
}

module.exports = {
  findUserByEmail,
  findUserByExactEmail,
  findUserById,
  findUserProfileById,
  findUserByStudentId,
  findUserByGoogleSubject,
  linkGoogleSubjectToUser,
  updateGoogleProfilePhoto,
  updateCustomProfilePhoto,
  PasswordChangeError,
  changeUserPassword,
  createStudentUser,
  updateLastLogin,
  getUserRoles,
  getUserMemberships,
  getActiveOrganizationMemberships,
  countDistinctActiveOrganizationMemberships,
  getUserAuthContext,
};

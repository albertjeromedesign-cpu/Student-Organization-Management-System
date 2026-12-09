const crypto = require('node:crypto');
const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const {
  hashPassword,
  verifyPassword,
  validatePasswordPolicy,
} = require('../utils/password');

const RECOVERY_CODE_PATTERN = /^[a-f0-9]{64}$/;
const VERIFICATION_METHODS = new Set([
  'in_person_student_id',
  'in_person_official_document',
  'in_person_authorized_records',
]);

class AccountRecoveryError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'AccountRecoveryError';
    this.code = code;
    this.status = status;
  }
}

function hashRecoveryCode(code) {
  if (typeof code !== 'string' || !RECOVERY_CODE_PATTERN.test(code)) return null;
  return crypto.createHash('sha256').update(code, 'utf8').digest('hex');
}

async function findOpenRequest(executor, studentNumber) {
  const [rows] = await executor.execute(
    `SELECT recovery_reference
     FROM account_recovery_requests
     WHERE open_student_number = ?
     LIMIT 1`,
    [studentNumber]
  );
  return rows[0] || null;
}

async function createRecoveryRequest({
  studentNumber,
  requesterName,
  submittedEmail,
  reason,
}) {
  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    await connection.beginTransaction();
    transactionOpen = true;

    const [users] = await connection.execute(
      `SELECT u.id
       FROM users u
       WHERE u.student_id = ?
         AND u.account_status = 'active'
         AND EXISTS (
           SELECT 1
           FROM user_roles ur
           INNER JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id AND r.name = 'student'
         )
       LIMIT 1
       FOR UPDATE`,
      [studentNumber]
    );
    const userId = users[0]?.id || null;
    const existing = await findOpenRequest(connection, studentNumber);
    if (existing) {
      await connection.commit();
      transactionOpen = false;
      return { reference: existing.recovery_reference, alreadyOpen: true };
    }

    const reference = `ICTU-${new Date().getUTCFullYear()}-${crypto.randomBytes(16).toString('hex').toUpperCase()}`;
    const [result] = await connection.execute(
      `INSERT INTO account_recovery_requests
        (recovery_reference, student_number_snapshot, requester_name, submitted_email, user_id, request_reason)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [reference, studentNumber, requesterName, submittedEmail, userId, reason]
    );
    await logAuditEvent({
      actorUserId: null,
      action: 'auth.account_recovery.requested',
      targetType: 'account_recovery_request',
      targetId: result.insertId,
      details: { status: 'pending_verification' },
      connection,
    });
    await connection.commit();
    transactionOpen = false;
    return { reference, alreadyOpen: false };
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      const existing = await findOpenRequest(pool, studentNumber);
      if (existing) return { reference: existing.recovery_reference, alreadyOpen: true };
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function getPublicRequestStatus(studentNumber, reference) {
  const [rows] = await pool.execute(
    `SELECT CASE
              WHEN status = 'approved' AND authorization_expires_at <= UTC_TIMESTAMP()
                THEN 'expired'
              ELSE status
            END AS status
     FROM account_recovery_requests
     WHERE student_number_snapshot = ? AND recovery_reference = ?
     LIMIT 1`,
    [studentNumber, reference]
  );
  return rows[0] ? { status: rows[0].status } : null;
}

async function listAdminRecoveryRequests({ page = 1, pageSize = 25 } = {}) {
  const allowedPageSizes = new Set([10, 25, 50, 100]);
  const selectedPageSize = allowedPageSizes.has(pageSize) ? pageSize : 25;
  const [countRows] = await pool.execute('SELECT COUNT(*) AS total FROM account_recovery_requests');
  const total = Number(countRows[0]?.total || 0);
  const pageCount = Math.max(1, Math.ceil(total / selectedPageSize));
  const currentPage = Number.isSafeInteger(page) && page > 0
    ? Math.min(page, pageCount)
    : 1;
  const offset = (currentPage - 1) * selectedPageSize;
  const [rows] = await pool.execute(
    `SELECT r.id, r.recovery_reference, r.student_number_snapshot,
            r.requester_name, r.submitted_email, r.status, r.created_at,
            u.first_name, u.middle_name, u.last_name, u.email AS account_email,
            u.account_status
     FROM account_recovery_requests r
     LEFT JOIN users u ON u.id = r.user_id
     ORDER BY
       CASE r.status WHEN 'pending_verification' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
       r.created_at DESC
     LIMIT ? OFFSET ?`,
    [selectedPageSize, offset]
  );
  return {
    requests: rows.map((row) => ({
      ...row,
      accountName: [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ') || null,
    })),
    total,
    page: currentPage,
    pageSize: selectedPageSize,
  };
}

async function getAdminRecoveryRequest(requestId) {
  const [rows] = await pool.execute(
    `SELECT r.id, r.recovery_reference, r.student_number_snapshot,
            r.requester_name, r.submitted_email, r.request_reason, r.status,
            r.verification_method, r.verified_at, r.approved_at, r.issued_at,
            r.authorization_expires_at, r.rejection_reason, r.reviewed_at,
            r.completed_at, r.created_at,
            u.id AS account_user_id, u.first_name, u.middle_name, u.last_name,
            u.email AS account_email, u.account_status
     FROM account_recovery_requests r
     LEFT JOIN users u ON u.id = r.user_id
     WHERE r.id = ?
     LIMIT 1`,
    [requestId]
  );
  if (!rows[0]) return null;
  const row = rows[0];
  return {
    ...row,
    accountName: [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(' ') || null,
  };
}

async function approveRecoveryRequest({
  requestId,
  actorUserId,
  verificationMethod,
  identityVerified,
  ipAddress = null,
}) {
  if (identityVerified !== true) {
    throw new AccountRecoveryError(
      'IDENTITY_NOT_VERIFIED',
      'Confirm in-person identity verification before issuing a recovery authorization.'
    );
  }
  if (!VERIFICATION_METHODS.has(verificationMethod)) {
    throw new AccountRecoveryError('INVALID_VERIFICATION_METHOD', 'Select a valid in-person verification method.');
  }

  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    await connection.beginTransaction();
    transactionOpen = true;
    const [requests] = await connection.execute(
      `SELECT id, user_id, student_number_snapshot, status
       FROM account_recovery_requests
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [requestId]
    );
    const recoveryRequest = requests[0];
    if (!recoveryRequest) {
      throw new AccountRecoveryError('REQUEST_NOT_FOUND', 'Recovery request not found.', 404);
    }
    if (!['pending_verification', 'approved'].includes(recoveryRequest.status)) {
      throw new AccountRecoveryError('REQUEST_NOT_REVIEWABLE', 'This recovery request can no longer be approved.', 409);
    }

    const [users] = await connection.execute(
      `SELECT u.id
       FROM users u
       WHERE u.student_id = ?
         AND u.account_status = 'active'
         AND EXISTS (
           SELECT 1
           FROM user_roles ur
           INNER JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = u.id AND r.name = 'student'
         )
       LIMIT 1
       FOR UPDATE`,
      [recoveryRequest.student_number_snapshot]
    );
    const user = users[0];
    if (!user || (recoveryRequest.user_id && String(recoveryRequest.user_id) !== String(user.id))) {
      throw new AccountRecoveryError(
        'STUDENT_ACCOUNT_UNAVAILABLE',
        'No matching active student account is available for this request.',
        409
      );
    }

    const code = crypto.randomBytes(32).toString('hex');
    const codeHash = hashRecoveryCode(code);
    await connection.execute(
      `UPDATE account_recovery_requests
       SET user_id = ?,
           status = 'approved',
           verification_method = ?,
           verified_by_user_id = ?,
           verified_at = UTC_TIMESTAMP(),
           approved_at = COALESCE(approved_at, UTC_TIMESTAMP()),
           authorization_hash = ?,
           authorization_expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR),
           authorization_used_at = NULL,
           issued_by_user_id = ?,
           issued_at = UTC_TIMESTAMP(),
           reviewed_by_user_id = ?,
           reviewed_at = UTC_TIMESTAMP(),
           rejection_reason = NULL
       WHERE id = ?`,
      [user.id, verificationMethod, actorUserId, codeHash, actorUserId, actorUserId, requestId]
    );

    await logAuditEvent({
      actorUserId,
      action: 'auth.account_recovery.identity_verified',
      targetType: 'account_recovery_request',
      targetId: requestId,
      details: { verificationMethod },
      ipAddress,
      connection,
    });
    await logAuditEvent({
      actorUserId,
      action: recoveryRequest.status === 'approved'
        ? 'auth.account_recovery.authorization_reissued'
        : 'auth.account_recovery.approved',
      targetType: 'account_recovery_request',
      targetId: requestId,
      details: { expiresInHours: 24 },
      ipAddress,
      connection,
    });
    await connection.commit();
    transactionOpen = false;
    return { code, reissued: recoveryRequest.status === 'approved' };
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function rejectRecoveryRequest({
  requestId,
  actorUserId,
  reason,
  ipAddress = null,
}) {
  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    await connection.beginTransaction();
    transactionOpen = true;
    const [requests] = await connection.execute(
      `SELECT id, status
       FROM account_recovery_requests
       WHERE id = ?
       LIMIT 1
       FOR UPDATE`,
      [requestId]
    );
    const recoveryRequest = requests[0];
    if (!recoveryRequest) {
      throw new AccountRecoveryError('REQUEST_NOT_FOUND', 'Recovery request not found.', 404);
    }
    if (!['pending_verification', 'approved'].includes(recoveryRequest.status)) {
      throw new AccountRecoveryError('REQUEST_NOT_REVIEWABLE', 'This recovery request can no longer be rejected.', 409);
    }

    await connection.execute(
      `UPDATE account_recovery_requests
       SET status = 'rejected',
           rejection_reason = ?,
           reviewed_by_user_id = ?,
           reviewed_at = UTC_TIMESTAMP(),
           authorization_hash = NULL,
           authorization_expires_at = NULL,
           authorization_used_at = NULL
       WHERE id = ?`,
      [reason, actorUserId, requestId]
    );
    await logAuditEvent({
      actorUserId,
      action: 'auth.account_recovery.rejected',
      targetType: 'account_recovery_request',
      targetId: requestId,
      details: { status: 'rejected' },
      ipAddress,
      connection,
    });
    await connection.commit();
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function isRecoveryAuthorizationValid(code) {
  const codeHash = hashRecoveryCode(code);
  if (!codeHash) return false;
  const [rows] = await pool.execute(
    `SELECT r.id
     FROM account_recovery_requests r
     INNER JOIN users u ON u.id = r.user_id
     WHERE r.authorization_hash = ?
       AND r.status = 'approved'
       AND r.authorization_used_at IS NULL
       AND r.authorization_expires_at > UTC_TIMESTAMP()
       AND u.account_status = 'active'
     LIMIT 1`,
    [codeHash]
  );
  return rows.length > 0;
}

async function completeAccountRecovery({
  code,
  newPassword,
  confirmPassword,
}, { ipAddress = null } = {}) {
  const codeHash = hashRecoveryCode(code);
  if (!codeHash) {
    throw new AccountRecoveryError('INVALID_AUTHORIZATION', 'This recovery authorization is invalid, expired, or already used.');
  }
  const passwordCheck = validatePasswordPolicy(newPassword);
  if (!passwordCheck.isValid) {
    throw new AccountRecoveryError('INVALID_PASSWORD', passwordCheck.message);
  }
  if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    throw new AccountRecoveryError('PASSWORD_MISMATCH', 'The new password and confirmation do not match.');
  }

  const newPasswordHash = await hashPassword(newPassword);
  const connection = await pool.getConnection();
  let transactionOpen = false;
  try {
    await connection.beginTransaction();
    transactionOpen = true;
    const [rows] = await connection.execute(
      `SELECT r.id, r.user_id, u.password_hash
       FROM account_recovery_requests r
       INNER JOIN users u ON u.id = r.user_id
       WHERE r.authorization_hash = ?
         AND r.status = 'approved'
         AND r.authorization_used_at IS NULL
         AND r.authorization_expires_at > UTC_TIMESTAMP()
         AND u.account_status = 'active'
       LIMIT 1
       FOR UPDATE`,
      [codeHash]
    );
    const authorization = rows[0];
    if (!authorization) {
      throw new AccountRecoveryError(
        'INVALID_AUTHORIZATION',
        'This recovery authorization is invalid, expired, or already used.'
      );
    }
    if (await verifyPassword(newPassword, authorization.password_hash)) {
      throw new AccountRecoveryError(
        'PASSWORD_UNCHANGED',
        'Choose a new password that is different from your current password.'
      );
    }

    const [passwordUpdate] = await connection.execute(
      `UPDATE users
       SET password_hash = ?
       WHERE id = ? AND account_status = 'active'`,
      [newPasswordHash, authorization.user_id]
    );
    if (Number(passwordUpdate?.affectedRows) !== 1) {
      throw new AccountRecoveryError(
        'INVALID_AUTHORIZATION',
        'This recovery authorization is invalid, expired, or already used.'
      );
    }

    const [requestUpdate] = await connection.execute(
      `UPDATE account_recovery_requests
       SET status = 'completed',
           authorization_used_at = UTC_TIMESTAMP(),
           completed_at = UTC_TIMESTAMP()
       WHERE id = ?
         AND status = 'approved'
         AND authorization_used_at IS NULL`,
      [authorization.id]
    );
    if (Number(requestUpdate?.affectedRows) !== 1) {
      throw new AccountRecoveryError(
        'INVALID_AUTHORIZATION',
        'This recovery authorization is invalid, expired, or already used.'
      );
    }

    await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE user_id = ? AND used_at IS NULL`,
      [authorization.user_id]
    );
    await connection.execute(
      `DELETE FROM sessions
       WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = CAST(? AS CHAR)`,
      [authorization.user_id]
    );
    await logAuditEvent({
      actorUserId: authorization.user_id,
      action: 'auth.account_recovery.completed',
      targetType: 'account_recovery_request',
      targetId: authorization.id,
      details: { method: 'ictu_assisted' },
      ipAddress,
      connection,
    });
    await connection.commit();
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  AccountRecoveryError,
  VERIFICATION_METHODS,
  createRecoveryRequest,
  getPublicRequestStatus,
  listAdminRecoveryRequests,
  getAdminRecoveryRequest,
  approveRecoveryRequest,
  rejectRecoveryRequest,
  isRecoveryAuthorizationValid,
  completeAccountRecovery,
  hashRecoveryCode,
};

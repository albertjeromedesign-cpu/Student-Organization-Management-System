const crypto = require('node:crypto');
const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const {
  hashPassword,
  verifyPassword,
  validatePasswordPolicy,
} = require('../utils/password');

const TOKEN_PATTERN = /^[a-f0-9]{64}$/;

class PasswordResetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PasswordResetError';
    this.code = code;
  }
}

function hashResetToken(token) {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

async function createPasswordResetToken(email) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute(
      `SELECT id, email, first_name
       FROM users
       WHERE email = ? AND account_status = 'active'
       LIMIT 1
       FOR UPDATE`,
      [email]
    );
    if (!users.length) {
      await connection.commit();
      return null;
    }

    const user = users[0];
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(token);
    await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE user_id = ? AND used_at IS NULL`,
      [user.id]
    );
    await connection.execute(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
       VALUES (?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE))`,
      [user.id, tokenHash]
    );
    await connection.commit();

    return {
      email: user.email,
      firstName: user.first_name,
      token,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function isPasswordResetTokenValid(token) {
  const tokenHash = hashResetToken(token);
  if (!tokenHash) return false;
  const [rows] = await pool.execute(
    `SELECT prt.id
     FROM password_reset_tokens prt
     INNER JOIN users u ON u.id = prt.user_id
     WHERE prt.token_hash = ?
       AND prt.used_at IS NULL
       AND prt.expires_at > UTC_TIMESTAMP()
       AND u.account_status = 'active'
     LIMIT 1`,
    [tokenHash]
  );
  return rows.length > 0;
}

async function completePasswordReset({
  token,
  newPassword,
  confirmPassword,
}, { ipAddress = null } = {}) {
  const tokenHash = hashResetToken(token);
  if (!tokenHash) {
    throw new PasswordResetError(
      'INVALID_TOKEN',
      'This reset link is invalid, expired, or has already been used.'
    );
  }

  const passwordCheck = validatePasswordPolicy(newPassword);
  if (!passwordCheck.isValid) {
    throw new PasswordResetError('INVALID_PASSWORD', passwordCheck.message);
  }
  if (typeof confirmPassword !== 'string' || newPassword !== confirmPassword) {
    throw new PasswordResetError(
      'PASSWORD_MISMATCH',
      'The new password and confirmation do not match.'
    );
  }

  const newPasswordHash = await hashPassword(newPassword);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tokens] = await connection.execute(
      `SELECT prt.id, prt.user_id, u.password_hash
       FROM password_reset_tokens prt
       INNER JOIN users u ON u.id = prt.user_id
       WHERE prt.token_hash = ?
         AND prt.used_at IS NULL
         AND prt.expires_at > UTC_TIMESTAMP()
         AND u.account_status = 'active'
       LIMIT 1
       FOR UPDATE`,
      [tokenHash]
    );
    if (!tokens.length) {
      throw new PasswordResetError(
        'INVALID_TOKEN',
        'This reset link is invalid, expired, or has already been used.'
      );
    }

    const reset = tokens[0];
    if (await verifyPassword(newPassword, reset.password_hash)) {
      throw new PasswordResetError(
        'PASSWORD_UNCHANGED',
        'Choose a new password that is different from your current password.'
      );
    }

    const [passwordUpdate] = await connection.execute(
      `UPDATE users
       SET password_hash = ?
       WHERE id = ? AND account_status = 'active'`,
      [newPasswordHash, reset.user_id]
    );
    if (Number(passwordUpdate?.affectedRows) !== 1) {
      throw new PasswordResetError(
        'INVALID_TOKEN',
        'This reset link is invalid, expired, or has already been used.'
      );
    }

    const [tokenUpdate] = await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()`,
      [reset.id]
    );
    if (Number(tokenUpdate?.affectedRows) !== 1) {
      throw new PasswordResetError(
        'INVALID_TOKEN',
        'This reset link is invalid, expired, or has already been used.'
      );
    }

    await connection.execute(
      `UPDATE password_reset_tokens
       SET used_at = UTC_TIMESTAMP()
       WHERE user_id = ? AND id <> ? AND used_at IS NULL`,
      [reset.user_id, reset.id]
    );
    await connection.execute(
      `DELETE FROM sessions
       WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = CAST(? AS CHAR)`,
      [reset.user_id]
    );
    await logAuditEvent({
      actorUserId: reset.user_id,
      action: 'auth.password_reset.completed',
      targetType: 'user',
      targetId: reset.user_id,
      ipAddress,
      connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = {
  PasswordResetError,
  createPasswordResetToken,
  isPasswordResetTokenValid,
  completePasswordReset,
};

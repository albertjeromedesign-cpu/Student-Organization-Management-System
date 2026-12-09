const { pool } = require('../config/database');

const SENSITIVE_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'confirmpassword',
  'token',
  'csrf',
  'secret',
  'session',
  'sessionid',
  'cookie',
  'authorizationcode',
  'authorization_code',
  'recoverycode',
  'recovery_code',
]);

/**
 * Sanitizes details objects to prevent leaking passwords, hashes, secrets, or tokens into audit logs.
 */
function sanitizeAuditDetails(details) {
  if (!details || typeof details !== 'object') return null;
  if (Array.isArray(details)) {
    return details.map((value) => (
      value && typeof value === 'object' ? sanitizeAuditDetails(value) : value
    ));
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      continue;
    }
    if (typeof value === 'object' && value !== null) {
      sanitized[key] = sanitizeAuditDetails(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

/**
 * Records a security or authorization event.
 * If a connection is passed (e.g. in a transaction), uses it; otherwise uses the pool.
 * Does not let non-critical audit log failures break primary operations when running outside a transaction.
 */
async function logAuditEvent({
  actorUserId = null,
  action,
  targetType = null,
  targetId = null,
  details = null,
  ipAddress = null,
  connection = null,
}) {
  const sanitizedDetails = details ? JSON.stringify(sanitizeAuditDetails(details)) : null;
  const sql = `
    INSERT INTO audit_logs (actor_user_id, action, target_type, target_id, details, ip_address)
    VALUES (?, ?, ?, ?, ?, ?)
  `;
  const params = [
    actorUserId,
    action,
    targetType,
    targetId ? String(targetId) : null,
    sanitizedDetails,
    ipAddress,
  ];

  const executor = connection || pool;

  try {
    await executor.execute(sql, params);
  } catch (error) {
    console.error(`[audit] Failed to record audit log for action "${action}":`, error.message);
    // If running within an explicit transaction, allow error to bubble so the caller can roll back
    if (connection) {
      throw error;
    }
  }
}

module.exports = {
  logAuditEvent,
  sanitizeAuditDetails,
};


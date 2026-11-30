const bcrypt = require('bcryptjs');

const BCRYPT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

/**
 * Validates a password against system security policy.
 * Policy: 8-128 characters, at least one letter and at least one digit.
 */
function validatePasswordPolicy(password) {
  if (typeof password !== 'string') {
    return { isValid: false, message: 'Password must be a valid text string.' };
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      isValid: false,
      message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    return {
      isValid: false,
      message: `Password cannot exceed ${MAX_PASSWORD_LENGTH} characters.`,
    };
  }

  const hasLetter = /[a-zA-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);

  if (!hasLetter || !hasDigit) {
    return {
      isValid: false,
      message: 'Password must contain at least one letter and at least one number.',
    };
  }

  return { isValid: true };
}

/**
 * Hashes a plaintext password using bcrypt.
 */
async function hashPassword(plainPassword, salt = BCRYPT_ROUNDS) {
  return bcrypt.hash(plainPassword, salt);
}

/**
 * Verifies a plaintext password against a stored bcrypt hash.
 */
async function verifyPassword(plainPassword, hash) {
  if (!plainPassword || !hash) return false;
  return bcrypt.compare(plainPassword, hash);
}

module.exports = {
  validatePasswordPolicy,
  hashPassword,
  verifyPassword,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
};


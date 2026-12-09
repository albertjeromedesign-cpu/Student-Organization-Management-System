const { validatePasswordPolicy } = require('./password');
const { normalizePersonName } = require('./name');

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const STUDENT_EMAIL_DOMAIN = 'my.cspc.edu.ph';

function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

function normalizeStudentId(studentId) {
  return typeof studentId === 'string' ? studentId.trim() : '';
}

function validateStudentId(studentId) {
  const cleanStudentId = normalizeStudentId(studentId);
  if (!cleanStudentId) return 'Student ID is required.';
  if (cleanStudentId.length > 50) {
    return 'Student ID cannot exceed 50 characters.';
  }
  return null;
}

function isValidEmail(email) {
  if (typeof email !== 'string') return false;
  const normalized = normalizeEmail(email);
  return normalized.length > 0 && normalized.length <= 255 && EMAIL_REGEX.test(normalized);
}

/**
 * Validates registration form inputs.
 * Returns { isValid, errors, values }
 */
function validateRegistrationData({
  firstName,
  middleName,
  lastName,
  email,
  studentId,
  collegeDepartmentId,
  password,
  confirmPassword,
}, { requirePassword = true, emailDomain = null } = {}) {
  const errors = {};

  const cleanFirstName = normalizePersonName(firstName);
  const cleanMiddleName = normalizePersonName(middleName);
  const cleanLastName = normalizePersonName(lastName);
  const cleanEmail = normalizeEmail(email);
  const requiredEmailDomain = typeof emailDomain === 'string'
    ? emailDomain.trim().toLowerCase().replace(/^@/, '')
    : '';
  const cleanStudentId = normalizeStudentId(studentId);
  const cleanCollegeDepartmentId = typeof collegeDepartmentId === 'string' || typeof collegeDepartmentId === 'number'
    ? String(collegeDepartmentId).trim()
    : '';
  const cleanPassword = typeof password === 'string' ? password : '';
  const cleanConfirmPassword = typeof confirmPassword === 'string' ? confirmPassword : '';

  if (!cleanFirstName) {
    errors.firstName = 'First name is required.';
  } else if (cleanFirstName.length > 100) {
    errors.firstName = 'First name cannot exceed 100 characters.';
  }

  if (cleanMiddleName.length > 100) {
    errors.middleName = 'Middle name cannot exceed 100 characters.';
  }

  if (!cleanLastName) {
    errors.lastName = 'Last name is required.';
  } else if (cleanLastName.length > 100) {
    errors.lastName = 'Last name cannot exceed 100 characters.';
  }

  if (!cleanEmail) {
    errors.email = 'Email address is required.';
  } else if (!isValidEmail(cleanEmail)) {
    errors.email = 'Please provide a valid email address.';
  } else if (
    requiredEmailDomain
    && cleanEmail.slice(cleanEmail.lastIndexOf('@') + 1) !== requiredEmailDomain
  ) {
    errors.email = `Use an email address ending in @${requiredEmailDomain}.`;
  }

  const studentIdError = validateStudentId(cleanStudentId);
  if (studentIdError) errors.studentId = studentIdError;

  if (!cleanCollegeDepartmentId) {
    errors.collegeDepartmentId = 'College Department is required.';
  } else if (!/^[1-9]\d*$/.test(cleanCollegeDepartmentId)) {
    errors.collegeDepartmentId = 'Select a valid College Department.';
  }

  if (requirePassword) {
    const passwordCheck = validatePasswordPolicy(cleanPassword);
    if (!passwordCheck.isValid) {
      errors.password = passwordCheck.message;
    }

    if (!cleanConfirmPassword) {
      errors.confirmPassword = 'Password confirmation is required.';
    } else if (cleanPassword !== cleanConfirmPassword) {
      errors.confirmPassword = 'Passwords do not match.';
    }
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors,
    values: {
      firstName: cleanFirstName,
      middleName: cleanMiddleName,
      lastName: cleanLastName,
      email: cleanEmail,
      studentId: cleanStudentId,
      collegeDepartmentId: cleanCollegeDepartmentId,
    },
  };
}

/**
 * Validates a safe internal return URL to prevent open redirects.
 */
function sanitizeReturnUrl(rawUrl, defaultUrl = '/student/profile') {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/')) {
    return defaultUrl;
  }

  // Prevent protocol-relative redirects like '//evil.com'
  if (rawUrl.startsWith('//')) {
    return defaultUrl;
  }

  // Prevent backslash tricks like '/\evil.com'
  if (rawUrl.includes('\\')) {
    return defaultUrl;
  }

  return rawUrl;
}

module.exports = {
  STUDENT_EMAIL_DOMAIN,
  normalizeEmail,
  normalizeStudentId,
  validateStudentId,
  isValidEmail,
  validateRegistrationData,
  sanitizeReturnUrl,
};

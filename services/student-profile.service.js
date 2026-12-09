const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { validateCollegeDepartmentId } = require('./college-department.service');
const { normalizeStudentId, validateStudentId } = require('../utils/validation');

class ProfileError extends Error {
  constructor(message, statusCode = 400, errors = {}) {
    super(message);
    this.name = 'ProfileError';
    this.statusCode = statusCode;
    this.errors = errors;
  }
}

/**
 * Safely updates permissible profile fields for the authenticated student.
 * Never allows modifying roles, email, account status, or administrative flags.
 */
async function updateStudentProfile(
  userId,
  profile = {},
  { ipAddress = null, allowDepartmentCompletion = false } = {}
) {
  const { firstName, middleName, lastName, studentId, collegeDepartmentId } = profile;
  const errors = {};

  const cleanFirstName = typeof firstName === 'string' ? firstName.trim() : '';
  const cleanMiddleName = typeof middleName === 'string' ? middleName.trim() : '';
  const cleanLastName = typeof lastName === 'string' ? lastName.trim() : '';
  const hasStudentId = Object.prototype.hasOwnProperty.call(profile, 'studentId');
  let cleanStudentId = normalizeStudentId(studentId);

  if (!hasStudentId) {
    const [users] = await pool.execute(
      'SELECT student_id FROM users WHERE id = ? LIMIT 1',
      [userId]
    );
    cleanStudentId = normalizeStudentId(users[0]?.student_id);
  }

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

  const studentIdError = validateStudentId(cleanStudentId);
  if (studentIdError) errors.studentId = studentIdError;

  let validCollegeDepartmentId = null;
  if (allowDepartmentCompletion && collegeDepartmentId !== undefined && collegeDepartmentId !== '') {
    try {
      validCollegeDepartmentId = await validateCollegeDepartmentId(collegeDepartmentId);
    } catch (error) {
      if (error.code !== 'INVALID_COLLEGE_DEPARTMENT') throw error;
      errors.collegeDepartmentId = 'Select an active College Department.';
    }
  } else if (allowDepartmentCompletion) {
    errors.collegeDepartmentId = 'College Department is required.';
  }

  if (Object.keys(errors).length > 0) {
    throw new ProfileError('Please correct the validation errors below.', 400, errors);
  }

  // Check unique student ID constraint against other users
  if (cleanStudentId) {
    const [dupStudent] = await pool.execute(
      'SELECT id FROM users WHERE student_id = ? AND id != ? LIMIT 1',
      [cleanStudentId, userId]
    );
    if (dupStudent.length > 0) {
      throw new ProfileError('Student ID is already associated with another account.', 409, {
        studentId: 'This student ID is already registered to another student.',
      });
    }
  }

  const departmentAssignment = allowDepartmentCompletion
    ? ', college_department_id = COALESCE(college_department_id, ?)'
    : '';
  const params = [
    cleanFirstName,
    cleanMiddleName || null,
    cleanLastName,
    cleanStudentId || null,
  ];
  if (allowDepartmentCompletion) params.push(validCollegeDepartmentId);
  params.push(userId);

  const sql = `
    UPDATE users
    SET first_name = ?,
        middle_name = ?,
        last_name = ?,
        student_id = ?${departmentAssignment}
    WHERE id = ?
  `;

  await pool.execute(sql, params);

  await logAuditEvent({
    actorUserId: userId,
    action: 'user.profile_updated',
    targetType: 'user',
    targetId: userId,
    details: {
      firstName: cleanFirstName,
      lastName: cleanLastName,
      studentId: cleanStudentId || null,
      collegeDepartmentId: validCollegeDepartmentId,
    },
    ipAddress,
  });

  return {
    firstName: cleanFirstName,
    middleName: cleanMiddleName || null,
    lastName: cleanLastName,
    studentId: cleanStudentId || null,
  };
}

module.exports = {
  ProfileError,
  updateStudentProfile,
};

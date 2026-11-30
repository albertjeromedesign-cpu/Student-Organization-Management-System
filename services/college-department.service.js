const { randomInt } = require('node:crypto');
const { pool } = require('../config/database');

class InvalidCollegeDepartmentError extends Error {
  constructor() {
    super('Select an active College Department.');
    this.name = 'InvalidCollegeDepartmentError';
    this.code = 'INVALID_COLLEGE_DEPARTMENT';
  }
}

const COLLEGE_DEPARTMENTS_BY_COUNCIL_CODE = Object.freeze({
  'CAS-CSC': 'College of Arts and Sciences',
  'CCS-SC': 'College of Computer Studies',
  'CEA-CSC': 'College of Engineering and Architecture',
  'CHS-SC': 'College of Health Sciences',
  'CTDE-CSC': 'College of Technological and Developmental Education',
  'CTHBM-CSC': 'College of Tourism, Hospitality and Business Management',
});
const COLLEGE_DEPARTMENT_COUNCIL_CODES = Object.freeze(
  Object.keys(COLLEGE_DEPARTMENTS_BY_COUNCIL_CODE)
);
const COLLEGE_DEPARTMENT_CODE_PLACEHOLDERS = COLLEGE_DEPARTMENT_COUNCIL_CODES.map(() => '?').join(', ');

function getCollegeDepartmentName({ organization_code: organizationCode } = {}) {
  return COLLEGE_DEPARTMENTS_BY_COUNCIL_CODE[organizationCode] || null;
}

function isCollegeDepartmentCouncilCode(organizationCode) {
  return typeof organizationCode === 'string'
    && Object.prototype.hasOwnProperty.call(COLLEGE_DEPARTMENTS_BY_COUNCIL_CODE, organizationCode);
}

async function listCollegeDepartments(executor = pool) {
  const [rows] = await executor.execute(
    `SELECT id, organization_code, name
     FROM organizations
     WHERE organization_code IN (${COLLEGE_DEPARTMENT_CODE_PLACEHOLDERS})
       AND organization_status = 'active'
     ORDER BY name`,
    COLLEGE_DEPARTMENT_COUNCIL_CODES
  );
  return rows
    .filter((row) => isCollegeDepartmentCouncilCode(row.organization_code))
    .map((row) => ({
      id: row.id,
      organization_code: row.organization_code,
      name: getCollegeDepartmentName(row),
    }));
}

async function validateCollegeDepartmentId(departmentId, executor = pool) {
  const isValidId = typeof departmentId === 'number'
    ? Number.isSafeInteger(departmentId) && departmentId > 0
    : typeof departmentId === 'string' && /^[1-9]\d*$/.test(departmentId) &&
      Number.isSafeInteger(Number(departmentId));
  if (!isValidId) {
    throw new InvalidCollegeDepartmentError();
  }
  const departments = await listCollegeDepartments(executor);
  const department = departments.find((item) => Number(item.id) === Number(departmentId));
  if (!department) throw new InvalidCollegeDepartmentError();
  return department.id;
}

async function backfillMissingCollegeDepartments(connection, chooseIndex = randomInt) {
  await connection.beginTransaction();
  try {
    const departments = await listCollegeDepartments(connection);
    const [users] = await connection.execute(
      'SELECT id FROM users WHERE college_department_id IS NULL ORDER BY id FOR UPDATE'
    );
    const counts = {
      councilAssigned: 0,
      randomlyAssigned: 0,
      manualReview: 0,
    };

    for (const user of users) {
      const [affiliations] = await connection.execute(
        `SELECT DISTINCT o.id
         FROM organization_members om
         INNER JOIN organizations o ON o.id = om.organization_id
         WHERE om.user_id = ?
           AND om.membership_status = 'active'
           AND o.organization_status = 'active'
           AND o.organization_code IN (${COLLEGE_DEPARTMENT_CODE_PLACEHOLDERS})
         ORDER BY o.id`,
        [user.id, ...COLLEGE_DEPARTMENT_COUNCIL_CODES]
      );

      let departmentId = null;
      let assignmentType = null;
      if (affiliations.length === 1) {
        departmentId = affiliations[0].id;
        assignmentType = 'councilAssigned';
      } else if (affiliations.length > 1) {
        counts.manualReview += 1;
        continue;
      } else {
        const [roleRows] = await connection.execute(
          `SELECT r.name
           FROM user_roles ur
           INNER JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = ?`,
          [user.id]
        );
        const roles = new Set(roleRows.map((row) => row.name));
        const [inactiveCouncilRows] = await connection.execute(
          `SELECT 1
           FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ?
             AND o.organization_code IN (${COLLEGE_DEPARTMENT_CODE_PLACEHOLDERS})
           LIMIT 1`,
          [user.id, ...COLLEGE_DEPARTMENT_COUNCIL_CODES]
        );
        if (inactiveCouncilRows.length) {
          counts.manualReview += 1;
          continue;
        }
        const protectedAccount = roles.has('system_admin');
        const [sscMembershipRows] = await connection.execute(
          `SELECT 1
           FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ?
             AND om.membership_status = 'active'
             AND o.organization_status = 'active'
             AND o.organization_code = 'SSC'
           LIMIT 1`,
          [user.id]
        );
        const eligibleForRandomAssignment =
          !protectedAccount && (
            roles.has('student') ||
            sscMembershipRows.length > 0
          );

        if (!eligibleForRandomAssignment || !departments.length) {
          counts.manualReview += 1;
          continue;
        }
        departmentId = departments[chooseIndex(departments.length)].id;
        assignmentType = 'randomlyAssigned';
      }

      const [result] = await connection.execute(
        'UPDATE users SET college_department_id = ? WHERE id = ? AND college_department_id IS NULL',
        [departmentId, user.id]
      );
      if (result.affectedRows === 1) counts[assignmentType] += 1;
    }

    await connection.commit();
    return counts;
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

module.exports = {
  InvalidCollegeDepartmentError,
  COLLEGE_DEPARTMENTS_BY_COUNCIL_CODE,
  COLLEGE_DEPARTMENT_COUNCIL_CODES,
  getCollegeDepartmentName,
  isCollegeDepartmentCouncilCode,
  listCollegeDepartments,
  validateCollegeDepartmentId,
  backfillMissingCollegeDepartments,
};

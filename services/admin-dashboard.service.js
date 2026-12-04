const { pool } = require('../config/database');
const { getCollegeDepartmentName } = require('./college-department.service');

const DEPARTMENT_COUNTS_SQL = `
  SELECT d.id AS department_id, d.name AS department_name, COUNT(u.id) AS user_count
  FROM organizations d
  LEFT JOIN users u ON u.college_department_id = d.id
  WHERE d.is_college_department = 1
  GROUP BY d.id, d.name
  UNION ALL
  SELECT NULL AS department_id, 'Unassigned' AS department_name, COUNT(u.id) AS user_count
  FROM users u
  LEFT JOIN organizations d
    ON d.id = u.college_department_id
   AND d.is_college_department = 1
  WHERE d.id IS NULL
  HAVING COUNT(u.id) > 0
  ORDER BY department_name
`;

async function getAdminDashboardAnalytics(executor = pool) {
  const [userResult, organizationResult, eventResult, departmentResult] = await Promise.all([
    executor.execute('SELECT COUNT(*) AS count FROM users'),
    executor.execute('SELECT COUNT(*) AS count FROM organizations'),
    executor.execute('SELECT COUNT(DISTINCT id) AS count FROM events WHERE deleted_at IS NULL'),
    executor.execute(DEPARTMENT_COUNTS_SQL),
  ]);
  const userCount = Number(userResult[0][0].count);
  const orgCount = Number(organizationResult[0][0].count);
  const eventCount = Number(eventResult[0][0].count);
  const departments = departmentResult[0].map((row) => {
    const userCountForDepartment = Number(row.user_count);
    return {
      id: row.department_id == null ? null : Number(row.department_id),
      name: row.department_id == null
        ? 'Unassigned'
        : getCollegeDepartmentName({ name: row.department_name }) || row.department_name,
      userCount: userCountForDepartment,
      percentage: userCount === 0
        ? 0
        : Math.round((userCountForDepartment / userCount) * 1000) / 10,
    };
  });

  return {
    stats: { userCount, orgCount, eventCount },
    departments,
  };
}

module.exports = {
  DEPARTMENT_COUNTS_SQL,
  getAdminDashboardAnalytics,
};

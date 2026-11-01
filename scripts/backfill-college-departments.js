const { pool, closePool } = require('../config/database');
const { backfillMissingCollegeDepartments } = require('../services/college-department.service');

async function main() {
  let connection;
  try {
    connection = await pool.getConnection();
    const [columns] = await connection.execute(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'users'
         AND COLUMN_NAME = 'college_department_id'`
    );
    if (!columns.length) {
      throw new Error('Apply database/migrations/022_user_college_department.sql before running this backfill.');
    }

    const counts = await backfillMissingCollegeDepartments(connection);
    console.log(
      `College Department backfill complete: ${counts.councilAssigned} assigned by College Council affiliation, ` +
      `${counts.randomlyAssigned} randomly assigned, ${counts.manualReview} left for manual review.`
    );
  } finally {
    if (connection) connection.release();
    await closePool();
  }
}

main().catch((error) => {
  console.error('[college-department-backfill] Failed:', error.message);
  process.exitCode = 1;
});

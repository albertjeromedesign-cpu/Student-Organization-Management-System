const fs = require('fs');
const path = require('path');
const { pool, closePool } = require('../config/database');

async function backupDatabase() {
  const backupDir = path.join(__dirname, 'backups');
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const sqlBackupPath = path.join(backupDir, `backup_${timestamp}.sql`);
  const jsonBackupPath = path.join(backupDir, `backup_${timestamp}.json`);

  console.log(`[backup] Starting database backup to ${backupDir}...`);

  const [tables] = await pool.query(`
    SELECT TABLE_NAME 
    FROM information_schema.TABLES 
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'
  `);

  const tableNames = tables.map(t => t.TABLE_NAME);
  const backupData = {};
  let sqlContent = `-- CSPC ORBIT Database Backup\n-- Date: ${new Date().toISOString()}\n\nSET FOREIGN_KEY_CHECKS=0;\n\n`;

  for (const tableName of tableNames) {
    console.log(`[backup] Dumping table: ${tableName}...`);
    const [createTableResult] = await pool.query(`SHOW CREATE TABLE \`${tableName}\``);
    const createTableSql = createTableResult[0]['Create Table'];
    sqlContent += `DROP TABLE IF EXISTS \`${tableName}\`;\n${createTableSql};\n\n`;

    const [rows] = await pool.query(`SELECT * FROM \`${tableName}\``);
    backupData[tableName] = rows;

    if (rows.length > 0) {
      const columns = Object.keys(rows[0]).map(col => `\`${col}\``).join(', ');
      sqlContent += `INSERT INTO \`${tableName}\` (${columns}) VALUES\n`;
      const valueLines = rows.map(row => {
        const rowVals = Object.values(row).map(val => {
          if (val === null) return 'NULL';
          if (typeof val === 'number') return val;
          if (typeof val === 'boolean') return val ? 1 : 0;
          if (val instanceof Date) return `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
          if (typeof val === 'object') return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
          return `'${String(val).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
        });
        return `(${rowVals.join(', ')})`;
      });
      sqlContent += valueLines.join(',\n') + ';\n\n';
    }
  }

  sqlContent += `SET FOREIGN_KEY_CHECKS=1;\n`;

  fs.writeFileSync(sqlBackupPath, sqlContent, 'utf8');
  fs.writeFileSync(jsonBackupPath, JSON.stringify(backupData, null, 2), 'utf8');

  console.log(`[backup] Backup completed successfully.`);
  console.log(`[backup] SQL Dump: ${sqlBackupPath}`);
  console.log(`[backup] JSON Dump: ${jsonBackupPath}`);

  await closePool();
}

backupDatabase().catch(err => {
  console.error('[backup] Backup failed:', err);
  process.exit(1);
});


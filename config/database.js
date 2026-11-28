const mysql = require('mysql2/promise');
const { loadConfig } = require('./env');

const { db } = loadConfig();

const CHECK_TIMEOUT_MS = 3000;

// The pool opens connections lazily, so importing this file never fails
// when MySQL is down. Failures surface when a query is actually run.
const pool = mysql.createPool({
  host: db.host,
  port: db.port,
  user: db.user,
  password: db.password,
  database: db.database,
  ...(db.ssl ? { ssl: db.ssl } : {}),
  connectionLimit: db.connectionLimit,
  waitForConnections: true,
  connectTimeout: 5000,
  charset: 'utf8mb4',
});

/**
 * Runs a real round trip to MySQL.
 * Resolves (never rejects) with { connected, errorCode } so callers can
 * report status without exposing connection details.
 */
async function checkConnection() {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Database check timed out');
      error.code = 'ETIMEDOUT';
      reject(error);
    }, CHECK_TIMEOUT_MS);
  });

  try {
    await Promise.race([pool.execute('SELECT 1 AS ok'), timeout]);
    return { connected: true, errorCode: null };
  } catch (error) {
    return { connected: false, errorCode: error.code || 'UNKNOWN', error };
  } finally {
    clearTimeout(timer);
  }
}

async function closePool() {
  await pool.end();
}

module.exports = { pool, checkConnection, closePool };

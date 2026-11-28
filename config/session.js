const session = require('express-session');
const MySQLStore = require('express-mysql-session')(session);
const { pool } = require('./database');
const { loadConfig } = require('./env');

const config = loadConfig();

const storeOptions = {
  clearExpired: true,
  checkExpirationInterval: 900000, // 15 minutes
  expiration: config.session.maxAgeMs,
  createDatabaseTable: false, // Table is created explicitly in database/schema.sql
  schema: {
    tableName: 'sessions',
    columnNames: {
      session_id: 'session_id',
      expires: 'expires',
      data: 'data',
    },
  },
};

// Use the existing connection pool
const mysqlSessionStore = new MySQLStore(storeOptions, pool);
const memorySessionStore = new session.MemoryStore();
const sessionStore = new session.Store();
let useMemorySessionStore = false;
let memoryFallbackLogged = false;

// Unref the cleanup interval so it does not block process exit during shutdown or tests
if (mysqlSessionStore._expirationInterval && typeof mysqlSessionStore._expirationInterval.unref === 'function') {
  mysqlSessionStore._expirationInterval.unref();
}

function isDatabaseError(error) {
  if (!error) return false;
  if (typeof error.code === 'string') {
    if (error.code.startsWith('ER_')) return true;
    if (
      [
        'ECONNREFUSED',
        'ECONNRESET',
        'ETIMEDOUT',
        'EHOSTUNREACH',
        'ENOTFOUND',
        'EPIPE',
        'POOL_CLOSED',
        'PROTOCOL_CONNECTION_LOST',
      ].includes(error.code)
    ) {
      return true;
    }
  }
  return Array.isArray(error.errors) && error.errors.some(isDatabaseError);
}

function activateMemorySessionStore(error) {
  useMemorySessionStore = true;
  if (!memoryFallbackLogged) {
    memoryFallbackLogged = true;
    const code = error.code || 'UNKNOWN';
    console.warn(
      `[session] MySQL session storage is unavailable (${code}); using temporary in-memory sessions until restart.`
    );
  }
  if (mysqlSessionStore._expirationInterval) {
    mysqlSessionStore.clearExpirationInterval();
  }
}

for (const method of ['all', 'clear', 'destroy', 'get', 'length', 'set', 'touch']) {
  sessionStore[method] = (...args) => {
    const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null;

    if (!callback) {
      return new Promise((resolve, reject) => {
        sessionStore[method](...args, (error, result) => {
          if (error) return reject(error);
          resolve(result);
        });
      });
    }

    if (useMemorySessionStore) {
      return memorySessionStore[method](...args, callback);
    }

    return mysqlSessionStore[method](...args, (error, result) => {
      if (!error) return callback(null, result);
      if (!isDatabaseError(error)) return callback(error);
      if (config.isProduction) return callback(error);

      activateMemorySessionStore(error);
      return memorySessionStore[method](...args, callback);
    });
  };
}

mysqlSessionStore.on('error', (error) => {
  if (isDatabaseError(error)) {
    if (config.isProduction) {
      console.warn('[session] Store warning:', error.message || error);
      return;
    }
    activateMemorySessionStore(error);
    return;
  }
  console.warn('[session] Store warning:', error.message || error);
});

const sessionMiddleware = session({
  name: config.session.cookieName,
  secret: config.session.secret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  store: sessionStore,
  cookie: {
    maxAge: config.session.maxAgeMs,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
  },
});

async function closeSessionStore() {
  if (mysqlSessionStore && typeof mysqlSessionStore.close === 'function') {
    try {
      await mysqlSessionStore.close();
    } catch (error) {
      console.warn('[session] Error closing session store:', error.message || error);
    }
  }
}

module.exports = { sessionMiddleware, sessionStore, closeSessionStore };

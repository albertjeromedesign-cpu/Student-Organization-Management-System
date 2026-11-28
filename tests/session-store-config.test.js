const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const Module = require('node:module');
const expressSession = require('express-session');

const sessionModulePath = require.resolve('../config/session');
const envModulePath = require.resolve('../config/env');
const databaseModulePath = require.resolve('../config/database');
const expressSessionModulePath = require.resolve('express-session');
const mysqlSessionModulePath = require.resolve('express-mysql-session');

function mockModule(modulePath, exports) {
  const mockedModule = new Module(modulePath, module);
  mockedModule.filename = modulePath;
  mockedModule.loaded = true;
  mockedModule.exports = exports;
  require.cache[modulePath] = mockedModule;
}

async function withSessionConfig(isProduction, callback) {
  const paths = [
    sessionModulePath,
    envModulePath,
    databaseModulePath,
    expressSessionModulePath,
    mysqlSessionModulePath,
  ];
  const previousModules = new Map(paths.map((modulePath) => [modulePath, require.cache[modulePath]]));
  const config = {
    isProduction,
    session: {
      cookieName: 'session-store-test',
      maxAgeMs: 60000,
      secret: 'fixture-only',
    },
  };
  const state = {
    getHandler: (_sessionId, done) => done(null, null),
    mysqlGetCalls: 0,
    pool: { testPool: true },
  };

  class FakeMySQLStore extends EventEmitter {
    constructor(options, pool) {
      super();
      state.storeOptions = options;
      state.receivedPool = pool;
      state.mysqlStore = this;
    }

    get(sessionId, done) {
      state.mysqlGetCalls += 1;
      return state.getHandler(sessionId, done);
    }

    clearExpirationInterval() {
      state.expirationCleared = true;
    }

    close() {}
  }

  function fakeExpressSession(options) {
    state.middlewareOptions = options;
    return function sessionMiddleware() {};
  }

  fakeExpressSession.Store = expressSession.Store;
  fakeExpressSession.MemoryStore = expressSession.MemoryStore;

  mockModule(expressSessionModulePath, fakeExpressSession);
  mockModule(mysqlSessionModulePath, () => FakeMySQLStore);
  mockModule(envModulePath, { loadConfig: () => config });
  mockModule(databaseModulePath, { pool: state.pool });
  delete require.cache[sessionModulePath];

  try {
    const sessionConfig = require(sessionModulePath);
    return await callback({ config, sessionConfig, state });
  } finally {
    for (const [modulePath, previousModule] of previousModules) {
      if (previousModule) require.cache[modulePath] = previousModule;
      else delete require.cache[modulePath];
    }
  }
}

function getSession(store, sessionId) {
  return new Promise((resolve, reject) => {
    store.get(sessionId, (error, value) => {
      if (error) reject(error);
      else resolve(value);
    });
  });
}

function setSession(store, sessionId, value) {
  return new Promise((resolve, reject) => {
    store.set(sessionId, value, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

test('database-backed session configuration', async (t) => {
  await t.test('uses the existing pool, sessions table, and configured signing secret', async () => {
    await withSessionConfig(true, ({ config, sessionConfig, state }) => {
      assert.strictEqual(state.receivedPool, state.pool);
      assert.equal(state.storeOptions.createDatabaseTable, false);
      assert.equal(state.storeOptions.schema.tableName, 'sessions');
      assert.deepEqual(state.storeOptions.schema.columnNames, {
        session_id: 'session_id',
        expires: 'expires',
        data: 'data',
      });
      assert.equal(state.middlewareOptions.secret, config.session.secret);
      assert.strictEqual(state.middlewareOptions.store, sessionConfig.sessionStore);
      assert.equal(state.middlewareOptions.cookie.secure, true);
    });
  });

  await t.test('passes production database errors through without switching stores', async () => {
    await withSessionConfig(true, async ({ sessionConfig, state }) => {
      const databaseError = Object.assign(new Error('Database unavailable'), {
        code: 'ECONNREFUSED',
      });
      state.getHandler = (_sessionId, done) => done(databaseError);

      await assert.rejects(getSession(sessionConfig.sessionStore, 'session-id'), (error) => {
        assert.strictEqual(error, databaseError);
        return true;
      });

      const storedSession = { data: 'from-mysql' };
      state.getHandler = (_sessionId, done) => done(null, storedSession);
      assert.strictEqual(await getSession(sessionConfig.sessionStore, 'session-id'), storedSession);
      assert.equal(state.mysqlGetCalls, 2);
    });
  });

  await t.test('production store-level database errors do not activate MemoryStore', async () => {
    await withSessionConfig(true, async ({ sessionConfig, state }) => {
      const databaseError = Object.assign(new Error('Database unavailable'), {
        code: 'ECONNREFUSED',
      });
      const originalWarn = console.warn;
      console.warn = () => {};

      try {
        state.mysqlStore.emit('error', databaseError);
      } finally {
        console.warn = originalWarn;
      }

      const storedSession = { data: 'still-from-mysql' };
      state.getHandler = (_sessionId, done) => done(null, storedSession);
      assert.strictEqual(await getSession(sessionConfig.sessionStore, 'session-id'), storedSession);
      assert.equal(state.mysqlGetCalls, 1);
    });
  });

  await t.test('development retains the MemoryStore fallback on database errors', async () => {
    await withSessionConfig(false, async ({ sessionConfig, state }) => {
      const databaseError = Object.assign(new Error('Database unavailable'), {
        code: 'ECONNREFUSED',
      });
      const originalWarn = console.warn;
      console.warn = () => {};

      try {
        state.getHandler = (_sessionId, done) => done(databaseError);
        assert.equal(await getSession(sessionConfig.sessionStore, 'session-id'), undefined);

        const memorySession = { cookie: { maxAge: 60000 }, data: 'from-memory' };
        await setSession(sessionConfig.sessionStore, 'session-id', memorySession);
        assert.deepEqual(await getSession(sessionConfig.sessionStore, 'session-id'), memorySession);
        assert.equal(state.mysqlGetCalls, 1);
      } finally {
        console.warn = originalWarn;
      }
    });
  });
});

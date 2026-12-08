const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../config/database');
const {
  getUnreadCount,
  getRecentNotifications,
} = require('../controllers/notifications.controller');
const {
  createNotification,
  getNotificationNavigationData,
} = require('../services/notification.service');

test('unread count endpoint fetches the current authenticated user count from MySQL', async (t) => {
  let executedQuery;
  let queryParameters;
  let responseBody;
  let cacheControl;

  t.mock.method(pool, 'execute', async (query, parameters) => {
    executedQuery = query;
    queryParameters = parameters;
    return [[{ unread: '4' }]];
  });

  const response = {
    set(name, value) {
      if (name === 'Cache-Control') cacheControl = value;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };
  let forwardedError;

  await getUnreadCount(
    { currentUser: { id: 27 } },
    response,
    (error) => {
      forwardedError = error;
    }
  );

  assert.equal(forwardedError, undefined);
  assert.match(executedQuery, /WHERE user_id = \? AND read_at IS NULL/);
  assert.deepEqual(queryParameters, [27]);
  assert.deepEqual(responseBody, { unreadCount: 4 });
  assert.equal(cacheControl, 'no-store');
});

test('recent notification navigation data is limited and scoped to the current user', async (t) => {
  const calls = [];
  let releaseCount = 0;
  t.mock.method(pool, 'getConnection', async () => ({
    execute: async (query, parameters) => {
      calls.push({ query, parameters });
      return [[{
        id: 9,
        type: 'event',
        title: 'Update',
        message: 'A new event',
        target_type: null,
        target_id: null,
        destination_path: null,
        read_at: null,
        created_at: '2026-01-01 10:00:00',
        unread_count: '2',
      }]];
    },
    release() {
      releaseCount += 1;
    },
  }));

  const data = await getNotificationNavigationData(27, { limit: 5 });

  assert.deepEqual(data, {
    notifications: [{
      id: 9,
      type: 'event',
      title: 'Update',
      message: 'A new event',
      target_type: null,
      target_id: null,
      destination_path: null,
      read_at: null,
      created_at: '2026-01-01 10:00:00',
    }],
    unreadCount: 2,
  });
  assert.equal(calls.length, 1);
  assert.equal(releaseCount, 1);
  assert.match(calls[0].query, /WHERE user_id = \? AND read_at IS NULL/);
  assert.match(calls[0].query, /LEFT JOIN/);
  assert.deepEqual(calls[0].parameters, [27, 27, 5]);
});

test('notification navigation retains unread count when there are no recent rows', async (t) => {
  t.mock.method(pool, 'getConnection', async () => ({
    execute: async () => [[{
      id: null,
      type: null,
      title: null,
      message: null,
      target_type: null,
      target_id: null,
      destination_path: null,
      read_at: null,
      created_at: null,
      unread_count: '3',
    }]],
    release() {},
  }));

  assert.deepEqual(await getNotificationNavigationData(27), {
    notifications: [],
    unreadCount: 3,
  });
});

test('slow notification navigation logs timings without notification or user data', async (t) => {
  let releaseCount = 0;
  let diagnostic;
  t.mock.method(console, 'warn', (...args) => { diagnostic = args; });
  t.mock.method(pool, 'getConnection', async () => {
    await new Promise((resolve) => setTimeout(resolve, 8));
    return {
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 8));
        return [[{
          id: 4,
          type: 'event',
          title: 'private notification title',
          message: 'private notification message',
          target_type: null,
          target_id: null,
          destination_path: null,
          read_at: null,
          created_at: '2026-01-01 10:00:00',
          unread_count: '1',
        }]];
      },
      release() {
        releaseCount += 1;
      },
    };
  });

  await getNotificationNavigationData(73124);

  assert.equal(releaseCount, 1);
  assert.equal(diagnostic[0], '[notification-navigation-diagnostic]');
  assert.ok(diagnostic[1].connection_acquisition_ms >= 3);
  assert.ok(diagnostic[1].query_execution_ms >= 3);
  assert.ok(diagnostic[1].total_ms >= diagnostic[1].connection_acquisition_ms);
  assert.equal(diagnostic[1].outcome, 'success');
  assert.doesNotMatch(JSON.stringify(diagnostic), /73124|private notification/);
});

test('notification navigation releases its connection and propagates query failures', async (t) => {
  const queryError = new Error('query failed');
  let releaseCount = 0;
  t.mock.method(pool, 'getConnection', async () => ({
    execute: async () => { throw queryError; },
    release() {
      releaseCount += 1;
    },
  }));

  await assert.rejects(getNotificationNavigationData(27), (error) => error === queryError);
  assert.equal(releaseCount, 1);
});

test('recent notifications endpoint reuses the authenticated request data and disables caching', async () => {
  let responseBody;
  let cacheControl;
  let forwardedError;
  const response = {
    locals: {
      recentNotifications: [{ id: 4, user_id: 27 }],
      unreadNotificationCount: 1,
    },
    set(name, value) {
      if (name === 'Cache-Control') cacheControl = value;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };

  await getRecentNotifications({ currentUser: { id: 27 } }, response, (error) => {
    forwardedError = error;
  });

  assert.equal(forwardedError, undefined);
  assert.deepEqual(responseBody, {
    notifications: [{ id: 4, user_id: 27 }],
    unreadCount: 1,
  });
  assert.equal(cacheControl, 'no-store');
});

test('notification creation rejects unsafe destinations and handles duplicate keys narrowly', async (t) => {
  let executedParameters;
  let executeImplementation = async (query, parameters) => {
    executedParameters = parameters;
    return [{ insertId: 18 }];
  };
  t.mock.method(pool, 'execute', (...args) => executeImplementation(...args));

  for (const destinationPath of ['//attacker.example', '/\\attacker.example', '/notifications\r\nLocation: /']) {
    await assert.rejects(
      createNotification({ userId: 27, type: 'test', title: 'Title', message: 'Message', destinationPath }),
      TypeError
    );
  }
  assert.equal(executedParameters, undefined);

  const id = await createNotification({
    userId: 27,
    type: 'test',
    title: 'Title',
    message: 'Message',
    targetType: 'event',
    targetId: 8,
    destinationPath: '/student/activities/8',
    dedupeKey: 'notification:test:27',
  });
  assert.equal(id, 18);
  assert.deepEqual(executedParameters, [
    27, 'test', 'Title', 'Message', 'event', '8', '/student/activities/8', 'notification:test:27',
  ]);

  const duplicateError = Object.assign(new Error('duplicate'), { code: 'ER_DUP_ENTRY' });
  executeImplementation = async () => {
    throw duplicateError;
  };
  assert.equal(await createNotification({
    userId: 27,
    type: 'test',
    title: 'Title',
    message: 'Message',
    dedupeKey: 'notification:test:27',
  }), null);

  const databaseError = Object.assign(new Error('database unavailable'), { code: 'ER_ACCESS_DENIED_ERROR' });
  executeImplementation = async () => {
    throw databaseError;
  };
  await assert.rejects(createNotification({
    userId: 27,
    type: 'test',
    title: 'Title',
    message: 'Message',
    dedupeKey: 'notification:test:27',
  }), databaseError);
});

test.after(async () => {
  const { closePool } = require('../config/database');
  await closePool();
});

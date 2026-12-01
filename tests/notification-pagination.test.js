const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, closePool } = require('../config/database');
const {
  getUserNotificationBatch,
  groupNotificationsByDate,
  InvalidNotificationCursorError,
} = require('../services/notification.service');
const { loadMoreNotifications } = require('../controllers/notifications.controller');

test('notification batches return at most 10 ordered, user-scoped records and a safe next cursor', async (t) => {
  let notifications = [];
  const selectQueries = [];
  const existenceQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('COUNT(*) AS unread')) {
      return [[{
        unread: notifications.filter((notification) =>
          notification.user_id === params[0] && notification.read_at === null
        ).length,
      }]];
    }
    if (sql.includes('SELECT EXISTS')) {
      existenceQueries.push({ sql, params });
      const cursorDate = params[1];
      const cursorId = BigInt(params[3]);
      const hasMore = notifications.some((notification) => {
        if (notification.user_id !== params[0]) return false;
        const timestamp = new Date(notification.created_at).getTime();
        return timestamp < cursorDate.getTime() ||
          (timestamp === cursorDate.getTime() && BigInt(notification.id) < cursorId);
      });
      return [[{ has_more: hasMore ? 1 : 0 }]];
    }

    selectQueries.push({ sql, params });
    const userId = params[0];
    let rows = notifications.filter((notification) => notification.user_id === userId);
    if (sql.includes('created_at < ?')) {
      const cursorDate = params[1];
      const cursorId = BigInt(params[3]);
      rows = rows.filter((notification) => {
        const timestamp = new Date(notification.created_at).getTime();
        return timestamp < cursorDate.getTime() ||
          (timestamp === cursorDate.getTime() && BigInt(notification.id) < cursorId);
      });
    }
    rows.sort((left, right) => {
      const dateOrder = new Date(right.created_at) - new Date(left.created_at);
      return dateOrder || Number(BigInt(right.id) - BigInt(left.id));
    });
    return [rows.slice(0, params[params.length - 1])];
  });

  for (const count of [0, 7, 10, 20, 31]) {
    const baseTime = Date.UTC(2026, 10, 30, 12);
    notifications = Array.from({ length: count }, (_, index) => ({
      id: String(index + 1),
      user_id: 27,
      type: 'account_update',
      title: `Notification ${index + 1}`,
      message: 'Test message',
      target_type: null,
      target_id: null,
      destination_path: null,
      read_at: index % 2 ? new Date(baseTime) : null,
      created_at: new Date(baseTime - Math.floor(index / 5) * 1000),
    }));
    existenceQueries.length = 0;
    notifications.push({
      id: '9999',
      user_id: 88,
      type: 'account_update',
      title: 'Another user notification',
      message: 'Must not be returned',
      target_type: null,
      target_id: null,
      destination_path: null,
      read_at: null,
      created_at: new Date(baseTime + 60_000),
    });
    selectQueries.length = 0;

    const collected = [];
    let cursor = null;
    let isFirstBatch = true;
    let batchCount = 0;
    while (true) {
      const batch = await getUserNotificationBatch(27, cursor ? { cursor } : {});
      batchCount += 1;
      const previousCount = collected.length;
      collected.push(...batch.notifications);
      assert.equal(batch.notifications.length, Math.min(10, count - previousCount));
      assert.equal(batch.unreadCount, isFirstBatch
        ? notifications.filter((notification) => notification.user_id === 27 && !notification.read_at).length
        : null);

      const expectedHasMore = collected.length < count;
      assert.equal(batch.hasMore, expectedHasMore);
      if (!batch.hasMore) {
        assert.equal(batch.nextCursor, null);
        break;
      }

      assert.deepEqual(batch.nextCursor, {
        createdAt: batch.notifications.at(-1).created_at.toISOString(),
        id: batch.notifications.at(-1).id,
      });
      cursor = batch.nextCursor;
      isFirstBatch = false;
    }

    const expectedRows = notifications
      .filter((notification) => notification.user_id === 27)
      .sort((left, right) =>
        new Date(right.created_at) - new Date(left.created_at) ||
        Number(BigInt(right.id) - BigInt(left.id))
      );
    assert.deepEqual(collected.map((notification) => notification.id), expectedRows.map((notification) => notification.id));
    assert.equal(new Set(collected.map((notification) => notification.id)).size, count);
    assert.ok(selectQueries.every(({ sql, params }) => {
      assert.match(sql, /WHERE user_id = \?/);
      assert.match(sql, /ORDER BY created_at DESC, id DESC/);
      assert.equal(params[0], 27);
      assert.equal(params[params.length - 1], 10);
      if (params.length === 5) {
        assert.match(sql, /created_at < \? OR \(created_at = \? AND id < \?\)/);
      }
      return true;
    }));
    assert.ok(existenceQueries.every(({ sql, params }) => {
      assert.match(sql, /WHERE user_id = \?/);
      assert.match(sql, /created_at < \? OR \(created_at = \? AND id < \?\)/);
      assert.equal(params[0], 27);
      assert.equal(params.length, 4);
      return true;
    }));
    assert.equal(batchCount, count === 0 ? 1 : Math.ceil(count / 10));
  }
});

test('notification cursor validation rejects malformed or unsafe values before querying', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async () => {
    queryCount += 1;
    return [[]];
  });

  for (const cursor of [
    { createdAt: 'not-a-date', id: '1' },
    { createdAt: '2026-11-30T12:00:00.000Z', id: '0' },
    { createdAt: '2026-11-30T12:00:00.000Z', id: '9223372036854775808' },
    { createdAt: '2026-11-30T12:00:00.000Z' },
  ]) {
    await assert.rejects(
      getUserNotificationBatch(27, { cursor }),
      InvalidNotificationCursorError
    );
  }
  assert.equal(queryCount, 0);
});

test('notification date groups use Today, Yesterday, This Week, and Earlier buckets', () => {
  const now = new Date(2026, 11, 2, 12);
  const groups = groupNotificationsByDate([
    { id: 1, created_at: new Date(2026, 11, 2, 9) },
    { id: 2, created_at: new Date(2026, 11, 1, 9) },
    { id: 3, created_at: new Date(2026, 10, 30, 9) },
    { id: 4, created_at: new Date(2026, 10, 29, 9) },
  ], now);

  assert.deepEqual(groups.map(({ key, label }) => [key, label]), [
    ['today', 'Today'],
    ['yesterday', 'Yesterday'],
    ['this-week', 'This Week'],
    ['earlier', 'Earlier'],
  ]);
  assert.deepEqual(groups.map((group) => group.notifications.length), [1, 1, 1, 1]);
});

test('load-more endpoint uses the authenticated user and returns grouped page markup', async (t) => {
  let executedQuery;
  let executedParams;
  const notification = {
    id: '9',
    type: 'account_update',
    title: 'Account update',
    message: 'Your profile changed.',
    target_type: null,
    target_id: null,
    destination_path: null,
    read_at: null,
    created_at: new Date(),
  };
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('SELECT EXISTS')) return [[{ has_more: 0 }]];
    executedQuery = sql;
    executedParams = params;
    return [[notification]];
  });

  let responseBody;
  let cacheControl;
  const response = {
    locals: { csrfToken: 'test-token' },
    set(name, value) {
      if (name === 'Cache-Control') cacheControl = value;
      return this;
    },
    render(view, locals, callback) {
      assert.equal(view, 'student/partials/notification-groups');
      assert.equal(locals.csrfToken, 'test-token');
      assert.equal(locals.notificationGroups[0].key, 'today');
      callback(null, '<div data-notification-groups></div>');
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };
  let forwardedError;

  await loadMoreNotifications({
    currentUser: { id: 27 },
    query: {
      cursorCreatedAt: '2026-11-30T12:00:00.000Z',
      cursorId: '10',
    },
  }, response, (error) => {
    forwardedError = error;
  });

  assert.equal(forwardedError, undefined);
  assert.match(executedQuery, /WHERE user_id = \?/);
  assert.equal(executedParams[0], 27);
  assert.equal(cacheControl, 'no-store');
  assert.match(responseBody.html, /data-notification-groups/);
  assert.equal(responseBody.hasMore, false);
  assert.equal(responseBody.nextCursor, null);
});

test('load-more endpoint rejects malformed cursors without querying notifications', async (t) => {
  let queryCount = 0;
  t.mock.method(pool, 'execute', async () => {
    queryCount += 1;
    return [[]];
  });

  let statusCode;
  let responseBody;
  const response = {
    set() {
      return this;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    json(body) {
      responseBody = body;
      return this;
    },
  };
  let forwardedError;

  await loadMoreNotifications({
    currentUser: { id: 27 },
    query: { cursorCreatedAt: 'bad-date', cursorId: '4' },
  }, response, (error) => {
    forwardedError = error;
  });

  assert.equal(forwardedError, undefined);
  assert.equal(statusCode, 400);
  assert.deepEqual(responseBody, { error: 'Invalid notification cursor.' });
  assert.equal(queryCount, 0);
});

test.after(async () => {
  await closePool();
});

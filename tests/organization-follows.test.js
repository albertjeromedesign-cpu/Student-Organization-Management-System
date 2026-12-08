const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const session = require('express-session');
const request = require('supertest');
const { pool } = require('../config/database');
const studentRouter = require('../routes/student.routes');
const { csrfProtection, attachCsrfToken } = require('../middleware/csrf');
const {
  OrganizationFollowError,
  isOrganizationFollowedByUser,
  followOrganization,
  unfollowOrganization,
  notifyOrganizationFollowers,
} = require('../services/organization-follow.service');

test('following is idempotent, supports multiple organizations, and remains separate from membership', async (t) => {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations')) return [[{ id: params[0] }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await followOrganization(4, 9);
  await followOrganization(5, 9);
  await followOrganization(4, 9);

  const inserts = statements.filter(({ sql }) => sql.includes('INSERT INTO organization_follows'));
  assert.deepEqual(inserts.map(({ params }) => params), [[4, 9], [5, 9], [4, 9]]);
  assert.ok(inserts.every(({ sql }) => sql.includes('ON DUPLICATE KEY UPDATE')));
  assert.ok(statements.every(({ sql }) => !sql.includes('organization_members')));
});

test('inactive organizations cannot be followed', async (t) => {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      statements.push(sql);
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    followOrganization(4, 9),
    (error) => error instanceof OrganizationFollowError && error.status === 404
  );
  assert.ok(statements.some((sql) => sql.includes("organization_status = 'active'")));
  assert.ok(!statements.some((sql) => sql.includes('INSERT INTO organization_follows')));
});

test('follow status and unfollow are scoped to one user and organization', async (t) => {
  const calls = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes('SELECT 1')) return [[{ 1: 1 }]];
    return [{ affectedRows: 1 }];
  });

  assert.equal(await isOrganizationFollowedByUser(4, 9), true);
  assert.equal(await unfollowOrganization(4, 9), true);
  assert.deepEqual(calls.map(({ params }) => params), [[4, 9], [4, 9]]);
  assert.ok(calls[0].sql.includes('organization_id = ? AND user_id = ?'));
  assert.ok(calls[1].sql.includes('DELETE FROM organization_follows'));
});

test('authenticated follow and unfollow routes persist independently of membership', async (t) => {
  const statements = [];
  let commits = 0;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { commits += 1; },
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations')) return [[{ id: params[0] }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    return [{ affectedRows: 1 }];
  });

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(session({
    secret: 'organization-follow-test-secret',
    resave: false,
    saveUninitialized: false,
  }));
  app.use((req, res, next) => {
    req.currentUser = { id: 9, accountStatus: 'active', roles: ['student'] };
    next();
  });
  app.use(csrfProtection);
  app.use(attachCsrfToken);
  app.get('/__csrf', (req, res) => res.json({ token: res.locals.csrfToken }));
  app.use('/student', studentRouter);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  const browser = request.agent(app);
  const csrfToken = (await browser.get('/__csrf').expect(200)).body.token;
  for (const organizationId of [4, 5, 4]) {
    await browser
      .post(`/student/organizations/${organizationId}/follow`)
      .type('form')
      .send({ _csrf: csrfToken })
      .expect(302)
      .expect('Location', `/student/organizations/${organizationId}`);
  }
  await browser
    .post('/student/organizations/4/unfollow')
    .type('form')
    .send({ _csrf: csrfToken })
    .expect(302)
    .expect('Location', '/student/organizations/4');

  const followInserts = statements.filter(({ sql }) => sql.includes('INSERT INTO organization_follows'));
  assert.deepEqual(followInserts.map(({ params }) => params), [[4, 9], [5, 9], [4, 9]]);
  assert.ok(statements.some(({ sql }) => sql.includes('DELETE FROM organization_follows')));
  assert.equal(commits, 3);
  assert.ok(statements.every(({ sql }) => !sql.includes('organization_members')));
});

test('published content notifications are sent to followers using the publication transaction', async () => {
  const statements = [];
  const connection = {
    execute: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_follows f')) {
        return [[
          { user_id: 9, organization_name: 'Student Council' },
          { user_id: 10, organization_name: 'Student Council' },
        ]];
      }
      return [{ affectedRows: params.length / 8 }];
    },
  };

  const createdCount = await notifyOrganizationFollowers({
    organizationId: 4,
    contentType: 'event',
    contentId: 12,
    contentTitle: 'Campus Forum',
    destinationPath: '/student/activities/12',
    connection,
  });

  const notificationBatches = statements.filter(({ sql }) => sql.includes('INSERT INTO notifications'));
  const notifications = notificationBatches.flatMap(({ params }) => (
    Array.from({ length: params.length / 8 }, (_, index) => params.slice(index * 8, index * 8 + 8))
  ));
  assert.equal(createdCount, 2);
  assert.equal(notificationBatches.length, 1);
  assert.match(notificationBatches[0].sql, /ON DUPLICATE KEY UPDATE/);
  assert.equal(notifications.length, 2);
  assert.ok(notifications.every((params) => params[1] === 'organization_event_published'));
  assert.ok(notifications.every((params) => params[4] === 'event'));
  assert.deepEqual(notifications.map((params) => params[7]), [
    'organization-follow:event:4:12:9',
    'organization-follow:event:4:12:10',
  ]);
  assert.ok(statements[0].sql.includes("u.account_status = 'active'"));
  assert.ok(statements.every(({ sql }) => !sql.includes('organization_members')));
});

test('post notifications exclude the author and dedupe repeated publication attempts', async () => {
  const statements = [];
  const insertedDedupeKeys = new Set();
  const connection = {
    execute: async (sql, params) => {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_follows f')) {
        return [[{ user_id: 10, organization_name: 'Student Council' }]];
      }
      let affectedRows = 0;
      for (let index = 7; index < params.length; index += 8) {
        const dedupeKey = params[index];
        if (!insertedDedupeKeys.has(dedupeKey)) {
          insertedDedupeKeys.add(dedupeKey);
          affectedRows += 1;
        }
      }
      return [{ affectedRows }];
    },
  };
  const input = {
    organizationId: 4,
    contentType: 'post',
    contentId: 12,
    contentTitle: 'New public update',
    destinationPath: '/student/organizations/4?postsPage=1#organization-post-12',
    excludeUserId: 9,
    connection,
  };

  assert.equal(await notifyOrganizationFollowers(input), 1);
  assert.equal(await notifyOrganizationFollowers(input), 0);

  const followerQueries = statements.filter(({ sql }) => sql.includes('FROM organization_follows f'));
  const notificationInserts = statements.filter(({ sql }) => sql.includes('INSERT INTO notifications'));
  assert.equal(followerQueries.length, 2);
  assert.ok(followerQueries.every(({ sql, params }) => (
    sql.includes('f.user_id <> ?')
      && sql.includes("o.organization_status = 'active'")
      && sql.includes("u.account_status = 'active'")
      && sql.includes('FOR UPDATE')
      && params[1] === 9
  )));
  assert.equal(notificationInserts.length, 2);
  assert.equal(insertedDedupeKeys.size, 1);
  assert.deepEqual(notificationInserts[0].params, [
    10,
    'organization_post_published',
    'New post from Student Council',
    'Student Council published a new post.',
    'post',
    '12',
    '/student/organizations/4?postsPage=1#organization-post-12',
    'organization-follow:post:4:12:10',
  ]);
});

test('future announcement and poll notification types remain supported without adding publication workflows', async () => {
  const notificationTypes = [];
  const connection = {
    execute: async (sql, params) => {
      if (sql.includes('FROM organization_follows f')) {
        return [[{ user_id: 9, organization_name: 'Student Council' }]];
      }
      notificationTypes.push(params[1]);
      return [{ insertId: 1 }];
    },
  };

  for (const contentType of ['announcement', 'poll']) {
    await notifyOrganizationFollowers({
      organizationId: 4,
      contentType,
      contentId: 12,
      contentTitle: 'Update',
      destinationPath: '/student/organizations/4',
      connection,
    });
  }

  assert.deepEqual(notificationTypes, [
    'organization_announcement_published',
    'organization_poll_published',
  ]);
});

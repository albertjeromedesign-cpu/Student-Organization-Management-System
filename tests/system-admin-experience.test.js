const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const auditService = require('../services/audit.service');
const { closePool } = require('../config/database');
const publicController = require('../controllers/public.controller');
const studentRoutes = require('../routes/student.routes');
const notificationRoutes = require('../routes/notifications.routes');
const organizationWorkspaceRoutes = require('../routes/organization-workspace.routes');

test.after(async () => {
  await closePool();
});

test('system administrators are redirected from the public landing page to the admin dashboard', async () => {
  let destination;
  await publicController.home({
    currentUser: { roles: ['system_admin'] },
  }, {
    redirect: (url) => { destination = url; },
  }, (error) => { throw error; });
  assert.equal(destination, '/admin');
});

test('system administrators cannot access student discovery or notification routes', async (t) => {
  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 42, roles: ['system_admin'] };
    next();
  });
  app.use('/student', studentRoutes);
  app.use('/notifications', notificationRoutes);
  app.use('/organizations', organizationWorkspaceRoutes);

  await request(app).get('/student/activities').expect(302).expect('Location', '/admin');
  await request(app).get('/notifications').expect(302).expect('Location', '/admin');
  await request(app).get('/organizations/9/workspace').expect(302).expect('Location', '/admin');
  await request(app).get('/student/activities').set('Accept', 'application/json').expect(403);
});

test('non-administrator routes continue through the system-admin restriction', async (t) => {
  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = { id: 9, roles: ['student'] };
    next();
  });
  app.use('/student', studentRoutes);
  app.use((req, res) => res.sendStatus(204));

  await request(app).get('/student/__restriction-check').expect(204);
});

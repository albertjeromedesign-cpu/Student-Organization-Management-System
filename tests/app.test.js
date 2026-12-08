const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const app = require('../app');

test('Application public endpoints (Degraded Mode & Public Routes)', async (t) => {
  const agent = request(app);

  await t.test('GET / renders the public landing page (Phase 1 preservation)', async () => {
    const res = await agent.get('/');
    assert.strictEqual(res.status, 200);
    assert.match(res.text, /CSPC ORBIT/);
    const landingText = res.text.replace(/<[^>]*>/g, '');
    assert.match(landingText, /Connected campus\.[\s\S]*Empowered organizations\./);
    assert.match(res.text, /Discover student organizations, connect with their officers, explore campus events, and access official organizational resources/);
    assert.match(res.text, /href="\/student\/organizations">Explore Organizations<\/a>/);
    assert.match(res.text, /href="\/student\/activities">/);
    assert.match(res.text, /<header class="site-header site-header--landing" data-landing-guest-navbar>/);
    assert.match(res.text, /<section class="hero-section"/);
    assert.match(res.text, /href="\/css\/hero-showcase\.css"/);
    assert.match(res.text, /src="\/js\/hero-gradient-ascii\.js"/);
    assert.match(res.headers['content-security-policy'], /img-src[^;]*https:\/\/picsum\.photos[^;]*https:\/\/fastly\.picsum\.photos/);
    assert.match(res.text, /href="\/student\/organizations">Explore the directory/);
    assert.match(res.text, /Upcoming events/);
    assert.match(res.text, /Public officers/);
    assert.match(res.text, /<div class="page-home" id="about">/);
    assert.doesNotMatch(res.text, /class="section landing-community"|class="section landing-about"|Transparency and community|Stay informed\. Take part\. Find your community\.|About CSPC ORBIT|One connected community at Camarines Sur Polytechnic Colleges\./);
    assert.match(res.text, /href="\/student\/organizations"[^>]*data-nav="organizations"/);
    assert.match(res.text, /href="\/student\/activities"[^>]*data-nav="activities"/);
    assert.doesNotMatch(res.text, /href="\/#about"[^>]*data-nav="about"|class="site-nav__guest-about"/);
    assert.match(res.text, /href="\/login"[^>]*data-nav="signin"/);
    assert.match(res.text, /data-theme-choice="dark"/);
    assert.match(res.text, /name="description" content="Discover student organizations, meet their officers, explore campus events/);
  });

  await t.test('GET /login still renders after a visitor session cannot be stored in MySQL', async () => {
    const visitor = request.agent(app);
    const home = await visitor.get('/');
    assert.strictEqual(home.status, 200);
    assert.ok(home.headers['set-cookie']);
    assert.match(home.headers['cache-control'], /no-store/);
    assert.match(home.headers['set-cookie'].join('; '), /cspc_orbit_sid/i);

    const login = await visitor.get('/login');
    assert.strictEqual(login.status, 200);
    assert.match(login.text, /Sign In/);
    assert.match(login.text, /platform for CSPC Student Organizations at Camarines Sur Polytechnic Colleges/);
    assert.match(login.text, /name="_csrf"/);
    assert.match(login.text, /name="returnTo" value=""/);
    assert.match(login.headers['cache-control'], /no-store/);
  });

  await t.test('GET /health reports running status', async () => {
    const res = await agent.get('/health');
    assert.strictEqual(res.status, 200);
    assert.ok(res.body.app);
    assert.strictEqual(res.body.app.status, 'running');
  });

  await t.test('GET /health/database reports accurate database status', async () => {
    const res = await agent.get('/health/database');
    // If DB is offline, returns 503 degraded; if online, returns 200
    assert.ok([200, 503].includes(res.status));
    assert.ok(res.body.database);
  });

  await t.test('GET /non-existent-route returns custom 404 page', async () => {
    const res = await agent.get('/this-path-does-not-exist');
    assert.strictEqual(res.status, 404);
    assert.match(res.text, /Page not found/);
  });

  await t.test('retired proposal-review route is not mounted', async () => {
    const res = await agent.get('/proposal-review');
    assert.strictEqual(res.status, 404);
    assert.match(res.text, /Page not found/);
  });

  await t.test('Event Feedback and Event Evaluation routes are no longer available', async () => {
    const endpoints = [
      ['post', '/student/activities/99/feedback'],
      ['get', '/student/activities/99/evaluation'],
      ['post', '/student/activities/99/evaluation'],
      ['get', '/organizations/8/events/24/evaluation'],
      ['get', '/organizations/8/events/24/evaluation/versions'],
      ['get', '/organizations/8/events/24/evaluation/responses'],
      ['post', '/organizations/8/events/24/evaluation/draft'],
      ['post', '/organizations/8/events/24/evaluation/publish'],
    ];

    for (const [method, route] of endpoints) {
      const res = await agent[method](route);
      assert.strictEqual(res.status, 404, `${method.toUpperCase()} ${route}`);
    }
  });

  await t.test('obsolete event publication review routes are no longer available', async () => {
    const endpoints = [
      '/admin/event-publications',
      '/admin/event-publications/99',
      '/admin/event-publications/99/approve',
      '/admin/event-publications/99/return',
    ];
    for (const route of endpoints) {
      const method = route.endsWith('/approve') || route.endsWith('/return') ? 'post' : 'get';
      const res = await agent[method](route);
      assert.strictEqual(res.status, 404, `${method.toUpperCase()} ${route}`);
    }
  });
});

test('known favicon aliases serve the existing public favicon', async () => {
  const agent = request(app);
  const [image, alias] = await Promise.all([
    agent.get('/images/favicon.png'),
    agent.get('/favicon.ico'),
  ]);

  assert.strictEqual(image.status, 200);
  assert.match(image.headers['content-type'], /^image\/png/);
  assert.strictEqual(alias.status, 200);
  assert.match(alias.headers['content-type'], /^image\/png/);
  assert.deepEqual(alias.body, image.body);
});

test('configured upload URLs serve local organization and event images and preserve missing-file 404s', async () => {
  const agent = request(app);
  const [organizationImage, eventImage, missingOrganizationImage, missingEventImage] = await Promise.all([
    agent.get('/uploads/organizations/0b0455c3-6810-436d-8973-0530f7c6bfa7.jpg'),
    agent.get('/uploads/events/0d07bd48-4ee2-4e57-86b6-5d81efc01812.png'),
    agent.get('/uploads/organizations/missing-organization.jpg'),
    agent.get('/uploads/events/missing-event.jpg'),
  ]);

  assert.strictEqual(organizationImage.status, 200);
  assert.match(organizationImage.headers['content-type'], /^image\/jpeg/);
  assert.strictEqual(eventImage.status, 200);
  assert.match(eventImage.headers['content-type'], /^image\/png/);
  assert.strictEqual(missingOrganizationImage.status, 404);
  assert.strictEqual(missingEventImage.status, 404);
});

test('missing public assets stop before session middleware', async () => {
  const res = await request(app).get('/images/missing-asset.svg');

  assert.strictEqual(res.status, 404);
  assert.match(res.headers['cache-control'], /no-store/);
  assert.equal(res.headers['set-cookie'], undefined);
});

test('Authentication routes & CSRF protection', async (t) => {
  const agent = request(app);

  await t.test('GET /login renders the sign in page with CSRF token', async () => {
    const res = await agent.get('/login');
    assert.strictEqual(res.status, 200);
    assert.match(res.text, /name="_csrf"/);
    assert.match(res.text, /Sign In/);
    assert.match(res.text, /Username or Email Address/);
  });

  await t.test('GET /register renders the registration page with CSRF token', async () => {
    const res = await agent.get('/register');
    assert.strictEqual(res.status, 200);
    assert.match(res.text, /name="_csrf"/);
    assert.match(res.text, /Create an Account/);
  });

  await t.test('Access denied page remains available', async () => {
    const res = await agent.get('/access-denied');
    assert.strictEqual(res.status, 403);
    assert.match(res.text, /Access Denied/);
    assert.match(res.text, /href="\/login">Sign in/);
  });

  await t.test('Account Overview route is no longer available', async () => {
    const res = await agent.get('/account');
    assert.strictEqual(res.status, 404);
  });

  await t.test('GET /student/profile requires authentication and redirects to login', async () => {
    const res = await agent.get('/student/profile');
    assert.strictEqual(res.status, 302);
    assert.match(res.headers.location, /\/login\?returnTo=%2Fstudent%2Fprofile/);
    assert.match(res.headers['cache-control'], /no-store/);
  });

  await t.test('Organization workspace requires authentication', async () => {
    const res = await agent.get('/organizations/1/workspace');
    assert.strictEqual(res.status, 302);
    assert.match(res.headers.location, /\/login\?returnTo=%2Forganizations%2F1%2Fworkspace/);
  });

  await t.test('removed SSC overview endpoints return 404', async () => {
    for (const destination of ['/ssc/', '/ssc/dashboard', '/ssc/governance']) {
      const res = await agent.get(destination);
      assert.strictEqual(res.status, 404, `${destination} should no longer be registered`);
      assert.match(res.headers['cache-control'], /no-store/);
    }
  });

  await t.test('POST /login without CSRF token is rejected with 403 Forbidden', async () => {
    const res = await agent
      .post('/login')
      .type('form')
      .send({ email: 'test@cspc.edu.ph', password: 'Password123!' });
    assert.strictEqual(res.status, 403);
    assert.match(res.text, /Session Expired or Invalid|invalid csrf token/i);
  });

  await t.test('unauthenticated POSTs to protected routes redirect to login before CSRF validation', async () => {
    for (const destination of [
      '/logout',
      '/student/profile',
      '/admin/users',
    ]) {
      const res = await agent.post(destination).send({});
      assert.strictEqual(res.status, 302, `${destination} should redirect unauthenticated users`);
      assert.match(res.headers.location, /^\/login\?returnTo=/);
      assert.match(res.headers['cache-control'], /no-store/);
    }
  });

  await t.test('POST /login without CSRF token remains rejected', async () => {
    const res = await agent.post('/login').send({});
    assert.strictEqual(res.status, 403);
  });
});

test.after(async () => {
  const { closePool } = require('../config/database');
  const { closeSessionStore } = require('../config/session');
  await closeSessionStore();
  await closePool();
});

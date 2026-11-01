const request = require('supertest');
const app = require('./app');
const parseToken = (html) => {
  const match = html.match(/name="_csrf"\s+value="([^"]+)"/);
  return match ? match[1] : null;
};
(async () => {
  const agent = request.agent(app);
  const page = await agent.get('/login');
  const csrf = parseToken(page.text);
  const login = await agent.post('/login').type('form').send({
    email: 'admin.bootstrap@cspc.edu.ph',
    password: 'AdminBootstrap2026!',
    _csrf: csrf,
    returnTo: '/admin'
  });
  if (login.statusCode >= 300 && login.statusCode < 400) {
    const users = await agent.get('/admin/users');
    console.log('ADMIN_USERS_STATUS', users.statusCode);
    console.log('ADMIN_USERS_HAS_TABLE', /User Management/i.test(users.text));
    console.log('ADMIN_USERS_HAS_ROW', /admin.bootstrap@cspc.edu.ph/i.test(users.text));
    const detail = await agent.get('/admin/users/1');
    console.log('ADMIN_DETAIL_STATUS', detail.statusCode);
    console.log('ADMIN_DETAIL_HAS_FORM', /Global roles/i.test(detail.text));
  } else {
    console.log('ADMIN_LOGIN_FAILED', login.statusCode, login.text.slice(0,200));
    process.exitCode = 1;
  }
})().catch((err) => { console.error(err); process.exit(1); });
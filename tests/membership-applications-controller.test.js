const assert = require('node:assert/strict');
const test = require('node:test');
const membershipApplicationService = require('../services/membership-application.service');
const { processWithdraw } = require('../controllers/membership-applications.controller');

test('membership withdrawal redirects only to safe local URLs', async (t) => {
  const cases = [
    {
      returnTo: 'https://attacker.example',
      expected: '/student/organizations/17',
    },
    {
      returnTo: '//attacker.example/path',
      expected: '/student/organizations/17',
    },
    {
      returnTo: '/\\attacker.example/path',
      expected: '/student/organizations/17',
    },
    {
      returnTo: '/student/membership-applications',
      expected: '/student/membership-applications',
    },
  ];

  for (const { returnTo, expected } of cases) {
    await t.test(`${JSON.stringify(returnTo)} resolves safely`, async (t) => {
      t.mock.method(membershipApplicationService, 'withdrawApplication', async () => ({
        organizationName: 'Test Organization',
      }));

      const req = {
        params: { id: '17' },
        body: { returnTo },
        currentUser: { id: 24 },
        session: {},
      };
      let destination;
      let forwardedError;

      await processWithdraw(
        req,
        { redirect: (path) => { destination = path; } },
        (error) => { forwardedError = error; }
      );

      assert.equal(forwardedError, undefined);
      assert.equal(destination, expected);
    });
  }
});

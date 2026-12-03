const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveActivityReturnTo } = require('../controllers/activities.controller');

function requestContext({
  id = '42',
  returnTo,
  referer,
  host = 'csporbit.site',
  protocol = 'https',
} = {}) {
  return {
    params: { id },
    query: { returnTo },
    protocol,
    get(header) {
      if (header === 'referer') return referer;
      if (header === 'host') return host;
      return undefined;
    },
  };
}

test('uses a validated returnTo destination when supplied', () => {
  const req = requestContext({
    returnTo: '/student/dashboard',
    referer: 'https://csporbit.site/student/activities',
  });

  assert.equal(resolveActivityReturnTo(req), '/student/dashboard');
});

test('preserves the same-origin referrer and its query string', () => {
  const req = requestContext({
    referer: 'https://csporbit.site/student/activities?category=academic&page=2',
  });

  assert.equal(
    resolveActivityReturnTo(req),
    '/student/activities?category=academic&page=2',
  );
});

test('rejects unsafe and cross-origin destinations', () => {
  const externalReturnTo = requestContext({
    returnTo: '//attacker.example/landing',
    referer: 'https://attacker.example/student/dashboard',
  });
  const externalHost = requestContext({
    referer: 'https://attacker.example/student/dashboard',
  });

  assert.equal(resolveActivityReturnTo(externalReturnTo), '/student/activities');
  assert.equal(resolveActivityReturnTo(externalHost), '/student/activities');
});

test('avoids returning to the same event detail page', () => {
  const req = requestContext({
    id: '42',
    returnTo: '/student/activities/42?returnTo=%2Fstudent%2Fdashboard',
  });

  assert.equal(resolveActivityReturnTo(req), '/student/activities');
});

test('uses Activities as the direct-access fallback', () => {
  assert.equal(resolveActivityReturnTo(requestContext()), '/student/activities');
});

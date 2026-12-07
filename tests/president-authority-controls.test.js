const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(
  path.join(__dirname, '..', 'public', 'js', 'president-authority-controls.js'),
  'utf8'
);

function createControl({ membershipId, assignmentId, userId, userName }) {
  const listeners = {};
  const attributes = {};
  const classes = new Set();
  const indicator = { hidden: true };
  const row = {
    querySelector(selector) {
      return selector === '[data-president-authority-indicator]' ? indicator : null;
    },
  };
  return {
    dataset: {
      membershipId: String(membershipId),
      assignmentId: String(assignmentId),
      userId: String(userId),
      userName,
      authorityAction: 'designate',
    },
    disabled: false,
    textContent: 'Designate as President Authority',
    indicator,
    listeners,
    classList: {
      add: (name) => classes.add(name),
      contains: (name) => classes.has(name),
      toggle(name, force) {
        const enabled = force === undefined ? !classes.has(name) : force;
        if (enabled) classes.add(name);
        else classes.delete(name);
        return enabled;
      },
    },
    attributes,
    addEventListener(name, handler) {
      listeners[name] = handler;
    },
    setAttribute(name, value) {
      attributes[name] = value;
    },
    removeAttribute(name) {
      delete attributes[name];
    },
    focus() {},
    closest(selector) {
      return selector === '[data-position-row]' ? row : null;
    },
  };
}

function createResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    async json() {
      return body;
    },
  };
}

function createHarness({
  activeAuthorityId = '',
  activePresidentName = '',
  confirm = async () => true,
  fetch,
} = {}) {
  const controls = [
    createControl({
      membershipId: 31,
      assignmentId: 41,
      userId: 17,
      userName: 'Alex Officer',
    }),
    createControl({
      membershipId: 32,
      assignmentId: 42,
      userId: 18,
      userName: 'Blair Officer',
    }),
  ];
  if (activeAuthorityId) {
    controls[0].dataset.authorityAction = 'revoke';
    controls[1].dataset.authorityAction = 'replace';
  }
  const statusClasses = new Set();
  const status = {
    hidden: true,
    textContent: '',
    classList: {
      toggle(name, enabled) {
        if (enabled) statusClasses.add(name);
        else statusClasses.delete(name);
      },
    },
    statusClasses,
  };
  const page = {
    dataset: {
      presidentAuthorityUrl: '/admin/organizations/7/academic-years/12/president-authority',
      academicYearName: '2026-2027',
      presidentAuthorityCsrfToken: 'csrf-token',
      activeAuthorityId,
      activePresidentName,
    },
    attributes: {},
    querySelectorAll: () => controls,
    querySelector: () => status,
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
  };
  const confirmationCalls = [];
  const window = {
    OrbitConfirm: {
      async confirm(options) {
        confirmationCalls.push(options);
        return confirm(options);
      },
    },
  };
  vm.runInNewContext(script, {
    document: { querySelector: () => page },
    window,
    fetch,
    URLSearchParams,
    console: { error() {} },
  });

  return { confirmationCalls, controls, page, status };
}

test('designates an eligible officer and renders the server-returned assignment as active', async () => {
  const calls = [];
  const harness = createHarness({
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') return createResponse({ success: true, authorityId: 71 }, 201);
      return createResponse({
        success: true,
        designation: {
          id: 71,
          membership_id: 32,
          assignment_id: 42,
          user_id: 18,
          first_name: 'Blair',
          last_name: 'Officer',
        },
      });
    },
  });

  await harness.controls[1].listeners.click({ preventDefault() {} });

  assert.equal(harness.confirmationCalls.length, 0);
  assert.equal(calls[0].url, '/admin/organizations/7/academic-years/12/president-authority');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['X-CSRF-Token'], 'csrf-token');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(calls[0].options.body)), {
    membershipId: '32',
    assignmentId: '42',
    userId: '18',
  });
  assert.equal(calls[1].url, '/admin/organizations/7/academic-years/12/president-authority');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(harness.controls[0].classList.contains('president-authority-control--active'), false);
  assert.equal(harness.controls[1].classList.contains('president-authority-control--active'), true);
  assert.equal(harness.controls[1].attributes['aria-pressed'], 'true');
  assert.equal(harness.controls[1].disabled, false);
  assert.equal(harness.controls[0].indicator.hidden, true);
  assert.equal(harness.controls[1].indicator.hidden, false);
  assert.equal(harness.controls[0].textContent, 'Replace President Authority');
  assert.equal(harness.controls[1].textContent, 'Revoke President Authority');
  assert.equal(harness.controls[1].dataset.authorityAction, 'revoke');
  assert.equal(harness.page.dataset.activeAuthorityId, '71');
  assert.equal(harness.status.textContent, 'Blair Officer is now President Authority for this academic year.');
});

test('confirms replacement of an existing designation and uses the scoped replacement route', async () => {
  const calls = [];
  const harness = createHarness({
    activeAuthorityId: '71',
    activePresidentName: 'Alex Officer',
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') return createResponse({ success: true, authorityId: 72 });
      return createResponse({
        success: true,
        designation: {
          id: 72,
          membership_id: 32,
          assignment_id: 42,
          user_id: 18,
          first_name: 'Blair',
          last_name: 'Officer',
        },
      });
    },
  });

  await harness.controls[1].listeners.click({ preventDefault() {} });

  assert.equal(harness.confirmationCalls.length, 1);
  assert.match(harness.confirmationCalls[0].message, /replace Alex Officer as President Authority/);
  assert.equal(calls[0].url, '/admin/organizations/7/academic-years/12/president-authority/71/replace');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(harness.controls[0].classList.contains('president-authority-control--active'), false);
  assert.equal(harness.controls[1].classList.contains('president-authority-control--active'), true);
  assert.equal(harness.page.dataset.activeAuthorityId, '72');
  assert.equal(harness.controls[0].indicator.hidden, true);
  assert.equal(harness.controls[1].indicator.hidden, false);
  assert.equal(harness.controls[0].textContent, 'Replace President Authority');
  assert.equal(harness.controls[1].textContent, 'Revoke President Authority');
  assert.equal(harness.controls[0].dataset.authorityAction, 'replace');
  assert.equal(harness.controls[1].dataset.authorityAction, 'revoke');
});

test('revokes only the active holder through the existing scoped endpoint after confirmation', async () => {
  const calls = [];
  const harness = createHarness({
    activeAuthorityId: '71',
    activePresidentName: 'Alex Officer',
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') return createResponse({ success: true, authorityId: 71 });
      return createResponse({ success: true, designation: null });
    },
  });

  await harness.controls[0].listeners.click({ preventDefault() {} });

  assert.equal(harness.confirmationCalls.length, 1);
  assert.equal(harness.confirmationCalls[0].context, 'Revoke President Authority');
  assert.match(harness.confirmationCalls[0].message, /Alex Officer's President Authority/);
  assert.equal(harness.confirmationCalls[0].variant, 'danger');
  assert.equal(calls[0].url, '/admin/organizations/7/academic-years/12/president-authority/71/revoke');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['X-CSRF-Token'], 'csrf-token');
  assert.equal(calls[1].options.method, 'GET');
  assert.equal(harness.page.dataset.activeAuthorityId, '');
  assert.equal(harness.controls[0].indicator.hidden, true);
  assert.equal(harness.controls[0].textContent, 'Designate as President Authority');
  assert.equal(harness.controls[1].textContent, 'Designate as President Authority');
  assert.equal(harness.status.textContent, "Alex Officer's President Authority was revoked.");
});

test('cancelling replacement makes no request and duplicate clicks submit only once', async () => {
  const cancelled = createHarness({
    activeAuthorityId: '71',
    activePresidentName: 'Alex Officer',
    confirm: async () => false,
    fetch: async () => {
      throw new Error('A cancelled operation must not fetch.');
    },
  });
  await cancelled.controls[1].listeners.click({ preventDefault() {} });
  assert.equal(cancelled.confirmationCalls.length, 1);
  assert.equal(cancelled.controls[1].disabled, false);

  let releasePost;
  const calls = [];
  const harness = createHarness({
    fetch: (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') {
        return new Promise((resolve) => {
          releasePost = () => resolve(createResponse({ success: true, authorityId: 71 }, 201));
        });
      }
      return Promise.resolve(createResponse({
        success: true,
        designation: {
          id: 71,
          membership_id: 31,
          assignment_id: 41,
          user_id: 17,
          first_name: 'Alex',
          last_name: 'Officer',
        },
      }));
    },
  });
  const firstSubmission = harness.controls[0].listeners.click({ preventDefault() {} });
  await harness.controls[0].listeners.click({ preventDefault() {} });
  assert.equal(calls.length, 1);
  releasePost();
  await firstSubmission;
  assert.equal(calls.length, 2);
});

test('reports server errors without marking an officer as designated', async () => {
  const calls = [];
  const harness = createHarness({
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'POST') {
        return createResponse({
          success: false,
          message: 'The member must have an active position in this academic year.',
        }, 409);
      }
      return createResponse({
        success: true,
        designation: {
          id: 71,
          membership_id: 32,
          assignment_id: 42,
          user_id: 18,
          first_name: 'Blair',
          last_name: 'Officer',
        },
      });
    },
  });

  await harness.controls[0].listeners.click({ preventDefault() {} });

  assert.equal(calls.length, 2);
  assert.equal(harness.controls[0].classList.contains('president-authority-control--active'), false);
  assert.equal(harness.controls[1].classList.contains('president-authority-control--active'), true);
  assert.equal(harness.status.hidden, false);
  assert.match(harness.status.textContent, /active position in this academic year/);
  assert.equal(harness.status.statusClasses.has('organization-year-admin__reorder-status--error'), true);
});

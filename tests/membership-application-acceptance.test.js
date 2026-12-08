const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const test = require('node:test');
const vm = require('node:vm');

test('membership application acceptance modal uses a required dynamic position dropdown', async () => {
  const view = await fs.readFile(
    'views/organization/applications.ejs',
    'utf8'
  );

  assert.match(view, /Accept Membership Application/);
  assert.match(view, /Available Position/);
  assert.match(view, /name="positionId"/);
  assert.match(view, /required/);
  assert.match(view, /No available positions in this organization\./);
  assert.match(view, /Confirm &amp; Accept/);
  assert.match(view, /availableOrganizationPositions\.forEach/);
});

test('membership acceptance client prevents repeat submits and requires a selected position', async () => {
  const script = await fs.readFile(
    'public/js/membership-application-review.js',
    'utf8'
  );

  assert.match(script, /confirmButton\.disabled = !select\.value/);
  assert.match(script, /aria-busy/);
  assert.match(script, /!select\.value/);
  assert.match(script, /fetch\(form\.action/);
  assert.match(script, /finally \{/);
  assert.match(script, /response\.ok/);
  assert.match(script, /response\.json\(\)/);
});

test('membership acceptance service creates and assigns an active membership in the transaction', async () => {
  const service = await fs.readFile(
    'services/organization-workspace.service.js',
    'utf8'
  );

  assert.match(service, /validateNewOrganizationYearMemberAssignment/);
  assert.match(service, /INSERT INTO organization_members/);
  assert.match(service, /insertNewOrganizationYearMemberAssignment/);
  assert.match(service, /UPDATE membership_applications[\s\S]*status = \?/);
  assert.match(service, /syncOrganizationMemberRole/);
  assert.match(service, /ER_DUP_ENTRY/);
  assert.match(service, /database_query_\$\{queryCount\}/);
  assert.match(service, /transaction_rollback/);
});

test('membership acceptance position role depends on migration 056 schema', async () => {
  const [migration, schema, deploymentSchema] = await Promise.all([
    fs.readFile('database/migrations/056_historical_resource_academic_years.sql', 'utf8'),
    fs.readFile('database/schema.sql', 'utf8'),
    fs.readFile('database/hostinger-schema.sql', 'utf8'),
  ]);

  assert.match(migration, /ALTER TABLE `organization_year_positions`[\s\S]*ADD COLUMN `membership_role`/);
  assert.match(schema, /`membership_role` ENUM\('member', 'officer', 'president'/);
  assert.match(deploymentSchema, /`membership_role` ENUM\('member', 'officer', 'president'/);
});

function createAcceptanceHarness(fetchImplementation) {
  const listeners = {};
  const attributes = new Map();
  const errors = [];
  let fetchCalls = 0;
  const form = {
    action: '/organizations/7/applications/91/review',
    method: 'post',
    querySelector(selector) {
      if (selector === '[data-membership-accept-error]') return errors[0] || null;
      if (selector === '[name="reviewNote"]') return noteInput;
      return null;
    },
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name) || null; },
    removeAttribute(name) { attributes.delete(name); },
    appendChild(element) { errors.push(element); },
    addEventListener(name, callback) { listeners['form:' + name] = callback; },
  };
  const noteInput = { value: '' };
  const select = {
    value: '12',
    addEventListener(name, callback) { listeners['select:' + name] = callback; },
  };
  const confirmButton = {
    textContent: 'Confirm & Accept',
    disabled: true,
  };
  const cancelButton = {
    disabled: false,
    addEventListener(name, callback) { listeners['cancel:' + name] = callback; },
  };
  const dialog = {
    closed: false,
    querySelector(selector) {
      if (selector === 'select[name="positionId"]') return select;
      if (selector === '[data-membership-accept-confirm]') return confirmButton;
      if (selector === '[data-membership-accept-cancel]') return cancelButton;
      if (selector === '[data-membership-accept-form]') return form;
      return null;
    },
    getAttribute(name) {
      return name === 'data-membership-accept-dialog' ? '91' : null;
    },
    addEventListener(name, callback) { listeners['dialog:' + name] = callback; },
    close() { this.closed = true; },
  };
  const sourceNote = { value: 'review note' };
  const sourceForm = {
    querySelector(selector) { return selector === '[name="reviewNote"]' ? sourceNote : null; },
  };
  const sourceButton = {
    closest(selector) { return selector === '[data-membership-rejection-form]' ? sourceForm : null; },
  };
  const openButton = {
    getAttribute(name) { return name === 'data-open-accept-dialog' ? '91' : null; },
    addEventListener(name, callback) { listeners['open:' + name] = callback; },
  };
  const assignedUrls = [];
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-open-accept-dialog]') return [openButton];
      if (selector === '[data-membership-accept-dialog]') return [dialog];
      return [];
    },
    querySelector(selector) {
      return selector.includes('data-open-accept-dialog="91"') ? sourceButton : null;
    },
    createElement() {
      return {
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        remove() {
          const index = errors.indexOf(this);
          if (index >= 0) errors.splice(index, 1);
        },
      };
    },
  };
  const window = {
    location: {
      origin: 'https://orbit.example',
      assign(url) { assignedUrls.push(url); },
    },
  };
  const source = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'public', 'js', 'membership-application-review.js'),
    'utf8'
  );
  vm.runInNewContext(source, {
    document,
    window,
    URL,
    URLSearchParams,
    FormData: function FakeFormData() {
      return new URLSearchParams({
        positionId: select.value,
        reviewNote: noteInput.value,
        _csrf: 'csrf-test',
      });
    },
    fetch: (...args) => {
      fetchCalls += 1;
      return fetchImplementation(...args);
    },
  });

  return {
    cancelButton,
    confirmButton,
    dialog,
    errors,
    get fetchCalls() { return fetchCalls; },
    listeners,
    noteInput,
    assignedUrls,
    select,
    submit(event = { preventDefault() {} }) {
      return listeners['form:submit'](event);
    },
  };
}

test('membership acceptance client navigates only after a successful JSON response', async () => {
  const harness = createAcceptanceHarness(async (_url, options) => {
    assert.equal(options.headers.Accept, 'application/json');
    assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded;charset=UTF-8');
    assert.equal(options.headers['X-Requested-With'], 'XMLHttpRequest');
    assert.equal(String(options.body), 'positionId=12&reviewNote=review+note&_csrf=csrf-test');
    return {
      ok: true,
      json: async () => ({
        success: true,
        redirectUrl: '/organizations/7/applications',
      }),
    };
  });

  await harness.submit();

  assert.equal(harness.fetchCalls, 1);
  assert.equal(harness.noteInput.value, 'review note');
  assert.deepEqual(harness.assignedUrls, ['https://orbit.example/organizations/7/applications']);
  assert.equal(harness.dialog.closed, true);
  assert.equal(harness.confirmButton.textContent, 'Confirm & Accept');
  assert.equal(harness.cancelButton.disabled, false);
});

test('membership acceptance client displays server errors and resets loading state for retry', async () => {
  const harness = createAcceptanceHarness(async () => ({
    ok: false,
    json: async () => ({ success: false, message: 'That position is no longer available.' }),
  }));

  await harness.submit();

  assert.equal(harness.assignedUrls.length, 0);
  assert.equal(harness.errors[0].textContent, 'That position is no longer available.');
  assert.equal(harness.confirmButton.textContent, 'Confirm & Accept');
  assert.equal(harness.confirmButton.disabled, false);
  assert.equal(harness.cancelButton.disabled, false);
});

test('membership acceptance client prevents a second request while the first is pending', async () => {
  let resolveResponse;
  const harness = createAcceptanceHarness(() => new Promise((resolve) => {
    resolveResponse = resolve;
  }));
  const firstSubmission = harness.submit();

  assert.equal(harness.confirmButton.textContent, 'Accepting...');
  assert.equal(harness.cancelButton.disabled, true);
  assert.equal(harness.submit(), undefined);
  assert.equal(harness.fetchCalls, 1);

  resolveResponse({
    ok: true,
    json: async () => ({
      success: true,
      redirectUrl: '/organizations/7/applications',
    }),
  });
  await firstSubmission;
  assert.equal(harness.fetchCalls, 1);
});

test('membership acceptance client handles invalid responses and network failures without remaining busy', async (t) => {
  const cases = [
    {
      name: 'invalid JSON response',
      fetch: async () => ({ ok: true, json: async () => { throw new Error('invalid JSON'); } }),
      expected: /unexpected response/i,
    },
    {
      name: 'network failure',
      fetch: async () => { throw new TypeError('network unavailable'); },
      expected: /Could not reach the server/i,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      const harness = createAcceptanceHarness(scenario.fetch);
      await harness.submit();
      assert.match(harness.errors[0].textContent, scenario.expected);
      assert.equal(harness.confirmButton.textContent, 'Confirm & Accept');
      assert.equal(harness.cancelButton.disabled, false);
    });
  }
});

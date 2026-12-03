const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '..', 'public', 'js', 'admin-member-permissions.js');
const script = fs.readFileSync(scriptPath, 'utf8');

function createHarness({ fetchResponse, selfPermissionForm = false } = {}) {
  const documentListeners = {};
  const formListeners = {};
  const windowListeners = {};
  const assignedUrls = [];
  const submitErrorMessage = { textContent: '' };
  const submitSuccessMessage = { textContent: '' };
  const submitControls = {
    error: {
      hidden: true,
      querySelector: (selector) => selector === '[data-permission-save-error-message]'
        ? submitErrorMessage
        : null,
    },
    errorMessage: submitErrorMessage,
    success: {
      hidden: true,
      querySelector: (selector) => selector === '[data-permission-save-success-message]'
        ? submitSuccessMessage
        : null,
    },
    successMessage: submitSuccessMessage,
  };
  const permissionControls = [
    {
      name: 'permissions',
      type: 'checkbox',
      value: 'organization.membership_manage',
      checked: true,
      defaultChecked: true,
      disabled: false,
    },
    {
      name: 'permissions',
      type: 'checkbox',
      value: 'organization.event_view',
      checked: true,
      defaultChecked: true,
      disabled: false,
    },
  ];
  const saveButton = makeButton();
  const form = {
    action: 'http://orbit.test/admin/organizations/7/members/71/permissions',
    dataset: {
      selfPermissionForm: selfPermissionForm ? 'true' : 'false',
      selfPermissionReturnUrl: '/organizations/7/members',
    },
    elements: [
      { name: '_csrf', type: 'hidden', value: 'csrf-token' },
      ...permissionControls,
    ],
    addEventListener(type, listener) {
      formListeners[type] = formListeners[type] || [];
      formListeners[type].push(listener);
    },
    querySelector(selector) {
      return {
        '[data-member-permission-submit]': saveButton,
        '[data-permission-save-error]': submitControls.error,
        '[data-permission-save-error-message]': submitControls.errorMessage,
        '[data-permission-save-success]': submitControls.success,
        '[data-permission-save-success-message]': submitControls.successMessage,
      }[selector] || null;
    },
    setAttribute() {},
    reset() {
      permissionControls.forEach((control) => { control.checked = control.defaultChecked; });
    },
  };

  const dialogError = { hidden: true };
  const dialogErrorMessage = { textContent: '' };
  dialogError.querySelector = (selector) => selector === '[data-unsaved-permission-error-message]'
    ? dialogErrorMessage
    : null;
  const saveAndLeaveButton = makeButton();
  const discardButton = makeButton();
  const continueButton = makeButton();
  const dialog = {
    open: false,
    showCount: 0,
    addEventListener(type, listener) {
      this.listeners = this.listeners || {};
      this.listeners[type] = listener;
    },
    querySelector(selector) {
      return {
        '[data-unsaved-permission-save]': saveAndLeaveButton,
        '[data-unsaved-permission-discard]': discardButton,
        '[data-unsaved-permission-continue]': continueButton,
        '[data-unsaved-permission-error]': dialogError,
        '[data-unsaved-permission-error-message]': dialogErrorMessage,
      }[selector] || null;
    },
    setAttribute() {},
    showModal() {
      this.open = true;
      this.showCount += 1;
    },
    close() {
      this.open = false;
    },
  };
  const selfPermissionCancelButton = makeButton();
  const selfPermissionConfirmButton = makeButton();
  const selfPermissionWarning = {
    open: false,
    addEventListener(type, listener) {
      this.listeners = this.listeners || {};
      this.listeners[type] = listener;
    },
    querySelector(selector) {
      return {
        '[data-self-permission-cancel]': selfPermissionCancelButton,
        '[data-self-permission-confirm]': selfPermissionConfirmButton,
      }[selector] || null;
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };

  function makeButton() {
    const listeners = {};
    return {
      disabled: false,
      listeners,
      textContent: '',
      addEventListener(type, listener) {
        listeners[type] = listener;
      },
      click() {
        if (this.disabled) return;
        return listeners.click?.();
      },
      focus() {},
    };
  }

  const document = {
    querySelector(selector) {
      return {
        '[data-member-permission-form]': form,
        '[data-unsaved-permission-dialog]': dialog,
        '[data-self-permission-warning]': selfPermissionWarning,
      }[selector] || null;
    },
    addEventListener(type, listener) {
      documentListeners[type] = documentListeners[type] || [];
      documentListeners[type].push(listener);
    },
  };

  class TestFormData {
    constructor(formElement) {
      this.values = [];
      formElement.elements.forEach((control) => {
        if (!control.name) return;
        if (control.type === 'checkbox' || control.type === 'radio') {
          if (control.checked) this.values.push([control.name, control.value]);
        } else {
          this.values.push([control.name, control.value]);
        }
      });
    }

    getAll(name) {
      return this.values.filter(([field]) => field === name).map(([, value]) => value);
    }

    entries() {
      return this.values[Symbol.iterator]();
    }

    [Symbol.iterator]() {
      return this.entries();
    }
  }

  const location = {
    _href: 'http://orbit.test/admin/organizations/7/members/71/permissions',
    assign(url) {
      assignedUrls.push(url);
      this.href = url;
    },
    get href() {
      return this._href;
    },
    set href(url) {
      this._href = new URL(url, this._href).href;
    },
    get origin() {
      return new URL(this._href).origin;
    },
    get pathname() {
      return new URL(this._href).pathname;
    },
    get search() {
      return new URL(this._href).search;
    },
  };
  const historyEntries = [
    { state: { previous: true }, url: 'http://orbit.test/admin/organizations/7/members' },
    { state: null, url: location.href },
  ];
  let historyIndex = 1;
  const history = {
    get state() {
      return historyEntries[historyIndex].state;
    },
    replaceState(state, unused, url) {
      historyEntries[historyIndex] = { state, url: new URL(url, location.href).href };
      location.href = url;
    },
    pushState(state, unused, url) {
      historyEntries.splice(historyIndex + 1);
      historyEntries.push({ state, url: new URL(url, location.href).href });
      historyIndex += 1;
      location.href = url;
    },
    go(delta) {
      const nextIndex = historyIndex + delta;
      if (nextIndex < 0 || nextIndex >= historyEntries.length) return;
      historyIndex = nextIndex;
      location.href = historyEntries[historyIndex].url;
      (windowListeners.popstate || []).forEach((listener) => listener({
        state: historyEntries[historyIndex].state,
      }));
    },
    back() {
      this.go(-1);
    },
    get entries() {
      return historyEntries;
    },
  };
  const window = {
    history,
    location,
    addEventListener(type, listener) {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(listener);
    },
    setTimeout() {},
  };

  let fetchCalls = 0;
  let lastRequest = null;
  const fetch = async (...args) => {
    fetchCalls += 1;
    lastRequest = args;
    if (typeof fetchResponse === 'function') return fetchResponse(...args);
    return fetchResponse || makeResponse('success');
  };

  class TestDOMParser {
    parseFromString(html) {
      return {
        querySelector(selector) {
          if (selector === '.flash--success .flash__message' && html.includes('data-test-flash="success"')) {
            return { textContent: 'Member permissions saved.' };
          }
          if (selector === '.flash--error .flash__message' && html.includes('data-test-flash="error"')) {
            return { textContent: 'The permission save was rejected.' };
          }
          return null;
        },
      };
    }
  }

  vm.runInNewContext(script, {
    DOMParser: TestDOMParser,
    FormData: TestFormData,
    URL,
    URLSearchParams,
    console: { error() {} },
    document,
    fetch,
    window,
  });

  return {
    assignedUrls,
    continueButton,
    dialog,
    dialogError,
    dialogErrorMessage,
    discardButton,
    documentListeners,
    fetchCalls: () => fetchCalls,
    form,
    formListeners,
    history,
    lastRequest: () => lastRequest,
    location,
    permissionControls,
    saveAndLeaveButton,
    saveButton,
    selfPermissionCancelButton,
    selfPermissionConfirmButton,
    selfPermissionWarning,
    submitControls,
    windowListeners,
    simulateBeforeUnload() {
      const event = {
        defaultPrevented: false,
        returnValue: undefined,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      windowListeners.beforeunload[0](event);
      return event;
    },
  };
}

function makeResponse(result, url = 'http://orbit.test/admin/organizations/7/members/71/permissions') {
  return {
    ok: true,
    redirected: true,
    status: 200,
    url,
    async text() {
      return `<div data-test-flash="${result}"></div>`;
    },
  };
}

function clickLink(harness, href = 'http://orbit.test/admin/organizations/7/members') {
  const anchor = {
    href,
    target: '',
    hasAttribute: () => false,
    closest(selector) {
      return selector === 'a[href]' ? anchor : null;
    },
  };
  const event = {
    altKey: false,
    button: 0,
    ctrlKey: false,
    defaultPrevented: false,
    metaKey: false,
    shiftKey: false,
    target: anchor,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  harness.documentListeners.click[0](event);
  return event;
}

function submitForm(harness) {
  const event = {
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
  harness.formListeners.submit[0](event);
  return event;
}

function settleAsync() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('unchanged or restored permission selections do not trigger the guard', () => {
  const harness = createHarness();
  const unchangedEvent = clickLink(harness);
  assert.equal(unchangedEvent.defaultPrevented, false);
  assert.equal(harness.dialog.showCount, 0);

  harness.permissionControls[0].checked = false;
  harness.permissionControls[0].checked = true;
  const restoredEvent = clickLink(harness, 'http://orbit.test/admin/organizations');
  assert.equal(restoredEvent.defaultPrevented, false);
  assert.equal(harness.dialog.showCount, 0);
});

test('internal and sidebar links prompt and Continue Editing preserves current selections', () => {
  const harness = createHarness();
  harness.permissionControls[1].checked = false;
  const backLinkEvent = clickLink(harness);

  assert.equal(backLinkEvent.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialog.showCount, 1);
  harness.continueButton.click();

  assert.equal(harness.dialog.open, false);
  assert.equal(harness.permissionControls[1].checked, false);
  const sidebarLinkEvent = clickLink(harness, 'http://orbit.test/admin/organizations');
  assert.equal(sidebarLinkEvent.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialog.showCount, 2);
});

test('Discard Changes restores original checkboxes and navigates without saving', () => {
  const harness = createHarness();
  harness.permissionControls[0].checked = false;
  clickLink(harness, 'http://orbit.test/admin/organizations');
  harness.discardButton.click();

  assert.equal(harness.dialog.open, false);
  assert.equal(harness.permissionControls[0].checked, true);
  assert.deepEqual(harness.assignedUrls, ['http://orbit.test/admin/organizations']);
  assert.equal(harness.fetchCalls(), 0);
});

test('browser Back prompts once and Discard consumes the guard entries', () => {
  const harness = createHarness();
  harness.permissionControls[0].checked = false;
  harness.history.back();

  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialog.showCount, 1);
  harness.history.back();
  assert.equal(harness.dialog.showCount, 1);
  assert.equal(harness.history.entries.length, 3);

  harness.discardButton.click();
  assert.equal(harness.location.href, 'http://orbit.test/admin/organizations/7/members');
  assert.equal(harness.dialog.open, false);
});

test('Save Changes and Leave posts selected keys before navigating after success', async () => {
  const harness = createHarness();
  harness.permissionControls[1].checked = false;
  clickLink(harness, 'http://orbit.test/admin/organizations');

  const firstSave = harness.saveAndLeaveButton.click();
  const duplicateSave = harness.saveAndLeaveButton.click();
  await Promise.all([firstSave, duplicateSave]);
  await settleAsync();

  assert.equal(harness.fetchCalls(), 1);
  assert.equal(harness.lastRequest()[0], harness.form.action);
  assert.equal(harness.lastRequest()[1].method, 'POST');
  assert.deepEqual(harness.lastRequest()[1].body.getAll('permissions'), ['organization.membership_manage']);
  assert.deepEqual(harness.assignedUrls, ['http://orbit.test/admin/organizations']);
  assert.equal(harness.dialog.open, false);
});

test('failed save keeps selections and the confirmation open without navigating', async () => {
  const harness = createHarness({ fetchResponse: makeResponse('error') });
  harness.permissionControls[1].checked = false;
  clickLink(harness, 'http://orbit.test/admin/organizations');
  await harness.saveAndLeaveButton.click();
  await settleAsync();

  assert.equal(harness.fetchCalls(), 1);
  assert.equal(harness.permissionControls[1].checked, false);
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialogError.hidden, false);
  assert.match(harness.dialogErrorMessage.textContent, /save was rejected/);
  assert.deepEqual(harness.assignedUrls, []);
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, true);
});

test('normal Save Changes skips the leave modal, saves, and updates the clean snapshot', async () => {
  const harness = createHarness();
  harness.permissionControls[1].checked = false;
  submitForm(harness);
  submitForm(harness);
  await settleAsync();

  assert.equal(harness.fetchCalls(), 1);
  assert.equal(harness.dialog.showCount, 0);
  assert.equal(harness.submitControls.success.hidden, false);
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, false);
  harness.permissionControls[1].checked = true;
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, true);
});

test('revoking own membership-management access requires confirmation; Cancel prevents saving', () => {
  const harness = createHarness({ selfPermissionForm: true });
  harness.permissionControls[0].checked = false;

  submitForm(harness);

  assert.equal(harness.selfPermissionWarning.open, true);
  assert.equal(harness.fetchCalls(), 0);
  harness.selfPermissionCancelButton.click();
  assert.equal(harness.selfPermissionWarning.open, false);
  assert.equal(harness.permissionControls[0].checked, false);
  assert.equal(harness.fetchCalls(), 0);
});

test('confirming own access removal saves and navigates to the member directory', async () => {
  const harness = createHarness({
    selfPermissionForm: true,
    fetchResponse: () => makeResponse('success', 'http://orbit.test/organizations/7/members'),
  });
  harness.permissionControls[0].checked = false;
  submitForm(harness);
  assert.equal(harness.selfPermissionWarning.open, true);

  harness.selfPermissionConfirmButton.click();
  await settleAsync();

  assert.equal(harness.fetchCalls(), 1);
  assert.deepEqual(harness.lastRequest()[1].body.getAll('permissions'), ['organization.event_view']);
  assert.ok(harness.lastRequest()[1].body instanceof URLSearchParams);
  assert.equal(harness.lastRequest()[1].body.get('_csrf'), 'csrf-token');
  assert.deepEqual(harness.assignedUrls, ['http://orbit.test/organizations/7/members']);
  assert.equal(harness.selfPermissionWarning.open, false);
});

test('canceling the self-revocation warning returns to the pending leave prompt', () => {
  const harness = createHarness({ selfPermissionForm: true });
  harness.permissionControls[0].checked = false;
  clickLink(harness, 'http://orbit.test/organizations/7/members');
  harness.saveAndLeaveButton.click();

  assert.equal(harness.dialog.open, false);
  assert.equal(harness.selfPermissionWarning.open, true);
  harness.selfPermissionCancelButton.click();

  assert.equal(harness.fetchCalls(), 0);
  assert.equal(harness.selfPermissionWarning.open, false);
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.permissionControls[0].checked, false);
});

test('beforeunload only warns when the current permission selection differs', () => {
  const harness = createHarness();
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, false);
  harness.permissionControls[0].checked = false;
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, true);
  harness.permissionControls[0].checked = true;
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, false);
});

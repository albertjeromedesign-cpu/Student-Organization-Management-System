const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const scriptPath = path.join(__dirname, '..', 'public', 'js', 'create-event-unsaved-changes.js');
const script = fs.readFileSync(scriptPath, 'utf8');

function createHarness({ fetchResponse, initiallyDirty = false } = {}) {
  const formListeners = {};
  const documentListeners = {};
  const windowListeners = {};
  const assignedUrls = [];
  const form = {
    action: 'http://orbit.test/organizations/7/events',
    hasAttribute: (name) => name === 'data-create-event-initially-dirty' && initiallyDirty,
    elements: [
      { name: '_csrf', type: 'hidden', value: 'csrf-token' },
      { name: 'title', type: 'text', value: '' },
      { name: 'collaboratorOrganizationIds', type: 'checkbox', value: '9', checked: false },
      { name: 'poster', type: 'file', files: [] },
    ],
  };
  const dialog = {
    open: false,
    attributes: new Map(),
    showCount: 0,
    querySelector(selector) {
      return dialogControls[selector] || null;
    },
    addEventListener(type, listener) {
      formListeners[type] = formListeners[type] || [];
      formListeners[type].push(listener);
    },
    setAttribute(name, value) {
      this.attributes.set(name, value);
    },
    showModal() {
      this.open = true;
      this.showCount += 1;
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
        return listeners.click();
      },
      focus() {},
    };
  }
  const stayButton = makeButton();
  const saveButton = makeButton();
  const discardButton = makeButton();
  const dialogControls = {
    '[data-unsaved-event-stay]': stayButton,
    '[data-unsaved-event-save]': saveButton,
    '[data-unsaved-event-discard]': discardButton,
  };
  const errorMessage = { textContent: '' };
  const errorAlert = {
    hidden: true,
    querySelector: () => errorMessage,
  };
  const document = {
    querySelector(selector) {
      return {
        '[data-create-event-unsaved]': form,
        '[data-unsaved-event-dialog]': dialog,
        '[data-create-event-draft-error]': errorAlert,
      }[selector] || null;
    },
    addEventListener(type, listener) {
      documentListeners[type] = documentListeners[type] || [];
      documentListeners[type].push(listener);
    },
  };

  const location = {
    _href: 'http://orbit.test/organizations/7/events/new',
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
    { state: { previous: true }, url: 'http://orbit.test/organizations/7/calendar' },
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
  };
  const window = {
    history,
    location,
    addEventListener(type, listener) {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(listener);
    },
  };
  let fetchCalls = 0;
  let lastRequest;
  class TestFormData {
    constructor(formElement) {
      this.form = formElement;
      this.values = new Map();
    }

    set(name, value) {
      this.values.set(name, value);
    }
  }
  const fetch = async (...args) => {
    fetchCalls += 1;
    lastRequest = args;
    if (typeof fetchResponse === 'function') return fetchResponse(...args);
    return fetchResponse || {
      ok: true,
      redirected: true,
      status: 200,
      url: 'http://orbit.test/organizations/7/events/44',
    };
  };

  vm.runInNewContext(script, {
    FormData: TestFormData,
    URL,
    console: { error() {} },
    document,
    fetch,
    window,
  });

  return {
    assignedUrls,
    dialog,
    discardButton,
    documentListeners,
    errorAlert,
    errorMessage,
    fetchCalls: () => fetchCalls,
    form,
    history,
    lastRequest: () => lastRequest,
    location,
    saveButton,
    stayButton,
    windowListeners,
  };
}

function clickLink(harness, href = 'http://orbit.test/organizations/7/calendar') {
  const anchor = {
    href,
    target: '',
    hasAttribute: () => false,
    closest: (selector) => selector === 'a[href]' ? anchor : null,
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

test('untouched Create Event forms navigate without a confirmation modal', () => {
  const harness = createHarness();
  const event = clickLink(harness);

  assert.equal(event.defaultPrevented, false);
  assert.equal(harness.dialog.showCount, 0);
  assert.deepEqual(harness.assignedUrls, []);
});

test('server-returned unsaved form values remain protected from navigation', () => {
  const harness = createHarness({ initiallyDirty: true });
  const event = clickLink(harness);

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
});

test('Stay on Page closes the modal without changing any entered form values', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Campus assembly';
  harness.form.elements[2].checked = true;
  const event = clickLink(harness);

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
  harness.stayButton.click();

  assert.equal(harness.dialog.open, false);
  assert.equal(harness.form.elements[1].value, 'Campus assembly');
  assert.equal(harness.form.elements[2].checked, true);
  assert.deepEqual(harness.assignedUrls, []);
});

test('Discard Changes navigates to the requested internal destination without saving', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  clickLink(harness, 'http://orbit.test/organizations/7/events?section=drafts');
  harness.discardButton.click();

  assert.deepEqual(harness.assignedUrls, ['http://orbit.test/organizations/7/events?section=drafts']);
  assert.equal(harness.fetchCalls(), 0);
});

test('Save as Draft posts existing form data before navigating and blocks duplicate submissions', async () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Drafted event';
  clickLink(harness);
  clickLink(harness, 'http://orbit.test/organizations/7/organizations');
  assert.equal(harness.dialog.showCount, 1);
  const firstSave = harness.saveButton.click();
  const secondSave = harness.saveButton.click();
  await Promise.all([firstSave, secondSave]);

  assert.equal(harness.fetchCalls(), 1);
  assert.equal(harness.lastRequest()[0], harness.form.action);
  assert.equal(harness.lastRequest()[1].method, 'POST');
  assert.equal(harness.lastRequest()[1].body.values.get('eventAction'), 'draft');
  assert.equal(harness.lastRequest()[1].body.form.elements[1].value, 'Drafted event');
  assert.deepEqual(harness.assignedUrls, ['http://orbit.test/organizations/7/calendar']);
});

test('draft-save failure preserves the form, shows an error, and does not navigate', async () => {
  const harness = createHarness({
    fetchResponse: {
      ok: false,
      redirected: false,
      status: 400,
      url: 'http://orbit.test/organizations/7/events',
    },
  });
  harness.form.elements[1].value = 'Keep this input';
  clickLink(harness);
  await harness.saveButton.click();

  assert.equal(harness.dialog.open, false);
  assert.equal(harness.form.elements[1].value, 'Keep this input');
  assert.equal(harness.errorAlert.hidden, false);
  assert.match(harness.errorMessage.textContent, /Review the event details/);
  assert.deepEqual(harness.assignedUrls, []);
});

test('browser back opens one confirmation and discard safely consumes the guard entries', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Back-navigation draft';
  harness.history.back();

  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialog.showCount, 1);
  harness.history.back();
  assert.equal(harness.dialog.showCount, 1);
  harness.discardButton.click();

  assert.equal(harness.location.href, 'http://orbit.test/organizations/7/calendar');
  assert.equal(harness.dialog.open, false);
});

test('Save as Draft from browser back navigates back only after saving succeeds', async () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Back-navigation draft';
  harness.history.back();
  await harness.saveButton.click();

  assert.equal(harness.fetchCalls(), 1);
  assert.equal(harness.location.href, 'http://orbit.test/organizations/7/calendar');
  assert.equal(harness.dialog.open, false);
});

test('untouched browser-back navigation proceeds without a confirmation modal', () => {
  const harness = createHarness();
  harness.history.back();

  assert.equal(harness.dialog.showCount, 0);
  assert.equal(harness.location.href, 'http://orbit.test/organizations/7/calendar');
});

test('native beforeunload warning is requested for modified forms', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved';
  const event = {
    preventDefaultCalled: false,
    preventDefault() {
      this.preventDefaultCalled = true;
    },
  };
  harness.windowListeners.beforeunload[0](event);

  assert.equal(event.preventDefaultCalled, true);
  assert.equal(event.returnValue, '');
});

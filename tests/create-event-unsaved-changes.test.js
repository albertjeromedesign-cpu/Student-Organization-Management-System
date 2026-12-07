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
  const publishDialogListeners = {};
  const assignedUrls = [];
  let beforeUnloadWarnings = 0;
  let requestSubmitCalls = 0;
  let submittedFormCount = 0;
  const formAttributes = new Map();
  const form = {
    action: 'http://orbit.test/organizations/7/events',
    hasAttribute(name) {
      return (name === 'data-create-event-initially-dirty' && initiallyDirty)
        || formAttributes.has(name);
    },
    setAttribute(name, value) {
      formAttributes.set(name, value);
    },
    addEventListener(type, listener) {
      formListeners[type] = formListeners[type] || [];
      formListeners[type].push(listener);
    },
    elements: [
      { name: '_csrf', type: 'hidden', value: 'csrf-token' },
      { name: 'title', type: 'text', value: '' },
      { name: 'collaboratorOrganizationIds', type: 'checkbox', value: '9', checked: false },
      { name: 'poster', type: 'file', files: [] },
      { name: 'category', type: 'select-one', tagName: 'SELECT', value: '' },
      { name: 'proposedStartAt', type: 'datetime-local', value: '' },
      { name: 'attendanceEnabled', type: 'checkbox', value: '1', checked: false },
      { name: 'attendanceFrequency', type: 'select-one', tagName: 'SELECT', value: 'once_per_event' },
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
  const publishConfirmButton = makeButton();
  publishConfirmButton.textContent = 'Publish Event';
  const publishCancelButton = makeButton();
  const publishDialog = {
    open: false,
    attributes: new Map(),
    showCount: 0,
    querySelector(selector) {
      return {
        '[data-publish-event-confirm]': publishConfirmButton,
        '[data-publish-event-cancel]': publishCancelButton,
      }[selector] || null;
    },
    addEventListener(type, listener) {
      publishDialogListeners[type] = listener;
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
  const publishButton = makeButton();
  publishButton.name = 'eventAction';
  publishButton.value = 'publish';
  const draftButton = makeButton();
  draftButton.name = 'eventAction';
  draftButton.value = 'draft';
  form.querySelector = (selector) => ({
    '[data-publish-event-submit]': publishButton,
    '[data-save-event-draft-submit]': draftButton,
  }[selector] || null);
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
  let currentContext = {
    html: '<aside class="workspace-context">initial context</aside>',
    replaceWith(nextContext) {
      currentContext = nextContext;
    },
  };
  const document = {
    querySelector(selector) {
      if (selector === '.workspace-context') return currentContext;
      return {
        '[data-create-event-unsaved]': form,
        '[data-unsaved-event-dialog]': dialog,
        '[data-publish-event-dialog]': publishDialog,
        '[data-create-event-draft-error]': errorAlert,
      }[selector] || null;
    },
    addEventListener(type, listener) {
      documentListeners[type] = documentListeners[type] || [];
      documentListeners[type].push(listener);
    },
  };
  class TestDOMParser {
    parseFromString(html) {
      return {
        querySelector(selector) {
          return selector === '.workspace-context'
            ? {
              html,
              replaceWith(nextContext) {
                currentContext = nextContext;
              },
            }
            : null;
        },
      };
    }
  }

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
  const contextFetchCalls = [];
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
    if (args[0] !== form.action) {
      contextFetchCalls.push(args);
      return {
        ok: true,
        status: 200,
        async text() {
          return `<aside class="workspace-context">${args[0]}</aside>`;
        },
      };
    }
    if (typeof fetchResponse === 'function') return fetchResponse(...args);
    return fetchResponse || {
      ok: true,
      redirected: true,
      status: 200,
      url: 'http://orbit.test/organizations/7/events/44',
    };
  };
  function dispatchSubmit(submitter) {
    const event = {
      defaultPrevented: false,
      submitter,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    (formListeners.submit || []).forEach((listener) => listener(event));
    if (!event.defaultPrevented) submittedFormCount += 1;
    return event;
  }
  form.requestSubmit = (submitter) => {
    requestSubmitCalls += 1;
    return dispatchSubmit(submitter);
  };
  publishButton.click = () => dispatchSubmit(publishButton);
  draftButton.click = () => dispatchSubmit(draftButton);

  vm.runInNewContext(script, {
    DOMParser: TestDOMParser,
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
    draftButton,
    errorAlert,
    errorMessage,
    fetchCalls: () => fetchCalls,
    contextFetchCalls: () => contextFetchCalls,
    currentContext: () => currentContext,
    form,
    history,
    lastRequest: () => lastRequest,
    location,
    publishButton,
    publishCancelButton,
    publishConfirmButton,
    publishDialog,
    publishDialogListeners,
    requestSubmitCalls: () => requestSubmitCalls,
    saveButton,
    submittedFormCount: () => submittedFormCount,
    stayButton,
    windowListeners,
    beforeUnloadWarnings: () => beforeUnloadWarnings,
    simulateBeforeUnload() {
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      windowListeners.beforeunload[0](event);
      if (event.defaultPrevented) beforeUnloadWarnings += 1;
      return event;
    },
    submitForm: dispatchSubmit,
  };
}

function clickLink(harness, href = 'http://orbit.test/organizations/7/calendar', { workspaceContext = false } = {}) {
  const anchor = {
    href,
    target: '',
    hasAttribute: () => false,
    closest(selector) {
      if (selector === 'a[href]') return anchor;
      if (selector === '.workspace-context' && workspaceContext) return {};
      return null;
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
  const destination = new URL(href, harness.location.href);
  if (
    !event.defaultPrevented
    && (destination.pathname !== harness.location.pathname || destination.search !== harness.location.search)
  ) {
    harness.simulateBeforeUnload();
  }
  return event;
}

function settleAsyncNavigation() {
  return new Promise((resolve) => setImmediate(resolve));
}

function clickControl(harness) {
  const event = {
    altKey: false,
    button: 0,
    ctrlKey: false,
    defaultPrevented: false,
    metaKey: false,
    shiftKey: false,
    target: { closest: () => null },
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

test('calendar date selection updates context without a warning or loss of form values', async () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  harness.form.elements[2].checked = true;
  harness.form.elements[3].files = [{ name: 'poster.png', size: 12, lastModified: 1 }];
  harness.form.elements[4].value = 'Academic';
  harness.form.elements[5].value = '2026-03-16T09:00';
  const dateUrl = 'http://orbit.test/organizations/7/events/new?workspaceMonth=2026-03&workspaceDate=2026-03-16';
  const event = clickLink(
    harness,
    dateUrl,
    { workspaceContext: true },
  );
  await settleAsyncNavigation();

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.showCount, 0);
  assert.equal(harness.beforeUnloadWarnings(), 0);
  assert.equal(harness.location.href, dateUrl);
  assert.equal(harness.contextFetchCalls().length, 1);
  assert.equal(harness.lastRequest()[1].headers.Accept, 'text/html');
  assert.match(harness.currentContext().html, /workspaceDate=2026-03-16/);
  assert.equal(harness.form.elements[1].value, 'Unsaved event');
  assert.equal(harness.form.elements[2].checked, true);
  assert.equal(harness.form.elements[3].files[0].name, 'poster.png');
  assert.equal(harness.form.elements[4].value, 'Academic');
  assert.equal(harness.form.elements[5].value, '2026-03-16T09:00');
});

test('calendar month navigation updates context without a native or custom warning', async () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  const monthUrl = 'http://orbit.test/organizations/7/events/new?workspaceMonth=2026-04&workspaceDate=2026-04-01';
  const event = clickLink(
    harness,
    monthUrl,
    { workspaceContext: true },
  );
  await settleAsyncNavigation();

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.showCount, 0);
  assert.equal(harness.beforeUnloadWarnings(), 0);
  assert.equal(harness.location.href, monthUrl);
  assert.equal(harness.contextFetchCalls().length, 1);
  assert.match(harness.currentContext().html, /workspaceMonth=2026-04/);
});

test('calendar controls and form controls do not trigger navigation protection', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  const event = clickControl(harness);

  assert.equal(event.defaultPrevented, false);
  assert.equal(harness.dialog.showCount, 0);
});

test('dirty forms still prompt for sidebar navigation to another page', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  const event = clickLink(harness, 'http://orbit.test/organizations/7/calendar');

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
});

test('dirty forms still prompt for Back to Events navigation', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Unsaved event';
  const event = clickLink(harness, 'http://orbit.test/organizations/7/events');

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

test('browser back restores calendar context before protecting navigation away from the page', async () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Keep this event';
  clickLink(
    harness,
    'http://orbit.test/organizations/7/events/new?workspaceMonth=2026-04&workspaceDate=2026-04-01',
    { workspaceContext: true },
  );
  await settleAsyncNavigation();

  harness.history.back();
  await settleAsyncNavigation();
  assert.equal(harness.location.href, 'http://orbit.test/organizations/7/events/new');
  assert.equal(harness.dialog.showCount, 0);
  assert.equal(harness.contextFetchCalls().slice(-1)[0][0], 'http://orbit.test/organizations/7/events/new');
  assert.match(harness.currentContext().html, /events\/new<\/aside>/);
  assert.equal(harness.form.elements[1].value, 'Keep this event');

  harness.history.back();
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.dialog.showCount, 1);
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

test('Publish Event opens the custom confirmation modal without native dialogs', () => {
  const formTemplate = fs.readFileSync(
    path.join(__dirname, '..', 'views', 'organization', 'event-form.ejs'),
    'utf8',
  );
  const harness = createHarness();
  const event = harness.publishButton.click();

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.publishDialog.open, true);
  assert.equal(harness.publishDialog.showCount, 1);
  assert.match(formTemplate, /data-publish-event-dialog/);
  assert.match(formTemplate, /data-publish-event-confirm/);
  assert.match(formTemplate, /data-publish-event-cancel/);
  assert.doesNotMatch(formTemplate, /data-confirm-message/);
  assert.doesNotMatch(script, /\bwindow\.(?:confirm|alert)\s*\(/);
});

test('publish confirmation uses a fixed centered viewport overlay and scrollable panel', () => {
  const styles = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'css', 'components.css'),
    'utf8',
  );
  const themeStyles = fs.readFileSync(
    path.join(__dirname, '..', 'public', 'css', 'themes.css'),
    'utf8',
  );
  const overlay = styles.match(/\[data-publish-event-dialog\]\s*\{([^}]*)\}/s)?.[1] || '';
  const panel = styles.match(/\[data-publish-event-dialog\]\s+\.confirmation-dialog__panel\s*\{([^}]*)\}/s)?.[1] || '';
  const backdrop = styles.match(/\[data-publish-event-dialog\]::backdrop\s*\{([^}]*)\}/s)?.[1] || '';
  const darkBackdrop = themeStyles.match(/html\[data-theme="dark"\]\s+\[data-publish-event-dialog\]::backdrop\s*\{([^}]*)\}/s)?.[1] || '';
  const darkOverlay = themeStyles.match(/html\[data-theme="dark"\]\s+\.confirmation-dialog\[data-publish-event-dialog\]\s*\{([^}]*)\}/s)?.[1] || '';

  assert.match(overlay, /position:\s*fixed;/);
  assert.match(overlay, /inset:\s*0;/);
  assert.match(overlay, /z-index:\s*50;/);
  assert.match(overlay, /place-items:\s*center;/);
  assert.match(overlay, /width:\s*100%;/);
  assert.match(overlay, /height:\s*100%;/);
  assert.match(panel, /width:\s*min\(32rem,\s*100%\);/);
  assert.match(panel, /max-height:\s*calc\(100dvh\s*-\s*2rem\);/);
  assert.match(panel, /overflow-y:\s*auto;/);
  assert.match(backdrop, /background:\s*rgb\(2\s+6\s+23\s*\/\s*60%\);/);
  assert.match(backdrop, /backdrop-filter:\s*blur\(2px\);/);
  assert.match(darkBackdrop, /background:\s*rgb\(2\s+6\s+23\s*\/\s*60%\);/);
  assert.match(darkBackdrop, /backdrop-filter:\s*blur\(2px\);/);
  assert.match(darkOverlay, /background:\s*transparent;/);
  assert.match(darkOverlay, /box-shadow:\s*none;/);
});

test('Cancel closes publish confirmation without submitting or changing any form values', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Campus assembly';
  harness.form.elements[2].checked = true;
  harness.form.elements[3].files = [{ name: 'poster.png', size: 12, lastModified: 1 }];
  harness.form.elements[4].value = 'Academic';
  harness.form.elements[5].value = '2026-03-16T09:00';
  harness.form.elements[6].checked = true;
  harness.form.elements[7].value = 'multiple_per_day';

  harness.publishButton.click();
  harness.publishCancelButton.click();

  assert.equal(harness.publishDialog.open, false);
  assert.equal(harness.requestSubmitCalls(), 0);
  assert.equal(harness.submittedFormCount(), 0);
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, true);
  assert.equal(harness.form.elements[1].value, 'Campus assembly');
  assert.equal(harness.form.elements[2].checked, true);
  assert.equal(harness.form.elements[3].files[0].name, 'poster.png');
  assert.equal(harness.form.elements[4].value, 'Academic');
  assert.equal(harness.form.elements[5].value, '2026-03-16T09:00');
  assert.equal(harness.form.elements[6].checked, true);
  assert.equal(harness.form.elements[7].value, 'multiple_per_day');
});

test('confirming publish submits once, shows loading state, and bypasses beforeunload', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Campus assembly';
  harness.publishButton.click();
  harness.publishConfirmButton.click();

  assert.equal(harness.requestSubmitCalls(), 1);
  assert.equal(harness.submittedFormCount(), 1);
  assert.equal(harness.publishConfirmButton.textContent, 'Publishing…');
  assert.equal(harness.publishConfirmButton.disabled, true);
  assert.equal(harness.publishDialog.attributes.get('aria-busy'), 'true');
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, false);
});

test('duplicate publish clicks and submissions cannot send a second request', () => {
  const harness = createHarness();
  harness.publishButton.click();
  harness.publishConfirmButton.click();
  harness.publishConfirmButton.click();
  const duplicateSubmit = harness.submitForm(harness.publishButton);

  assert.equal(harness.requestSubmitCalls(), 1);
  assert.equal(harness.submittedFormCount(), 1);
  assert.equal(duplicateSubmit.defaultPrevented, true);
});

test('ordinary navigation remains protected and intentional Save Draft avoids beforeunload', () => {
  const harness = createHarness();
  harness.form.elements[1].value = 'Keep this draft';
  const draftSubmit = harness.draftButton.click();

  assert.equal(draftSubmit.defaultPrevented, false);
  assert.equal(harness.submittedFormCount(), 1);
  assert.equal(harness.simulateBeforeUnload().defaultPrevented, false);

  const navigationHarness = createHarness();
  navigationHarness.form.elements[1].value = 'Unsaved changes';
  assert.equal(navigationHarness.simulateBeforeUnload().defaultPrevented, true);
});

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

function createConfirmationHarness() {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'confirmation-dialog.js'), 'utf8');
  const dialogListeners = {};
  const documentListeners = {};
  const attributes = {};
  let submitter;
  let actualSubmissions = 0;
  let requestSubmitCalls = 0;
  let focusReturned = false;
  const activeElement = {
    isConnected: true,
    focus: () => { focusReturned = true; },
  };
  const context = { textContent: '' };
  const title = { textContent: '' };
  const message = { textContent: '' };
  const confirmClasses = new Set();
  const confirmButton = {
    textContent: '',
    classList: {
      remove: (...classes) => classes.forEach((className) => confirmClasses.delete(className)),
      add: (className) => confirmClasses.add(className),
    },
    addEventListener: (eventName, handler) => { confirmButton[eventName] = handler; },
  };
  const cancelButton = {
    addEventListener: (eventName, handler) => { cancelButton[eventName] = handler; },
    focus() {},
  };
  const dialog = {
    open: false,
    returnValue: '',
    querySelector: (selector) => ({
      '[data-confirmation-context]': context,
      '[data-confirmation-title]': title,
      '[data-confirmation-message]': message,
      '[data-confirmation-cancel]': cancelButton,
      '[data-confirmation-accept]': confirmButton,
    })[selector],
    addEventListener: (eventName, handler) => { dialogListeners[eventName] = handler; },
    showModal() { this.open = true; },
    close(value) {
      if (value) this.returnValue = value;
      this.open = false;
      dialogListeners.close();
    },
  };
  const form = {
    __confirmationApproved: null,
    dataset: {},
    hasAttribute: (name) => Object.hasOwn(attributes, name),
    getAttribute: (name) => attributes[name] || null,
    setAttribute: (name, value) => { attributes[name] = value; },
    removeAttribute: (name) => { delete attributes[name]; },
    querySelector: () => submitter,
    requestSubmit(button) {
      requestSubmitCalls += 1;
      const resumedEvent = createSubmitEvent(button);
      documentListeners.submit(resumedEvent);
      if (!resumedEvent.defaultPrevented) actualSubmissions += 1;
    },
  };
  function createSubmitEvent(button) {
    let defaultPrevented = false;
    return {
      target: { closest: () => form },
      submitter: button,
      get defaultPrevented() { return defaultPrevented; },
      preventDefault() { defaultPrevented = true; },
    };
  }
  submitter = {
    dataset: {
      confirmContext: 'Delete draft event',
      confirmTitle: 'Delete this draft event?',
      confirmMessage: 'Delete “Orientation” from the organization calendar?',
      confirmLabel: 'Delete draft',
      confirmVariant: 'danger',
    },
    hasAttribute: (name) => name === 'data-confirm-message',
  };
  const document = {
    activeElement,
    querySelector: () => dialog,
    addEventListener: (eventName, handler) => { documentListeners[eventName] = handler; },
  };
  const window = {};
  vm.runInNewContext(script, { document, window, console });

  return {
    activeElement,
    cancelButton,
    confirmButton,
    confirmClasses,
    context,
    dialog,
    escape: () => {
      dialogListeners.keydown({
        key: 'Escape',
        preventDefault() {},
      });
    },
    documentListeners,
    focusWasReturned: () => focusReturned,
    form,
    message,
    requestSubmitCalls: () => requestSubmitCalls,
    title,
    actualSubmissions: () => actualSubmissions,
    submitter,
  };
}

test('confirmed forms resume once with their original submitter', async () => {
  const harness = createConfirmationHarness();
  const event = {
    target: { closest: () => harness.form },
    submitter: harness.submitter,
    preventDefault() { this.defaultPrevented = true; },
  };
  harness.documentListeners.submit(event);

  assert.equal(event.defaultPrevented, true);
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.context.textContent, 'Delete draft event');
  assert.equal(harness.title.textContent, 'Delete this draft event?');
  assert.equal(harness.message.textContent, 'Delete “Orientation” from the organization calendar?');
  assert.equal(harness.confirmButton.textContent, 'Delete draft');
  assert.equal(harness.confirmClasses.has('button--danger'), true);

  harness.confirmButton.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.requestSubmitCalls(), 1);
  assert.equal(harness.actualSubmissions(), 1);
  assert.equal(harness.form.getAttribute('aria-busy'), 'true');
  assert.equal(harness.focusWasReturned(), true);
});

test('Escape cancels without submitting and restores focus', async () => {
  const harness = createConfirmationHarness();
  harness.documentListeners.submit({
    target: { closest: () => harness.form },
    submitter: harness.submitter,
    preventDefault() {},
  });

  harness.escape();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.requestSubmitCalls(), 0);
  assert.equal(harness.actualSubmissions(), 0);
  assert.equal(harness.focusWasReturned(), true);
});

test('Cancel button leaves the form unchanged and does not submit', async () => {
  const harness = createConfirmationHarness();
  harness.documentListeners.submit({
    target: { closest: () => harness.form },
    submitter: harness.submitter,
    preventDefault() {},
  });

  harness.cancelButton.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.requestSubmitCalls(), 0);
  assert.equal(harness.actualSubmissions(), 0);
  assert.equal(harness.dialog.open, false);
  assert.equal(harness.focusWasReturned(), true);
});

test('canceling an uploaded-file delete sends no request', async () => {
  const harness = createConfirmationHarness();
  harness.submitter.dataset.confirmContext = 'Delete uploaded file';
  harness.submitter.dataset.confirmTitle = 'Delete this file?';
  harness.submitter.dataset.confirmMessage = 'Permanently delete “annual-budget.pdf”? This cannot be undone.';
  harness.submitter.dataset.confirmLabel = 'Delete';
  harness.documentListeners.submit({
    target: { closest: () => harness.form },
    submitter: harness.submitter,
    preventDefault() {},
  });

  harness.cancelButton.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(harness.requestSubmitCalls(), 0);
  assert.equal(harness.actualSubmissions(), 0);
  assert.equal(harness.dialog.open, false);
});

test('shared modal markup exposes accessible dialog semantics and actions', () => {
  const partial = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'confirmation-dialog.ejs'), 'utf8');
  const sharedStyles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'components.css'), 'utf8');
  const deleteDraftForm = fs.readFileSync(path.join(__dirname, '..', 'views', 'organization', 'partials', 'event-delete-form.ejs'), 'utf8');
  const documentsPage = fs.readFileSync(path.join(__dirname, '..', 'views', 'organization', 'documents.ejs'), 'utf8');
  assert.match(partial, /<dialog[^>]+aria-labelledby="confirmation-dialog-title"/);
  assert.match(partial, /aria-describedby="confirmation-dialog-message"/);
  assert.match(partial, /data-confirmation-cancel/);
  assert.match(partial, /data-confirmation-accept/);
  assert.match(sharedStyles, /\.confirmation-dialog\s*\{[^}]*max-height:\s*min\(90vh,\s*42rem\);[^}]*max-height:\s*min\(90dvh,\s*42rem\);/);
  assert.match(deleteDraftForm, /event\.status === 'cancelled'/);
  assert.match(deleteDraftForm, /Delete this draft event\?/);
  assert.match(deleteDraftForm, /Delete this event\?/);
  assert.match(deleteDraftForm, /data-confirm-variant="danger"/);
  assert.match(documentsPage, /documents\/<%= document\.id %>\/delete/);
  assert.match(documentsPage, /Permanently delete “<%= document\.original_filename %>”\? This cannot be undone\./);
  assert.doesNotMatch(documentsPage, /documents\/<%= document\.id %>\/archive/);
});

test('Edit Event modal is viewport-centered and scrolls long form content internally', () => {
  const root = path.join(__dirname, '..');
  const modal = fs.readFileSync(path.join(root, 'views', 'organization', 'partials', 'event-edit-modal.ejs'), 'utf8');
  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'organization.css'), 'utf8');

  assert.match(modal, /<header class="event-create-dialog__header">[\s\S]*?<div class="event-create-dialog__body">[\s\S]*?include\('event-form-fields'[\s\S]*?<div class="workspace-actions event-create-dialog__footer">/);
  assert.match(styles, /\.event-create-dialog\[data-event-edit-dialog\]\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*auto;[^}]*top:\s*50%;[^}]*left:\s*50%;[^}]*transform:\s*translate\(-50%,\s*-50%\);[^}]*margin:\s*0;[^}]*overflow:\s*hidden;[^}]*max-height:\s*min\(92dvh,\s*900px\);/);
  assert.match(styles, /\.event-create-dialog\[data-event-edit-dialog\]\s*>\s*\.event-create-dialog__content\s*\{[^}]*max-height:\s*inherit;[^}]*overflow:\s*hidden;/);
  assert.match(styles, /\.event-create-dialog__body\s*\{[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto/);
  assert.match(styles, /\.event-create-dialog\[data-event-edit-dialog\]\s+\.event-create-dialog__body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/);
});

test('mobile image, event, and organization-year dialogs use dynamic viewport height caps', () => {
  const styles = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');
  const dialogRules = [
    [/\.organization-year-admin__officer-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(90vh,\s*760px\);/, /max-height:\s*min\(90dvh,\s*760px\);/],
    [/\.organization-year-admin__position-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(90vh,\s*760px\);/, /max-height:\s*min\(90dvh,\s*760px\);/],
    [/\.organization-year-admin__add-position-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(90vh,\s*760px\);/, /max-height:\s*min\(90dvh,\s*760px\);/],
    [/\.branding-crop-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(92vh,\s*900px\);/, /max-height:\s*min\(92dvh,\s*900px\);/],
    [/\.event-create-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(92vh,\s*900px\);/, /max-height:\s*min\(92dvh,\s*900px\);/],
    [/\.profile-photo-dialog\s*\{([^}]*)\}/, /max-height:\s*min\(92vh,\s*850px\);/, /max-height:\s*min\(92dvh,\s*850px\);/],
  ];

  for (const [selector, fallback, dynamic] of dialogRules) {
    const body = styles.match(selector)?.[1];
    assert.ok(body, `expected CSS rule ${selector}`);
    assert.match(body, fallback);
    assert.match(body, dynamic);
  }
});

test('high-impact application flows use the shared confirmation API', () => {
  const root = path.join(__dirname, '..', 'views');
  const sources = [
    'admin/event-publication-detail.ejs',
    'admin/organization-detail.ejs',
    'admin/organizations.ejs',
    'admin/user-detail.ejs',
    'admin/users.ejs',
    'organization/event-detail.ejs',
    'organization/event-form.ejs',
    'organization/partials/event-edit-modal.ejs',
    'organization/events.ejs',
    'student/event-detail.ejs',
  ];

  for (const source of sources) {
    const template = fs.readFileSync(path.join(root, source), 'utf8');
    assert.match(template, /data-confirm-title=/, `${source} should provide action-specific confirmation text`);
  }

  const calendar = fs.readFileSync(path.join(root, 'organization', 'calendar.ejs'), 'utf8');
  const eventEditModal = fs.readFileSync(path.join(root, 'organization', 'partials', 'event-edit-modal.ejs'), 'utf8');
  const eventDeleteForm = fs.readFileSync(path.join(root, 'organization', 'partials', 'event-delete-form.ejs'), 'utf8');
  assert.match(calendar, /include\('partials\/event-edit-modal'\)/);
  assert.match(calendar, /include\('partials\/event-delete-form'/);
  assert.match(eventEditModal, /data-confirm-title="Publish this event\?"/);
  assert.match(eventDeleteForm, /data-confirm-title="Delete this draft event\?"/);
});

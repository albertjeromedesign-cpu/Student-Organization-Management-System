const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.join(__dirname, '..');

function createEventTarget(properties = {}) {
  const listeners = new Map();
  return {
    ...properties,
    addEventListener(type, listener) {
      const callbacks = listeners.get(type) || [];
      callbacks.push(listener);
      listeners.set(type, callbacks);
    },
    dispatch(type, event = {}) {
      return (listeners.get(type) || []).map((listener) => listener(event));
    },
    dispatchEvent(event) {
      this.dispatch(event.type, event);
    },
  };
}

function createModalHarness(responseBody) {
  const eligibilityInput = createEventTarget({ value: '' });
  const departmentField = { hidden: true };
  const departmentInput = { disabled: true, required: false, value: '' };
  const nameInput = { value: '', disabled: false, focus() {} };
  const descriptionInput = { value: '', disabled: false };
  const statusInput = { value: '', disabled: false };
  const closeButton = createEventTarget({ disabled: false });
  const cancelButton = createEventTarget({ disabled: false });
  const submitButton = createEventTarget({ disabled: false });
  const csrfInput = { name: '_csrf', value: 'current-session-token' };
  const errorMessage = { textContent: '', hidden: true };
  const statusCell = { textContent: 'inactive', className: 'status-badge status-badge--inactive' };
  const nameCell = { textContent: 'Old name' };
  const deleteForm = { dataset: { confirmMessage: '' } };
  let workspaceAction = null;
  let insertedWorkspaceAction = null;

  const row = {
    querySelector(selector) {
      if (selector === '[data-organization-name-cell]') return nameCell;
      if (selector === '[data-organization-status]') return statusCell;
      if (selector === '[data-organization-workspace-action]') return workspaceAction;
      if (selector === 'a[href$="/members"]') {
        return {
          after(element) {
            insertedWorkspaceAction = element;
            workspaceAction = element;
          },
        };
      }
      if (selector === '[data-organization-delete-form]') return deleteForm;
      return null;
    },
  };

  const triggerDataset = new Proxy({
      organizationId: '15',
      organizationName: 'Existing Name',
      organizationDescription: 'Existing description',
      organizationStatus: 'inactive',
      organizationJoinEligibility: 'department_only',
      organizationJoinDepartmentId: '5',
    }, {
      set(target, property, value) {
        target[property] = String(value);
        return true;
      },
    });
  const trigger = createEventTarget({
    dataset: triggerDataset,
    closest(selector) {
      return selector === '[data-organization-row]' ? row : null;
    },
  });

  const controlList = [
    nameInput,
    descriptionInput,
    statusInput,
    eligibilityInput,
    departmentInput,
    closeButton,
    cancelButton,
    submitButton,
  ];
  const form = createEventTarget({
    dataset: {},
    action: '',
    setAttribute() {},
    removeAttribute() {},
    reset() {
      nameInput.value = '';
      descriptionInput.value = '';
      statusInput.value = '';
      eligibilityInput.value = '';
      departmentInput.value = '';
    },
    querySelector(selector) {
      const fields = {
        '[name="name"]': nameInput,
        '[name="description"]': descriptionInput,
        '[name="status"]': statusInput,
        '[data-join-eligibility]': eligibilityInput,
        '[data-join-department-field]': departmentField,
        '[data-join-department]': departmentInput,
        '[data-organization-edit-submit]': submitButton,
        '[data-organization-edit-error]': errorMessage,
      };
      return fields[selector] || null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-organization-edit-dismiss]') return [closeButton, cancelButton];
      if (selector === 'input:not([type="hidden"]), textarea, select, button') return controlList;
      return [];
    },
  });

  const dialog = createEventTarget({
    open: false,
    querySelector(selector) {
      return selector === '[data-organization-edit-form]' ? form : null;
    },
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
      this.dispatch('close');
    },
  });

  const readyCallbacks = [];
  const document = {
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') readyCallbacks.push(callback);
    },
    querySelector(selector) {
      return selector === '[data-organization-edit-dialog]' ? dialog : null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-organization-eligibility-form]') return [form];
      if (selector === '[data-edit-organization]') return [trigger];
      return [];
    },
    createElement(tagName) {
      if (tagName !== 'a') return null;
      return { dataset: {}, remove() {} };
    },
  };

  class MockFormData {
    constructor(formElement) {
      this.form = formElement;
    }

    [Symbol.iterator]() {
      return [
        ['_csrf', csrfInput.value],
        ['name', nameInput.value],
        ['description', descriptionInput.value],
        ['status', statusInput.value],
        ['joinEligibility', eligibilityInput.value],
        ['joinDepartmentId', departmentInput.value],
      ][Symbol.iterator]();
    }
  }
  class MockEvent {
    constructor(type, options = {}) {
      this.type = type;
      this.bubbles = options.bubbles;
    }
  }

  const responseBodies = Array.isArray(responseBody) ? [...responseBody] : null;
  let request;
  const fetch = async (url, options) => {
    request = { url, options };
    const currentResponseBody = responseBodies ? responseBodies.shift() : responseBody;
    return {
      ok: currentResponseBody.success,
      text: async () => JSON.stringify(currentResponseBody),
    };
  };
  const context = {
    document,
    Event: MockEvent,
    FormData: MockFormData,
    URLSearchParams,
    fetch,
    encodeURIComponent,
    console: { error() {} },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'public', 'js', 'admin-organization-eligibility.js'), 'utf8'),
    context
  );
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'public', 'js', 'admin-organization-edit.js'), 'utf8'),
    context
  );
  readyCallbacks.forEach((callback) => callback());

  return {
    trigger,
    dialog,
    form,
    fields: { nameInput, descriptionInput, statusInput, eligibilityInput, departmentField, departmentInput },
    buttons: { closeButton, cancelButton, submitButton },
    errorMessage,
    row: { nameCell, statusCell, deleteForm },
    get workspaceAction() {
      return workspaceAction;
    },
    get insertedWorkspaceAction() {
      return insertedWorkspaceAction;
    },
    get request() {
      return request;
    },
  };
}

test('edit action loads the selected organization and successful save updates and closes the modal', async () => {
  const harness = createModalHarness({
    success: true,
    organization: {
      id: 15,
      name: 'Updated Name',
      description: 'Updated description',
      status: 'active',
      joinEligibility: 'department_only',
      joinDepartmentId: 5,
    },
  });

  harness.trigger.dispatch('click');
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.form.action, '/admin/organizations/15/update');
  assert.equal(harness.fields.nameInput.value, 'Existing Name');
  assert.equal(harness.fields.descriptionInput.value, 'Existing description');
  assert.equal(harness.fields.statusInput.value, 'inactive');
  assert.equal(harness.fields.eligibilityInput.value, 'department_only');
  assert.equal(harness.fields.departmentInput.value, '5');
  assert.equal(harness.fields.departmentField.hidden, false);
  assert.equal(harness.fields.departmentInput.disabled, false);
  assert.equal(harness.fields.departmentInput.required, true);

  const [submitHandler] = harness.form.dispatch('submit', { preventDefault() {} });
  await submitHandler;

  assert.equal(harness.request.url, '/admin/organizations/15/update');
  assert.equal(harness.request.options.method, 'POST');
  assert.equal(harness.request.options.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.equal(
    harness.request.options.headers['Content-Type'],
    'application/x-www-form-urlencoded;charset=UTF-8'
  );
  assert.equal(
    harness.request.options.body.toString(),
    '_csrf=current-session-token&name=Existing+Name&description=Existing+description&status=inactive&joinEligibility=department_only&joinDepartmentId=5'
  );
  assert.equal(harness.row.nameCell.textContent, 'Updated Name');
  assert.equal(harness.row.statusCell.textContent, 'active');
  assert.equal(harness.row.statusCell.className, 'status-badge status-badge--active');
  assert.equal(harness.insertedWorkspaceAction.href, '/organizations/15/workspace');
  assert.match(harness.row.deleteForm.dataset.confirmMessage, /Updated Name/);
  assert.equal(harness.dialog.open, false);
});

test('edit modal displays server validation errors and stays open for correction', async () => {
  const harness = createModalHarness({
    success: false,
    message: 'Select an active College Department for department-restricted eligibility.',
  });

  harness.trigger.dispatch('click');
  const [submitHandler] = harness.form.dispatch('submit', { preventDefault() {} });
  await submitHandler;

  assert.equal(harness.errorMessage.hidden, false);
  assert.equal(
    harness.errorMessage.textContent,
    'Select an active College Department for department-restricted eligibility.'
  );
  assert.equal(harness.dialog.open, true);
  assert.equal(harness.buttons.submitButton.disabled, false);
});

test('edit modal shows validation feedback for a missing required organization name', async () => {
  const harness = createModalHarness({
    success: false,
    message: 'Provide a valid organization name, description, status, and join eligibility.',
  });

  harness.trigger.dispatch('click');
  harness.fields.nameInput.value = '';
  const [submitHandler] = harness.form.dispatch('submit', { preventDefault() {} });
  await submitHandler;

  assert.match(harness.request.options.body.toString(), /(?:^|&)name=(?:&|$)/);
  assert.equal(harness.errorMessage.textContent, 'Provide a valid organization name, description, status, and join eligibility.');
  assert.equal(harness.dialog.open, true);
});

test('edit modal submits department IDs through repeated changes and reopens with the saved selection', async () => {
  const responseForDepartment = (joinDepartmentId) => ({
    success: true,
    organization: {
      id: 15,
      name: 'Existing Name',
      description: 'Existing description',
      status: 'inactive',
      joinEligibility: 'department_only',
      joinDepartmentId,
    },
  });
  const harness = createModalHarness([
    responseForDepartment(3),
    responseForDepartment(5),
    responseForDepartment(3),
  ]);
  const saveDepartment = async (departmentId) => {
    harness.fields.departmentInput.value = String(departmentId);
    const [submitHandler] = harness.form.dispatch('submit', { preventDefault() {} });
    await submitHandler;
    return new URLSearchParams(harness.request.options.body).get('joinDepartmentId');
  };

  harness.trigger.dispatch('click');
  assert.equal(harness.fields.departmentInput.value, '5');
  assert.equal(await saveDepartment(3), '3');
  assert.equal(harness.trigger.dataset.organizationJoinDepartmentId, '3');

  harness.trigger.dispatch('click');
  assert.equal(harness.fields.departmentInput.value, '3');
  assert.equal(await saveDepartment(5), '5');
  assert.equal(harness.trigger.dataset.organizationJoinDepartmentId, '5');

  harness.trigger.dispatch('click');
  assert.equal(harness.fields.departmentInput.value, '5');
  assert.equal(await saveDepartment(3), '3');
  assert.equal(harness.trigger.dataset.organizationJoinDepartmentId, '3');

  harness.trigger.dispatch('click');
  assert.equal(harness.fields.departmentInput.value, '3');
});

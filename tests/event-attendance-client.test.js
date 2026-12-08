const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class FakeNode {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.parentElement = null;
    this.dataset = {};
    this.attributes = {};
    this.className = '';
    this.textContent = '';
  }

  append(...nodes) {
    nodes.forEach((node) => {
      node.parentElement = this;
      this.children.push(node);
    });
  }

  insertBefore(node, referenceNode) {
    if (referenceNode.parentElement !== this) {
      throw new Error("Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.");
    }
    node.parentElement = this;
    this.children.splice(this.children.indexOf(referenceNode), 0, node);
  }

  querySelector(selector) {
    if (selector === '.event-attendance-qr') {
      return this.children.find((child) => child.className === 'event-attendance-qr') || null;
    }
    if (selector === '.workspace-note') {
      return this.children.find((child) => child.className === 'workspace-note') || null;
    }
    if (selector === 'img') return this.children.find((child) => child.tagName === 'img') || null;
    if (selector === 'figcaption') return this.children.find((child) => child.tagName === 'figcaption') || null;
    return null;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  remove() {
    if (!this.parentElement) return;
    const siblings = this.parentElement.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = null;
  }
}

test('QR generation inserts the image before its action-row parent and regeneration reuses it', async () => {
  const scriptPath = path.join(__dirname, '..', 'client', 'event-attendance-management.js');
  const button = { disabled: false, isConnected: true, textContent: 'Generate QR code' };
  const panel = new FakeNode('article');
  const note = new FakeNode('p');
  note.className = 'workspace-note';
  const actions = new FakeNode('div');
  actions.className = 'event-attendance-session-actions';
  const form = {
    action: '/organizations/8/events/12/attendance/sessions/11/qr',
    parentElement: actions,
    listeners: {},
    closest(selector) {
      if (selector === '.event-attendance-session-actions') return actions;
      return selector === '.event-attendance-panel' ? panel : null;
    },
    querySelector(selector) {
      return selector === 'button[type="submit"]' ? button : null;
    },
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  };
  panel.append(note, actions);

  const dataUrls = [
    'data:image/png;base64,first',
    'data:image/png;base64,regenerated',
  ];
  const requests = [];
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-attendance-qr-form]') return [form];
      return [];
    },
    querySelector() {
      return null;
    },
    createElement(tagName) {
      return new FakeNode(tagName);
    },
  };
  class TestFormData {
    constructor() {
      return [['_csrf', 'test-token']];
    }
  }
  const context = {
    document,
    FormData: TestFormData,
    URLSearchParams,
    fetch: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, json: async () => ({ dataUrl: dataUrls.shift() }) };
    },
    window: {},
    console,
  };

  vm.runInNewContext(fs.readFileSync(scriptPath, 'utf8'), context);
  assert.equal(typeof form.listeners.submit, 'function');

  const submit = () => form.listeners.submit({ preventDefault() {} });
  submit();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(requests.length, 1);
  const figure = panel.children.find((child) => child.className === 'event-attendance-qr');
  assert.ok(figure);
  assert.equal(panel.children.indexOf(figure), panel.children.indexOf(actions) - 1);
  assert.equal(figure.querySelector('img').src, 'data:image/png;base64,first');
  assert.equal(button.textContent, 'Regenerate QR code');
  assert.equal(button.disabled, false);
  assert.equal(note.parentElement, null);
  assert.equal(requests[0].url, form.action);
  assert.equal(requests[0].options.body, '_csrf=test-token');

  submit();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(panel.children.filter((child) => child.className === 'event-attendance-qr').length, 1);
  assert.equal(figure.querySelector('img').src, 'data:image/png;base64,regenerated');
  assert.equal(requests.length, 2);
});

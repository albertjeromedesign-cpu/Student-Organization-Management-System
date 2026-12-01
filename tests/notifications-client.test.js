const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeGrid {
  constructor(cards = []) {
    this.kind = 'grid';
    this.children = cards;
  }

  append(...children) {
    this.children.push(...children);
  }

  cloneNode() {
    return new FakeGrid();
  }
}

class FakeGroup {
  constructor(key, cards = []) {
    this.dataset = { notificationGroup: key };
    this.heading = { kind: 'heading', textContent: key };
    this.grid = new FakeGrid(cards);
  }

  querySelector(selector) {
    if (selector === '[data-notification-group-grid]') return this.grid;
    if (selector === 'h2') return this.heading;
    return null;
  }

  cloneNode() {
    return new FakeGroup(this.dataset.notificationGroup);
  }

  append(child) {
    if (child.kind === 'heading') this.heading = child;
    else if (child.kind === 'grid') this.grid = child;
  }
}

class FakeGroupsRoot {
  constructor(groups) {
    this.groups = groups;
  }

  querySelector(selector) {
    return selector === '[data-notification-groups]' ? this : null;
  }

  querySelectorAll(selector) {
    if (selector === '[data-notification-group]') return this.groups;
    if (selector === '[data-notification-id]') {
      return this.groups.flatMap((group) => group.grid.children);
    }
    return [];
  }

  append(group) {
    this.groups.push(group);
  }
}

class FakeButton {
  constructor() {
    this.dataset = {
      loadMoreUrl: '/notifications/load-more',
      cursorCreatedAt: '2026-11-30T12:00:00.000Z',
      cursorId: '1',
    };
    this.listeners = {};
    this.disabled = false;
    this.hidden = false;
    this.textContent = 'Load More';
    this.attributes = {};
  }

  addEventListener(type, callback) {
    this.listeners[type] = callback;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  click() {
    return this.listeners.click();
  }
}

function createHarness({ groups = [], fetchImpl }) {
  const groupsRoot = new FakeGroupsRoot(groups);
  const button = new FakeButton();
  const status = { hidden: true, textContent: '' };
  const errorText = { textContent: '' };
  const error = {
    hidden: true,
    querySelector: (selector) => selector === '[data-alert-message]' ? errorText : null,
  };
  const htmlGroups = new Map();
  const document = {
    addEventListener(type, callback) {
      if (type === 'DOMContentLoaded') callback();
    },
    querySelector(selector) {
      if (selector === '[data-notification-load-more]') return button;
      if (selector === '[data-notification-groups]') return groupsRoot;
      if (selector === '[data-notification-load-status]') return status;
      if (selector === '[data-notification-load-error]') return error;
      return null;
    },
  };
  class DOMParserMock {
    parseFromString(html) {
      return { querySelector: () => htmlGroups.get(html) || null };
    }
  }
  const context = {
    DOMParser: DOMParserMock,
    URL,
    document,
    window: { location: { href: 'http://localhost:3000/notifications' } },
    fetch: fetchImpl,
    console: { error() {} },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'notifications.js'), 'utf8'),
    context
  );

  return { button, error, errorText, groupsRoot, htmlGroups, status };
}

function response(html, groups, { hasMore = false, nextCursor = null } = {}) {
  return {
    ok: true,
    async json() {
      return { html, hasMore, nextCursor };
    },
    groups,
  };
}

test('Load More appends without duplicate notifications or date headings', async () => {
  const firstBatch = response('batch-one', [
      new FakeGroup('today', [
        { dataset: { notificationId: '1' } },
        { dataset: { notificationId: '2' } },
      ]),
      new FakeGroup('yesterday', [{ dataset: { notificationId: '3' } }]),
    ], {
      hasMore: true,
      nextCursor: { createdAt: '2026-11-29T12:00:00.000Z', id: '3' },
    });
  const secondBatch = response('batch-two', [
      new FakeGroup('today', [
        { dataset: { notificationId: '2' } },
        { dataset: { notificationId: '4' } },
      ]),
      new FakeGroup('yesterday', [{ dataset: { notificationId: '3' } }]),
    ]);
  const responses = [firstBatch, secondBatch];
  const harness = createHarness({
    groups: [new FakeGroup('today', [{ dataset: { notificationId: '1' } }])],
    fetchImpl: async () => responses.shift(),
  });
  harness.htmlGroups.set('batch-one', new FakeGroupsRoot(firstBatch.groups));
  harness.htmlGroups.set('batch-two', new FakeGroupsRoot(secondBatch.groups));

  await harness.button.click();
  assert.equal(harness.groupsRoot.groups.length, 2);
  assert.deepEqual(harness.groupsRoot.groups.map((group) => group.dataset.notificationGroup), ['today', 'yesterday']);
  assert.deepEqual(harness.groupsRoot.groups[0].grid.children.map((card) => card.dataset.notificationId), ['1', '2']);
  assert.equal(harness.button.dataset.cursorId, '3');

  await harness.button.click();
  assert.equal(harness.groupsRoot.groups.length, 2);
  assert.deepEqual(harness.groupsRoot.groups[0].grid.children.map((card) => card.dataset.notificationId), ['1', '2', '4']);
  assert.deepEqual(harness.groupsRoot.groups[1].grid.children.map((card) => card.dataset.notificationId), ['3']);
  assert.equal(harness.button.hidden, true);
});

test('Load More prevents concurrent requests and preserves retry state after failure', async () => {
  let resolveFirstRequest;
  let requestCount = 0;
  const harness = createHarness({
    groups: [new FakeGroup('today', [{ dataset: { notificationId: '1' } }])],
    fetchImpl: () => {
      requestCount += 1;
      if (requestCount === 1) {
        return new Promise((resolve) => {
          resolveFirstRequest = resolve;
        });
      }
      return Promise.resolve({
        ok: true,
        async json() {
          return {
            html: 'retry-batch',
            hasMore: false,
            nextCursor: null,
          };
        },
      });
    },
  });
  harness.htmlGroups.set('retry-batch', new FakeGroupsRoot([
    new FakeGroup('earlier', [{ dataset: { notificationId: '2' } }]),
  ]));

  const firstRequest = harness.button.click();
  await harness.button.click();
  assert.equal(requestCount, 1);
  assert.equal(harness.button.disabled, true);
  assert.equal(harness.status.hidden, false);

  resolveFirstRequest({ ok: false, status: 500 });
  await firstRequest;
  assert.equal(harness.error.hidden, false);
  assert.match(harness.errorText.textContent, /Could not load additional notifications/);
  assert.equal(harness.button.disabled, false);
  assert.equal(harness.button.dataset.cursorId, '1');
  assert.deepEqual(harness.groupsRoot.groups[0].grid.children.map((card) => card.dataset.notificationId), ['1']);

  await harness.button.click();
  assert.equal(requestCount, 2);
  assert.equal(harness.error.hidden, true);
  assert.equal(harness.groupsRoot.groups.length, 2);
  assert.equal(harness.groupsRoot.groups[1].dataset.notificationGroup, 'earlier');
  assert.equal(harness.button.hidden, true);
});

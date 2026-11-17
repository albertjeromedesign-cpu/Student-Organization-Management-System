const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('shared live search debounces combined filters and intercepts pagination', async () => {
  const documentHandlers = {};
  const formHandlers = {};
  const timers = [];
  const requests = [];
  const historyUpdates = [];
  const input = {
    name: 'keyword',
    value: 'council',
    matches: (selector) => selector === '[data-live-search-input]',
  };
  const filter = {
    name: 'status',
    value: 'active',
    dataset: { resetValue: '' },
    matches: (selector) => selector === '[data-live-search-filter]',
  };
  const badge = { hidden: true, textContent: '' };
  const trigger = { classList: { toggle(_name, enabled) { this.active = enabled; } } };
  const controls = {
    querySelectorAll(selector) {
      return selector === '[data-live-search-filter]' ? [filter] : [];
    },
    querySelector(selector) {
      if (selector === '[data-live-search-filter-count]') return badge;
      if (selector === '.system-search-filter__trigger') return trigger;
      return null;
    },
  };
  let currentTarget = {
    setAttribute() {},
    removeAttribute() {},
    contains: () => true,
    replaceWith(replacement) { currentTarget = replacement; },
  };
  const form = {
    action: 'https://example.test/organizations/7/members',
    dataset: { liveSearchTarget: '#results' },
    addEventListener(type, callback) {
      formHandlers[type] = callback;
    },
    querySelectorAll(selector) {
      if (selector === '[data-live-search-input]') return [input];
      if (selector === '[data-live-search-filter]') return [filter];
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-adaptive-page-size-input]') return { value: '12' };
      if (selector === '[data-live-search-status]') return { textContent: '' };
      return null;
    },
  };
  const document = {
    addEventListener(type, callback) {
      (documentHandlers[type] ||= []).push(callback);
      if (type === 'DOMContentLoaded') callback();
    },
    querySelectorAll(selector) {
      if (selector === '[data-live-search-form]') return [form];
      if (selector === '[data-system-search-controls]') return [controls];
      return [];
    },
    querySelector(selector) {
      return selector === '#results' ? currentTarget : null;
    },
    dispatchEvent() {},
  };
  const window = {
    location: { href: form.action },
    setTimeout(callback, delay) {
      timers.push({ callback, delay });
      return timers.length;
    },
    addEventListener() {},
    history: {
      replaceState(_state, _title, url) { historyUpdates.push({ type: 'replace', url }); },
      pushState(_state, _title, url) { historyUpdates.push({ type: 'push', url }); },
    },
  };
  class FormDataMock {
    forEach(callback) {
      callback(input.value, input.name);
      callback(filter.value, filter.name);
    }
  }
  class DOMParserMock {
    parseFromString() {
      return {
        querySelector: () => ({
          setAttribute() {},
          removeAttribute() {},
          contains: () => true,
          replaceWith(replacement) { currentTarget = replacement; },
        }),
      };
    }
  }
  const context = {
    AbortController,
    CustomEvent: class CustomEvent {},
    DOMParser: DOMParserMock,
    FormData: FormDataMock,
    URL,
    document,
    window,
    clearTimeout() {},
    console,
    fetch: async (url) => {
      requests.push(new URL(url));
      return { ok: true, text: async () => '<html><div id="results"></div></html>' };
    },
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-search.js'), 'utf8'),
    context
  );

  formHandlers.input({ target: input });
  assert.equal(timers.at(-1).delay, 300);
  await timers.at(-1).callback();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get('keyword'), 'council');
  assert.equal(requests[0].searchParams.get('status'), 'active');
  assert.equal(historyUpdates.at(-1).type, 'replace');

  const pageLink = {
    href: 'https://example.test/organizations/7/members?page=2&keyword=council&status=active',
    closest(selector) { return selector === 'a[data-live-search-page]' ? this : null; },
  };
  const clickEvent = {
    target: pageLink,
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  documentHandlers.click.forEach((handler) => handler(clickEvent));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(clickEvent.prevented, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].searchParams.get('page'), '2');
  assert.equal(requests[1].searchParams.get('pageSize'), '12');
  assert.equal(historyUpdates.at(-1).type, 'push');
});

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
  const pageSizeInput = { value: '12' };
  const input = {
    name: 'keyword',
    value: 'council',
    matches: (selector) => selector === '[data-live-search-input]',
    dispatchEvent() {
      formHandlers.input({ target: input });
    },
  };
  const filter = {
    name: 'status',
    value: 'active',
    dataset: { resetValue: '' },
    matches: (selector) => selector === '[data-live-search-filter]'
      || selector === '[data-live-search-filter], [data-live-search-sort]',
    closest: (selector) => selector === '[data-system-search-controls]' ? controls : null,
    dispatchEvent() {
      formHandlers.change({ target: filter });
    },
  };
  const sort = {
    name: 'sort',
    value: 'soonest',
    dataset: { resetValue: 'soonest' },
    matches: (selector) => selector === '[data-live-search-sort]'
      || selector === '[data-live-search-filter], [data-live-search-sort]',
    closest: (selector) => selector === '[data-system-search-controls]' ? controls : null,
    dispatchEvent() {
      formHandlers.change({ target: sort });
    },
  };
  const badge = { hidden: true, textContent: '' };
  const trigger = { classList: { toggle(_name, enabled) { this.active = enabled; } } };
  const controls = {
    querySelectorAll(selector) {
      if (selector === '[data-live-search-filter]') return [filter];
      if (selector === '[data-live-search-filter], [data-live-search-sort]') return [filter, sort];
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-live-search-input]') return input;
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
    action: 'https://example.test/organizations/7/events/19/registrations',
    dataset: { liveSearchTarget: '#results' },
    addEventListener(type, callback) {
      formHandlers[type] = callback;
    },
    querySelectorAll(selector) {
      if (selector === '[data-live-search-input]') return [input];
      if (selector === '[data-live-search-filter]') return [filter];
      if (selector === '[data-live-search-sort]') return [sort];
      if (selector === '[data-live-search-input], [data-live-search-filter], [data-live-search-sort]') return [input, filter, sort];
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-adaptive-page-size-input]') return pageSizeInput;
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
      replaceState(_state, _title, url) {
        historyUpdates.push({ type: 'replace', url });
        window.location.href = String(url);
      },
      pushState(_state, _title, url) {
        historyUpdates.push({ type: 'push', url });
        window.location.href = String(url);
      },
    },
  };
  class FormDataMock {
    forEach(callback) {
      callback(input.value, input.name);
      callback(filter.value, filter.name);
      callback(sort.value, sort.name);
      callback(pageSizeInput.value, 'pageSize');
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
    Event: class Event {},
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
  assert.equal(requests[0].searchParams.get('sort'), 'soonest');
  assert.equal(historyUpdates.at(-1).type, 'replace');

  const pageLink = {
    href: 'https://example.test/organizations/7/events/19/registrations?page=2&keyword=council&status=active',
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

  form.dataset.adaptivePaginationUrl = 'https://example.test/organizations/7/events/19/registrations?page=2&keyword=council&status=active&pageSize=12';
  let submitPrevented = false;
  formHandlers.submit({
    preventDefault() { submitPrevented = true; },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(submitPrevented, true);
  assert.equal(requests.length, 3);
  assert.equal(requests[2].searchParams.get('page'), '2');
  assert.equal(requests[2].searchParams.get('pageSize'), '12');
  assert.equal(historyUpdates.at(-1).type, 'replace');
  assert.equal(form.dataset.adaptivePaginationUrl, undefined);

  const previousLink = {
    href: 'https://example.test/organizations/7/events/19/registrations?page=1&keyword=council&status=active',
    closest(selector) { return selector === 'a[data-live-search-page]' ? this : null; },
  };
  documentHandlers.click.forEach((handler) => handler({
    target: previousLink,
    preventDefault() {},
  }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 4);
  assert.equal(requests[3].searchParams.get('page'), '1');
  assert.equal(historyUpdates.at(-1).type, 'push');

  input.value = 'updated council';
  formHandlers.input({ target: input });
  await timers.at(-1).callback();
  assert.equal(requests.length, 5);
  assert.equal(requests[4].searchParams.get('page'), null);
  assert.equal(requests[4].searchParams.get('keyword'), 'updated council');
  assert.equal(historyUpdates.at(-1).type, 'replace');

  sort.value = 'title_desc';
  formHandlers.change({ target: sort });
  assert.equal(timers.at(-1).delay, 300);
  await timers.at(-1).callback();
  assert.equal(requests.length, 6);
  assert.equal(requests[5].searchParams.get('page'), null);
  assert.equal(requests[5].searchParams.get('keyword'), 'updated council');
  assert.equal(requests[5].searchParams.get('status'), 'active');
  assert.equal(requests[5].searchParams.get('sort'), 'title_desc');
  assert.equal(historyUpdates.at(-1).type, 'replace');

  input.value = 'council';
  filter.value = 'active';
  sort.value = 'title_desc';
  const resetButton = {
    closest(selector) {
      if (selector === '[data-live-search-reset]') return this;
      if (selector === '[data-system-search-controls]') return controls;
      return null;
    },
  };
  documentHandlers.click.forEach((handler) => handler({ target: resetButton }));
  assert.equal(input.value, '');
  assert.equal(filter.value, '');
  assert.equal(sort.value, 'soonest');
  await timers.at(-1).callback();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 7);
  assert.equal(requests[6].searchParams.get('keyword'), null);
  assert.equal(requests[6].searchParams.get('status'), null);
  assert.equal(requests[6].searchParams.get('sort'), 'soonest');
});

test('filter and sort panels are mutually exclusive without changing selections', () => {
  const documentHandlers = {};
  const filter = {
    value: 'Academic',
    dataset: { resetValue: '' },
  };
  const badge = { hidden: true, textContent: '' };
  const trigger = { classList: { toggle() {} } };
  const filterDetails = {
    listeners: {},
    _open: false,
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    get open() {
      return this._open;
    },
    set open(value) {
      const changed = this._open !== value;
      this._open = value;
      if (changed) this.listeners.toggle?.();
    },
  };
  const sort = {
    value: 'title_desc',
    focused: false,
    listeners: {},
    addEventListener(type, callback) {
      this.listeners[type] = callback;
    },
    focus() {
      this.focused = true;
      this.listeners.focus?.();
    },
    blur() {
      if (!this.focused) return;
      this.focused = false;
      this.listeners.blur?.();
    },
  };
  const controls = {
    querySelectorAll(selector) {
      return selector === '[data-live-search-filter]' ? [filter] : [];
    },
    querySelector(selector) {
      if (selector === '[data-live-search-filter-count]') return badge;
      if (selector === '.system-search-filter__trigger') return trigger;
      if (selector === '.system-search-filter') return filterDetails;
      if (selector === '[data-live-search-sort]') return sort;
      return null;
    },
  };
  const document = {
    addEventListener(type, callback) {
      documentHandlers[type] = callback;
      if (type === 'DOMContentLoaded') callback();
    },
    querySelectorAll(selector) {
      return selector === '[data-system-search-controls]' ? [controls] : [];
    },
  };
  const context = {
    document,
    window: { addEventListener() {} },
  };

  vm.runInNewContext(
    fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'live-search.js'), 'utf8'),
    context
  );

  filterDetails.open = true;
  assert.equal(filterDetails.open, true);

  sort.focus();
  assert.equal(filterDetails.open, false);
  assert.equal(sort.focused, true);

  filterDetails.open = true;
  assert.equal(filterDetails.open, true);
  assert.equal(sort.focused, false);

  filterDetails.open = false;
  assert.equal(filterDetails.open, false);
  assert.equal(filter.value, 'Academic');
  assert.equal(sort.value, 'title_desc');
});

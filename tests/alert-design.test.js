const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const flashPartial = path.join(root, 'views', 'partials', 'flash-message.ejs');
const components = fs.readFileSync(path.join(root, 'public', 'css', 'components.css'), 'utf8');
const themes = fs.readFileSync(path.join(root, 'public', 'css', 'themes.css'), 'utf8');
const eventFields = fs.readFileSync(path.join(root, 'views', 'organization', 'partials', 'event-form-fields.ejs'), 'utf8');
const eventDetails = fs.readFileSync(path.join(root, 'views', 'organization', 'event-detail.ejs'), 'utf8');
const minutesView = fs.readFileSync(path.join(root, 'views', 'organization', 'minutes.ejs'), 'utf8');
const minutesFormView = fs.readFileSync(path.join(root, 'views', 'organization', 'minutes-form.ejs'), 'utf8');
const dismissScript = fs.readFileSync(path.join(root, 'public', 'js', 'alert-dismiss.js'), 'utf8');
const profileGuidance = fs.readFileSync(path.join(root, 'views', 'student', 'profile.ejs'), 'utf8');
const organizationGuidance = fs.readFileSync(path.join(root, 'views', 'student', 'organization-detail.ejs'), 'utf8');

function createAlertElement(classNames, { dismissible = false, hidden = false, connected = true } = {}) {
  const classes = new Set(classNames.split(/\s+/).filter(Boolean));
  const attributes = new Set(dismissible ? ['data-dismissible-alert'] : []);
  const children = [];
  let dismissButton = null;
  const element = {
    nodeType: 1,
    classList: { contains: (name) => classes.has(name) },
    hidden,
    isConnected: connected,
    matches(selector) {
      return selector.split(',').some((part) => {
        const match = part.trim();
        return (match === '.flash' && classes.has('flash'))
          || (match === '[data-dismissible-alert]' && attributes.has('data-dismissible-alert'));
      });
    },
    hasAttribute: (name) => attributes.has(name),
    querySelector(selector) {
      if (selector === '[data-alert-dismiss]') return dismissButton;
      if (selector === '[data-alert-dismiss-generated]') {
        return dismissButton && dismissButton.attributes.has('data-alert-dismiss-generated')
          ? dismissButton
          : null;
      }
      return null;
    },
    querySelectorAll(selector) {
      return children.filter((child) => child.matches && child.matches(selector));
    },
    appendChild(child) {
      children.push(child);
      if (child.attributes.has('data-alert-dismiss')) dismissButton = child;
      return child;
    },
    contains(target) {
      return target === element || children.includes(target);
    },
  };
  return element;
}

function createDismissHarness(initialElements = []) {
  const listeners = {};
  const timeoutCalls = new Map();
  const clearedTimers = [];
  let nextTimerId = 1;
  let observer;
  const document = {
    activeElement: null,
    documentElement: {},
    addEventListener(type, listener) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(listener);
    },
    querySelectorAll(selector) {
      return initialElements.filter((element) => element.matches(selector));
    },
    createElement(tagName) {
      const attributes = new Map();
      const children = [];
      return {
        nodeType: 1,
        tagName,
        attributes,
        children,
        setAttribute(name, value) {
          attributes.set(name, value);
        },
        appendChild(child) {
          children.push(child);
          return child;
        },
        remove() {
          this.removed = true;
        },
        closest(selector) {
          if (selector === '[data-alert-dismiss]' && attributes.has('data-alert-dismiss')) return this;
          return initialElements.find((element) => element.matches(selector) && element.contains(this)) || null;
        },
      };
    },
  };
  const window = {
    setTimeout(callback, delay) {
      const id = nextTimerId++;
      timeoutCalls.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      clearedTimers.push(id);
    },
  };
  function TestMutationObserver(callback) {
    observer = { callback, observe() {} };
    return observer;
  }

  const scriptContext = {
    document,
    MutationObserver: TestMutationObserver,
    window,
  };
  vm.runInNewContext(dismissScript, scriptContext);

  return {
    clearedTimers,
    document,
    listeners,
    loadAgain: () => vm.runInNewContext(dismissScript, scriptContext),
    observer,
    timeoutCalls,
    window,
  };
}

test('flash severity maps to its icon and non-conflicting live-region semantics', async () => {
  const cases = [
    ['success', 'status', /<path d="m8 12 2\.5 2\.5L16 9"/],
    ['error', 'alert', /<path d="M12 8v5m0 3h\.01"/],
    ['warning', 'status', /<path d="M10\.3 4\.3/],
    ['info', 'status', /<path d="M12 11v5m0-8h\.01"/],
  ];

  for (const [severity, role, iconShape] of cases) {
    const html = await ejs.renderFile(flashPartial, {
      flash: { type: severity, message: 'Alert text.' },
    });
    assert.match(html, new RegExp(`class="flash flash--${severity}"`));
    assert.match(html, new RegExp(`role="${role}"`));
    assert.match(html, new RegExp(`class="nav-icon alert-icon alert-icon--${severity}"`));
    assert.match(html, new RegExp(`data-alert-icon="${severity}"`));
    assert.match(html, iconShape);
    assert.match(html, /aria-hidden="true"/);
    assert.doesNotMatch(html, /aria-live=/);
    assert.match(html, /data-dismissible-alert/);
    assert.match(html, new RegExp(`aria-label="Dismiss ${severity} message"`));
    assert.match(html, /<button class="alert-dismiss" type="button" data-alert-dismiss/);
  }
});

test('alert variants share severity tokens and explicit dark-theme styles', () => {
  assert.match(components, /\.alert-dismiss:focus-visible\s*\{[^}]*outline:/);
  assert.match(components, /\.alert-dismiss\s*\{[^}]*min-width:\s*28px;[^}]*min-height:\s*28px;/);
  for (const [severity, formClass, token, surface, textColor] of [
    ['success', 'success', '--color-success', '--color-success-surface', '--color-success-text'],
    ['error', 'danger', '--color-danger', '--color-danger-surface', '--color-danger-text'],
    ['warning', 'warning', '--color-warning', '--color-warning-surface', '--color-warning-text'],
    ['info', 'info', '--color-brand', '--color-brand-soft', '--color-text'],
  ]) {
    const flashSelector = severity === 'error' ? 'flash--error' : `flash--${severity}`;
    assert.match(
      components,
      new RegExp(`\\.${flashSelector},\\s*\\.form-alert--${formClass}\\s*\\{[^}]*background:\\s*var\\(${surface}\\);[^}]*color:\\s*var\\(${textColor}\\);`),
    );
    assert.match(
      themes,
      new RegExp(`html\\[data-theme="dark"\\] \\.${flashSelector},\\s*html\\[data-theme="dark"\\] \\.form-alert--${formClass}`),
    );
  }
  assert.match(themes, /--color-warning-surface:\s*#403923;/);
  assert.match(themes, /--color-danger-surface:\s*#482d33;/);
  assert.match(themes, /--color-brand-soft:\s*#172554;/);
  assert.match(themes, /--color-success-surface:\s*rgb\(114 201 155 \/ 14%\);/);
});

test('inline field validation and permanent event status badges remain separate', () => {
  assert.match(eventFields, /<span class="form-error"><%= errors\.title %><\/span>/);
  assert.match(eventFields, /errors\.approvedEventDocument/);
  assert.match(eventDetails, /<span class="pill pill--success">Published<\/span>/);
  assert.match(eventDetails, /<span class="pill">Draft<\/span>/);
  assert.match(eventDetails, /<span class="pill pill--danger">Cancelled<\/span>/);
  assert.match(minutesFormView, /errors\.title/);
  assert.match(minutesFormView, /errors\.meetingDate/);
  assert.match(minutesFormView, /errors\.minutesDocument/);
  assert.doesNotMatch(minutesView, /locals\.flash/);
  assert.doesNotMatch(minutesFormView, /locals\.flash/);
  assert.doesNotMatch(minutesFormView, /data-dismissible-alert|data-alert-dismiss/);
  assert.doesNotMatch(eventDetails, /data-alert-dismiss/);
  assert.doesNotMatch(profileGuidance, /data-dismissible-alert|data-alert-dismiss/);
  assert.doesNotMatch(organizationGuidance, /data-dismissible-alert|data-alert-dismiss/);
});

test('meeting field validation stays beside each field with alert semantics', async () => {
  const html = await ejs.renderFile(path.join(root, 'views', 'organization', 'minutes-form.ejs'), {
    organization: { id: 8, name: 'Test Organization' },
    csrfToken: 'test-token',
    values: { title: '', meetingDate: '' },
    errors: {
      title: 'Enter a meeting title.',
      meetingDate: 'Enter a valid meeting date.',
      minutesDocument: 'Choose a PDF or DOCX file.',
    },
    maxFileBytes: 10485760,
  });

  for (const [fieldId, message] of [
    ['minutes-title', 'Enter a meeting title.'],
    ['minutes-date', 'Enter a valid meeting date.'],
    ['minutes-document', 'Choose a PDF or DOCX file.'],
  ]) {
    const fieldIndex = html.indexOf(`id="${fieldId}"`);
    const errorIndex = html.indexOf(message);
    const alertIndex = html.indexOf('class="form-alert form-alert--danger" role="alert"', fieldIndex);
    assert.ok(fieldIndex >= 0 && errorIndex > fieldIndex);
    assert.ok(alertIndex > fieldIndex && alertIndex < errorIndex);
  }
  assert.equal((html.match(/data-alert-icon="error"/g) || []).length, 3);
});

test('client-generated alerts clone a hidden icon from the shared severity library', () => {
  const icon = { cloneNode: () => ({ cloned: true }) };
  const template = { content: { firstElementChild: icon } };
  const window = {};
  const context = {
    document: {
      querySelector: (selector) => selector === '[data-alert-icon-template="error"]' ? template : null,
    },
    window,
  };
  const script = fs.readFileSync(path.join(root, 'public', 'js', 'alert-icons.js'), 'utf8');
  vm.runInNewContext(script, context);

  let inserted;
  const alert = {
    querySelector: () => null,
    insertBefore: (node) => { inserted = node; },
  };
  window.OrbitAlertIcons.ensure(alert, 'error');
  assert.deepEqual(inserted, { cloned: true });
});

test('success alerts auto-hide after five seconds while other severities remain visible', () => {
  const alerts = ['success', 'error', 'warning', 'info']
    .map((severity) => createAlertElement(`flash flash--${severity}`));
  const harness = createDismissHarness(alerts);
  const successTimer = Array.from(harness.timeoutCalls.entries())
    .find(([, timer]) => timer.delay === 5000);

  assert.ok(successTimer);
  successTimer[1].callback();
  assert.equal(alerts[0].hidden, true);
  assert.deepEqual(alerts.slice(1).map((alert) => alert.hidden), [false, false, false]);
  assert.deepEqual(
    Array.from(harness.timeoutCalls.values()).map((timer) => timer.delay),
    [5000],
  );
});

test('dismiss buttons work for alert severities but leave field errors and status badges alone', () => {
  const alerts = ['success', 'error', 'warning', 'info']
    .map((severity) => createAlertElement(`flash flash--${severity}`));
  const pageAlert = createAlertElement('form-alert form-alert--danger', { dismissible: true });
  const fieldError = createAlertElement('form-alert form-alert--danger');
  const statusBadge = createAlertElement('status-badge status-badge--active');
  const harness = createDismissHarness([...alerts, pageAlert, fieldError, statusBadge]);

  for (const [index, alert] of [...alerts, pageAlert].entries()) {
    const button = alert.querySelector('[data-alert-dismiss]');
    assert.ok(button);
    assert.equal(button.type, 'button');
    assert.match(button.attributes.get('aria-label'), /^Dismiss (success|error|warning|info) message$/);
    let prevented = false;
    harness.listeners.click[0]({
      target: button,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.equal(alert.hidden, true, `dismissible alert ${index} should be hidden`);
  }

  assert.equal(fieldError.querySelector('[data-alert-dismiss]'), null);
  assert.equal(statusBadge.querySelector('[data-alert-dismiss]'), null);
  assert.equal(fieldError.hidden, false);
  assert.equal(statusBadge.hidden, false);
  assert.deepEqual(harness.clearedTimers, [1]);
});

test('dynamic alerts are enhanced once and removed success timers are safely cleared', () => {
  const harness = createDismissHarness();
  const alert = createAlertElement('flash flash--success');
  harness.loadAgain();
  assert.equal(harness.listeners.click.length, 1);

  harness.observer.callback([{
    type: 'childList',
    addedNodes: [alert],
    removedNodes: [],
  }]);
  const button = alert.querySelector('[data-alert-dismiss]');
  assert.ok(button);
  assert.equal(harness.timeoutCalls.size, 1);
  harness.observer.callback([{
    type: 'childList',
    addedNodes: [alert],
    removedNodes: [],
  }]);
  assert.equal(alert.querySelector('[data-alert-dismiss]'), button);
  assert.equal(harness.timeoutCalls.size, 1);
  const [timerId, timer] = Array.from(harness.timeoutCalls.entries())[0];

  alert.isConnected = false;
  harness.observer.callback([{
    type: 'childList',
    addedNodes: [],
    removedNodes: [alert],
  }]);
  assert.deepEqual(harness.clearedTimers, [timerId]);
  assert.doesNotThrow(() => timer.callback());
  assert.equal(alert.hidden, false);
});

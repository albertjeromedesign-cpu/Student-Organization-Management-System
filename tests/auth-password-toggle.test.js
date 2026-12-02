const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');

const authViews = path.join(__dirname, '..', 'views', 'pages', 'auth');

async function renderLogin() {
  return ejs.renderFile(path.join(authViews, 'login.ejs'), {
    errors: {},
    values: {},
    returnTo: '',
    csrfToken: 'token',
  });
}

async function renderRegister() {
  return ejs.renderFile(path.join(authViews, 'register.ejs'), {
    errors: {},
    values: {},
    googleRegistration: false,
    collegeDepartments: [],
    csrfToken: 'token',
  });
}

function getToggleMarkup(html, inputId) {
  const escapedId = inputId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(
    `<button\\b(?=[^>]*data-password-toggle)(?=[^>]*aria-controls="${escapedId}")[^>]*>[\\s\\S]*?<\\/button>`
  ));
  assert.ok(match, `Expected password toggle for ${inputId}`);
  return match[0];
}

function getInputMarkup(html, inputId) {
  const escapedId = inputId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = html.match(new RegExp(`<input\\b(?=[^>]*\\bid="${escapedId}")[^>]*>`));
  assert.ok(match, `Expected password input ${inputId}`);
  return match[0];
}

test('sign in and registration render one eye-off icon per hidden password input', async () => {
  const loginHtml = await renderLogin();
  const registerHtml = await renderRegister();

  for (const [html, inputId] of [
    [loginHtml, 'login-password'],
    [registerHtml, 'password'],
    [registerHtml, 'confirmPassword'],
  ]) {
    assert.match(getInputMarkup(html, inputId), /type="password"/);
    assert.match(getInputMarkup(html, inputId), /required/);
  }

  for (const [html, inputId] of [
    [loginHtml, 'login-password'],
    [registerHtml, 'password'],
    [registerHtml, 'confirmPassword'],
  ]) {
    const markup = getToggleMarkup(html, inputId);
    assert.match(markup, /type="button"/);
    assert.match(markup, /aria-label="Show password"/);
    assert.match(markup, /aria-pressed="false"/);
    assert.equal((markup.match(/<svg\b/g) || []).length, 1);
    assert.match(markup, /data-password-icon(?:\s|>)/);
    assert.match(markup, /data-password-icon-path d="M3 3l18 18/);
  }
  assert.equal((registerHtml.match(/data-password-toggle\b/g) || []).length, 2);
});

test('password visibility changes the same icon independently without changing values or mouse focus', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth-form.js'), 'utf8');
  const inputs = new Map([
    ['login-password', { type: 'password', value: 'login-secret' }],
    ['password', { type: 'password', value: 'register-secret' }],
    ['confirmPassword', { type: 'password', value: 'confirm-secret' }],
  ]);
  const toggles = [];

  function makeToggle(inputId) {
    const attributes = new Map([
      ['aria-controls', inputId],
      ['aria-label', 'Show password'],
      ['aria-pressed', 'false'],
    ]);
    const listeners = new Map();
    const iconPath = {
      attributes: new Map([['d', 'M3 3l18 18 initial eye-off path']]),
      setAttribute(name, value) {
        this.attributes.set(name, value);
      },
    };
    const toggle = {
      addEventListener(type, handler) {
        listeners.set(type, handler);
      },
      getAttribute(name) {
        return attributes.get(name);
      },
      setAttribute(name, value) {
        attributes.set(name, value);
      },
      querySelector(selector) {
        if (selector === '[data-password-icon-path]') return iconPath;
        return null;
      },
      fire(type, event) {
        const handler = listeners.get(type);
        if (handler) handler(event || {});
      },
      attributes,
      iconPath,
    };
    toggles.push(toggle);
    return toggle;
  }

  const loginToggle = makeToggle('login-password');
  const registrationToggle = makeToggle('password');
  const confirmationToggle = makeToggle('confirmPassword');
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-password-toggle]') return toggles;
      return [];
    },
    getElementById(id) {
      return inputs.get(id) || null;
    },
  };

  vm.runInNewContext(script, { document, window: {} });

  const loginInput = inputs.get('login-password');
  const registrationInput = inputs.get('password');
  const confirmationInput = inputs.get('confirmPassword');
  const loginIconPath = loginToggle.iconPath;
  assert.match(loginIconPath.attributes.get('d'), /^M3 3l18 18/);
  let mouseFocusPrevented = false;
  loginToggle.fire('pointerdown', {
    pointerType: 'mouse',
    preventDefault() {
      mouseFocusPrevented = true;
    },
  });
  assert.equal(mouseFocusPrevented, true);
  let touchFocusPrevented = false;
  loginToggle.fire('pointerdown', {
    pointerType: 'touch',
    preventDefault() {
      touchFocusPrevented = true;
    },
  });
  assert.equal(touchFocusPrevented, false);

  loginToggle.fire('click');
  assert.equal(loginInput.type, 'text');
  assert.equal(loginInput.value, 'login-secret');
  assert.equal(loginToggle.attributes.get('aria-label'), 'Hide password');
  assert.equal(loginToggle.attributes.get('aria-pressed'), 'true');
  const visibleEyePath = loginIconPath.attributes.get('d');
  assert.notEqual(visibleEyePath, 'M3 3l18 18');
  assert.match(loginIconPath.attributes.get('d'), /^M2 12/);
  assert.strictEqual(loginToggle.iconPath, loginIconPath);
  assert.equal(registrationInput.type, 'password');
  assert.equal(confirmationInput.type, 'password');

  loginToggle.fire('click');
  assert.equal(loginInput.type, 'password');
  assert.equal(loginInput.value, 'login-secret');
  assert.equal(loginToggle.attributes.get('aria-label'), 'Show password');
  assert.notEqual(loginIconPath.attributes.get('d'), visibleEyePath);
  assert.match(loginIconPath.attributes.get('d'), /^M3 3l18 18/);

  registrationToggle.fire('click');
  assert.equal(registrationInput.type, 'text');
  assert.equal(confirmationInput.type, 'password');
  confirmationToggle.fire('click');
  assert.equal(confirmationInput.type, 'text');
  assert.equal(registrationInput.value, 'register-secret');
  assert.equal(confirmationInput.value, 'confirm-secret');
});

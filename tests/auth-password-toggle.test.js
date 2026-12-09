const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');

const authViews = path.join(__dirname, '..', 'views', 'pages', 'auth');
const settingsPasswordView = path.join(__dirname, '..', 'views', 'pages', 'settings', 'password-security.ejs');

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

async function renderPasswordSettings() {
  return ejs.renderFile(settingsPasswordView, { csrfToken: 'token' });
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

test('sign in, registration, and password settings render one eye-off icon per hidden password input', async () => {
  const loginHtml = await renderLogin();
  const registerHtml = await renderRegister();
  const settingsHtml = await renderPasswordSettings();

  for (const [html, inputId] of [
    [loginHtml, 'login-password'],
    [registerHtml, 'password'],
    [registerHtml, 'confirmPassword'],
    [settingsHtml, 'currentPassword'],
    [settingsHtml, 'newPassword'],
    [settingsHtml, 'confirmNewPassword'],
  ]) {
    assert.match(getInputMarkup(html, inputId), /type="password"/);
    assert.match(getInputMarkup(html, inputId), /required/);
  }

  for (const [html, inputId] of [
    [loginHtml, 'login-password'],
    [registerHtml, 'password'],
    [registerHtml, 'confirmPassword'],
    [settingsHtml, 'currentPassword'],
    [settingsHtml, 'newPassword'],
    [settingsHtml, 'confirmNewPassword'],
  ]) {
    const markup = getToggleMarkup(html, inputId);
    assert.match(markup, /type="button"/);
    assert.match(markup, /aria-label="Show password"/);
    assert.match(markup, /aria-pressed="false"/);
    assert.equal((markup.match(/<i\b/g) || []).length, 1);
    assert.match(markup, /data-password-icon(?:\s|>)/);
    assert.match(markup, /data-lucide="eye-off"/);
  }
  assert.equal((registerHtml.match(/data-password-toggle\b/g) || []).length, 2);
  assert.equal((settingsHtml.match(/data-password-toggle\b/g) || []).length, 3);
});

test('password visibility changes the same icon independently without changing values or mouse focus', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth-form.js'), 'utf8');
  const inputs = new Map([
    ['login-password', { type: 'password', value: 'login-secret' }],
    ['password', { type: 'password', value: 'register-secret' }],
    ['confirmPassword', { type: 'password', value: 'confirm-secret' }],
    ['currentPassword', { type: 'password', value: 'current-secret' }],
    ['newPassword', { type: 'password', value: 'new-secret' }],
    ['confirmNewPassword', { type: 'password', value: 'confirm-new-secret' }],
  ]);
  const toggles = [];
  const replacements = [];

  function makeToggle(inputId) {
    const attributes = new Map([
      ['aria-controls', inputId],
      ['aria-label', 'Show password'],
      ['aria-pressed', 'false'],
    ]);
    const listeners = new Map();
    const icon = { name: 'eye-off' };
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
        if (selector === '[data-password-icon]') return icon;
        return null;
      },
      fire(type, event) {
        const handler = listeners.get(type);
        if (handler) handler(event || {});
      },
      attributes,
      icon,
    };
    toggles.push(toggle);
    return toggle;
  }

  const loginToggle = makeToggle('login-password');
  const registrationToggle = makeToggle('password');
  const confirmationToggle = makeToggle('confirmPassword');
  const currentPasswordToggle = makeToggle('currentPassword');
  const newPasswordToggle = makeToggle('newPassword');
  const confirmNewPasswordToggle = makeToggle('confirmNewPassword');
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-password-toggle]') return toggles;
      return [];
    },
    getElementById(id) {
      return inputs.get(id) || null;
    },
  };

  vm.runInNewContext(script, {
    document,
    window: {
      OrbitLucideIcons: {
        replace(icon, name) {
          icon.name = name;
          replacements.push(name);
        },
      },
    },
  });

  const loginInput = inputs.get('login-password');
  const registrationInput = inputs.get('password');
  const confirmationInput = inputs.get('confirmPassword');
  const loginIcon = loginToggle.icon;
  assert.equal(loginIcon.name, 'eye-off');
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
  assert.equal(loginIcon.name, 'eye');
  assert.equal(registrationInput.type, 'password');
  assert.equal(confirmationInput.type, 'password');

  loginToggle.fire('click');
  assert.equal(loginInput.type, 'password');
  assert.equal(loginInput.value, 'login-secret');
  assert.equal(loginToggle.attributes.get('aria-label'), 'Show password');
  assert.equal(loginIcon.name, 'eye-off');

  registrationToggle.fire('click');
  assert.equal(registrationInput.type, 'text');
  assert.equal(confirmationInput.type, 'password');
  confirmationToggle.fire('click');
  assert.equal(confirmationInput.type, 'text');
  assert.equal(registrationInput.value, 'register-secret');
  assert.equal(confirmationInput.value, 'confirm-secret');
  currentPasswordToggle.fire('click');
  newPasswordToggle.fire('click');
  confirmNewPasswordToggle.fire('click');
  assert.equal(inputs.get('currentPassword').type, 'text');
  assert.equal(inputs.get('newPassword').type, 'text');
  assert.equal(inputs.get('confirmNewPassword').type, 'text');
  assert.deepEqual(replacements, ['eye', 'eye-off', 'eye', 'eye', 'eye', 'eye', 'eye']);
});

test('registration composes the fixed CSPC domain on input, clear, and submit', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'auth-form.js'), 'utf8');
  const prefixListeners = new Map();
  const formListeners = new Map();
  const prefixInput = {
    value: 'jamie',
    dataset: { emailDomain: 'my.cspc.edu.ph' },
    closest() { return form; },
    addEventListener(type, handler) {
      prefixListeners.set(type, handler);
    },
  };
  const completeEmail = { value: '' };
  const form = {
    querySelector(selector) {
      return selector === '[data-complete-email]' ? completeEmail : null;
    },
    addEventListener(type, handler) {
      formListeners.set(type, handler);
    },
  };
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-email-prefix]') return [prefixInput];
      return [];
    },
  };

  vm.runInNewContext(script, { document, window: {} });
  assert.equal(completeEmail.value, 'jamie@my.cspc.edu.ph');

  prefixInput.value = '';
  prefixListeners.get('input')();
  assert.equal(completeEmail.value, '');

  prefixInput.value = 'jamie.student';
  prefixListeners.get('input')();
  assert.equal(completeEmail.value, 'jamie.student@my.cspc.edu.ph');

  prefixInput.value = 'updated.prefix';
  formListeners.get('submit')();
  assert.equal(completeEmail.value, 'updated.prefix@my.cspc.edu.ph');
});

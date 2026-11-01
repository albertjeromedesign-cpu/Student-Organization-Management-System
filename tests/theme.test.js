const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const root = path.join(__dirname, '..');
const initScript = fs.readFileSync(path.join(root, 'public', 'js', 'theme-init.js'), 'utf8');
const runtimeScript = fs.readFileSync(path.join(root, 'public', 'js', 'theme.js'), 'utf8');

function createThemeEnvironment({ preference, systemDark = false, storage = new Map(), storageBlocked = false } = {}) {
  const attributes = new Map();
  const rootElement = {
    style: {},
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    getAttribute(name) {
      return attributes.get(name) || null;
    },
  };
  const themeColor = { content: '#ffffff' };
  const listeners = new Map();
  const mediaListeners = new Map();
  const buttons = ['light', 'dark', 'system'].map((value) => {
    const buttonListeners = new Map();
    const buttonAttributes = new Map([['data-theme-choice', value]]);
    return {
      value,
      addEventListener(name, callback) {
        buttonListeners.set(name, callback);
      },
      getAttribute(name) {
        return buttonAttributes.get(name) || null;
      },
      setAttribute(name, value) {
        buttonAttributes.set(name, value);
      },
      click() {
        buttonListeners.get('click')?.();
      },
      get pressed() {
        return buttonAttributes.get('aria-pressed');
      },
    };
  });
  const media = {
    matches: systemDark,
    addEventListener(name, callback) {
      mediaListeners.set(name, callback);
    },
    change(matches) {
      this.matches = matches;
      mediaListeners.get('change')?.({ matches });
    },
  };
  const warnings = [];
  const window = {
    localStorage: {
      getItem(key) {
        if (storageBlocked) throw new Error('Storage unavailable');
        return storage.get(key) || null;
      },
      setItem(key, value) {
        if (storageBlocked) throw new Error('Storage unavailable');
        storage.set(key, value);
      },
    },
    matchMedia() {
      return media;
    },
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
  };
  const document = {
    documentElement: rootElement,
    querySelector(selector) {
      return selector === 'meta[name="theme-color"]' ? themeColor : null;
    },
    querySelectorAll(selector) {
      return selector === '[data-theme-choice]' ? buttons : [];
    },
  };
  const context = {
    window,
    document,
    console: { warn: (...args) => warnings.push(args) },
  };

  if (preference) storage.set('cspc-orbit:theme', preference);

  return {
    attributes,
    buttons,
    context,
    listeners,
    media,
    rootElement,
    storage,
    themeColor,
    warnings,
  };
}

test('early initialization uses saved preference or system appearance and synchronizes browser theme color', () => {
  const savedDark = createThemeEnvironment({ preference: 'dark', systemDark: false });
  vm.runInNewContext(initScript, savedDark.context);
  assert.equal(savedDark.attributes.get('data-theme'), 'dark');
  assert.equal(savedDark.attributes.get('data-theme-preference'), 'dark');
  assert.equal(savedDark.themeColor.content, '#09090b');

  const systemDark = createThemeEnvironment({ systemDark: true });
  vm.runInNewContext(initScript, systemDark.context);
  assert.equal(systemDark.attributes.get('data-theme'), 'dark');
  assert.equal(systemDark.attributes.get('data-theme-preference'), 'system');
  assert.equal(systemDark.themeColor.content, '#09090b');

  const systemLight = createThemeEnvironment({ systemDark: false });
  vm.runInNewContext(initScript, systemLight.context);
  assert.equal(systemLight.attributes.get('data-theme'), 'light');
  assert.equal(systemLight.themeColor.content, '#ffffff');
});

test('runtime theme choices update rendered theme state and persist across reloads', () => {
  const firstPage = createThemeEnvironment();
  vm.runInNewContext(initScript, firstPage.context);
  vm.runInNewContext(runtimeScript, firstPage.context);

  firstPage.buttons.find((button) => button.value === 'dark').click();
  assert.equal(firstPage.attributes.get('data-theme'), 'dark');
  assert.equal(firstPage.themeColor.content, '#09090b');
  assert.equal(firstPage.storage.get('cspc-orbit:theme'), 'dark');
  assert.deepEqual(firstPage.buttons.map((button) => button.pressed), ['false', 'true', 'false']);

  firstPage.buttons.find((button) => button.value === 'light').click();
  assert.equal(firstPage.attributes.get('data-theme'), 'light');
  assert.equal(firstPage.themeColor.content, '#ffffff');

  const reloadedPage = createThemeEnvironment({ storage: firstPage.storage });
  vm.runInNewContext(initScript, reloadedPage.context);
  vm.runInNewContext(runtimeScript, reloadedPage.context);
  assert.equal(reloadedPage.attributes.get('data-theme'), 'light');
  assert.equal(reloadedPage.buttons[0].pressed, 'true');
});

test('System Default follows OS changes while manual selections remain in control', () => {
  const environment = createThemeEnvironment({ systemDark: false });
  vm.runInNewContext(initScript, environment.context);
  vm.runInNewContext(runtimeScript, environment.context);

  environment.media.change(true);
  assert.equal(environment.attributes.get('data-theme'), 'dark');

  environment.buttons.find((button) => button.value === 'light').click();
  environment.media.change(false);
  assert.equal(environment.attributes.get('data-theme'), 'light');
  assert.equal(environment.attributes.get('data-theme-preference'), 'light');

  environment.buttons.find((button) => button.value === 'system').click();
  assert.equal(environment.attributes.get('data-theme'), 'light');
  environment.media.change(true);
  assert.equal(environment.attributes.get('data-theme'), 'dark');
});

test('theme styles use the CSPC blue palette in both themes', () => {
  const variables = fs.readFileSync(path.join(root, 'public', 'css', 'variables.css'), 'utf8');
  const themeCss = fs.readFileSync(path.join(root, 'public', 'css', 'themes.css'), 'utf8');
  assert.match(themeCss, /html\[data-theme="light"\]\s*\{\s*color-scheme:\s*light;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{\s*color-scheme:\s*dark;/);
  assert.match(variables, /--color-brand:\s*#2457c5;/);
  assert.match(variables, /--color-secondary:\s*#2563eb;/);
  assert.match(variables, /--color-accent:\s*#3b82f6;/);
  assert.match(variables, /--color-brand-soft:\s*#eaf1ff;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{[^}]*--color-page:\s*#09090b;[^}]*--color-surface:\s*#18181b;[^}]*--color-text:\s*#fafafa;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{[^}]*--color-brand:\s*#60a5fa;[^}]*--color-brand-soft:\s*#172554;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{[^}]*--color-secondary:\s*#2563EB;[^}]*--color-accent:\s*#3B82F6;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{[^}]*--color-border:\s*#303036;/);
  assert.match(themeCss, /html\[data-theme="dark"\]\s*\{[^}]*--color-control-surface:\s*#121a24;[^}]*--color-control-border:\s*#718096;/);
  assert.match(themeCss, /--magic-accent:\s*var\(--color-brand\);/);
});

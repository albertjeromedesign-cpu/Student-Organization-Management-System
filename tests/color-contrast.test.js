const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const cssDirectory = path.join(__dirname, '..', 'public', 'css');
const variablesCss = fs.readFileSync(path.join(cssDirectory, 'variables.css'), 'utf8');
const themesCss = fs.readFileSync(path.join(cssDirectory, 'themes.css'), 'utf8');

function declarations(source, selector) {
  const block = source.match(new RegExp(`${selector}\\s*\\{([^}]+)\\}`));
  assert.ok(block, `Expected CSS block for ${selector}`);

  return Object.fromEntries(
    [...block[1].matchAll(/(--[\w-]+):\s*([^;]+);/gi)]
      .map(([, name, value]) => [name, value]),
  );
}

function resolveColor(theme, name) {
  const value = theme[name];
  assert.ok(value, `Expected ${name} to be defined`);
  const reference = value.match(/^var\((--[\w-]+)\)$/);
  return reference ? resolveColor(theme, reference[1]) : value;
}

function hexToRgb(hex) {
  assert.match(hex, /^#[\da-f]{3,6}$/i, `Expected a hex color, received ${hex}`);
  const value = hex.slice(1);
  const expanded = value.length === 3 ? [...value].map((digit) => digit + digit).join('') : value;

  return [0, 2, 4].map((offset) => Number.parseInt(expanded.slice(offset, offset + 2), 16));
}

function luminance(hex) {
  const channels = hexToRgb(hex).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });

  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrastRatio(first, second) {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

const light = declarations(variablesCss, ':root');
const dark = declarations(themesCss, 'html\\[data-theme="dark"\\]');
const systemDark = declarations(
  themesCss,
  '@media\\s*\\(prefers-color-scheme:\\s*dark\\)\\s*\\{\\s*html:not\\(\\[data-theme\\]\\)',
);

function expectContrast(theme, foreground, background, minimum, label) {
  const ratio = contrastRatio(
    resolveColor(theme, foreground),
    resolveColor(theme, background),
  );
  assert.ok(
    ratio >= minimum,
    `${label}: ${foreground} on ${background} is ${ratio.toFixed(2)}:1 (needs ${minimum}:1)`,
  );
}

for (const [name, theme] of Object.entries({ light, dark, systemDark })) {
  test(`${name} theme meets core text and interactive contrast targets`, () => {
    expectContrast(theme, '--color-text', '--color-page', 4.5, 'Primary text');
    expectContrast(theme, '--color-text-muted', '--color-surface-secondary', 4.5, 'Muted text');
    expectContrast(theme, '--color-text-subtle', '--color-surface-secondary', 4.5, 'Subtle text');
    expectContrast(theme, '--color-text-on-primary', '--color-action-primary', 4.5, 'Primary button label');
    expectContrast(theme, '--color-text-on-dark', '--color-action-primary-hover', 4.5, 'Primary button hover label');
    expectContrast(theme, '--color-disabled-text', '--color-disabled-surface', 4.5, 'Disabled label');
    expectContrast(theme, '--color-brand', '--color-page', 4.5, 'Brand text and links');
    expectContrast(theme, '--color-danger', '--color-page', 4.5, 'Danger text');
    expectContrast(theme, '--color-success', '--color-page', 4.5, 'Success text');
    expectContrast(theme, '--color-warning', '--color-page', 4.5, 'Warning text');
    expectContrast(theme, '--color-brand-focus', '--color-page', 3, 'Focus indicator');
    expectContrast(theme, '--color-border-strong', '--color-surface', 3, 'Strong control border');
  });
}

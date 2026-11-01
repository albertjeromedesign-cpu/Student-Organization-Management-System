const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const cssRoot = path.join(__dirname, '..', 'public', 'css');
const variables = fs.readFileSync(path.join(cssRoot, 'variables.css'), 'utf8');
const components = fs.readFileSync(path.join(cssRoot, 'components.css'), 'utf8');
const base = fs.readFileSync(path.join(cssRoot, 'base.css'), 'utf8');
const head = fs.readFileSync(path.join(__dirname, '..', 'views', 'partials', 'head.ejs'), 'utf8');

test('shared typography uses the loaded Geist font with a sans-serif fallback', () => {
  assert.match(variables, /--font-main:\s*"Geist",\s*sans-serif;/);
  assert.match(base, /font-family:\s*var\(--font-main\);/);
  assert.match(head, /fonts\.googleapis\.com\/css2\?family=Geist:wght@400;500;600;700;800&display=swap/);
});

test('shared button styles retain clear primary, secondary, danger, and keyboard-focus hierarchy', () => {
  assert.match(variables, /--color-brand:\s*#2457c5/i);
  assert.match(variables, /--color-action-primary:\s*var\(--color-brand\);/);
  assert.match(variables, /--color-brand-soft:\s*#eaf1ff/i);
  assert.match(variables, /--color-secondary:\s*#2563eb/i);
  assert.match(variables, /--color-accent:\s*#3b82f6/i);
  assert.match(components, /\.button--primary\s*\{[^}]*background:\s*var\(--color-action-primary\);[^}]*color:\s*var\(--color-text-on-primary\);/);
  assert.match(components, /\.button--secondary\s*\{[^}]*border-color:\s*var\(--color-border-strong\);[^}]*background:\s*var\(--color-surface\);[^}]*color:\s*var\(--color-text\);/);
  assert.match(components, /\.button--primary:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\s*\{[^}]*background:\s*var\(--color-action-primary-hover\);/);
  assert.match(components, /\.button--primary:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\s*\{[^}]*color:\s*var\(--color-text-on-dark\);/);
  assert.match(components, /\.button--secondary:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\s*\{[^}]*background:\s*var\(--color-brand-soft\);/);
  assert.match(components, /\.button--danger\s*\{[^}]*background:\s*var\(--color-danger-action\);/);
  assert.match(components, /\.button--danger:hover:not\(:disabled\):not\(\[aria-disabled="true"\]\)\s*\{[^}]*background:\s*var\(--color-danger-hover\);/);
  assert.match(components, /\.site-nav__link--cta\s*\{[^}]*background:\s*var\(--color-action-primary\);/);
  assert.match(base, /:focus-visible\s*\{[^}]*outline:\s*3px solid var\(--color-brand-focus\);/);
  assert.match(variables, /--radius-control:\s*12px;/);
  assert.match(components, /\.button\s*\{[^}]*border-radius:\s*var\(--radius-control\);/);
  assert.match(components, /\.form-input\s*\{[^}]*border-radius:\s*var\(--radius-control\);/);
  assert.match(components, /\.panel\s*\{[^}]*border:\s*1px solid var\(--color-border\);[^}]*border-radius:\s*var\(--radius-card\);[^}]*background:\s*var\(--color-surface\);/);
  assert.match(base, /background-color:\s*var\(--color-control-surface\);[^}]*color:\s*var\(--color-text\);/);
  assert.match(components, /\.pill--success\s*\{[^}]*border-color:\s*var\(--color-success-border\);[^}]*background:\s*var\(--color-success-surface\);[^}]*color:\s*var\(--color-success-text\);/);
  assert.match(components, /\.form-alert--danger\s*\{[^}]*border-color:\s*var\(--color-danger-border\);[^}]*background:\s*var\(--color-danger-surface\);/);
});

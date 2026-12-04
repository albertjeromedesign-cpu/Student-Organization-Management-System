const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ejs = require('ejs');
const lucide = require('lucide');
const test = require('node:test');

const root = path.join(__dirname, '..');
const viewsDirectory = path.join(root, 'views');
const iconPartial = path.join(viewsDirectory, 'partials', 'nav-icon.ejs');
const iconClient = fs.readFileSync(path.join(root, 'client', 'lucide-icons.js'), 'utf8');

function getFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return getFiles(file);
    return file.endsWith('.ejs') ? [file] : [];
  });
}

function toPascalCase(name) {
  return name.replace(/(^|-)([a-z0-9])/g, (_, separator, character) => character.toUpperCase());
}

test('all EJS and dynamically-created icons are valid and registered Lucide icons', async () => {
  assert.match(iconClient, /const iconRoot = root\?\.matches\?\./);
  const iconNames = new Set();
  for (const file of getFiles(viewsDirectory)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const line of source.split(/\r?\n/)) {
      if (!line.includes('include(') || !line.includes('nav-icon')) continue;
      for (const match of line.matchAll(/name:\s*'([^']+)'/g)) iconNames.add(match[1]);
    }
    for (const match of source.matchAll(/data-lucide="([^"]+)"/g)) {
      if (!match[1].includes('<%')) iconNames.add(match[1]);
    }
  }
  const alertIconSource = fs.readFileSync(path.join(viewsDirectory, 'partials', 'alert-icon.ejs'), 'utf8');
  for (const match of alertIconSource.matchAll(/(?:success|error|warning|info):\s*'([^']+)'/g)) {
    iconNames.add(match[1]);
  }
  for (const file of [
    path.join(root, 'client', 'lucide-icons.js'),
    path.join(root, 'public', 'js', 'adaptive-table-pagination.js'),
    path.join(root, 'public', 'js', 'auth-form.js'),
    path.join(root, 'public', 'js', 'event-collaboration.js'),
  ]) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/data-lucide['"]\s*,\s*['"]([^'"]+)['"]/g)) iconNames.add(match[1]);
    for (const replacement of source.matchAll(/OrbitLucideIcons\.replace\([^)]*\)/g)) {
      for (const match of replacement[0].matchAll(/'([a-z]+(?:-[a-z0-9]+)*)'/g)) iconNames.add(match[1]);
    }
  }

  const registry = iconClient.match(/const iconRegistry = \{([\s\S]*?)\n\};/)?.[1] || '';
  const registryNames = new Set(Array.from(registry.matchAll(/^\s+([A-Z][A-Za-z0-9]*)(?::|,)/gm), (match) => match[1]));
  const aliases = new Map();
  for (const name of iconNames) {
    const markup = await ejs.renderFile(iconPartial, { name });
    const renderedName = markup.match(/data-lucide="([^"]+)"/)?.[1];
    assert.ok(renderedName, `Icon "${name}" did not render a Lucide placeholder`);
    const exportName = toPascalCase(renderedName);
    assert.ok(lucide[exportName], `Lucide does not export "${renderedName}"`);
    assert.ok(registryNames.has(exportName), `"${renderedName}" is not registered in the client bundle`);
    aliases.set(name, renderedName);
    assert.match(markup, /aria-hidden="true"/);
  }
  assert.ok(aliases.size > 0);
});

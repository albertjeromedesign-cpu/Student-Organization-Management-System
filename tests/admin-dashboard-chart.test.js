const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class FakeElement {
  constructor(dataset = {}) {
    this.dataset = dataset;
    this.attributes = {};
    this.listeners = {};
    this.children = [];
    this.style = {};
    this.style.properties = {};
    this.style.setProperty = (name, value) => {
      this.style.properties[name] = value;
    };
    this.classes = new Set();
    this.classList = {
      toggle: (name, enabled) => enabled ? this.classes.add(name) : this.classes.delete(name),
    };
    this.textContent = '';
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  append(child) {
    this.children.push(child);
  }

  addEventListener(name, callback) {
    this.listeners[name] = callback;
  }
}

test('department chart uses assigned colors and keeps slices and legend interactive without duplicate initialization', () => {
  const root = path.join(__dirname, '..');
  const chartScript = fs.readFileSync(path.join(root, 'public', 'js', 'admin-dashboard-departments.js'), 'utf8');
  const slices = new FakeElement();
  const summary = new FakeElement();
  summary.textContent = 'Hover over or select a department.';
  const departments = [
    { name: 'College of Computer Studies', userCount: 1, percentage: 14.3 },
    { name: 'College of Arts and Sciences', userCount: 1, percentage: 14.3 },
    { name: 'College of Health Sciences', userCount: 1, percentage: 14.3 },
    { name: 'College of Tourism, Hospitality and Business Management', userCount: 1, percentage: 14.3 },
    { name: 'College of Technological and Developmental Education', userCount: 1, percentage: 14.3 },
    { name: 'College of Engineering and Architecture', userCount: 1, percentage: 14.3 },
    { name: 'Unassigned', userCount: 1, percentage: 14.3 },
  ];
  const colors = ['#E7B936', '#DC4545', '#8056B5', '#279568', '#2563EB', '#94A3B8', '#CBD5E1'];
  const legend = departments.map((department, index) => new FakeElement({ departmentLegendIndex: String(index) }));
  const svg = new FakeElement();
  const container = new FakeElement({
    departmentChart: JSON.stringify(departments),
  });
  container.querySelector = (selector) => ({
    '[data-department-pie]': svg,
    '[data-department-pie-slices]': slices,
    '[data-department-chart-summary]': summary,
  })[selector] || null;
  container.querySelectorAll = (selector) => (
    selector === '[data-department-legend-index]' ? legend : []
  );
  const document = {
    querySelectorAll: () => [container],
    createElementNS: () => new FakeElement(),
  };

  vm.runInNewContext(chartScript, { document });
  assert.equal(slices.children.length, departments.length);
  assert.equal(slices.children[0].attributes.role, 'button');
  assert.match(slices.children[0].attributes.d, /^M 100 100 L/);
  assert.deepEqual(slices.children.map((slice) => slice.attributes.fill), colors);
  assert.deepEqual(legend.map((button) => button.style.properties['--department-legend-color']), colors);

  slices.children[0].listeners.mouseenter();
  assert.equal(summary.textContent, 'College of Computer Studies: 1 users (14.3%).');
  assert.equal(summary.style.properties['--department-active-color'], colors[0]);
  assert.equal(slices.children[0].attributes.stroke, colors[0]);
  assert.equal(slices.children[0].attributes['stroke-width'], '4');
  assert.equal(legend[0].classes.has('is-active'), true);
  assert.equal(slices.children[1].style.opacity, '0.55');

  slices.children[0].listeners.click();
  assert.equal(slices.children[0].attributes['aria-pressed'], 'true');
  slices.children[0].listeners.mouseleave();
  assert.equal(summary.textContent, 'College of Computer Studies: 1 users (14.3%).');

  legend[6].listeners.click();
  assert.equal(summary.textContent, 'Unassigned: 1 users (14.3%).');
  assert.equal(summary.style.properties['--department-active-color'], colors[6]);
  assert.equal(slices.children[6].attributes['aria-pressed'], 'true');

  vm.runInNewContext(chartScript, { document });
  assert.equal(slices.children.length, departments.length);
});

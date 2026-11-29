const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const organizationRouter = require('../routes/organization-workspace.routes');
const { GLOBAL_PERMISSION_KEYS } = require('../config/permission-keys');

const root = path.join(__dirname, '..');

test('Organization Task routes, permissions, and UI assets are retired', () => {
  const taskPaths = organizationRouter.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route.path)
    .filter((routePath) => /(?:^|\/)(?:tasks|my-tasks)(?:\/|$)/.test(routePath));

  assert.deepEqual(taskPaths, []);
  assert.equal(GLOBAL_PERMISSION_KEYS.includes('organization.task_view'), false);
  assert.equal(GLOBAL_PERMISSION_KEYS.includes('organization.task_manage'), false);

  for (const relativePath of [
    'views/organization/tasks.ejs',
    'views/organization/my-tasks.ejs',
    'views/organization/partials/task-status-nav.ejs',
    'public/js/organization-task-details.js',
    'public/js/organization-task-modal.js',
  ]) {
    assert.equal(fs.existsSync(path.join(root, relativePath)), false, `${relativePath} should be removed`);
  }
});

test('historical Task database tables and migrations remain preserved', () => {
  const schema = fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8');
  const hostingerSchema = fs.readFileSync(path.join(root, 'database/hostinger-schema.sql'), 'utf8');

  for (const tableName of ['organization_tasks', 'organization_task_history', 'organization_task_attachments']) {
    assert.match(schema, new RegExp(`CREATE TABLE IF NOT EXISTS \`${tableName}\``));
    assert.match(hostingerSchema, new RegExp(`CREATE TABLE IF NOT EXISTS \`${tableName}\``));
  }

  for (const migrationName of [
    '004_organization_workspace.sql',
    '023_organization_task_events.sql',
    '024_organization_task_assigner.sql',
    '025_organization_task_verification.sql',
    '029_organization_task_completion_history.sql',
    '030_organization_task_reviewer_priority.sql',
  ]) {
    assert.equal(fs.existsSync(path.join(root, 'database/migrations', migrationName)), true);
  }
});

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

test('dormant Organization Task service logic and styles are removed', () => {
  const service = fs.readFileSync(path.join(root, 'services/organization-workspace.service.js'), 'utf8');
  const organizationStyles = fs.readFileSync(path.join(root, 'public/css/organization.css'), 'utf8');
  const themeStyles = fs.readFileSync(path.join(root, 'public/css/themes.css'), 'utf8');

  assert.doesNotMatch(service, /organization_tasks|organization\.task_|getTaskCalendarEntries|recordTaskHistory|removeTaskFiles/);
  assert.doesNotMatch(
    `${organizationStyles}\n${themeStyles}`,
    /organization-task|workspace-task|governance-calendar__item--(?:task|completed|overdue)|governance-calendar__task-row|organization-calendar__(?:priority|card-status)/,
  );
  assert.match(organizationStyles, /\.workspace-filter__actions\s*\{/);
});

test('Task tables are absent from fresh schemas and historical migrations remain preserved', () => {
  const schema = fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8');
  const hostingerSchema = fs.readFileSync(path.join(root, 'database/hostinger-schema.sql'), 'utf8');

  for (const schemaSnapshot of [schema, hostingerSchema]) {
    for (const tableName of ['organization_tasks', 'organization_task_history', 'organization_task_attachments']) {
      assert.doesNotMatch(
        schemaSnapshot,
        new RegExp(`CREATE TABLE IF NOT EXISTS \`${tableName}\``),
        `${tableName} should be absent from fresh-install schemas`
      );
    }

    for (const migrationKey of [
      '004_organization_workspace',
      '029_organization_task_completion_history',
      '030_organization_task_reviewer_priority',
      '051_remove_organization_tasks',
    ]) {
      assert.match(schemaSnapshot, new RegExp(`VALUES \\('${migrationKey}'\\)`));
    }
  }

  const removalMigrationPath = path.join(root, 'database/migrations', '051_remove_organization_tasks.sql');
  assert.equal(fs.existsSync(removalMigrationPath), true);
  const removalMigration = fs.readFileSync(removalMigrationPath, 'utf8');
  const droppedTables = [...removalMigration.matchAll(/DROP TABLE IF EXISTS `([^`]+)`;/g)]
    .map((match) => match[1]);
  assert.deepEqual(droppedTables, [
    'organization_task_attachments',
    'organization_task_history',
    'organization_tasks',
  ]);
  assert.match(removalMigration, /VALUES \('051_remove_organization_tasks'\)/);

  for (const migrationName of [
    '004_organization_workspace.sql',
    '014_preserve_user_authored_records.sql',
    '023_organization_task_events.sql',
    '024_organization_task_assigner.sql',
    '025_organization_task_verification.sql',
    '029_organization_task_completion_history.sql',
    '030_organization_task_reviewer_priority.sql',
  ]) {
    assert.equal(fs.existsSync(path.join(root, 'database/migrations', migrationName)), true);
  }
});

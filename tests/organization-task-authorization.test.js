const assert = require('node:assert/strict');
const express = require('express');
const ejs = require('ejs');
const path = require('node:path');
const request = require('supertest');
const test = require('node:test');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const { pool, closePool } = require('../config/database');
const { loadConfig } = require('../config/env');
const organizationRoutes = require('../routes/organization-workspace.routes');
const { saveTask } = require('../services/organization-workspace.service');
const root = path.join(__dirname, '..');

test('task views render mapped priority badges and overdue/completion indicators', async () => {
  const tasks = [
    {
      id: 1, title: 'Prepare budget', description: '', priority: 'low', status: 'todo',
      due_at: new Date(Date.now() + 86400000), assignee_name: 'Officer One',
      assigned_by_name: 'Coordinator', created_by: 99,
    },
    {
      id: 2, title: 'Approve minutes', description: '', priority: 'normal', status: 'verified_complete',
      due_at: new Date(Date.now() - 86400000), assignee_name: 'Officer Two',
      assigned_by_name: 'Coordinator', created_by: 99, verified_by_name: 'Reviewer',
    },
    {
      id: 3, title: 'Submit resolution', description: '', priority: 'high', status: 'in_progress',
      due_at: new Date(Date.now() - 3600000), assignee_name: 'Officer Three',
      assigned_by_name: 'Coordinator', created_by: 99,
    },
  ];
  const common = {
    organization: { id: 7, name: 'College Council' },
    currentUser: { id: 55 },
    membership: { membership_role: 'officer' },
    tasks,
    page: 1,
    totalPages: 1,
    filters: { status: '', assignee: '', priority: '' },
    canManageTasks: false,
    canUpdateAssignedTasks: false,
    canManageMembers: false,
    canViewTasks: true,
    canViewEvents: false,
    canViewActivities: false,
    canViewDocuments: false,
    activeNav: 'workspace-tasks',
  };

  const tasksHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'tasks.ejs'), {
    ...common,
    members: [],
    events: [],
    taskErrors: {},
    taskValues: {},
  });
  const myTasksHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'my-tasks.ejs'), common);

  for (const html of [tasksHtml, myTasksHtml]) {
    assert.match(html, /organization-task-priority--low[^>]*>[\s\S]*?Low/);
    assert.match(html, /organization-task-priority--normal[^>]*>[\s\S]*?Medium/);
    assert.match(html, /organization-task-priority--high[^>]*>[\s\S]*?High/);
    assert.match(html, /organization-task-overdue[^>]*>[\s\S]*?Overdue/);
    assert.match(html, /organization-task-card--completed/);
    assert.match(html, /organization-task-status--completed/);
  }
  assert.equal((tasksHtml.match(/organization-task-overdue/g) || []).length, 1);
  assert.equal((myTasksHtml.match(/organization-task-overdue/g) || []).length, 1);

  const stylesheet = await fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  assert.match(stylesheet, /organization-task-priority--critical[\s\S]*?#fff1f0/);
  assert.match(stylesheet, /organization-task-priority--high[\s\S]*?#fff5eb/);
  assert.match(stylesheet, /organization-task-priority--normal,[\s\S]*?#fff9e8/);
  assert.match(stylesheet, /organization-task-priority--low[\s\S]*?#eff8f2/);
  assert.match(stylesheet, /organization-task-status--completed/);
});

test('assigned task view exposes revision, submission, supporting-file, and history controls', async () => {
  const html = await ejs.renderFile(path.join(root, 'views', 'organization', 'my-tasks.ejs'), {
    organization: { id: 7, name: 'College Council' },
    currentUser: { id: 55 },
    membership: { membership_role: 'member' },
    canManageTasks: false,
    canUpdateAssignedTasks: true,
    canManageMembers: false,
    canViewTasks: true,
    canViewEvents: false,
    canViewActivities: false,
    canViewDocuments: false,
    tasks: [{
      id: 3,
      title: 'Prepare event report',
      status: 'needs_more_work',
      revision_file_required: true,
      submission_version: 1,
      revision_reason: 'Include attendance totals.',
      priority: 'high',
      assigned_to: 55,
      completionHistory: [{
        id: 9,
        event_type: 'revision_requested',
        submission_version: 1,
        actor_name: 'Task assigner',
        created_at: new Date(),
        revision_reason: 'Include attendance totals.',
        attachments: [],
      }],
    }],
    page: 1,
    totalPages: 1,
    filters: { status: '', assignee: '', priority: '' },
    csrfToken: 'test-token',
  });

  assert.match(html, /Needs Revision/);
  assert.match(html, /Include attendance totals\./);
  assert.match(html, /enctype="multipart\/form-data"/);
  assert.match(html, /name="completionNote"/);
  assert.match(html, /name="supportingFiles" multiple/);
  assert.match(html, /Resubmit for Review/);
  assert.match(html, /data-requires-file="true"/);
  assert.match(html, /Task History/);
  assert.match(html, /Revision requested/);
});

test('task creation modal preserves validated values and renders existing creation fields', async () => {
  const html = await ejs.renderFile(path.join(root, 'views', 'organization', 'tasks.ejs'), {
    organization: { id: 7, name: 'College Council' },
    currentUser: { id: 55 },
    membership: { membership_role: 'officer' },
    canManageTasks: true,
    canManageMembers: false,
    canViewTasks: true,
    canViewEvents: false,
    canViewActivities: false,
    canViewDocuments: false,
    tasks: [],
    members: [
      { user_id: 55, first_name: 'Creator', last_name: 'Officer', membership_role: 'officer' },
      { user_id: 66, first_name: 'Assigned', last_name: 'Officer', membership_role: 'officer' },
    ],
    events: [{ id: 8, title: 'Council Forum' }],
    totalCount: 0,
    page: 1,
    totalPages: 1,
    filters: { status: '', assignee: '', priority: '' },
    taskErrors: { title: 'Enter a task title.' },
    taskValues: {
      title: 'Prepare materials',
      description: 'Gather the reports.',
      dueAt: '2026-11-01T09:30',
      priority: 'high',
      assignedTo: '66',
      reviewerId: '55',
      eventId: '8',
    },
    csrfToken: 'test-token',
  });

  assert.match(html, /data-open-task-modal><svg[\s\S]*?<\/svg>Create Task/);
  assert.match(html, /<dialog class="organization-task-dialog"[^>]*data-task-create-errors="true"/);
  assert.match(html, /action="\/organizations\/7\/tasks" method="POST"/);
  assert.match(html, /name="title" maxlength="255" required value="Prepare materials"/);
  assert.match(html, /name="description" maxlength="5000" rows="3"[^>]*>[\s\S]*?Gather the reports\./);
  assert.match(html, /name="assignedTo"[\s\S]*?<option value="66" selected>Assigned Officer/);
  assert.match(html, /name="eventId"[\s\S]*?<option value="8" selected>Council Forum/);
  assert.match(html, /name="dueAt" value="2026-11-01T09:30"/);
  assert.match(html, /name="priority"[\s\S]*?<option value="high" selected>High/);
  assert.match(html, /role="alert">Enter a task title\./);
  assert.match(html, />Create Task<\/button>/);
  assert.match(html, />Cancel<\/button>/);

  const emptyHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'tasks.ejs'), {
    ...{
      organization: { id: 7, name: 'College Council' },
      currentUser: { id: 55 },
      membership: { membership_role: 'officer' },
      canManageTasks: false,
      canManageMembers: false,
      canViewTasks: true,
      canViewEvents: false,
      canViewActivities: false,
      canViewDocuments: false,
      tasks: [],
      members: [],
      events: [],
      totalCount: 0,
      page: 1,
      totalPages: 1,
      filters: { status: '', assignee: '', priority: '' },
      taskErrors: {},
      taskValues: {},
      csrfToken: 'test-token',
    },
  });
  assert.doesNotMatch(emptyHtml, /data-task-create-dialog|data-open-task-modal/);
});

test('task creation dialog uses viewport centering and a full-screen backdrop', async () => {
  const stylesheet = await fs.readFile(path.join(root, 'public', 'css', 'organization.css'), 'utf8');
  const dialogStyles = stylesheet.match(/\.organization-task-dialog\s*\{([^}]+)\}/)?.[1] || '';
  const pageLayoutOverride = stylesheet.match(/\.workspace-page--with-nav\s*>\s*\.organization-task-dialog\s*\{([^}]+)\}/)?.[1] || '';
  const backdropStyles = stylesheet.match(/\.organization-task-dialog::backdrop\s*\{([^}]+)\}/)?.[1] || '';
  const responsiveStyles = stylesheet.match(/@media \(max-width: 760px\) \{([\s\S]*)$/)?.[1] || '';

  assert.match(dialogStyles, /position:\s*fixed/);
  assert.match(dialogStyles, /inset:\s*0/);
  assert.match(dialogStyles, /margin:\s*auto/);
  assert.match(pageLayoutOverride, /margin:\s*auto/);
  assert.match(dialogStyles, /max-height:\s*min\(90vh,\s*90dvh,\s*760px\)/);
  assert.match(backdropStyles, /position:\s*fixed/);
  assert.match(backdropStyles, /inset:\s*0/);
  assert.match(stylesheet, /\.organization-task-dialog__body\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(responsiveStyles, /\.organization-task-dialog\s*\{[^}]*width:\s*calc\(100vw - 20px\)[^}]*max-height:\s*calc\(100dvh - 20px\)/);
});

test('task modal controls open, close, restore validation and update priority indicator', async () => {
  const script = await fs.readFile(path.join(root, 'public', 'js', 'organization-task-modal.js'), 'utf8');
  const listeners = {};
  let openCount = 0;
  let closeCount = 0;
  const closeButtons = [{ addEventListener: (event, callback) => { listeners[`close-${event}`] = callback; } }];
  const icon = { className: 'organization-task-priority__icon' };
  const indicator = {
    className: '',
    textContent: '',
    setAttribute(name, value) { this[name] = value; },
    querySelector: () => icon,
    replaceChildren(_icon, text) { this.textContent = text.text; },
  };
  const prioritySelect = {
    value: 'normal',
    addEventListener: (event, callback) => { listeners[`priority-${event}`] = callback; },
  };
  const dialog = {
    dataset: { taskCreateErrors: 'false' },
    querySelectorAll: () => closeButtons,
    querySelector: (selector) => ({
      '[data-task-priority-select]': prioritySelect,
      '[data-task-priority-indicator]': indicator,
    })[selector] || null,
    addEventListener: (event, callback) => { listeners[`dialog-${event}`] = callback; },
    showModal: () => { openCount += 1; },
    close: () => { closeCount += 1; },
  };
  const openButton = { addEventListener: (event, callback) => { listeners[`open-${event}`] = callback; } };
  const context = {
    document: {
      addEventListener: (_event, callback) => callback(),
      querySelector: (selector) => ({
        '[data-task-create-dialog]': dialog,
        '[data-open-task-modal]': openButton,
      })[selector] || null,
      createTextNode: (text) => ({ text }),
    },
  };

  vm.runInNewContext(script, context);
  listeners['open-click']();
  assert.equal(openCount, 1);
  listeners['close-click']();
  assert.equal(closeCount, 1);

  prioritySelect.value = 'high';
  listeners['priority-change']();
  assert.match(indicator.className, /organization-task-priority--high/);
  assert.equal(indicator.textContent, 'High');
  assert.equal(indicator['aria-label'], 'High priority');

  listeners['dialog-click']({ target: {} });
  assert.equal(closeCount, 1);
  listeners['dialog-click']({ target: dialog });
  assert.equal(closeCount, 2);
});

test('task modal opens automatically after server validation errors', async () => {
  const script = await fs.readFile(path.join(root, 'public', 'js', 'organization-task-modal.js'), 'utf8');
  let openCount = 0;
  let focused = false;
  const firstError = { previousElementSibling: { focus: () => { focused = true; } } };
  const dialog = {
    dataset: { taskCreateErrors: 'true' },
    querySelectorAll: () => [],
    querySelector: (selector) => selector === '.form-error' ? firstError : null,
    addEventListener: () => {},
    showModal: () => { openCount += 1; },
  };
  const context = {
    document: {
      addEventListener: (_event, callback) => callback(),
      querySelector: (selector) => selector === '[data-task-create-dialog]' ? dialog : { addEventListener: () => {} },
      createTextNode: (text) => ({ text }),
    },
  };

  vm.runInNewContext(script, context);

  assert.equal(openCount, 1);
  assert.equal(focused, true);
});

function createWorkspaceApp(user) {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = user;
    req.session = {};
    next();
  });
  app.use((req, res, next) => {
    res.renderPage = (view, locals) => res.json({ view, ...locals });
    next();
  });
  app.use('/organizations', organizationRoutes);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: error.message });
  });
  return app;
}

function mockOrganizationQueries(t, membershipRole) {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organization_task_history h')) return [[]];
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{
        id: 7,
        organization_code: 'CCS-SC',
        name: 'Computer Studies Council',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('FROM organization_members om') && sql.includes('organization_name')) {
      return [[{
        organization_id: 7,
        user_id: 55,
        membership_role: membershipRole,
        membership_status: 'active',
        organization_status: 'active',
      }]];
    }
    if (sql.includes('COUNT(*) AS total FROM organization_tasks')) return [[{ total: 0 }]];
    if (sql.includes('SUM(assigned_to = ?) AS my_tasks')) return [[{ all_tasks: 0, my_tasks: 0, for_review: 0, overdue: 0 }]];
    if (sql.includes('SELECT t.*')) return [[]];
    if (sql.includes('SELECT om.user_id')) return [[]];
    if (sql.includes('FROM events')) return [[]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });
}

function createTaskConnection(t, {
  membershipRole, permissions = [], assignedTo = 55, createdBy = 44, status = 'todo', submissionVersion = 1,
} = {}) {
  const writes = [];
  const updates = [];
  const notifications = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
    execute: async (sql, params = []) => {
      if (/^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql)) writes.push(sql);
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: membershipRole, membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3,
          organization_id: 7,
          title: 'Prepare meeting room',
          description: null,
          assigned_to: assignedTo,
          created_by: createdBy,
          assigned_by: createdBy,
          reviewer_id: createdBy,
          due_at: null,
          priority: 'normal',
          status,
          submission_version: submissionVersion,
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) {
        return [permissions.includes(params[1]) ? [{ id: 1 }] : []];
      }
      if (sql.includes('SELECT om.user_id FROM organization_members')) {
        return [[{ user_id: params[1] }]];
      }
      if (sql.includes('SELECT submission_version, actor_user_id')) {
        return [[{ submission_version: submissionVersion, actor_user_id: assignedTo }]];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) {
        notifications.push(params);
        return [{ insertId: notifications.length }];
      }
      if (sql.includes('UPDATE organization_tasks')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  return {
    writes,
    updates,
    notifications,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

test('an assigned member without task-view permission cannot update a task by direct POST', async (t) => {
  mockOrganizationQueries(t, 'member');
  const fake = createTaskConnection(t, { membershipRole: 'member', permissions: [] });
  const app = createWorkspaceApp({ id: 55, accountStatus: 'active', roles: ['student'], permissions: [] });

  const response = await request(app)
    .post('/organizations/7/tasks/3/update')
    .type('form')
    .send({ status: 'in_progress' });

  assert.equal(response.status, 403);
  assert.match(response.body.forbiddenMessage, /original task assigner can edit this task/);
  assert.deepEqual(fake.writes, []);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('an officer without position-specific task-manage permission can create a task', async (t) => {
  let committed = false;
  const inserts = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => assert.fail('An active officer can create tasks regardless of position permissions'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 55 }]];
      if (sql.includes('SELECT om.user_id FROM organization_members')) return [[{ user_id: 66 }]];
      if (sql.includes('INSERT INTO organization_tasks')) {
        inserts.push({ sql, params });
        return [{ insertId: 90 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql} ${JSON.stringify(params)}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const id = await saveTask({
    organizationId: 7,
    actorId: 55,
    values: {
      title: 'Prepare meeting room',
      description: '',
      assignedTo: '66',
      reviewerId: '55',
      dueAt: '',
      priority: 'normal',
    },
  });

  assert.equal(id, 90);
  assert.equal(inserts.length, 1);
  assert.equal(committed, true);
});

test('an officer without task permissions can create a task through the organization route', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const inserts = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('An active officer can create tasks'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 55 }]];
      if (sql.includes('SELECT om.user_id FROM organization_members')) return [[{ user_id: 66 }]];
      if (sql.includes('INSERT INTO organization_tasks')) {
        inserts.push(params);
        return [{ insertId: 92 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql} ${JSON.stringify(params)}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: [],
  });

  const response = await request(app)
    .post('/organizations/7/tasks')
    .type('form')
    .send({ title: 'Review event plan', priority: 'normal', assignedTo: '66', reviewerId: '55' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/organizations/7/tasks');
  assert.equal(inserts.length, 1);
});

test('authorized task management creates exactly one task record', async (t) => {
  const inserts = [];
  let committed = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => assert.fail('Authorized task creation should not roll back'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 55 }]];
      if (sql.includes('SELECT om.user_id FROM organization_members')) return [[{ user_id: 66 }]];
      if (sql.includes('SELECT id FROM user_permissions')) {
        return params[1] === 'organization.task_manage' ? [[{ id: 1 }]] : [];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: params[1] }]];
      if (sql.includes('SELECT om.user_id FROM organization_members')) return [[{ user_id: params[1] }]];
      if (sql.includes('INSERT INTO organization_tasks')) {
        inserts.push({ sql, params });
        return [{ insertId: 88 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const taskId = await saveTask({
    organizationId: 7,
    actorId: 55,
    values: {
      title: 'Prepare meeting room',
      description: 'Arrange chairs',
      assignedTo: '66',
      reviewerId: '55',
      dueAt: '2026-11-01T09:00',
      priority: 'high',
    },
  });

  assert.equal(taskId, 88);
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].params.slice(0, 5), [7, 'Prepare meeting room', 'Arrange chairs', 66, 55]);
  assert.equal(inserts[0].params[5], 55);
  assert.match(inserts[0].sql, /assigned_by/);
  assert.equal(committed, true);
});

test('an officer can assign a task to another active officer regardless of position-specific permissions', async (t) => {
  const inserts = [];
  let assigneeLookup;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('An active same-organization officer can be assigned a task'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) {
        return [[{ user_id: Number(params[1]) }]];
      }
      if (sql.includes('SELECT om.user_id FROM organization_members')) {
        assigneeLookup = { sql, params };
        return [[{ user_id: Number(params[1]) }]];
      }
      if (sql.includes('INSERT INTO organization_tasks')) {
        inserts.push({ sql, params });
        return [{ insertId: 91 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications') || sql.includes('INSERT INTO audit_logs')) {
        return [{ insertId: 1, affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection query: ${sql} ${JSON.stringify(params)}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const taskId = await saveTask({
    organizationId: 7,
    actorId: 55,
    values: {
      title: 'Review event plan',
      description: '',
      assignedTo: '66',
      reviewerId: '55',
      dueAt: '',
      priority: 'normal',
    },
  });

  assert.equal(taskId, 91);
  assert.deepEqual(assigneeLookup.params, [7, 66]);
  assert.doesNotMatch(assigneeLookup.sql, /membership_role\s*=/i);
  assert.deepEqual(inserts[0].params.slice(0, 6), [7, 'Review event plan', null, 66, 55, 55]);
});

test('shared task creation keeps SSC and College Council records scoped to their own organizations', async (t) => {
  const insertedOrganizationIds = [];
  const membershipOrganizationIds = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('Authorized task creation should not roll back'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        membershipOrganizationIds.push(params[0]);
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) {
        return params[1] === 'organization.task_manage' ? [[{ id: 1 }]] : [];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: params[1] }]];
      if (sql.includes('SELECT om.user_id FROM organization_members')) return [[{ user_id: params[1] }]];
      if (sql.includes('INSERT INTO organization_tasks')) {
        insertedOrganizationIds.push(params[0]);
        return [{ insertId: insertedOrganizationIds.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  for (const organizationId of [4, 7]) {
    await saveTask({
      organizationId,
      actorId: 55,
      values: {
        title: `Organization ${organizationId} task`,
        description: '',
        assignedTo: '66',
        reviewerId: '55',
        dueAt: '',
        priority: 'normal',
      },
    });
  }

  assert.deepEqual(membershipOrganizationIds, [4, 7]);
  assert.deepEqual(insertedOrganizationIds, [4, 7]);
});

test('the task creator can edit task details without position-specific task permissions', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const fake = createTaskConnection(t, { membershipRole: 'officer', permissions: [], createdBy: 55 });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: [],
  });

  const response = await request(app)
    .post('/organizations/7/tasks/3/update')
    .type('form')
    .send({
      title: 'Prepare meeting room',
      description: '',
      assignedTo: '55',
      reviewerId: '44',
      dueAt: '',
      priority: 'normal',
      status: 'todo',
    });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/organizations/7/tasks');
  assert.equal(fake.updates.length, 1);
  assert.equal(fake.notifications.length, 1);
  assert.equal(fake.notifications[0][0], 44);
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
});

test('an assigned officer cannot edit or reassign another officer task', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const fake = createTaskConnection(t, { membershipRole: 'officer', permissions: [], createdBy: 44 });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: [],
  });

  const response = await request(app)
    .post('/organizations/7/tasks/3/update')
    .type('form')
    .send({
      title: 'Forged title',
      description: 'Forged description',
      assignedTo: '66',
      reviewerId: '44',
      dueAt: '2026-11-02T09:00',
      priority: 'high',
      status: 'todo',
    });

  assert.equal(response.status, 403);
  assert.match(response.body.forbiddenMessage, /original task assigner can edit this task/);
  assert.deepEqual(fake.updates, []);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('a president assigned to another officer task cannot edit its details', async (t) => {
  const fake = createTaskConnection(t, { membershipRole: 'president', permissions: [], createdBy: 44 });
  await assert.rejects(
    require('../services/organization-workspace.service').updateTask({
      organizationId: 7,
      taskId: 3,
      actorId: 55,
      input: {
        title: 'President forged title',
        description: '',
        assignedTo: '66',
        reviewerId: '44',
        dueAt: '',
        priority: 'normal',
        status: 'todo',
      },
    }),
    { status: 403, message: /original task assigner can edit this task/ }
  );
  assert.deepEqual(fake.updates, []);
  assert.equal(fake.rolledBack, true);
});

test('the president who created a task retains detail-editing permissions', async (t) => {
  mockOrganizationQueries(t, 'president');
  const fake = createTaskConnection(t, { membershipRole: 'president', createdBy: 44 });
  const app = createWorkspaceApp({
    id: 44,
    accountStatus: 'active',
    roles: ['organization_president'],
    permissions: [],
  });

  const response = await request(app)
    .post('/organizations/7/tasks/3/update')
    .type('form')
    .send({
      title: 'Creator edited title',
      description: 'Updated details',
      assignedTo: '55',
      reviewerId: '44',
      dueAt: '',
      priority: 'high',
      status: 'todo',
    });

  assert.equal(response.status, 302);
  assert.equal(fake.updates.length, 1);
  assert.equal(fake.updates[0].params[0], 'Creator edited title');
  assert.equal(fake.updates[0].params[2], 55);
  assert.equal(fake.committed, true);
});

test('an assigned member with task-view permission can update only their task status', async (t) => {
  mockOrganizationQueries(t, 'member');
  const fake = createTaskConnection(t, {
    membershipRole: 'member',
    permissions: ['organization.task_view'],
  });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['student'],
    permissions: ['organization.task_view'],
  });

  const response = await request(app)
    .post('/organizations/7/my-tasks/3/update')
    .type('form')
    .send({ status: 'in_progress', title: 'Forged title', assignedTo: '66' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/organizations/7/my-tasks');
  assert.ok(fake.updates.length === 1);
  assert.equal(fake.updates[0].params[0], 'Prepare meeting room');
  assert.equal(fake.updates[0].params[2], 55);
  assert.equal(fake.updates[0].params[5], 'in_progress');
  assert.ok(fake.writes.some((sql) => sql.includes('INSERT INTO audit_logs')));
  assert.equal(fake.committed, true);
  assert.equal(fake.rolledBack, false);
});

test('my tasks and task management load different task scopes in the same organization', async (t) => {
  const taskQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: 7, organization_code: 'CCS-SC', name: 'Computer Studies Council', organization_status: 'active' }]];
    }
    if (sql.includes('FROM organization_members om') && sql.includes('organization_name')) {
      return [[{ organization_id: 7, user_id: 55, membership_role: 'officer', membership_status: 'active', organization_status: 'active' }]];
    }
    if (sql.includes('COUNT(*) AS total FROM organization_tasks t')) return [[{ total: 1 }]];
    if (sql.includes('SUM(assigned_to = ?) AS my_tasks')) return [[{ all_tasks: 1, my_tasks: 1, for_review: 0, overdue: 0 }]];
    if (sql.includes('SELECT t.*')) {
      taskQueries.push({ sql, params });
      return [[{
        id: taskQueries.length,
        organization_id: 7,
        title: taskQueries.length === 1 ? 'My assigned task' : 'Organization task',
        description: 'Task details',
        assigned_to: taskQueries.length === 1 ? 55 : 66,
        created_by: 44,
        due_at: new Date('2026-11-01T09:00:00Z'),
        priority: 'high',
        status: 'in_progress',
        assignee_name: 'Assigned member',
        assigned_by_name: 'Council Governor',
        related_event_title: 'Council Event',
      }]];
    }
    if (sql.includes('SELECT om.user_id')) return [[
      { user_id: 27, first_name: 'Officer', last_name: 'Member' },
      { user_id: 28, first_name: 'Regular', last_name: 'Member' },
    ]];
    if (sql.includes('FROM organization_task_history h')) return [[{
      id: taskQueries.length, task_id: taskQueries.length, event_type: 'created', submission_version: null,
      note: null, revision_reason: null, previous_status: null, new_status: 'todo',
      actor_name: 'Council Governor', created_at: new Date(), attachment_id: null,
    }]];
    if (sql.includes('FROM events')) return [[{ id: 91, title: 'Council Event' }]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: [],
  });

  const personalResponse = await request(app).get('/organizations/7/my-tasks?assignee=66');
  const managementResponse = await request(app).get('/organizations/7/tasks');

  assert.equal(personalResponse.status, 200);
  assert.equal(personalResponse.body.view, 'organization/my-tasks');
  assert.equal(personalResponse.body.organization.id, 7);
  assert.equal(personalResponse.body.filters.assignee, '55');
  assert.equal(personalResponse.body.tasks[0].completionHistory.length, 1);
  assert.match(taskQueries[0].sql, /t\.assigned_to = \?/);
  assert.deepEqual(taskQueries[0].params, [7, 55, 20, 0]);

  assert.equal(managementResponse.status, 200);
  assert.equal(managementResponse.body.view, 'organization/tasks');
  assert.equal(managementResponse.body.canManageTasks, true);
  assert.deepEqual(managementResponse.body.extraScripts, ['/js/organization-task-modal.js', '/js/organization-task-details.js']);
  assert.doesNotMatch(taskQueries[1].sql, /t\.assigned_to = \?/);
  assert.deepEqual(taskQueries[1].params, [7, 20, 0]);
  assert.match(taskQueries[1].sql, /LEFT JOIN events e ON e\.id = t\.event_id AND e\.organization_id = t\.organization_id/);
  const managementHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'tasks.ejs'), {
    ...managementResponse.body,
    currentUser: { id: 55, roles: ['organization_officer'], permissions: [] },
    csrfToken: 'test-token',
  });
  assert.match(managementHtml, /data-open-task-modal><svg[\s\S]*?<\/svg>Create Task/);
  assert.match(managementHtml, /aria-label="Filter tasks by status"/);
  assert.match(managementHtml, /To Do/);
  assert.match(managementHtml, /In Progress/);
  assert.match(managementHtml, /name="overdue"/);
  assert.match(managementHtml, /name="assignedTo"/);
  assert.doesNotMatch(managementHtml, /class="workspace-nav"/);
  assert.match(managementHtml, /href="\/organizations\/7\/tasks\?status=todo"/);
  assert.match(managementHtml, /href="\/organizations\/7\/tasks\?status=in_progress"/);
  assert.match(managementHtml, /href="\/organizations\/7\/tasks\?status=completed"/);
  assert.doesNotMatch(managementHtml, /tasks\/\d+\/update/);
  assert.doesNotMatch(managementHtml, /More actions for/);
  assert.doesNotMatch(managementHtml, /Delete task/);
  const creatorHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'tasks.ejs'), {
    ...managementResponse.body,
    currentUser: { id: 44, roles: ['organization_officer'], permissions: [] },
    csrfToken: 'test-token',
  });
  assert.match(creatorHtml, /tasks\/\d+\/update/);
  assert.match(creatorHtml, /More actions for Organization task/);
  assert.match(creatorHtml, /Cancel Task/);
  assert.match(creatorHtml, /data-confirm-title="Cancel this task\?"/);

  const personalHtml = await ejs.renderFile(path.join(root, 'views', 'organization', 'my-tasks.ejs'), {
    ...personalResponse.body,
    organization: { id: 7, name: 'Computer Studies Council', organization_code: 'CCS-SC' },
    membership: { membership_role: 'officer' },
    currentUser: { id: 55, permissions: ['organization.task_view'] },
    canManageTasks: false,
    canUpdateAssignedTasks: true,
    canManageMembers: false,
    canViewTasks: true,
    canViewEvents: false,
    canViewActivities: false,
    canViewDocuments: false,
    canManageBranding: false,
    canViewMinutes: false,
    canManageMinutes: false,
    tasks: [{
      id: 3,
      title: 'My assigned task',
      description: 'Task details',
      due_at: new Date('2026-11-01T09:00:00Z'),
      priority: 'high',
      status: 'in_progress',
      dueAtInput: '2026-11-01T09:00',
      related_event_title: 'Council Event',
      assigned_by_name: 'Council Governor',
    }],
    page: 1,
    totalPages: 1,
    filters: { status: '', assignee: '55', priority: '' },
    csrfToken: 'test-token',
  });
  assert.match(personalHtml, /My assigned task/);
  assert.match(personalHtml, /Task details/);
  assert.match(personalHtml, /Due /);
  assert.match(personalHtml, /Task status/);
  assert.match(personalHtml, /Submit for Review/);
  assert.match(personalHtml, /View Details/);
  assert.match(personalHtml, /aria-label="Filter tasks by status"/);
  assert.match(personalHtml, /name="overdue"/);
  assert.match(personalHtml, /data-close-task-details>Close/);
  assert.doesNotMatch(personalHtml, /data-open-task-modal|name="assignedTo"/);
  assert.match(personalHtml, /Event: Council Event/);
  assert.match(personalHtml, /Assigned by Council Governor/);
  assert.match(taskQueries[1].sql, /LEFT JOIN users ab ON ab\.id = t\.assigned_by/);
});

test('members opening the organization task-management URL are sent to their personal task page', async (t) => {
  mockOrganizationQueries(t, 'member');
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['student'],
    permissions: ['organization.task_view'],
  });

  const response = await request(app).get('/organizations/7/tasks');

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/organizations/7/my-tasks');
});

test('a member without task-view permission can see only their assigned task list', async (t) => {
  const taskQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: 7, organization_code: 'CCS-SC', name: 'Computer Studies Council', organization_status: 'active' }]];
    }
    if (sql.includes('FROM organization_members om') && sql.includes('organization_name')) {
      return [[{ organization_id: 7, user_id: 55, membership_role: 'member', membership_status: 'active', organization_status: 'active' }]];
    }
    if (sql.includes('COUNT(*) AS total FROM organization_tasks')) return [[{ total: 1 }]];
    if (sql.includes('SUM(assigned_to = ?) AS my_tasks')) return [[{ all_tasks: 1, my_tasks: 1, for_review: 0, overdue: 0 }]];
    if (sql.includes('SELECT t.*')) {
      taskQueries.push({ sql, params });
      return [[{
        id: 3,
        organization_id: 7,
        title: 'Assigned task',
        assigned_to: 55,
        status: 'todo',
        priority: 'normal',
      }]];
    }
    if (sql.includes('SELECT om.user_id')) return [[]];
    if (sql.includes('FROM organization_task_history h')) return [[]];
    if (sql.includes('FROM events')) return [[]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['student'],
    permissions: [],
  });

  const response = await request(app).get('/organizations/7/my-tasks');

  assert.equal(response.status, 200);
  assert.equal(response.body.view, 'organization/my-tasks');
  assert.match(taskQueries[0].sql, /t\.assigned_to = \?/);
  assert.deepEqual(taskQueries[0].params, [7, 55, 55, 20, 0]);
});

test('assigned officers can update only their own task status from My Tasks', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const fake = createTaskConnection(t, {
    membershipRole: 'officer',
    permissions: ['organization.task_view'],
  });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: ['organization.task_view'],
  });

  const response = await request(app)
    .post('/organizations/7/my-tasks/3/update')
    .type('form')
    .send({ status: 'in_progress', title: 'Forged title', assignedTo: '66' });

  assert.equal(response.status, 302);
  assert.equal(response.headers.location, '/organizations/7/my-tasks');
  assert.equal(fake.updates.length, 1);
  assert.equal(fake.updates[0].params[0], 'Prepare meeting room');
  assert.equal(fake.updates[0].params[2], 55);
  assert.equal(fake.updates[0].params[5], 'in_progress');
  assert.equal(fake.committed, true);
});

test('My Tasks cannot update a task assigned to another organization member', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const fake = createTaskConnection(t, {
    membershipRole: 'officer',
    permissions: ['organization.task_view'],
    assignedTo: 66,
  });
  const app = createWorkspaceApp({
    id: 55,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: ['organization.task_view'],
  });

  const response = await request(app)
    .post('/organizations/7/my-tasks/3/update')
    .type('form')
    .send({ status: 'in_progress' });

  assert.equal(response.status, 403);
  assert.deepEqual(fake.updates, []);
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('task page lists all active organization members and only that organization’s events', async (t) => {
  const { getTaskPage } = require('../services/organization-workspace.service');
  const observed = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    observed.push({ sql, params });
    if (sql.includes('COUNT(*) AS total FROM organization_tasks')) return [[{ total: 0 }]];
    if (sql.includes('SUM(assigned_to = ?) AS my_tasks')) return [[{ all_tasks: 0, my_tasks: 0, for_review: 0, overdue: 0 }]];
    if (sql.includes('SELECT t.*')) return [[]];
    if (sql.includes('SELECT om.user_id')) return [[
      { user_id: 27, first_name: 'Officer', last_name: 'Member' },
      { user_id: 28, first_name: 'Regular', last_name: 'Member' },
    ]];
    if (sql.includes('FROM events')) return [[{ id: 91, title: 'Council Event' }]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });

  const result = await getTaskPage(7);

  assert.deepEqual(result.members.map((member) => member.user_id), [27, 28]);
  assert.deepEqual(result.events, [{ id: 91, title: 'Council Event' }]);
  const memberQuery = observed.find(({ sql }) => sql.includes('SELECT om.user_id'));
  const eventQuery = observed.find(({ sql }) => sql.includes('FROM events'));
  assert.deepEqual(memberQuery.params, [7]);
  assert.match(memberQuery.sql, /om\.membership_status = 'active' AND u\.account_status = 'active'/);
  assert.deepEqual(eventQuery.params, [7]);
  assert.match(eventQuery.sql, /organization_id = \? AND deleted_at IS NULL/);
});

test('task filters search urgent priority and overdue without treating overdue as a status', async (t) => {
  const observed = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    observed.push({ sql, params });
    if (sql.includes('COUNT(*) AS total FROM organization_tasks')) return [[{ total: 1 }]];
    if (sql.includes('SUM(assigned_to = ?) AS my_tasks')) {
      return [[{ all_tasks: 2, my_tasks: 1, for_review: 0, overdue: 1 }]];
    }
    if (sql.includes('SELECT t.*')) return [[]];
    if (sql.includes('SELECT om.user_id')) return [[]];
    if (sql.includes('FROM events')) return [[]];
    throw new Error(`Unexpected pool query: ${sql}`);
  });
  const { getTaskPage } = require('../services/organization-workspace.service');

  const result = await getTaskPage(7, {
    search: 'budget report',
    priority: 'urgent',
    overdue: '1',
    userId: 55,
  });

  const countQuery = observed.find(({ sql }) => sql.includes('COUNT(*) AS total'));
  assert.deepEqual(countQuery.params, [7, '%budget report%', '%budget report%', 'urgent']);
  assert.match(countQuery.sql, /due_at IS NOT NULL AND t\.due_at < CURRENT_TIMESTAMP/);
  assert.match(countQuery.sql, /t\.status NOT IN \('completed', 'verified_complete', 'cancelled'\)/);
  assert.equal(result.taskOverview.overdue, 1);
});

test('task creation persists a validated same-organization assignee and event link', async (t) => {
  const inserts = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('Valid task should not roll back'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: Number(params[1]) }]];
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('SELECT om.user_id')) return [[{ user_id: Number(params[1]) }]];
      if (sql.includes('FROM events WHERE id = ?')) {
        assert.deepEqual(params, [91, 7]);
        return [[{ id: 91 }]];
      }
      if (sql.includes('INSERT INTO organization_tasks')) {
        inserts.push({ sql, params });
        return [{ insertId: 89 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await saveTask({
    organizationId: 7,
    actorId: 55,
    values: {
      title: 'Prepare Council Event',
      description: '',
      assignedTo: '55',
      reviewerId: '66',
      eventId: '91',
      dueAt: '',
      priority: 'normal',
    },
  });

  assert.equal(inserts.length, 1);
  assert.match(inserts[0].sql, /event_id/);
  assert.deepEqual(inserts[0].params, [7, 'Prepare Council Event', null, 55, 55, 55, 66, null, 'normal', 91]);
});

test('task creation rejects cross-organization member or event identifiers before inserting', async (t) => {
  const writes = [];
  let memberEligible = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => assert.fail('Invalid task must not commit'),
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (/^\s*INSERT\b/i.test(sql)) writes.push(sql);
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: Number(params[1]) }]];
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('SELECT om.user_id')) return [memberEligible ? [{ user_id: 28 }] : []];
      if (sql.includes('FROM events WHERE id = ?')) return [[]];
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    saveTask({
      organizationId: 7,
      actorId: 55,
      values: { title: 'Cross-org assignment', assignedTo: '28', eventId: '91', priority: 'normal' },
    }),
    { status: 400, message: /active member of this organization/ }
  );
  assert.deepEqual(writes, []);

  memberEligible = true;
  await assert.rejects(
    saveTask({
      organizationId: 7,
      actorId: 55,
      values: { title: 'Cross-org event', assignedTo: '28', eventId: '91', priority: 'normal' },
    }),
    { status: 400, message: /Related events must belong to this organization/ }
  );
  assert.deepEqual(writes, []);
});

test('task updates save related events only from the current organization', async (t) => {
  const updates = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          description: null, assigned_to: 55, created_by: 55, assigned_by: 44, due_at: null,
          priority: 'normal', status: 'todo', event_id: null,
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('membership_role IN')) return [[{ user_id: Number(params[1]) }]];
      if (sql.includes('FROM events WHERE id = ?')) {
        assert.deepEqual(params, [91, 7]);
        return [[{ id: 91 }]];
      }
      if (sql.includes('UPDATE organization_tasks')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await require('../services/organization-workspace.service').updateTask({
    organizationId: 7,
    taskId: 3,
    actorId: 44,
    input: {
      title: 'Prepare meeting room',
      description: '',
      assignedTo: '55',
      dueAt: '',
      priority: 'normal',
      status: 'todo',
      eventId: '91',
    },
  });

  assert.equal(updates.length, 1);
  assert.match(updates[0].sql, /event_id = \?/);
  assert.equal(updates[0].params[6], 91);
  assert.equal(updates[0].params[7], 44);
});

test('reassigning a task preserves the original assigner while retaining the creator', async (t) => {
  const updates = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          description: null, assigned_to: 55, created_by: 55, assigned_by: 44,
          due_at: null, priority: 'normal', status: 'todo', event_id: null,
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('membership_role IN')) return [[{ user_id: Number(params[1]) }]];
      if (sql.includes('SELECT om.user_id')) return [[{ user_id: 66 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await require('../services/organization-workspace.service').updateTask({
    organizationId: 7,
    taskId: 3,
    actorId: 44,
    input: {
      title: 'Prepare meeting room',
      description: '',
      assignedTo: '66',
      dueAt: '',
      priority: 'normal',
      status: 'todo',
      eventId: '',
    },
  });

  assert.equal(updates.length, 1);
  assert.equal(updates[0].params[2], 66);
  assert.equal(updates[0].params[7], 44);
  assert.match(updates[0].sql, /assigned_by = \?/);
});

test('assignees submit work for review and notify the reviewer without completing it', async (t) => {
  const writes = [];
  const notifications = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'member', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          assigned_to: 55, created_by: 44, assigned_by: 44, status: 'in_progress',
          priority: 'normal', event_id: null,
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('membership_role IN')) return [[{ user_id: 44 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        writes.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) {
        notifications.push(params);
        return [{ insertId: notifications.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await require('../services/organization-workspace.service').updateTask({
    organizationId: 7,
    taskId: 3,
    actorId: 55,
    assignedTaskOnly: true,
    input: { action: 'submit' },
  });

  assert.equal(writes.length, 1);
  assert.equal(writes[0].params[5], 'pending_verification');
  assert.equal(writes[0].params[10], 1);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0][0], 44);
  assert.match(notifications[0][2], /ready for review/);
  assert.equal(notifications[0][7], 'organization-task:3:submission:1:44');
});

test('an explicitly requested revision file is required before resubmission', async (t) => {
  let updates = 0;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => assert.fail('A submission without the requested file must not commit'),
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'member', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          assigned_to: 55, created_by: 44, assigned_by: 44, reviewer_id: 44,
          status: 'needs_more_work', revision_file_required: 1, submission_version: 1,
        }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 44 }]];
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        updates += 1;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    require('../services/organization-workspace.service').updateTask({
      organizationId: 7,
      taskId: 3,
      actorId: 55,
      assignedTaskOnly: true,
      input: { action: 'submit', status: 'in_progress' },
    }),
    { status: 400, message: /reviewer requested a supporting file/ }
  );
  assert.equal(updates, 0);
});

test('self-assigned task submissions notify the original task assigner', async (t) => {
  const notifications = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('Valid submission should not roll back'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Self-assigned task',
          assigned_to: 55, created_by: 55, assigned_by: 55, reviewer_id: 66, status: 'in_progress',
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('membership_role IN')) return [[{ user_id: 66 }]];
      if (sql.includes('SELECT DISTINCT om.user_id')) {
        assert.deepEqual(params, [7, 55]);
        return [[{ user_id: 66 }]];
      }
      if (sql.includes('UPDATE organization_tasks')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO notifications')) {
        notifications.push(params);
        return [{ insertId: notifications.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await require('../services/organization-workspace.service').updateTask({
    organizationId: 7, taskId: 3, actorId: 55, assignedTaskOnly: true,
    input: { action: 'submit', completionNote: 'The room is ready.' },
  });

  assert.deepEqual(notifications.map((notification) => notification[0]), [66]);
});

test('only a different authorized officer can verify a pending task', async (t) => {
  const updates = [];
  const notifications = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          assigned_to: 55, created_by: 44, assigned_by: 44,
          status: 'pending_verification', priority: 'normal', event_id: null, submission_version: 1,
        }]];
      }
      if (sql.includes('SELECT submission_version, actor_user_id')) {
        return [[{ submission_version: 1, actor_user_id: 55 }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('membership_role IN')) return [[{ user_id: 44 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        updates.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) {
        notifications.push(params);
        return [{ insertId: notifications.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const { updateTask } = require('../services/organization-workspace.service');

  await updateTask({
    organizationId: 7, taskId: 3, actorId: 44,
    input: { action: 'verify' },
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].params[0], 'completed');
  assert.equal(updates[0].params[1], 44);
  assert.equal(updates[0].params[2], 'completed');
  assert.equal(notifications[0][0], 55);
  assert.match(notifications[0][2], /completion was approved/);
  assert.equal(notifications[0][7], 'organization-task:3:verify:1:55');

  await assert.rejects(
    updateTask({
      organizationId: 7, taskId: 3, actorId: 55,
      input: { action: 'verify' },
    }),
    { status: 403, message: /cannot review your own task submission/ }
  );
  assert.equal(updates.length, 1);
});

test('an authorized officer can review a task through a direct task-update request', async (t) => {
  mockOrganizationQueries(t, 'officer');
  const fake = createTaskConnection(t, {
    membershipRole: 'officer',
    status: 'pending_verification',
    assignedTo: 55,
    createdBy: 44,
  });
  const app = createWorkspaceApp({
    id: 66,
    accountStatus: 'active',
    roles: ['organization_officer'],
    permissions: [],
  });
  const response = await request(app)
    .post('/organizations/7/tasks/3/update')
    .type('form')
    .send({ action: 'verify' });

  assert.equal(response.status, 302);
  assert.equal(fake.updates.length, 1);
  assert.equal(fake.committed, true);
});

test('cancelling a task preserves its history instead of deleting the record', async (t) => {
  let status = 'todo';
  const cancelled = [];
  let historyRecords = 0;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Task', created_by: 44,
          assigned_by: 44, assigned_to: 55, status,
        }]];
      }
      if (sql.includes('SELECT a.stored_filename')) return [[]];
      if (sql.includes("UPDATE organization_tasks SET status = 'cancelled'")) {
        cancelled.push(params);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) {
        historyRecords += 1;
        return [{ insertId: historyRecords }];
      }
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const { deleteTask } = require('../services/organization-workspace.service');

  await assert.rejects(
    deleteTask({ organizationId: 7, taskId: 3, actorId: 66 }),
    { status: 403, message: /original task assigner/ }
  );
  status = 'pending_verification';
  await deleteTask({ organizationId: 7, taskId: 3, actorId: 44 });
  assert.deepEqual(cancelled, [[3, 7, 'pending_verification']]);
  assert.equal(historyRecords, 1);
  assert.deepEqual(cancelled[0].slice(0, 2), [3, 7]);
});

test('submission files are content-validated and linked to an immutable history version', async (t) => {
  const storagePath = loadConfig().documents.storagePath;
  const temporaryPath = path.join(storagePath, '.uploads', `${randomUUID()}.upload`);
  const insertedAttachments = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'member', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Submit report', assigned_to: 55,
          created_by: 44, assigned_by: 44, reviewer_id: 44, status: 'in_progress', submission_version: 0,
        }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 44 }]];
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('UPDATE organization_tasks')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 31 }];
      if (sql.includes('INSERT INTO organization_task_attachments')) {
        insertedAttachments.push(params);
        return [{ insertId: 41 }];
      }
      if (sql.includes('INSERT INTO notifications') || sql.includes('INSERT INTO audit_logs')) {
        return [{ insertId: 1, affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  await fs.mkdir(path.dirname(temporaryPath), { recursive: true });
  await fs.writeFile(temporaryPath, Buffer.from('%PDF-1.7\nValid test document'));
  t.mock.method(pool, 'getConnection', async () => connection);
  const { updateTask } = require('../services/organization-workspace.service');
  let storedPath;
  try {
    await updateTask({
      organizationId: 7,
      taskId: 3,
      actorId: 55,
      assignedTaskOnly: true,
      input: { action: 'submit', completionNote: 'The report is attached.' },
      files: [{
        path: temporaryPath,
        originalname: 'report.pdf',
        mimetype: 'application/pdf',
        size: 29,
      }],
    });

    assert.equal(insertedAttachments.length, 1);
    assert.equal(insertedAttachments[0][0], 31);
    assert.equal(insertedAttachments[0][2], 'report.pdf');
    assert.equal(insertedAttachments[0][3], 'application/pdf');
    storedPath = path.join(storagePath, insertedAttachments[0][1]);
    assert.equal(path.dirname(storedPath), storagePath);
    assert.match(insertedAttachments[0][1], /^[0-9a-f-]+\.pdf$/i);
    await fs.access(storedPath);
    await assert.rejects(fs.access(temporaryPath), { code: 'ENOENT' });
  } finally {
    if (storedPath) await fs.rm(storedPath, { force: true });
    await fs.rm(temporaryPath, { force: true });
  }
});

test('SSC and College Council task verification use the same organization-scoped workflow', async (t) => {
  const verifiedOrganizations = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => assert.fail('Authorized verification should not roll back'),
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: params[0], organization_id: params[1], title: 'Organization task',
          assigned_to: 55, assigned_by: 44, status: 'pending_verification', submission_version: 1,
        }]];
      }
      if (sql.includes('SELECT submission_version, actor_user_id')) {
        return [[{ submission_version: 1, actor_user_id: 55 }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        verifiedOrganizations.push(params[6]);
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const { updateTask } = require('../services/organization-workspace.service');

  for (const organizationId of [4, 7]) {
    await updateTask({
      organizationId,
      taskId: organizationId,
      actorId: 44,
      input: { action: 'verify' },
    });
  }

  assert.deepEqual(verifiedOrganizations, [4, 7]);
});

test('an officer without position-specific task-manage permission can verify a task', async (t) => {
  let updates = 0;
  let committed = false;
  let notifiedAssignee = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Task',
          assigned_to: 55, assigned_by: 44, status: 'pending_verification', submission_version: 1,
        }]];
      }
      if (sql.includes('SELECT submission_version, actor_user_id')) {
        return [[{ submission_version: 1, actor_user_id: 55 }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[]];
      if (sql.includes('UPDATE organization_tasks')) {
        updates += 1;
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) {
        notifiedAssignee = params[0] === 55;
        return [{ insertId: 1 }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql} ${JSON.stringify(params)}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await require('../services/organization-workspace.service').updateTask({
    organizationId: 7, taskId: 3, actorId: 44, input: { action: 'verify' },
  });
  assert.equal(updates, 1);
  assert.equal(notifiedAssignee, true);
  assert.equal(committed, true);
});

test('assignees cannot set a task directly to completed without verification', async (t) => {
  let updates = 0;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => assert.fail('Direct completion must not commit'),
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'member', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Task', assigned_to: 55,
          created_by: 44, assigned_by: 44, status: 'in_progress',
        }]];
      }
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        updates += 1;
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    require('../services/organization-workspace.service').updateTask({
      organizationId: 7, taskId: 3, actorId: 55, assignedTaskOnly: true,
      input: { status: 'completed' },
    }),
    { status: 403, message: /submit the task for review/ }
  );
  assert.equal(updates, 0);
});

test('returning a task requires a written reason, notifies the assignee, and permits resubmission', async (t) => {
  const taskState = { status: 'pending_verification', revision_reason: null, submission_version: 1 };
  const notifications = [];
  const history = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('SELECT om.membership_role, om.membership_status')) {
        return [[{ membership_role: 'officer', membership_status: 'active' }]];
      }
      if (sql.includes('SELECT * FROM organization_tasks')) {
        return [[{
          id: 3, organization_id: 7, title: 'Prepare meeting room',
          assigned_to: 55, created_by: 44, assigned_by: 44,
          reviewer_id: 44,
          status: taskState.status, priority: 'normal', event_id: null, submission_version: taskState.submission_version,
          revision_reason: taskState.revision_reason,
        }]];
      }
      if (sql.includes('SELECT submission_version, actor_user_id')) {
        return [[{ submission_version: taskState.submission_version, actor_user_id: 55 }]];
      }
      if (sql.includes('membership_role IN')) return [[{ user_id: 44 }]];
      if (sql.includes('SELECT id FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('UPDATE organization_tasks')) {
        if (params[0] === 'needs_more_work') {
          taskState.status = params[0];
          taskState.revision_reason = params[3];
        } else if (params[5] === 'pending_verification') {
          taskState.status = params[5];
          taskState.submission_version = params[10];
        } else if (params[5] === 'in_progress') {
          taskState.status = params[5];
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO notifications')) {
        notifications.push(params);
        return [{ insertId: notifications.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) {
        history.push({ type: params[3], version: params[4], revisionReason: params[6] });
        return [{ insertId: history.length }];
      }
      if (sql.includes('INSERT INTO organization_task_history')) return [{ insertId: 1 }];
      if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected connection query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const { updateTask } = require('../services/organization-workspace.service');

  await assert.rejects(
    updateTask({ organizationId: 7, taskId: 3, actorId: 44, input: { action: 'return' } }),
    { status: 400, message: /Provide a reason/ }
  );
  assert.equal(notifications.length, 0);

  await updateTask({
    organizationId: 7, taskId: 3, actorId: 44,
    input: { action: 'return', revisionReason: 'Please correct the room layout.' },
  });
  assert.equal(taskState.status, 'needs_more_work');
  assert.equal(taskState.revision_reason, 'Please correct the room layout.');
  assert.equal(notifications.at(-1)[0], 55);
  assert.match(notifications.at(-1)[3], /Please correct the room layout/);
  assert.equal(notifications.at(-1)[7], 'organization-task:3:return:1:55');
  assert.deepEqual(history[0], {
    type: 'revision_requested',
    version: 1,
    revisionReason: 'Please correct the room layout.',
  });

  await assert.rejects(
    updateTask({
      organizationId: 7, taskId: 3, actorId: 55, assignedTaskOnly: true,
      input: { action: 'submit', completionNote: 'Corrections are complete.' },
    }),
    { status: 409, message: /Move the task back to In Progress/ }
  );
  await updateTask({
    organizationId: 7, taskId: 3, actorId: 55, assignedTaskOnly: true,
    input: { action: 'save_progress', status: 'in_progress', progressNote: 'The layout was corrected.' },
  });
  assert.equal(taskState.status, 'in_progress');

  await updateTask({
    organizationId: 7, taskId: 3, actorId: 55, assignedTaskOnly: true,
    input: { action: 'submit', completionNote: 'Corrections are complete.' },
  });
  assert.equal(taskState.status, 'pending_verification');
  assert.equal(taskState.submission_version, 2);
  assert.equal(notifications.at(-1)[0], 44);
  assert.equal(history[1].type, 'progress_saved');
  assert.equal(history[2].type, 'resubmitted');
  assert.equal(history[2].version, 2);
});

test.after(async () => {
  await closePool();
});

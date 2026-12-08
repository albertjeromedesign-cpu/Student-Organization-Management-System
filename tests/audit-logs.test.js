const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ejs = require('ejs');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const auditService = require('../services/audit.service');
const auditLogsController = require('../controllers/audit-logs.controller');
const organizationWorkspaceRouter = require('../routes/organization-workspace.routes');
const adminRouter = require('../routes/admin.routes');
const {
  AuditLogQueryError,
  PAGE_SIZES,
  normalizeAuditFilters,
  listAuditLogPage,
  listAuditLogActions,
} = require('../services/audit-log-query.service');
const { ORGANIZATION_PERMISSION_KEYS, PERMISSION_DETAILS } = require('../config/permission-keys');
const { resolveActiveNav } = require('../utils/navigation');

function createRouterTestApp(router, mountPath, currentUser) {
  const app = express();
  app.use((req, res, next) => {
    req.currentUser = currentUser;
    res.renderPage = (view, locals) => res.status(200).json({
      view,
      activeNav: locals.activeNav,
      totalRecords: locals.pagination?.totalRecords,
    });
    next();
  });
  app.use(mountPath, router);
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: error.message });
  });
  app.use((req, res) => res.status(404).json({ message: 'Not found.' }));
  return app;
}

test('audit filters validate date ranges, page sizes, and organization IDs', () => {
  assert.equal(normalizeAuditFilters({}).pageSize, 10);
  assert.deepEqual(PAGE_SIZES, [10, 25, 50, 100]);
  const filters = normalizeAuditFilters({
    scope: 'organization',
    organizationId: '9',
    page: '2',
    pageSize: '50',
    from: '2025-02-01',
    to: '2025-02-28',
  });
  assert.deepEqual(
    {
      scope: filters.scope,
      organizationId: filters.organizationId,
      page: filters.page,
      pageSize: filters.pageSize,
      offset: filters.offset,
    },
    { scope: 'organization', organizationId: 9, page: 2, pageSize: 50, offset: 50 }
  );
  assert.throws(
    () => normalizeAuditFilters({ scope: 'organization', organizationId: '0' }),
    AuditLogQueryError
  );
  assert.throws(
    () => normalizeAuditFilters({ from: '2025-02-29' }),
    AuditLogQueryError
  );
  assert.throws(
    () => normalizeAuditFilters({ from: '2025-03-01', to: '2025-02-28' }),
    AuditLogQueryError
  );
  assert.throws(
    () => normalizeAuditFilters({ pageSize: '30' }),
    AuditLogQueryError
  );
});

test('System Admin organization-scope queries bind the selected organization and page filters', async () => {
  const statements = [];
  const executor = {
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('COUNT(*) AS total')) return [[{ total: '101' }]];
      return [[{ id: 4, action: 'membership.updated' }]];
    },
  };
  const filters = normalizeAuditFilters({
    scope: 'organization',
    organizationId: '9',
    action: 'membership.updated',
    from: '2025-02-01',
    to: '2025-02-28',
    search: 'alex',
    page: '2',
    pageSize: '50',
  });

  const result = await listAuditLogPage(filters, executor);
  assert.equal(result.total, 101);
  assert.equal(result.rows[0].action, 'membership.updated');
  assert.equal(statements.length, 2);
  for (const statement of statements) {
    assert.match(statement.sql, /JSON_EXTRACT\(a\.details, '\$\.organizationId'\)/);
    assert.match(statement.sql, /event_collaborators scoped_collaborator/);
    assert.match(statement.sql, /a\.target_type = 'organization'/);
    assert.equal(statement.params.slice(0, 6).filter((value) => value === '9' || value === 9).length, 6);
  }
  assert.ok(statements[0].params.includes('2025-02-01 00:00:00'));
  assert.ok(statements[0].params.includes('2025-02-28 00:00:00'));
  assert.deepEqual(statements[1].params.slice(-2), [50, 50]);
  assert.match(statements[1].sql, /LIMIT \? OFFSET \?/);
});

test('System Admin organization action options stay scoped and missing selection returns no records', async () => {
  let actionQuery;
  const executor = {
    execute: async (sql, params = []) => {
      actionQuery = { sql, params };
      return [[{ action: 'event.updated' }]];
    },
  };
  const filters = normalizeAuditFilters({ scope: 'organization', organizationId: '12' });
  assert.deepEqual(await listAuditLogActions(filters, executor), ['event.updated']);
  assert.match(actionQuery.sql, /JSON_EXTRACT\(a\.details, '\$\.eventOrganizationId'\)/);
  assert.equal(actionQuery.params[0], '12');

  let called = false;
  const missingSelection = normalizeAuditFilters({ scope: 'organization' });
  const empty = await listAuditLogPage(missingSelection, {
    execute: async () => {
      called = true;
      return [[], []];
    },
  });
  assert.deepEqual(empty, { rows: [], total: 0, page: 1 });
  assert.equal(called, false);
});

test('pagination clamps a page beyond the filtered result range before querying rows', async () => {
  const statements = [];
  const executor = {
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('COUNT(*) AS total')) return [[{ total: 31 }]];
      return [[{ id: 31 }]];
    },
  };
  const filters = normalizeAuditFilters({ scope: 'system', page: '99', pageSize: '25' });
  const result = await listAuditLogPage(filters, executor);

  assert.equal(result.page, 2);
  assert.equal(result.total, 31);
  assert.deepEqual(statements[1].params.slice(-2), [25, 25]);
});

test('organization Audit Logs permission is absent and migration retires only that permission', () => {
  const root = path.join(__dirname, '..');
  const migration = fs.readFileSync(
    path.join(root, 'database', 'migrations', '066_retire_organization_audit_view_permission.sql'),
    'utf8',
  );
  const deletes = [...migration.matchAll(
    /DELETE FROM `([^`]+)`\s+WHERE `permission_key` = '([^']+)'/g,
  )].map(([, table, permissionKey]) => [table, permissionKey]);

  assert.equal(ORGANIZATION_PERMISSION_KEYS.includes('organization.audit_view'), false);
  assert.equal(PERMISSION_DETAILS['organization.audit_view'], undefined);
  assert.deepEqual(deletes, [
    ['user_permissions', 'organization.audit_view'],
    ['organization_permission_grants', 'organization.audit_view'],
    ['organization_member_permission_overrides', 'organization.audit_view'],
  ]);
  assert.match(migration, /VALUES \('066_retire_organization_audit_view_permission'\)/);
  assert.doesNotMatch(migration, /\b(?:DROP|TRUNCATE)\b|audit_logs/i);
});

test('organization workspace has no Audit Logs route or navigation entry', () => {
  const root = path.join(__dirname, '..');
  const workspaceRoutes = fs.readFileSync(path.join(root, 'routes', 'organization-workspace.routes.js'), 'utf8');
  const workspaceNavigation = fs.readFileSync(path.join(root, 'views', 'organization', 'partials', 'nav.ejs'), 'utf8');
  const layout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');

  assert.equal(resolveActiveNav('/admin/audit-logs'), 'admin-audit-logs');
  assert.equal(resolveActiveNav('/organizations/9/audit-logs'), null);
  assert.doesNotMatch(workspaceRoutes, /audit-logs|auditLogsController/);
  assert.doesNotMatch(workspaceNavigation, /Audit Logs|audit-logs|canViewAuditLogs/);
  assert.doesNotMatch(layout, /audit-logs/);
});

test('an active organization member cannot access the retired Audit Logs endpoint', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organizations WHERE id = ?')) {
      return [[{ id: 9, name: 'Student Council', organization_status: 'active' }]];
    }
    if (sql.includes("r.name = 'system_admin'")) return [[]];
    if (sql.includes('om.position_title')) {
      return [[{
        id: 71,
        organization_id: 9,
        user_id: 33,
        membership_status: 'active',
        position_title: 'Officer',
      }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2025, name: '2025-2026', start_year: 2025, end_year: 2026, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [[{
        id: 81,
        academic_year_id: 2025,
        position_id: 4,
        position_title: 'Officer',
        position_is_active: 1,
      }]];
    }
    if (sql.includes('FROM organization_president_authorities')) return [[]];
    if (sql.includes('SELECT om.id')) return [[{ id: 71 }]];
    if (sql.includes('FROM organization_permission_grants')) return [[]];
    if (sql.includes('FROM organization_member_permission_overrides')) return [[]];
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected organization route query: ${sql}`);
  });

  const app = createRouterTestApp(organizationWorkspaceRouter, '/organizations', {
    id: 33,
    accountStatus: 'active',
    roles: ['student'],
  });
  const response = await request(app)
    .get('/organizations/9/audit-logs')
    .set('Accept', 'application/json');

  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { message: 'Not found.' });
});

test('System Admin Audit Logs remains available only to System Administrators', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('INSERT INTO audit_logs')) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT id, name FROM organizations')) {
      return [[{ id: 9, name: 'Student Council' }]];
    }
    if (sql.includes('SELECT DISTINCT a.action')) return [[{ action: 'organization.updated' }]];
    if (sql.includes('SELECT COUNT(*) AS total')) return [[{ total: 1 }]];
    if (sql.includes('FROM audit_logs a')) {
      return [[{
        id: 5,
        action: 'organization.updated',
        organization_name: 'Student Council',
        created_at: new Date('2025-01-01T10:00:00Z'),
      }]];
    }
    throw new Error(`Unexpected System Admin audit query: ${sql}`);
  });

  const memberApp = createRouterTestApp(adminRouter, '/admin', {
    id: 33,
    accountStatus: 'active',
    roles: ['student'],
    permissions: ['system.audit_view'],
  });
  const memberResponse = await request(memberApp)
    .get('/admin/audit-logs')
    .set('Accept', 'application/json');
  assert.equal(memberResponse.status, 403);

  const inactiveAdminApp = createRouterTestApp(adminRouter, '/admin', {
    id: 2,
    accountStatus: 'inactive',
    roles: ['system_admin'],
  });
  const inactiveAdminResponse = await request(inactiveAdminApp)
    .get('/admin/audit-logs')
    .set('Accept', 'application/json');
  assert.equal(inactiveAdminResponse.status, 403);

  const adminApp = createRouterTestApp(adminRouter, '/admin', {
    id: 1,
    accountStatus: 'active',
    roles: ['system_admin'],
  });
  const adminResponse = await request(adminApp)
    .get('/admin/audit-logs')
    .set('Accept', 'application/json');
  assert.equal(adminResponse.status, 200);
  assert.deepEqual(adminResponse.body, {
    view: 'audit-logs/list',
    activeNav: 'admin-audit-logs',
    totalRecords: 1,
  });
});

test('shared audit event recording still inserts sanitized records', async (t) => {
  let inserted;
  t.mock.method(pool, 'execute', async (sql, params) => {
    inserted = { sql, params };
    return [{ affectedRows: 1 }];
  });

  await auditService.logAuditEvent({
    actorUserId: 33,
    action: 'organization.audit_feature.removed',
    targetType: 'organization',
    targetId: 9,
    details: { organizationId: 9, password: 'must-not-be-recorded' },
  });

  assert.match(inserted.sql, /INSERT INTO audit_logs/);
  assert.equal(inserted.params[1], 'organization.audit_feature.removed');
  assert.equal(inserted.params[2], 'organization');
  assert.equal(inserted.params[3], '9');
  assert.equal(inserted.params[4], '{"organizationId":9}');
});

test('audit log page template renders filters, pagination, and before/after record details', async () => {
  const root = path.join(__dirname, '..');
  const html = await ejs.renderFile(path.join(root, 'views', 'audit-logs', 'list.ejs'), {
    pageTitle: 'Audit Logs',
    activeNav: 'admin-audit-logs',
    extraStyles: [],
    extraScripts: [],
    auditLogs: [{
      id: 9,
      actor_name: 'Admin Example',
      actor_email: 'admin.with.a.long.account.name@example.cspc.edu.ph',
      timestampIso: '2025-01-01T10:00:00.000Z',
      timestampLabel: 'Jan 1, 2025, 10:00 AM',
      action: 'organization.membership.permission.updated',
      organization_name: 'Student Council',
      target_type: 'organization_membership_assignment_identifier',
      target_id: '9',
      detailsFormatted: '{\n  "before": {"name": "Old"},\n  "after": {"name": "New"}\n}',
      beforeAvailable: true,
      beforeFormatted: '{\n  "name": "Old"\n}',
      afterAvailable: true,
      afterFormatted: '{\n  "name": "New"\n}',
    }],
    auditActions: ['organization.membership.permission.updated'],
    organizations: [{ id: 9, name: 'Student Council' }],
    filters: {
      scope: 'organization',
      organizationId: 9,
      action: 'organization.membership.permission.updated',
      from: '',
      to: '',
      search: '',
      pageSize: 10,
    },
    pageSizes: [10, 25, 50, 100],
    pagination: {
      currentPage: 1,
      totalPages: 1,
      totalRecords: 1,
      hasPrevious: false,
      hasNext: false,
      previousHref: null,
      nextHref: null,
      pageHref: (page) => `/admin/audit-logs?page=${page}`,
    },
    filterAction: '/admin/audit-logs',
    exportHref: '/admin/audit-logs/export.csv',
    emptyMessage: 'No audit records match the selected filters.',
  });

  assert.match(html, /Activity type/);
  assert.match(html, /Organization/);
  assert.match(html, /Showing 1–1 of 1/);
  assert.match(html, /placeholder="Actor, action, organization, etc\."/);
  assert.match(html, /href="\/admin\/audit-logs\/export\.csv"/);
  assert.match(html, /href="\/admin">Back to dashboard/);
  assert.match(html, /class="page-admin-audit-logs page-audit-logs"/);
  assert.match(html, /Review recorded system activities and monitor important changes\./);
  assert.match(html, /class="form-actions audit-logs__header-actions"/);
  assert.match(html, /data-lucide="download"/);
  assert.equal((html.match(/Export CSV/g) || []).length, 1);
  assert.match(html, /<section class="panel audit-logs__module"/);
  assert.doesNotMatch(html, /<section class="panel audit-logs__filters"/);
  assert.equal((html.match(/class="panel audit-logs__module"/g) || []).length, 1);
  assert.match(html, /audit-log-filter-form__primary/);
  assert.match(html, /audit-log-filter-form__search-row[\s\S]*Apply filters/);
  assert.match(html, /<select name="scope" data-audit-scope>[\s\S]*?<option value="system"\s*>System-wide<\/option>[\s\S]*?<option value="organization" selected>Organization<\/option>[\s\S]*?<\/select>/);
  assert.match(html, /<select name="action">[\s\S]*?<option value="" >All activity types<\/option>[\s\S]*?<option value="organization\.membership\.permission\.updated" selected>organization\.membership\.permission\.updated<\/option>[\s\S]*?<\/select>/);
  assert.doesNotMatch(html, /data-audit-dropdown|audit-filter-select__|role="listbox"/);
  assert.match(html, /value="10" selected/);
  assert.equal((html.match(/name="pageSize"/g) || []).length, 1);
  assert.equal((html.match(/class="audit-logs__pagination"/g) || []).length, 1);
  assert.equal((html.match(/class="table-pagination__controls"/g) || []).length, 1);
  assert.doesNotMatch(html, /class="audit-logs__count"|1 records/);
  assert.match(html, /data-adaptive-pagination="off"/);
  assert.match(html, /aria-label="Previous page" disabled/);
  assert.match(html, /aria-label="Next page" disabled/);
  assert.match(html, /href="\/admin\/audit-logs\?page=1"[\s\S]*?aria-current="page"/);
  assert.match(html, /data-audit-details-toggle/);
  assert.match(html, /<tr class="audit-log-record-row">[\s\S]*?<\/tr>\s*<tr class="audit-log-details-row" id="audit-details-9" hidden>\s*<td colspan="6">\s*<div class="audit-log-details__content">/);
  assert.match(html, /aria-controls="audit-details-9"/);
  assert.doesNotMatch(html, /<details|<summary/);
  assert.match(html, /class="audit-log-value-badge" title="organization\.membership\.permission\.updated"/);
  assert.match(html, /title="admin\.with\.a\.long\.account\.name@example\.cspc\.edu\.ph"/);
  assert.match(html, /title="organization_membership_assignment_identifier #9"/);
  assert.match(html, /Audit metadata/);
  assert.match(html, /organization_membership_assignment_identifier #9<\/dd>/);
  assert.match(html, /<h3>Before<\/h3>/);
  assert.match(html, /<h3>After<\/h3>/);
  assert.match(html, /Recorded details/);

  const styles = fs.readFileSync(path.join(root, 'public', 'css', 'pages.css'), 'utf8');
  const auditStyles = styles.slice(styles.indexOf('.audit-logs__table {'), styles.indexOf('.audit-logs__empty {'));
  assert.match(auditStyles, /\.audit-logs__table th,[\s\S]*?vertical-align:\s*top;/);
  assert.match(auditStyles, /\.audit-logs__table \.audit-log-record-row td:nth-child\(5\)/);
  assert.doesNotMatch(auditStyles, /\.audit-logs__table td:nth-child/);
  assert.match(auditStyles, /\.audit-log-details__metadata\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,/);
  assert.match(auditStyles, /\.audit-log-details-row\s*>\s*td\s*\{[^}]*vertical-align:\s*top;/);
  assert.match(auditStyles, /\.audit-log-value-badge\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  assert.doesNotMatch(auditStyles, /break-all|break-words|text-overflow:\s*ellipsis/);
});

test('audit log details toggle expands and collapses the full-width row', () => {
  let clickHandler;
  const attributes = new Map([['aria-expanded', 'false'], ['aria-controls', 'audit-details-9']]);
  const toggledClasses = new Set();
  const trigger = {
    getAttribute(name) {
      return attributes.get(name);
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    classList: {
      toggle(name, enabled) {
        if (enabled) toggledClasses.add(name);
        else toggledClasses.delete(name);
      },
    },
  };
  const detailsRow = { hidden: true };
  const document = {
    querySelectorAll() {
      return [];
    },
    addEventListener(name, handler) {
      if (name === 'click') clickHandler = handler;
    },
    getElementById(id) {
      return id === 'audit-details-9' ? detailsRow : null;
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'audit-logs.js'), 'utf8');

  vm.runInNewContext(source, { document });
  clickHandler({ target: { closest: () => trigger } });
  assert.equal(detailsRow.hidden, false);
  assert.equal(attributes.get('aria-expanded'), 'true');
  assert.equal(toggledClasses.has('is-expanded'), true);

  clickHandler({ target: { closest: () => trigger } });
  assert.equal(detailsRow.hidden, true);
  assert.equal(attributes.get('aria-expanded'), 'false');
  assert.equal(toggledClasses.has('is-expanded'), false);
});

test('system audit log controller builds a complete filtered page model', async (t) => {
  let pageQueryParams;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('SELECT id, name FROM organizations')) {
      return [[{ id: 9, name: 'Student Council' }]];
    }
    if (sql.includes('SELECT DISTINCT a.action')) {
      return [[{ action: 'organization.updated' }]];
    }
    if (sql.includes('SELECT COUNT(*) AS total')) return [[{ total: 1 }]];
    if (sql.includes('FROM audit_logs a')) {
      if (sql.includes('LIMIT ? OFFSET ?')) pageQueryParams = params.slice(-2);
      return [[{
        id: 2,
        actor_name: 'Admin Example',
        actor_email: 'admin@example.test',
        action: 'organization.updated',
        target_type: 'organization',
        target_id: '9',
        organization_name: 'Student Council',
        details: { before: 'Old', after: 'New' },
        created_at: new Date('2025-01-01T10:00:00Z'),
      }]];
    }
    throw new Error(`Unexpected audit page query: ${sql}`);
  });

  let renderedView;
  let renderedLocals;
  await auditLogsController.showSystemAuditLogs({ query: { scope: 'system' } }, {
    renderPage(view, locals) {
      renderedView = view;
      renderedLocals = locals;
    },
  }, (error) => { throw error; });

  assert.equal(renderedView, 'audit-logs/list');
  assert.equal(renderedLocals.pagination.totalRecords, 1);
  assert.equal(renderedLocals.pagination.currentPage, 1);
  assert.deepEqual(pageQueryParams, [10, 0]);
  assert.equal(renderedLocals.filters.pageSize, 10);
  assert.equal(renderedLocals.pagination.pageHref(2), '/admin/audit-logs?scope=system&page=2');
  assert.deepEqual(renderedLocals.auditActions, ['organization.updated']);
  assert.equal(renderedLocals.organizations[0].id, 9);
  assert.equal(renderedLocals.auditLogs[0].beforeFormatted, '"Old"');
  assert.equal(renderedLocals.auditLogs[0].afterFormatted, '"New"');
});

test('CSV export preserves selected filters, streams all rows, and prevents spreadsheet formula execution', async (t) => {
  const queries = [];
  let auditRowsReturned = false;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes('SELECT id, name FROM organizations')) {
      return [[{ id: 9, name: 'Student Council' }]];
    }
    if (sql.includes('FROM audit_logs a')) {
      if (auditRowsReturned) return [[]];
      auditRowsReturned = true;
      return [[{
        actor_name: '=HYPERLINK("https://example.test")',
        created_at: new Date('2025-01-01T10:00:00Z'),
        action: 'organization.updated',
        organization_name: 'Student Council',
        target_type: 'organization',
        target_id: '9',
        details: { before: 'Old', after: 'New' },
      }]];
    }
    throw new Error(`Unexpected audit export query: ${sql}`);
  });

  const output = [];
  const responseHeaders = {};
  const response = {
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(headers) {
      Object.assign(responseHeaders, headers);
      return this;
    },
    write(chunk) {
      this.headersSent = true;
      output.push(chunk);
    },
    end() {
      this.ended = true;
    },
  };
  let nextError;
  await auditLogsController.exportSystemAuditLogs({
    query: {
      scope: 'organization',
      organizationId: '9',
      action: 'organization.updated',
    },
  }, response, (error) => { nextError = error; });

  assert.equal(nextError, undefined);
  assert.equal(response.statusCode, 200);
  assert.equal(response.ended, true);
  assert.match(responseHeaders['Content-Disposition'], /audit-logs-9\.csv/);
  assert.ok(queries.some(({ sql, params }) => (
    sql.includes('JSON_EXTRACT(a.details, \'$.organizationId\')')
      && params.includes('9')
  )));
  const csv = output.join('');
  assert.match(csv, /"Actor","Timestamp","Action","Organization","Affected record","Details"/);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"organization\.updated"/);
  assert.match(csv, /before/);
  assert.match(csv, /Old/);
});

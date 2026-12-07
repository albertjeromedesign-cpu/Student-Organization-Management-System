const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ejs = require('ejs');
const { pool } = require('../config/database');
const auditService = require('../services/audit.service');
const auditLogsController = require('../controllers/audit-logs.controller');
const {
  AuditLogQueryError,
  PAGE_SIZES,
  normalizeAuditFilters,
  listAuditLogPage,
  listAuditLogActions,
} = require('../services/audit-log-query.service');
const { canViewOrganizationAuditLogs } = require('../utils/organization-audit-permissions');
const { baseLocals } = require('../utils/organization-workspace-locals');
const requireOrganizationAuditAccess = require('../middleware/require-organization-audit-access');
const { ORGANIZATION_PERMISSION_KEYS } = require('../config/permission-keys');
const { resolveActiveNav } = require('../utils/navigation');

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

test('organization audit queries bind the selected organization and page filters', async () => {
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

test('organization action options remain scoped and missing organization selection returns no records', async () => {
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

test('organization audit access uses explicit President Authority or the audit-view permission', async (t) => {
  assert.equal(canViewOrganizationAuditLogs({ isSystemAdmin: true }), true);
  assert.equal(canViewOrganizationAuditLogs({
    permissions: [],
    hasPresidentAuthority: true,
  }), true);
  assert.equal(canViewOrganizationAuditLogs({
    permissions: ['organization.membership_manage'],
    hasPresidentAuthority: false,
    membership: { membership_role: 'president', position_title: 'President' },
  }), false);
  assert.equal(canViewOrganizationAuditLogs({
    permissions: ['organization.membership_manage'],
    hasPresidentAuthority: false,
  }), false);
  assert.equal(canViewOrganizationAuditLogs({
    permissions: ['organization.audit_view'],
    hasPresidentAuthority: true,
  }), true);
  assert.equal(canViewOrganizationAuditLogs({
    permissions: ['organization.audit_view'],
    hasPresidentAuthority: false,
  }), true);
  assert.ok(ORGANIZATION_PERMISSION_KEYS.includes('organization.audit_view'));

  t.mock.method(auditService, 'logAuditEvent', async () => {});
  const allowedRequest = {
    isSystemAdminForOrganization: false,
    currentOrganizationPermissions: ['organization.audit_view'],
    currentMembership: { position_title: 'Treasurer' },
    isPresidentAuthority: false,
  };
  let allowedNext = false;
  await requireOrganizationAuditAccess(allowedRequest, {}, () => { allowedNext = true; });
  assert.equal(allowedNext, true);

  const presidentRequest = {
    isSystemAdminForOrganization: false,
    currentOrganizationPermissions: [],
    isPresidentAuthority: true,
  };
  let presidentNext = false;
  await requireOrganizationAuditAccess(presidentRequest, {}, () => { presidentNext = true; });
  assert.equal(presidentNext, true);

  const deniedRequest = {
    currentUser: { id: 3 },
    currentOrganization: { id: 9 },
    currentOrganizationPermissions: ['organization.event_view'],
    currentMembership: { position_title: 'Officer' },
    isPresidentAuthority: false,
    ip: '127.0.0.1',
  };
  let deniedError;
  await requireOrganizationAuditAccess(deniedRequest, {}, (error) => { deniedError = error; });
  assert.equal(deniedError.status, 403);
});

test('audit log navigation paths resolve active states and workspace links stay permission-gated', () => {
  const root = path.join(__dirname, '..');
  const workspaceRoutes = fs.readFileSync(path.join(root, 'routes', 'organization-workspace.routes.js'), 'utf8');
  const workspaceNavigation = fs.readFileSync(path.join(root, 'views', 'organization', 'partials', 'nav.ejs'), 'utf8');
  const layout = fs.readFileSync(path.join(root, 'views', 'layouts', 'main.ejs'), 'utf8');

  assert.equal(resolveActiveNav('/admin/audit-logs'), 'admin-audit-logs');
  assert.equal(resolveActiveNav('/organizations/9/audit-logs'), 'workspace-audit-logs');
  assert.match(workspaceRoutes, /auditLogsController\.requireOrganizationAuditAccess/);
  assert.match(workspaceNavigation, /if \(locals\.canViewAuditLogs\)[\s\S]*?\/audit-logs/);
  assert.match(layout, /workspace\|minutes\|members\|applications\|calendar\|events\|documents\|audit-logs/);
});

test('organization audit pages retain the existing permission-aware workspace navigation locals', () => {
  const locals = baseLocals({
    currentOrganization: { id: 9, name: 'Student Council', membership_applications_open: 1 },
    currentMembership: { position_title: 'President' },
    currentOrganizationPermissions: [
      'organization.event_view',
      'organization.document_view',
      'organization.minutes_view',
    ],
    isPresidentAuthority: true,
    isSystemAdminForOrganization: false,
    originalUrl: '/organizations/9/audit-logs',
  });

  assert.equal(locals.activeNav, 'workspace-audit-logs');
  assert.equal(locals.canViewAuditLogs, true);
  assert.equal(locals.canManageMembers, true);
  assert.equal(locals.canManageMembershipApplications, true);
  assert.equal(locals.canViewEvents, true);
  assert.equal(locals.canViewDocuments, true);
  assert.equal(locals.canViewMinutes, true);
  assert.equal(locals.canManageMembershipApplications, true);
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
    scopeSelectable: true,
    organizationScoped: false,
    organization: null,
    membership: null,
    canViewAuditLogs: true,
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
  assert.equal((html.match(/data-audit-dropdown>/g) || []).length, 2);
  assert.match(html, /role="listbox" aria-label="Activity type options"/);
  assert.match(html, /data-lucide="circle-check"/);
  assert.match(html, /value="10" selected/);
  assert.equal((html.match(/name="pageSize"/g) || []).length, 1);
  assert.equal((html.match(/class="audit-logs__pagination"/g) || []).length, 1);
  assert.equal((html.match(/class="table-pagination__controls"/g) || []).length, 1);
  assert.match(html, /data-adaptive-pagination="off"/);
  assert.match(html, /aria-label="Previous page" disabled/);
  assert.match(html, /aria-label="Next page" disabled/);
  assert.match(html, /href="\/admin\/audit-logs\?page=1"[\s\S]*?aria-current="page"/);
  assert.match(html, /data-audit-details-toggle/);
  assert.doesNotMatch(html, /<details|<summary/);
  assert.match(html, /class="audit-log-value-badge" title="organization\.membership\.permission\.updated"/);
  assert.match(html, /title="admin\.with\.a\.long\.account\.name@example\.cspc\.edu\.ph"/);
  assert.match(html, /title="organization_membership_assignment_identifier #9"/);
  assert.match(html, /Audit metadata/);
  assert.match(html, /organization_membership_assignment_identifier #9<\/dd>/);
  assert.match(html, /<h3>Before<\/h3>/);
  assert.match(html, /<h3>After<\/h3>/);
  assert.match(html, /Recorded details/);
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

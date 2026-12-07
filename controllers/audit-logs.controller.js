const {
  AuditLogQueryError,
  PAGE_SIZES,
  normalizeAuditFilters,
  listAuditLogActions,
  listAuditLogOrganizations,
  listAuditLogPage,
  listAuditLogRows,
} = require('../services/audit-log-query.service');
const requireOrganizationAuditAccess = require('../middleware/require-organization-audit-access');
const { baseLocals } = require('../utils/organization-workspace-locals');

const CSV_PAGE_SIZE = 500;
const BEFORE_KEYS = ['before', 'beforeValue', 'beforeValues', 'old', 'oldValue', 'oldValues', 'previous', 'previousValue'];
const AFTER_KEYS = ['after', 'afterValue', 'afterValues', 'new', 'newValue', 'newValues', 'next', 'nextValue'];

function parseDetails(value) {
  if (value == null || value === '') return null;
  return typeof value === 'string' ? JSON.parse(value) : value;
}

function findDetailValue(details, keys) {
  const containers = [details, details && details.changes];
  for (const container of containers) {
    if (!container || typeof container !== 'object' || Array.isArray(container)) continue;
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(container, key)) {
        return { available: true, value: container[key] };
      }
    }
  }
  return { available: false, value: undefined };
}

function serializeDetail(value) {
  return JSON.stringify(value, null, 2);
}

function formatAuditLog(row) {
  const details = parseDetails(row.details);
  const createdAt = new Date(row.created_at);
  const before = findDetailValue(details, BEFORE_KEYS);
  const after = findDetailValue(details, AFTER_KEYS);
  return {
    ...row,
    details,
    detailsFormatted: details == null ? null : serializeDetail(details),
    beforeAvailable: before.available,
    beforeFormatted: before.available ? serializeDetail(before.value) : null,
    afterAvailable: after.available,
    afterFormatted: after.available ? serializeDetail(after.value) : null,
    timestampIso: Number.isNaN(createdAt.getTime()) ? '' : createdAt.toISOString(),
    timestampLabel: Number.isNaN(createdAt.getTime())
      ? 'Unknown time'
      : createdAt.toLocaleString(),
  };
}

function filterQuery(filters, page = filters.page) {
  const params = new URLSearchParams();
  if (filters.scope) params.set('scope', filters.scope);
  if (filters.scope === 'organization' && filters.organizationId) {
    params.set('organizationId', String(filters.organizationId));
  }
  if (filters.action) params.set('action', filters.action);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.search) params.set('search', filters.search);
  if (filters.pageSize !== 10) params.set('pageSize', String(filters.pageSize));
  if (page > 1) params.set('page', String(page));
  return params.toString();
}

function buildUrl(path, filters, page) {
  const query = filterQuery(filters, page);
  return query ? `${path}?${query}` : path;
}

function toCsvCell(value) {
  let text = value == null
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  if (/^[\t\r\n ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function csvRow(values) {
  return `${values.map(toCsvCell).join(',')}\r\n`;
}

function createdAtForCsv(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

async function validateOrganizationFilter(filters) {
  const organizations = await listAuditLogOrganizations();
  if (filters.scope === 'organization' && filters.organizationId
      && !organizations.some((organization) => Number(organization.id) === filters.organizationId)) {
    throw new AuditLogQueryError('Choose a valid organization.');
  }
  return organizations;
}

async function renderAuditLogs(req, res, next, options) {
  try {
    let filters = normalizeAuditFilters(req.query, options.filterOptions);
    let organizations = [];
    if (options.allowScopeSelection) {
      organizations = await validateOrganizationFilter(filters);
    }

    const actionFilters = {
      ...filters,
      action: '',
      from: '',
      to: '',
      search: '',
    };
    const [actions, initialResult] = await Promise.all([
      listAuditLogActions(actionFilters),
      listAuditLogPage(filters),
    ]);
    const result = initialResult;
    const totalPages = Math.max(1, Math.ceil(result.total / filters.pageSize));
    const currentPage = result.page || Math.min(filters.page, totalPages);
    if (filters.page !== currentPage) {
      filters = {
        ...filters,
        page: currentPage,
        offset: (currentPage - 1) * filters.pageSize,
      };
    }
    const basePath = options.basePath;
    const exportPath = options.exportPath;
    const exportQuery = filterQuery(filters, 1);
    const exportHref = exportQuery ? `${exportPath}?${exportQuery}` : exportPath;
    const viewOptions = {
      ...(options.workspaceLocals || {}),
      pageTitle: options.pageTitle,
      activeNav: options.activeNav,
      extraStyles: options.extraStyles || [],
      extraScripts: ['/js/audit-logs.js'],
      auditLogs: result.rows.map(formatAuditLog),
      auditActions: actions,
      organizations,
      filters,
      pageSizes: PAGE_SIZES,
      pagination: {
        currentPage,
        totalPages,
        totalRecords: result.total,
        hasPrevious: currentPage > 1,
        hasNext: currentPage < totalPages,
        previousHref: currentPage > 1 ? buildUrl(basePath, filters, currentPage - 1) : null,
        nextHref: currentPage < totalPages ? buildUrl(basePath, filters, currentPage + 1) : null,
        pageHref: (page) => buildUrl(basePath, filters, page),
      },
      filterAction: basePath,
      exportHref,
      scopeSelectable: options.allowScopeSelection,
      organizationScoped: !options.allowScopeSelection,
      organization: options.organization || null,
      membership: options.membership || null,
      canViewAuditLogs: options.canViewAuditLogs === true,
      emptyMessage: filters.scope === 'organization' && !filters.organizationId
        ? 'Select an organization to view its audit logs.'
        : 'No audit records match the selected filters.',
    };
    return res.renderPage('audit-logs/list', viewOptions);
  } catch (error) {
    return next(error);
  }
}

function showSystemAuditLogs(req, res, next) {
  return renderAuditLogs(req, res, next, {
    allowScopeSelection: true,
    filterOptions: {},
    basePath: '/admin/audit-logs',
    exportPath: '/admin/audit-logs/export.csv',
    activeNav: 'admin-audit-logs',
    pageTitle: 'Audit Logs | System Administrator',
    canViewAuditLogs: true,
  });
}

function showOrganizationAuditLogs(req, res, next) {
  const organization = req.currentOrganization;
  return renderAuditLogs(req, res, next, {
    allowScopeSelection: false,
    filterOptions: {
      scope: 'organization',
      organizationId: organization.id,
    },
    basePath: `/organizations/${organization.id}/audit-logs`,
    exportPath: `/organizations/${organization.id}/audit-logs/export.csv`,
    activeNav: 'workspace-audit-logs',
    pageTitle: `Audit Logs | ${organization.name}`,
    organization,
    membership: req.currentMembership || {},
    canViewAuditLogs: true,
    extraStyles: ['/css/organization.css'],
    workspaceLocals: baseLocals(req),
  });
}

async function exportAuditLogs(req, res, next, options) {
  try {
    const filters = normalizeAuditFilters(req.query, options.filterOptions);
    if (options.allowScopeSelection) await validateOrganizationFilter(filters);

    res.status(200);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${options.filename(filters)}"`,
      'Cache-Control': 'no-store',
    });
    res.write(csvRow(['Actor', 'Timestamp', 'Action', 'Organization', 'Affected record', 'Details']));

    let offset = 0;
    while (true) {
      const rows = await listAuditLogRows(filters, { limit: CSV_PAGE_SIZE, offset });
      for (const row of rows) {
        const details = parseDetails(row.details);
        res.write(csvRow([
          row.actor_name,
          createdAtForCsv(row.created_at),
          row.action,
          row.organization_name || 'System-wide',
          [row.target_type, row.target_id].filter(Boolean).join(': '),
          details,
        ]));
      }
      if (rows.length < CSV_PAGE_SIZE) break;
      offset += rows.length;
    }
    return res.end();
  } catch (error) {
    if (res.headersSent) return res.destroy(error);
    return next(error);
  }
}

function exportSystemAuditLogs(req, res, next) {
  return exportAuditLogs(req, res, next, {
    allowScopeSelection: true,
    filterOptions: {},
    filename: (filters) => filters.scope === 'organization' && filters.organizationId
      ? `cspc-orbit-audit-logs-${filters.organizationId}.csv`
      : 'cspc-orbit-audit-logs.csv',
  });
}

function exportOrganizationAuditLogs(req, res, next) {
  const organization = req.currentOrganization;
  return exportAuditLogs(req, res, next, {
    allowScopeSelection: false,
    filterOptions: {
      scope: 'organization',
      organizationId: organization.id,
    },
    filename: () => `cspc-orbit-audit-logs-${organization.id}.csv`,
  });
}

module.exports = {
  requireOrganizationAuditAccess,
  showSystemAuditLogs,
  showOrganizationAuditLogs,
  exportSystemAuditLogs,
  exportOrganizationAuditLogs,
  toCsvCell,
  csvRow,
};

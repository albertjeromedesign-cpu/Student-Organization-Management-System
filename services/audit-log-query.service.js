const { pool } = require('../config/database');

const PAGE_SIZES = Object.freeze([10, 25, 50, 100]);
const DEFAULT_PAGE_SIZE = 10;

class AuditLogQueryError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditLogQueryError';
    this.status = 400;
  }
}

function readString(value, label) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string') throw new AuditLogQueryError(`Invalid ${label}.`);
  return value.trim();
}

function readPositiveInteger(value, label, fallback) {
  if (value == null || value === '') return fallback;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new AuditLogQueryError(`Invalid ${label}.`);
  }
  return Number(value);
}

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function normalizeAuditFilters(query = {}, options = {}) {
  const scope = options.scope || readString(query.scope, 'audit log scope') || 'system';
  if (!['system', 'organization'].includes(scope)) {
    throw new AuditLogQueryError('Choose a valid audit log scope.');
  }

  const organizationId = scope === 'organization'
    ? readPositiveInteger(options.organizationId ?? query.organizationId, 'organization', null)
    : null;
  const action = readString(query.action, 'activity type');
  const search = readString(query.search, 'search');
  const from = readString(query.from, 'start date');
  const to = readString(query.to, 'end date');
  const page = readPositiveInteger(query.page, 'page', 1);
  const pageSize = readPositiveInteger(query.pageSize, 'page size', DEFAULT_PAGE_SIZE);

  if (action.length > 100) throw new AuditLogQueryError('Activity type is too long.');
  if (search.length > 200) throw new AuditLogQueryError('Search text must be 200 characters or fewer.');
  if (from && !isValidDate(from)) throw new AuditLogQueryError('Choose a valid start date.');
  if (to && !isValidDate(to)) throw new AuditLogQueryError('Choose a valid end date.');
  if (from && to && from > to) throw new AuditLogQueryError('The start date must not be after the end date.');
  if (!PAGE_SIZES.includes(pageSize)) throw new AuditLogQueryError('Choose a valid page size.');
  if (!Number.isSafeInteger((page - 1) * pageSize)) throw new AuditLogQueryError('Invalid page.');

  return {
    scope,
    organizationId,
    action,
    search,
    from,
    to,
    page,
    pageSize,
    offset: (page - 1) * pageSize,
  };
}

function buildOrganizationScopeCondition() {
  return `(
    JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organizationId')) = ?
    OR JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organization_id')) = ?
    OR JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.eventOrganizationId')) = ?
    OR (a.target_type = 'organization' AND a.target_id = ?)
    OR (
      a.target_type = 'event'
      AND a.target_id REGEXP '^[1-9][0-9]*$'
      AND EXISTS (
        SELECT 1
        FROM events scoped_event
        WHERE scoped_event.id = CAST(a.target_id AS UNSIGNED)
          AND (
            scoped_event.organization_id = ?
            OR EXISTS (
              SELECT 1
              FROM event_collaborators scoped_collaborator
              WHERE scoped_collaborator.event_id = scoped_event.id
                AND scoped_collaborator.organization_id = ?
            )
          )
      )
    )
  )`;
}

function buildOrganizationJoin() {
  return `LEFT JOIN organizations audit_organization
    ON audit_organization.id = COALESCE(
      CASE
        WHEN JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organizationId')) REGEXP '^[1-9][0-9]*$'
        THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organizationId')) AS UNSIGNED)
      END,
      CASE
        WHEN JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organization_id')) REGEXP '^[1-9][0-9]*$'
        THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.organization_id')) AS UNSIGNED)
      END,
      CASE
        WHEN JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.eventOrganizationId')) REGEXP '^[1-9][0-9]*$'
        THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.eventOrganizationId')) AS UNSIGNED)
      END,
      CASE
        WHEN a.target_type = 'organization' AND a.target_id REGEXP '^[1-9][0-9]*$'
        THEN CAST(a.target_id AS UNSIGNED)
      END,
      CASE
        WHEN a.target_type = 'event' AND a.target_id REGEXP '^[1-9][0-9]*$'
        THEN (
          SELECT scoped_event.organization_id
          FROM events scoped_event
          WHERE scoped_event.id = CAST(a.target_id AS UNSIGNED)
          LIMIT 1
        )
      END
    )`;
}

function buildAuditLogWhere(filters) {
  const conditions = [];
  const params = [];

  if (filters.scope === 'organization') {
    if (!filters.organizationId) return { sql: 'WHERE 1 = 0', params: [] };
    const organizationId = String(filters.organizationId);
    conditions.push(buildOrganizationScopeCondition());
    params.push(organizationId, organizationId, organizationId, organizationId, filters.organizationId, filters.organizationId);
  }
  if (filters.action) {
    conditions.push('a.action = ?');
    params.push(filters.action);
  }
  if (filters.from) {
    conditions.push('a.created_at >= ?');
    params.push(`${filters.from} 00:00:00`);
  }
  if (filters.to) {
    conditions.push('a.created_at < DATE_ADD(?, INTERVAL 1 DAY)');
    params.push(`${filters.to} 00:00:00`);
  }
  if (filters.search) {
    const search = `%${filters.search}%`;
    conditions.push(`(
      a.action LIKE ?
      OR COALESCE(u.first_name, '') LIKE ?
      OR COALESCE(u.last_name, '') LIKE ?
      OR COALESCE(u.email, '') LIKE ?
      OR COALESCE(a.target_type, '') LIKE ?
      OR COALESCE(a.target_id, '') LIKE ?
      OR COALESCE(audit_organization.name, '') LIKE ?
    )`);
    params.push(search, search, search, search, search, search, search);
  }

  return {
    sql: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

function auditLogSelectSql() {
  return `SELECT
      a.id,
      a.actor_user_id,
      COALESCE(NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), ''), 'Unknown') AS actor_name,
      u.email AS actor_email,
      a.action,
      a.target_type,
      a.target_id,
      a.details,
      a.created_at,
      audit_organization.name AS organization_name
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.actor_user_id
    ${buildOrganizationJoin()}`;
}

function auditSearchJoins(filters) {
  if (!filters.search) return '';
  return `LEFT JOIN users u ON u.id = a.actor_user_id
    ${buildOrganizationJoin()}`;
}

async function listAuditLogRows(filters, options = {}, executor = pool) {
  if (filters.scope === 'organization' && !filters.organizationId) return [];
  const { sql, params } = buildAuditLogWhere(filters);
  const limit = options.limit;
  const offset = options.offset || 0;
  let query = `${auditLogSelectSql()} ${sql} ORDER BY a.created_at DESC, a.id DESC`;
  const queryParams = [...params];
  if (limit != null) {
    query += ' LIMIT ? OFFSET ?';
    queryParams.push(limit, offset);
  }
  const [rows] = await executor.execute(query, queryParams);
  return rows;
}

async function listAuditLogPage(filters, executor = pool) {
  if (filters.scope === 'organization' && !filters.organizationId) {
    return { rows: [], total: 0, page: 1 };
  }
  const { sql, params } = buildAuditLogWhere(filters);
  const countQuery = `SELECT COUNT(*) AS total
    FROM audit_logs a
    ${auditSearchJoins(filters)}
    ${sql}`;
  const rowsQuery = `${auditLogSelectSql()} ${sql}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ? OFFSET ?`;
  const [countResult] = await executor.execute(countQuery, params);
  const total = Number(countResult[0].total);
  if (total === 0) return { rows: [], total, page: 1 };
  const totalPages = Math.max(1, Math.ceil(total / filters.pageSize));
  const page = Math.min(filters.page, totalPages);
  const offset = (page - 1) * filters.pageSize;
  const [rows] = await executor.execute(
    rowsQuery,
    [...params, filters.pageSize, offset]
  );
  return {
    rows,
    total,
    page,
  };
}

async function listAuditLogActions(filters, executor = pool) {
  if (filters.scope === 'organization' && !filters.organizationId) return [];
  const { sql, params } = buildAuditLogWhere(filters);
  const [rows] = await executor.execute(
    `SELECT DISTINCT a.action
     FROM audit_logs a
     ${auditSearchJoins(filters)}
     ${sql}
     ORDER BY a.action`,
    params
  );
  return rows.map((row) => row.action).filter((action) => typeof action === 'string');
}

async function listAuditLogOrganizations(executor = pool) {
  const [rows] = await executor.execute(
    'SELECT id, name FROM organizations ORDER BY name'
  );
  return rows;
}

module.exports = {
  AuditLogQueryError,
  PAGE_SIZES,
  normalizeAuditFilters,
  buildAuditLogWhere,
  listAuditLogRows,
  listAuditLogPage,
  listAuditLogActions,
  listAuditLogOrganizations,
};

const { pool } = require('../config/database');
const { normalizePageSize } = require('../utils/pagination');

const REGISTRATION_STATUSES = ['registered', 'waitlisted', 'cancelled'];
const PAGE_SIZE = 25;

class RegistrationManagementError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'RegistrationManagementError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RegistrationManagementError(`Invalid ${label}.`);
  }
  return id;
}

function normalizedFilters({ search = '', status = '' } = {}) {
  return {
    search: typeof search === 'string' ? search.trim().slice(0, 100) : '',
    status: typeof status === 'string' ? status : '',
  };
}

function registrationConditions(eventId, filters) {
  const conditions = ['r.event_id = ?'];
  const params = [eventId];

  if (filters.status) {
    if (!REGISTRATION_STATUSES.includes(filters.status)) {
      throw new RegistrationManagementError('Choose a valid registration status.');
    }
    conditions.push('r.status = ?');
    params.push(filters.status);
  }

  if (filters.search) {
    const search = filters.search.replace(/[!%_]/g, '!$&');
    conditions.push("(u.student_id LIKE ? ESCAPE '!' OR CONCAT_WS(' ', u.first_name, u.middle_name, u.last_name) LIKE ? ESCAPE '!')");
    params.push(`%${search}%`, `%${search}%`);
  }

  return { where: conditions.join(' AND '), params };
}

async function findEvent(organizationId, eventId) {
  const [events] = await pool.execute(
    `SELECT e.id, e.organization_id, e.title,
            COALESCE(NULLIF(e.description, ''), e.summary) AS description, e.location,
            e.category, e.start_at, e.end_at, e.registration_opens_at,
            e.registration_closes_at, e.capacity, e.waitlist_enabled, e.status
     FROM events e
     WHERE e.id = ? AND e.organization_id = ? AND e.deleted_at IS NULL`,
    [eventId, organizationId]
  );
  if (!events.length) throw new RegistrationManagementError('Event not found.', 404);
  return events[0];
}

async function getRegistrationSummary(eventId) {
  const [rows] = await pool.execute(
    `SELECT COUNT(IF(status = 'registered', 1, NULL)) AS registered_count,
            COUNT(IF(status = 'waitlisted', 1, NULL)) AS waitlisted_count,
            COUNT(*) AS total_count
     FROM event_registrations
     WHERE event_id = ?`,
    [eventId]
  );
  return rows[0];
}

async function queryRegistrations(eventId, filters, { limit = null, offset = null } = {}) {
  const condition = registrationConditions(eventId, filters);
  const pagination = limit === null ? '' : ' LIMIT ? OFFSET ?';
  const params = limit === null
    ? condition.params
    : [...condition.params, limit, offset];
  const [rows] = await pool.execute(
    `SELECT u.student_id, u.first_name, u.middle_name, u.last_name,
            department.name AS department_name, r.status, r.registered_at,
            r.waitlist_position
     FROM event_registrations r
     INNER JOIN users u ON u.id = r.user_id
     LEFT JOIN organizations department ON department.id = u.college_department_id
     WHERE ${condition.where}
     ORDER BY r.registered_at DESC, r.id DESC${pagination}`,
    params
  );
  return rows;
}

async function getEventRegistrationPage(organizationId, eventId, query = {}) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const filters = normalizedFilters(query);
  const parsedPage = Number(query.page);
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const pageSize = normalizePageSize(query.pageSize, PAGE_SIZE);
  const event = await findEvent(safeOrganizationId, safeEventId);
  const summary = await getRegistrationSummary(safeEventId);
  const condition = registrationConditions(safeEventId, filters);
  const [countRows] = await pool.execute(
    `SELECT COUNT(*) AS count
     FROM event_registrations r
     INNER JOIN users u ON u.id = r.user_id
     WHERE ${condition.where}`,
    condition.params
  );
  const totalRows = Number(countRows[0].count);
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const currentPage = Math.min(page, totalPages);
  const rows = await queryRegistrations(safeEventId, filters, {
    limit: pageSize,
    offset: (currentPage - 1) * pageSize,
  });

  return {
    event,
    registrations: rows,
    search: filters.search,
    status: filters.status,
    page: currentPage,
    pageSize,
    totalRows,
    totalPages,
    summary: {
      registeredCount: Number(summary.registered_count),
      waitlistedCount: Number(summary.waitlisted_count),
      totalCount: Number(summary.total_count),
      availableSlots: event.capacity === null
        ? null
        : Math.max(0, Number(event.capacity) - Number(summary.registered_count)),
    },
  };
}

async function getEventRegistrationsForExport(organizationId, eventId, query = {}) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const filters = normalizedFilters(query);
  const event = await findEvent(safeOrganizationId, safeEventId);
  const registrations = await queryRegistrations(safeEventId, filters);
  return { event, registrations };
}

module.exports = {
  PAGE_SIZE,
  REGISTRATION_STATUSES,
  RegistrationManagementError,
  getEventRegistrationPage,
  getEventRegistrationsForExport,
};

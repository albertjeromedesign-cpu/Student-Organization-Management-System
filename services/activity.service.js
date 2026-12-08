const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const {
  isRegistrationRequired,
  REGISTRATION_REQUIRED_SQL,
} = require('../utils/event-registration-policy');

const ACTIVITY_PAGE_SIZE = 6;

async function attachEventCollaborators(events) {
  if (!events.length) return events;
  const eventIds = [...new Set(events.map((event) => Number(event.id)))];
  const placeholders = eventIds.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT ec.event_id, o.id, o.name, o.logo_path
     FROM event_collaborators ec
     INNER JOIN organizations o ON o.id = ec.organization_id
     WHERE ec.event_id IN (${placeholders})
     ORDER BY ec.event_id ASC, ec.created_at ASC, ec.id ASC`,
    eventIds
  );
  const collaboratorsByEventId = new Map();
  for (const row of rows) {
    const eventId = Number(row.event_id);
    if (!collaboratorsByEventId.has(eventId)) collaboratorsByEventId.set(eventId, []);
    collaboratorsByEventId.get(eventId).push({
      id: row.id,
      name: row.name,
      logo_path: row.logo_path || null,
    });
  }
  return events.map((event) => {
    const primaryOrganization = {
      id: event.organization_id,
      name: event.organization_name,
      logo_path: event.organization_logo_path || null,
    };
    const collaborators = collaboratorsByEventId.get(Number(event.id)) || [];
    return {
      ...event,
      primaryOrganization,
      collaborators,
      participatingOrganizations: [primaryOrganization, ...collaborators],
    };
  });
}

/**
 * Computes human-readable availability state and badge for an event.
 */
function computeEventAvailability(event) {
  const now = new Date();
  const startAt = new Date(event.start_at);
  const endAt = new Date(event.end_at);
  const regOpens = event.registration_opens_at ? new Date(event.registration_opens_at) : null;
  const regCloses = event.registration_closes_at ? new Date(event.registration_closes_at) : null;

  const isCompleted = event.status === 'completed' || endAt < now;
  const isCancelled = event.status === 'cancelled';
  const isRegNotYetOpen = regOpens && regOpens > now;
  const isRegClosed = (regCloses && regCloses < now) || startAt < now;

  const capacity = event.capacity !== null && event.capacity !== undefined ? parseInt(event.capacity, 10) : null;
  const registeredCount = parseInt(event.registered_count || 0, 10);
  const isFull = capacity !== null && registeredCount >= capacity;
  const seatsRemaining = capacity !== null ? Math.max(0, capacity - registeredCount) : null;
  const registrationRequired = isRegistrationRequired(event);

  let badge = registrationRequired ? 'Registration Open' : 'No Registration Required';
  let badgeType = registrationRequired ? 'success' : 'info';
  let canRegister = registrationRequired;

  if (isCancelled) {
    badge = 'Event Cancelled';
    badgeType = 'error';
    canRegister = false;
  } else if (isCompleted) {
    badge = 'Event Completed';
    badgeType = 'small';
    canRegister = false;
  } else if (!registrationRequired) {
    canRegister = false;
  } else if (isRegNotYetOpen) {
    badge = 'Registration Opens Soon';
    badgeType = 'info';
    canRegister = false;
  } else if (isRegClosed) {
    badge = 'Registration Closed';
    badgeType = 'small';
    canRegister = false;
  } else if (isFull) {
    badge = 'Fully Booked';
    badgeType = 'error';
    canRegister = false;
  }

  return {
    badge,
    badgeType,
    canRegister,
    isFull,
    isCompleted,
    isCancelled,
    isRegNotYetOpen,
    isRegClosed,
    registrationRequired,
    seatsRemaining,
    capacity,
    registeredCount,
  };
}

/**
 * Retrieves published activities with filtering, search, and pagination.
 * Excludes draft or pending activities to protect unpublished administrative data.
 */
async function getPublishedActivities({
  keyword = '',
  orgId = null,
  category = '',
  availability = '',
  includeOngoingEvents = false,
  sort = 'soonest',
  page = 1,
  pageSize = ACTIVITY_PAGE_SIZE,
  includeFilterOptions = true,
  currentUserId = null,
} = {}) {
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0
    ? Math.min(pageSize, 100)
    : ACTIVITY_PAGE_SIZE;
  const pageValue = typeof page === 'number' ? String(page) : page;
  const parsedPage = typeof pageValue === 'string' && /^[1-9]\d*$/.test(pageValue)
    ? Number(pageValue)
    : 1;
  const requestedPage = Number.isSafeInteger(parsedPage) ? parsedPage : 1;

  const conditions = [
    "e.status = 'published'",
    'e.deleted_at IS NULL',
    EVENT_PUBLICATION_VISIBILITY_CONDITION,
  ];
  const params = [];

  // Keep legacy summary-only records searchable while treating description as primary.
  if (keyword && typeof keyword === 'string' && keyword.trim()) {
    conditions.push("(e.title LIKE ? OR COALESCE(NULLIF(e.description, ''), e.summary) LIKE ? OR e.location LIKE ?)");
    const searchTerm = `%${keyword.trim()}%`;
    params.push(searchTerm, searchTerm, searchTerm);
  }

  // Organization filter
  if (orgId && Number.isInteger(parseInt(orgId, 10))) {
    conditions.push(`(
      e.organization_id = ?
      OR EXISTS (
        SELECT 1 FROM event_collaborators ec
        WHERE ec.event_id = e.id AND ec.organization_id = ?
      )
    )`);
    params.push(parseInt(orgId, 10), parseInt(orgId, 10));
  }

  // Category filter
  if (category && typeof category === 'string' && category.trim()) {
    conditions.push('e.category = ?');
    params.push(category.trim());
  }

  // Availability / timing filter
  if (availability === 'upcoming') {
    conditions.push(includeOngoingEvents
      ? 'e.end_at >= CURRENT_TIMESTAMP'
      : 'e.start_at >= CURRENT_TIMESTAMP');
  } else if (availability === 'past') {
    conditions.push('e.end_at < CURRENT_TIMESTAMP');
  } else if (availability === 'open') {
    conditions.push('e.start_at >= CURRENT_TIMESTAMP');
    conditions.push('(e.registration_opens_at IS NULL OR e.registration_opens_at <= CURRENT_TIMESTAMP)');
    conditions.push('(e.registration_closes_at IS NULL OR e.registration_closes_at >= CURRENT_TIMESTAMP)');
  }

  const whereClause = conditions.join(' AND ');

  // Count total matches
  const countSql = `
    SELECT COUNT(*) AS total
    FROM events e
    WHERE ${whereClause}
  `;
  const [countRows] = await pool.execute(countSql, params);
  const totalCount = Number(countRows[0]?.total || 0);
  const totalPages = Math.ceil(totalCount / safePageSize);
  const safePage = totalPages > 0 ? Math.min(requestedPage, totalPages) : 1;
  const offset = (safePage - 1) * safePageSize;
  const rangeStart = totalCount > 0 ? offset + 1 : 0;
  const rangeEnd = Math.min(offset + safePageSize, totalCount);

  const requestedSort = sort === 'title' ? 'title_asc' : sort;
  const normalizedSort = ['soonest', 'latest', 'title_asc', 'title_desc'].includes(requestedSort)
    ? requestedSort
    : 'soonest';
  let orderBy = 'e.start_at ASC';
  if (normalizedSort === 'latest') {
    orderBy = 'e.published_at DESC, e.id DESC';
  } else if (normalizedSort === 'title_asc') {
    orderBy = 'e.title ASC, e.id ASC';
  } else if (normalizedSort === 'title_desc') {
    orderBy = 'e.title DESC, e.id DESC';
  }

  // Query events with org details and counts
  let userSelect = 'NULL AS user_registration_status';
  const queryParams = [...params];
  if (currentUserId) {
    userSelect = `
      (SELECT status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registration_status
    `;
    queryParams.unshift(currentUserId);
  }

  const dataSql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.poster_path, e.location, e.category, e.start_at, e.end_at, e.registration_opens_at,
      e.registration_closes_at, e.capacity, e.attendance_enabled,
      CASE WHEN ${REGISTRATION_REQUIRED_SQL} THEN 1 ELSE 0 END AS registration_required,
      e.status, e.published_at,
      o.name AS organization_name, o.logo_path AS organization_logo_path,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE ${whereClause}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `;

  queryParams.push(safePageSize, offset);
  const [rows] = await pool.execute(dataSql, queryParams);

  // Compute availability badge for each event
  const collaboratorRows = await attachEventCollaborators(rows);
  const events = collaboratorRows.map((event) => ({
    ...event,
    availability: computeEventAvailability(event),
  }));

  // Fetch distinct categories for filter dropdown
  let categories = [];
  let organizations = [];
  if (includeFilterOptions) {
    const [catRows] = await pool.execute(
      `SELECT DISTINCT e.category FROM events e
       WHERE e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       ORDER BY e.category ASC`
    );
    categories = catRows.map((c) => c.category);

    // Keep the organization filter available even when an organization has no published events.
    const [orgOptions] = await pool.execute(
      `SELECT o.id, o.name
       FROM organizations o
       ORDER BY o.name ASC, o.id ASC`
    );
    organizations = orgOptions;
  }

  return {
    events,
    totalCount,
    page: safePage,
    totalPages,
    rangeStart,
    rangeEnd,
    categories,
    organizations,
    sort: normalizedSort,
  };
}

/**
 * Retrieves a public published/completed event or a cancelled event the current user follows.
 */
async function getActivityById(eventId, { currentUserId = null } = {}) {
  const safeId = parseInt(eventId, 10);
  if (!Number.isInteger(safeId) || safeId <= 0) return null;

  let userSelect = `NULL AS user_registration_status,
                    NULL AS user_registered_at, 0 AS user_is_interested`;
  const queryParams = [safeId];
  let visibilityCondition = `(e.status IN ('published', 'completed') AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION})`;

  if (currentUserId) {
    userSelect = `
      (SELECT status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registration_status,
      (SELECT registered_at FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registered_at,
      EXISTS (SELECT 1 FROM event_interests ei WHERE ei.event_id = e.id AND ei.user_id = ?) AS user_is_interested
    `;
    queryParams.unshift(currentUserId, currentUserId, currentUserId);
    visibilityCondition = `((e.status IN ('published', 'completed') AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}) OR (
      e.status = 'cancelled' AND (
        EXISTS (
          SELECT 1 FROM event_registrations own_registration
          WHERE own_registration.event_id = e.id AND own_registration.user_id = ?
        )
        OR EXISTS (
          SELECT 1 FROM event_interests own_interest
          WHERE own_interest.event_id = e.id AND own_interest.user_id = ?
        )
        OR EXISTS (
          SELECT 1
          FROM event_attendance_sessions own_attendance_session
          INNER JOIN event_attendance_records own_attendance_record
            ON own_attendance_record.session_id = own_attendance_session.id
          WHERE own_attendance_session.event_id = e.id
            AND own_attendance_record.user_id = ?
            AND own_attendance_record.attendance_status IN ('present', 'absent', 'excused')
        )
      )
    ))`;
    queryParams.push(currentUserId, currentUserId, currentUserId);
  }

  const sql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.poster_path, e.location, e.category, e.start_at, e.end_at, e.registration_opens_at,
      e.registration_closes_at, e.capacity, e.attendance_enabled,
      CASE WHEN ${REGISTRATION_REQUIRED_SQL} THEN 1 ELSE 0 END AS registration_required,
      e.status, e.published_at,
      o.name AS organization_name, o.logo_path AS organization_logo_path, o.description AS organization_description,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE e.id = ? AND ${visibilityCondition} AND e.deleted_at IS NULL
    LIMIT 1
  `;

  const [rows] = await pool.execute(sql, queryParams);
  if (rows.length === 0) return null;

  const event = rows[0];
  const [collaborativeEvent] = await attachEventCollaborators([event]);
  collaborativeEvent.availability = computeEventAvailability(collaborativeEvent);
  return collaborativeEvent;
}

/**
 * Retrieves the upcoming events for which the current student is registered.
 * Used on the Student Dashboard.
 */
async function getUpcomingRegisteredActivities(userId, { limit = 5 } = {}) {
  const safeLimit = Math.min(20, Math.max(1, parseInt(limit, 10) || 5));

  const sql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug, e.poster_path, e.location, e.category, e.start_at, e.end_at,
      o.name AS organization_name, o.logo_path AS organization_logo_path,
      er.status AS registration_status, er.registered_at
    FROM event_registrations er
    INNER JOIN events e ON e.id = er.event_id
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE er.user_id = ?
      AND er.status = 'registered'
      AND e.status = 'published'
      AND e.deleted_at IS NULL
      AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
      AND e.end_at >= CURRENT_TIMESTAMP
    ORDER BY e.start_at ASC
    LIMIT ?
  `;

  const [rows] = await pool.execute(sql, [userId, safeLimit]);
  return attachEventCollaborators(rows);
}

async function getUpcomingRegisteredActivityCount(userId) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS count
     FROM event_registrations er
     INNER JOIN events e ON e.id = er.event_id
     WHERE er.user_id = ? AND er.status = 'registered' AND e.status = 'published'
       AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
       AND e.end_at >= CURRENT_TIMESTAMP`,
    [userId]
  );
  return Number(rows[0].count);
}

/**
 * Retrieves a curated selection of upcoming published events.
 * Used on the Student Dashboard for activity discovery.
 */
async function getFeaturedUpcomingActivities({ limit = 3, currentUserId = null } = {}) {
  const safeLimit = Math.min(10, Math.max(1, parseInt(limit, 10) || 3));

  let userSelect = 'NULL AS user_registration_status';
  const params = [];
  if (currentUserId) {
    userSelect = '(SELECT status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registration_status';
    params.push(currentUserId);
  }

  const sql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug, e.poster_path,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.location, e.category, e.start_at, e.end_at,
      e.registration_opens_at, e.registration_closes_at, e.capacity,
      CASE WHEN ${REGISTRATION_REQUIRED_SQL} THEN 1 ELSE 0 END AS registration_required,
      o.name AS organization_name, o.logo_path AS organization_logo_path,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE e.status = 'published' AND e.deleted_at IS NULL
      AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
      AND e.end_at >= CURRENT_TIMESTAMP
    ORDER BY e.start_at ASC
    LIMIT ?
  `;

  params.push(safeLimit);
  const [rows] = await pool.execute(sql, params);
  const collaborativeRows = await attachEventCollaborators(rows);
  return collaborativeRows.map((e) => ({
    ...e,
    availability: computeEventAvailability(e),
  }));
}

module.exports = {
  computeEventAvailability,
  getPublishedActivities,
  getActivityById,
  getUpcomingRegisteredActivityCount,
  getUpcomingRegisteredActivities,
  getFeaturedUpcomingActivities,
};

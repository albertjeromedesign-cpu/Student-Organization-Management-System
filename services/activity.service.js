const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

function attachEventCollaborators(events) {
  if (!events.length) return events;
  const uniqueEvents = [];
  const eventById = new Map();
  for (const event of events) {
    let normalized = eventById.get(event.id);
    if (!normalized) {
      normalized = event;
      eventById.set(event.id, normalized);
      uniqueEvents.push(normalized);
    }
    normalized.primaryOrganization = {
      id: event.organization_id,
      name: event.organization_name,
      organization_code: event.organization_code,
      logo_path: event.organization_logo_path || null,
    };
    if (!Array.isArray(normalized.collaborators)) normalized.collaborators = [];
    if (event.collaborator_id) {
      const exists = normalized.collaborators.some((item) => item.id === event.collaborator_id);
      if (!exists) {
        normalized.collaborators.push({
          id: event.collaborator_id,
          name: event.collaborator_name,
          organization_code: event.collaborator_code,
          logo_path: event.collaborator_logo_path || null,
        });
      }
    }
    normalized.participatingOrganizations = [normalized.primaryOrganization, ...normalized.collaborators];
  }
  return uniqueEvents;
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
  const registrationRequired = Number(event.registration_required) !== 0;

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
    if (event.waitlist_enabled) {
      badge = 'Waitlist Available';
      badgeType = 'accent';
      canRegister = true; // Can join waitlist
    } else {
      badge = 'Fully Booked';
      badgeType = 'error';
      canRegister = false;
    }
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
  sort = 'soonest',
  page = 1,
  limit = 9,
  currentUserId = null,
} = {}) {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(30, Math.max(1, parseInt(limit, 10) || 9));
  const offset = (safePage - 1) * safeLimit;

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
    conditions.push('e.organization_id = ?');
    params.push(parseInt(orgId, 10));
  }

  // Category filter
  if (category && typeof category === 'string' && category.trim()) {
    conditions.push('e.category = ?');
    params.push(category.trim());
  }

  // Availability / timing filter
  if (availability === 'upcoming') {
    conditions.push('e.start_at >= CURRENT_TIMESTAMP');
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
  const totalCount = countRows[0].total;

  // Sorting
  let orderBy = 'e.start_at ASC';
  if (sort === 'latest') {
    orderBy = 'e.published_at DESC, e.id DESC';
  } else if (sort === 'title') {
    orderBy = 'e.title ASC';
  }

  // Query events with org details and counts
  let userSelect = 'NULL AS user_registration_status, NULL AS user_waitlist_pos';
  const queryParams = [...params];
  if (currentUserId) {
    userSelect = `
      (SELECT status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registration_status,
      (SELECT waitlist_position FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_waitlist_pos
    `;
    queryParams.unshift(currentUserId, currentUserId);
  }

  const dataSql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.poster_path, e.location, e.category, e.start_at, e.end_at, e.registration_opens_at,
      e.registration_closes_at, e.capacity, e.waitlist_enabled, e.registration_required,
      e.status, e.published_at,
      o.name AS organization_name, o.organization_code, o.logo_path AS organization_logo_path,
      collaborator.id AS collaborator_id,
      collaborator.name AS collaborator_name,
      collaborator.organization_code AS collaborator_code,
      collaborator.logo_path AS collaborator_logo_path,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    LEFT JOIN event_collaborators ec ON ec.event_id = e.id
    LEFT JOIN organizations collaborator ON collaborator.id = ec.organization_id
      AND collaborator.organization_status = 'active'
    WHERE ${whereClause}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `;

  queryParams.push(safeLimit, offset);
  const [rows] = await pool.execute(dataSql, queryParams);

  // Compute availability badge for each event
  const collaboratorRows = attachEventCollaborators(rows);
  const events = collaboratorRows.map((event) => ({
    ...event,
    availability: computeEventAvailability(event),
  }));

  // Fetch distinct categories for filter dropdown
  const [catRows] = await pool.execute(
    `SELECT DISTINCT e.category FROM events e
     WHERE e.status = 'published' AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
     ORDER BY e.category ASC`
  );
  const categories = catRows.map((c) => c.category);

  // Fetch active organizations with published events for filter dropdown
  const [orgOptions] = await pool.execute(
    `SELECT DISTINCT o.id, o.name, o.organization_code
     FROM organizations o
     INNER JOIN events e ON e.organization_id = o.id
     WHERE e.status = 'published' AND e.deleted_at IS NULL
       AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
     ORDER BY o.name ASC`
  );

  return {
    events,
    totalCount,
    page: safePage,
    totalPages: Math.ceil(totalCount / safeLimit) || 1,
    categories,
    organizations: orgOptions,
  };
}

/**
 * Retrieves a public published/completed event or a cancelled event the current user follows.
 */
async function getActivityById(eventId, { currentUserId = null } = {}) {
  const safeId = parseInt(eventId, 10);
  if (!Number.isInteger(safeId) || safeId <= 0) return null;

  let userSelect = `NULL AS user_registration_status, NULL AS user_waitlist_pos,
                    NULL AS user_registered_at, 0 AS user_is_interested`;
  const queryParams = [safeId];
  let visibilityCondition = `(e.status IN ('published', 'completed') AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION})`;

  if (currentUserId) {
    userSelect = `
      (SELECT status FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registration_status,
      (SELECT waitlist_position FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_waitlist_pos,
      (SELECT registered_at FROM event_registrations er WHERE er.event_id = e.id AND er.user_id = ?) AS user_registered_at,
      EXISTS (SELECT 1 FROM event_interests ei WHERE ei.event_id = e.id AND ei.user_id = ?) AS user_is_interested
    `;
    queryParams.unshift(currentUserId, currentUserId, currentUserId, currentUserId);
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
      )
    ))`;
    queryParams.push(currentUserId, currentUserId);
  }

  const sql = `
    SELECT
      e.id, e.organization_id, e.title, e.slug,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.poster_path, e.location, e.category, e.start_at, e.end_at, e.registration_opens_at,
      e.registration_closes_at, e.capacity, e.waitlist_enabled, e.registration_required,
      e.status, e.published_at,
      o.name AS organization_name, o.organization_code, o.logo_path AS organization_logo_path, o.description AS organization_description,
      collaborator.id AS collaborator_id,
      collaborator.name AS collaborator_name,
      collaborator.organization_code AS collaborator_code,
      collaborator.logo_path AS collaborator_logo_path,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'waitlisted') AS waitlisted_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    LEFT JOIN event_collaborators ec ON ec.event_id = e.id
    LEFT JOIN organizations collaborator ON collaborator.id = ec.organization_id
      AND collaborator.organization_status = 'active'
    WHERE e.id = ? AND ${visibilityCondition} AND e.deleted_at IS NULL
    LIMIT 1
  `;

  const [rows] = await pool.execute(sql, queryParams);
  if (rows.length === 0) return null;

  const event = rows[0];
  const [collaborativeEvent] = attachEventCollaborators([event]);
  collaborativeEvent.availability = computeEventAvailability(collaborativeEvent);
  return collaborativeEvent;
}

/**
 * Retrieves the upcoming events for which the current student is registered or waitlisted.
 * Used on the Student Dashboard.
 */
async function getUpcomingRegisteredActivities(userId, { limit = 5 } = {}) {
  const safeLimit = Math.min(20, Math.max(1, parseInt(limit, 10) || 5));

  const sql = `
    SELECT
      e.id, e.title, e.slug, e.poster_path, e.location, e.category, e.start_at, e.end_at,
      o.name AS organization_name, o.organization_code,
      er.status AS registration_status, er.waitlist_position, er.registered_at
    FROM event_registrations er
    INNER JOIN events e ON e.id = er.event_id
    INNER JOIN organizations o ON o.id = e.organization_id
    WHERE er.user_id = ?
      AND er.status IN ('registered', 'waitlisted')
      AND e.status = 'published'
      AND e.deleted_at IS NULL
      AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
      AND e.end_at >= CURRENT_TIMESTAMP
    ORDER BY e.start_at ASC
    LIMIT ?
  `;

  const [rows] = await pool.execute(sql, [userId, safeLimit]);
  await attachEventCollaborators(rows);
  return rows;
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
      e.id, e.title, e.slug, e.poster_path,
      COALESCE(NULLIF(e.description, ''), e.summary) AS description,
      e.location, e.category, e.start_at, e.end_at,
      e.capacity, e.waitlist_enabled, e.registration_required,
      o.name AS organization_name, o.organization_code, o.logo_path AS organization_logo_path,
      collaborator.id AS collaborator_id,
      collaborator.name AS collaborator_name,
      collaborator.organization_code AS collaborator_code,
      collaborator.logo_path AS collaborator_logo_path,
      (SELECT COUNT(*) FROM event_registrations er WHERE er.event_id = e.id AND er.status = 'registered') AS registered_count,
      ${userSelect}
    FROM events e
    INNER JOIN organizations o ON o.id = e.organization_id
    LEFT JOIN event_collaborators ec ON ec.event_id = e.id
    LEFT JOIN organizations collaborator ON collaborator.id = ec.organization_id
      AND collaborator.organization_status = 'active'
    WHERE e.status = 'published' AND e.deleted_at IS NULL
      AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
      AND e.end_at >= CURRENT_TIMESTAMP
    ORDER BY e.start_at ASC
    LIMIT ?
  `;

  params.push(safeLimit);
  const [rows] = await pool.execute(sql, params);
  const collaborativeRows = attachEventCollaborators(rows);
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

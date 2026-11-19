const { pool } = require('../config/database');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');

async function getOrganizationWorkspaceContext({
  organizationId,
  permissions = [],
  month,
  selectedDate,
}) {
  const canViewEvents = permissions.includes('organization.event_view');
  if (!canViewEvents) {
    return {
      month,
      selectedDate,
      eventDates: [],
      selectedDateEvents: [],
      draftCount: 0,
      canViewEvents,
      calendarHref: `/organizations/${organizationId}/calendar`,
    };
  }

  const monthStart = `${month}-01 00:00:00`;
  const [year, monthNumber] = month.split('-').map(Number);
  const nextMonthStart = `${new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10)} 00:00:00`;
  const dayStart = `${selectedDate} 00:00:00`;
  const nextDay = new Date(`${selectedDate}T00:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const nextDayStart = `${nextDay.toISOString().slice(0, 10)} 00:00:00`;

  const [eventDatesResult, selectedDateEventsResult, draftCountResult] = await Promise.all([
    pool.execute(
      `SELECT DATE_FORMAT(e.start_at, '%Y-%m-%d') AS calendar_date, COUNT(*) AS event_count
       FROM events e
       WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
         AND e.start_at >= ? AND e.start_at < ?
       GROUP BY DATE(e.start_at)`,
      [organizationId, monthStart, nextMonthStart]
    ),
    pool.execute(
      `SELECT e.id, e.title, e.start_at, e.location
       FROM events e
       WHERE e.organization_id = ? AND e.status = 'published' AND e.deleted_at IS NULL
         AND ${EVENT_PUBLICATION_VISIBILITY_CONDITION}
         AND e.start_at >= ? AND e.start_at < ?
       ORDER BY e.start_at ASC, e.id ASC`,
      [organizationId, dayStart, nextDayStart]
    ),
    pool.execute(
      `SELECT COUNT(*) AS draft_count
       FROM events
       WHERE organization_id = ? AND status = 'draft' AND deleted_at IS NULL`,
      [organizationId]
    ),
  ]);

  return {
    month,
    selectedDate,
    eventDates: eventDatesResult[0],
    selectedDateEvents: selectedDateEventsResult[0],
    draftCount: Number(draftCountResult[0]?.[0]?.draft_count || 0),
    canViewEvents,
    calendarHref: `/organizations/${organizationId}/calendar`,
  };
}

module.exports = { getOrganizationWorkspaceContext };

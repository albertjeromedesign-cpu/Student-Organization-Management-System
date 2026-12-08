const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, closePool } = require('../config/database');
const { getActivityById, getPublishedActivities } = require('../services/activity.service');

test('a registered user can open a cancelled activity notice without exposing it publicly', async (t) => {
  let executedQuery;
  let queryParameters;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    if (!query.includes('FROM events e')) return [[]];
    executedQuery = query;
    queryParameters = parameters;
    return [[{
      id: 41,
      status: 'cancelled',
      start_at: new Date('2026-11-01T09:00:00.000Z'),
      end_at: new Date('2026-11-01T10:00:00.000Z'),
      capacity: 20,
      registered_count: 0,
      waitlisted_count: 0,
      user_registration_status: 'cancelled',
    }]];
  });

  const event = await getActivityById(41, { currentUserId: 27 });

  assert.equal(event.status, 'cancelled');
  assert.equal(event.availability.canRegister, false);
  assert.match(executedQuery, /e\.status = 'cancelled' AND \(/);
  assert.match(executedQuery, /own_registration\.user_id = \?/);
  assert.match(executedQuery, /own_interest\.user_id = \?/);
  assert.match(executedQuery, /own_attendance_record\.user_id = \?/);
  assert.deepEqual(queryParameters, [27, 27, 27, 41, 27, 27, 27]);
  assert.doesNotMatch(executedQuery, /waitlist_enabled|waitlist_position|waitlisted_count/);
});

test('a student with their own saved attendance can open a cancelled event without registration', async (t) => {
  let executedQuery;
  let queryParameters;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    if (!query.includes('FROM events e')) return [[]];
    executedQuery = query;
    queryParameters = parameters;
    return [[{
      id: 41,
      status: 'cancelled',
      start_at: new Date('2026-11-01T09:00:00.000Z'),
      end_at: new Date('2026-11-01T10:00:00.000Z'),
      capacity: 20,
      registered_count: 0,
      user_registration_status: null,
      user_is_interested: 0,
    }]];
  });

  const event = await getActivityById(41, { currentUserId: 27 });

  assert.equal(event.status, 'cancelled');
  assert.match(executedQuery, /own_attendance_session\.event_id = e\.id/);
  assert.match(executedQuery, /own_attendance_record\.user_id = \?/);
  assert.match(executedQuery, /own_attendance_record\.attendance_status IN \('present', 'absent', 'excused'\)/);
  assert.deepEqual(queryParameters, [27, 27, 27, 41, 27, 27, 27]);
});

test('anonymous activity detail lookups include published and completed activities, but not cancelled ones', async (t) => {
  let executedQuery;
  t.mock.method(pool, 'execute', async (query, parameters) => {
    executedQuery = query;
    assert.deepEqual(parameters, [41]);
    return [[]];
  });

  assert.equal(await getActivityById(41), null);
  assert.match(executedQuery, /e\.status IN \('published', 'completed'\)/);
  assert.doesNotMatch(executedQuery, /e\.status = 'cancelled'/);
});

test('an officially completed event is unavailable for new registrations even before its end time', async (t) => {
  const futureStart = new Date(Date.now() + 60 * 60 * 1000);
  const futureEnd = new Date(Date.now() + 2 * 60 * 60 * 1000);
  t.mock.method(pool, 'execute', async () => [[{
    id: 41,
    status: 'completed',
    start_at: futureStart,
    end_at: futureEnd,
    capacity: 20,
    registered_count: 0,
    waitlisted_count: 0,
  }]]);

  const event = await getActivityById(41);

  assert.equal(event.availability.isCompleted, true);
  assert.equal(event.availability.canRegister, false);
});

test('activities configured without registration show no registration availability', async () => {
  const { computeEventAvailability } = require('../services/activity.service');
  const availability = computeEventAvailability({
    registration_required: 1,
    status: 'published',
    start_at: new Date(Date.now() + 60 * 60 * 1000),
    end_at: new Date(Date.now() + 2 * 60 * 60 * 1000),
    capacity: 20,
    registered_count: 0,
  });

  assert.equal(availability.registrationRequired, false);
  assert.equal(availability.canRegister, false);
  assert.equal(availability.badge, 'No Registration Required');
});

test('registration availability derives from the timeframe and never offers waitlisting', () => {
  const { computeEventAvailability } = require('../services/activity.service');
  const startAt = new Date(Date.now() + 60 * 60 * 1000);
  const endAt = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const opensAt = new Date(Date.now() - 60 * 60 * 1000);
  const closesAt = new Date(Date.now() + 30 * 60 * 1000);
  const full = computeEventAvailability({
    registration_required: 0,
    registration_opens_at: opensAt,
    registration_closes_at: closesAt,
    status: 'published',
    start_at: startAt,
    end_at: endAt,
    capacity: 1,
    registered_count: 1,
    waitlist_enabled: 1,
  });

  assert.equal(full.registrationRequired, true);
  assert.equal(full.isFull, true);
  assert.equal(full.canRegister, false);
  assert.equal(full.badge, 'Fully Booked');
});

test('public activity pagination uses filtered counts, six-item pages, and safe page bounds', async (t) => {
  let totalCount = 0;
  const dataQueries = [];
  let organizationOptionsQuery;
  const organizationOptions = [
    { id: 9, name: 'Arts Council' },
    { id: 12, name: 'Campus Volunteers' },
  ];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('COUNT(*) AS total')) return [[{ total: totalCount }]];
    if (sql.includes('SELECT\n      e.id, e.organization_id')) {
      dataQueries.push({ sql, params });
      return [[]];
    }
    if (sql.includes('SELECT DISTINCT e.category')) return [[{ category: 'Academic' }]];
    if (sql.includes('SELECT o.id, o.name')) {
      organizationOptionsQuery = sql;
      return [organizationOptions];
    }
    return [[]];
  });

  for (const count of [0, 1, 6, 7, 12, 13]) {
    totalCount = count;
    const result = await getPublishedActivities();
    assert.equal(result.totalPages, Math.ceil(count / 6));
    assert.equal(result.page, 1);
    assert.equal(result.rangeStart, count ? 1 : 0);
    assert.equal(result.rangeEnd, Math.min(count, 6));
    assert.deepEqual(dataQueries.at(-1).params.slice(-2), [6, 0]);
  }

  totalCount = 14;
  const filteredPage = await getPublishedActivities({
    keyword: 'campus',
    orgId: '9',
    category: 'Academic',
    availability: 'upcoming',
    sort: 'latest',
    page: '2',
    currentUserId: 42,
  });
  const filteredQuery = dataQueries.at(-1);
  assert.equal(filteredPage.totalCount, 14);
  assert.equal(filteredPage.totalPages, 3);
  assert.equal(filteredPage.page, 2);
  assert.equal(filteredPage.rangeStart, 7);
  assert.equal(filteredPage.rangeEnd, 12);
  assert.deepEqual(filteredPage.organizations, organizationOptions);
  assert.match(organizationOptionsQuery, /FROM organizations o\s+ORDER BY o\.name ASC, o\.id ASC/);
  assert.doesNotMatch(organizationOptionsQuery, /JOIN events|status = 'published'|deleted_at/);
  assert.match(filteredQuery.sql, /e\.title LIKE \?/);
  assert.match(filteredQuery.sql, /e\.organization_id = \?[\s\S]*event_collaborators/);
  assert.match(filteredQuery.sql, /e\.category = \?/);
  assert.match(filteredQuery.sql, /e\.start_at >= CURRENT_TIMESTAMP/);
  assert.match(filteredQuery.sql, /ORDER BY e\.published_at DESC, e\.id DESC/);
  assert.deepEqual(filteredQuery.params.slice(0, 1), [42]);
  assert.deepEqual(filteredQuery.params.slice(-2), [6, 6]);

  for (const invalidPage of ['0', '-2', 'invalid', '9007199254740992']) {
    const result = await getPublishedActivities({ page: invalidPage });
    assert.equal(result.page, 1);
    assert.deepEqual(dataQueries.at(-1).params.slice(-2), [6, 0]);
  }

  const outOfRangePage = await getPublishedActivities({ page: 999 });
  assert.equal(outOfRangePage.page, 3);
  assert.equal(outOfRangePage.rangeStart, 13);
  assert.equal(outOfRangePage.rangeEnd, 14);
  assert.deepEqual(dataQueries.at(-1).params.slice(-2), [6, 12]);
});

test('public activity filters work independently and title sorting supports both directions', async (t) => {
  const dataQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('COUNT(*) AS total')) return [[{ total: 0 }]];
    if (sql.includes('SELECT\n      e.id, e.organization_id')) {
      dataQueries.push({ sql, params });
      return [[]];
    }
    return [[]];
  });

  const individualFilters = [
    [{ keyword: 'festival' }, /e\.title LIKE \?/],
    [{ orgId: '9' }, /e\.organization_id = \?[\s\S]*event_collaborators/],
    [{ category: 'Academic' }, /e\.category = \?/],
    [{ availability: 'upcoming' }, /e\.start_at >= CURRENT_TIMESTAMP/],
    [{ availability: 'past' }, /e\.end_at < CURRENT_TIMESTAMP/],
    [{ availability: 'open' }, /e\.registration_opens_at IS NULL/],
  ];
  for (const [filters, expectedCondition] of individualFilters) {
    await getPublishedActivities(filters);
    assert.match(dataQueries.at(-1).sql, expectedCondition);
  }

  const ascending = await getPublishedActivities({ sort: 'title_asc' });
  assert.equal(ascending.sort, 'title_asc');
  assert.match(dataQueries.at(-1).sql, /ORDER BY e\.title ASC, e\.id ASC/);

  const descending = await getPublishedActivities({ sort: 'title_desc' });
  assert.equal(descending.sort, 'title_desc');
  assert.match(dataQueries.at(-1).sql, /ORDER BY e\.title DESC, e\.id DESC/);

  const legacyTitleSort = await getPublishedActivities({ sort: 'title' });
  assert.equal(legacyTitleSort.sort, 'title_asc');
  assert.match(dataQueries.at(-1).sql, /ORDER BY e\.title ASC, e\.id ASC/);

  await getPublishedActivities({
    keyword: 'festival',
    orgId: '9',
    category: 'Academic',
    availability: 'open',
    sort: 'title_desc',
  });
  const combinedQuery = dataQueries.at(-1).sql;
  assert.match(combinedQuery, /e\.title LIKE \?/);
  assert.match(combinedQuery, /e\.organization_id = \?[\s\S]*event_collaborators/);
  assert.match(combinedQuery, /e\.category = \?/);
  assert.match(combinedQuery, /e\.registration_closes_at IS NULL/);
  assert.match(combinedQuery, /ORDER BY e\.title DESC, e\.id DESC/);
});

test.after(async () => {
  await closePool();
});

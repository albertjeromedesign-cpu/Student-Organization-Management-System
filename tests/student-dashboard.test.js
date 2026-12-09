const test = require('node:test');
const assert = require('node:assert/strict');
const { closePool } = require('../config/database');
const notificationService = require('../services/notification.service');
const userService = require('../services/user.service');
const myEventsService = require('../services/student-my-events.service');

test('active organization count excludes non-members and deduplicates organization IDs', () => {
  assert.equal(userService.countDistinctActiveOrganizationMemberships([
    { organization_id: 1, membership_status: 'active', organization_status: 'active' },
    { organization_id: '1', membership_status: 'active', organization_status: 'active' },
    { organization_id: 2, membership_status: 'active', organization_status: 'active' },
    { organization_id: 3, membership_status: 'pending', organization_status: 'active' },
    { organization_id: 4, membership_status: 'inactive', organization_status: 'active', academic_year_deactivated_id: 2026 },
    { organization_id: 5, membership_status: 'rejected', organization_status: 'active' },
    { organization_id: 6, membership_status: 'active', organization_status: 'inactive' },
    { organization_id: 7, followed: true, organization_status: 'active' },
  ]), 2);
});

test('student dashboard uses the unique My Events count and retains existing panels data', async (t) => {
  t.mock.method(myEventsService, 'getStudentMyEventsCount', async (userId) => {
    assert.equal(userId, 42);
    return 3;
  });
  t.mock.method(notificationService, 'getUnreadNotificationCount', async () => 5);
  t.mock.method(myEventsService, 'getUpcomingStudentMyEvents', async (userId, options) => {
    assert.equal(userId, 42);
    assert.deepEqual(options, { limit: 3 });
    return [{
      id: 8,
      title: 'Upcoming event',
      participationStatus: 'Interested',
    }];
  });
  t.mock.method(notificationService, 'getUserNotifications', async () => ({
    notifications: [{ title: 'Recent update' }],
  }));
  t.mock.method(userService, 'getUserMemberships', async (userId) => {
    assert.equal(userId, 42);
    return [
      { organization_id: 1, membership_status: 'active', organization_status: 'active' },
      { organization_id: '1', membership_status: 'active', organization_status: 'active' },
      { organization_id: 2, membership_status: 'active', organization_status: 'active' },
      { organization_id: 3, membership_status: 'pending', organization_status: 'active' },
      { organization_id: 4, membership_status: 'inactive', organization_status: 'active', academic_year_deactivated_id: 2026 },
      { organization_id: 5, membership_status: 'rejected', organization_status: 'active' },
      { organization_id: 6, membership_status: 'active', organization_status: 'inactive' },
      { organization_id: 7, followed: true, organization_status: 'active' },
    ];
  });

  const { showDashboard } = require('../controllers/student-dashboard.controller');
  let renderedView;
  let renderedData;
  await showDashboard(
    { currentUser: { id: 42, firstName: 'Test' } },
    {
      renderPage(view, data) {
        renderedView = view;
        renderedData = data;
      },
    },
    (error) => { throw error; },
  );

  assert.equal(renderedView, 'student/dashboard');
  assert.equal(renderedData.metrics.myOrganizations, 2);
  assert.equal(renderedData.metrics.myEvents, 3);
  assert.equal(renderedData.metrics.unreadNotifications, 5);
  assert.deepEqual(renderedData.upcomingEvents, [{
    id: 8,
    title: 'Upcoming event',
    participationStatus: 'Interested',
  }]);
  assert.deepEqual(renderedData.recentNotifications, [{ title: 'Recent update' }]);
  assert.equal(Object.hasOwn(renderedData, 'featuredActivities'), false);
  assert.equal(Object.hasOwn(renderedData.metrics, 'eventRegistrations'), false);
  assert.equal(Object.hasOwn(renderedData.metrics, 'verifiedParticipation'), false);
});

test.after(async () => {
  await closePool();
});

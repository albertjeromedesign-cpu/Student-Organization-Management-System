const {
  getStudentMyEventsCount,
  getUpcomingStudentMyEvents,
} = require('../services/student-my-events.service');
const { getUserNotifications, getUnreadNotificationCount } = require('../services/notification.service');
const {
  countDistinctActiveOrganizationMemberships,
  getUserMemberships,
} = require('../services/user.service');
const { getDashboardClockLabels } = require('../public/js/student-dashboard-clock');

async function showDashboard(req, res, next) {
  const userId = req.currentUser.id;

  try {
    const myEventsCount = await getStudentMyEventsCount(userId);
    const unreadNotifsCount = await getUnreadNotificationCount(userId);
    const upcomingEvents = await getUpcomingStudentMyEvents(userId, { limit: 3 });
    const recentNotifsData = await getUserNotifications(userId, { page: 1, limit: 3 });
    const memberships = await getUserMemberships(userId);
    const activeOrganizationCount = countDistinctActiveOrganizationMemberships(memberships);

    res.renderPage('student/dashboard', {
      pageTitle: 'Student Dashboard',
      activeNav: 'dashboard',
      extraScripts: ['/js/student-dashboard-clock.js'],
      user: req.currentUser,
      dashboardClock: getDashboardClockLabels(new Date()),
      metrics: {
        myOrganizations: activeOrganizationCount,
        myEvents: myEventsCount,
        unreadNotifications: unreadNotifsCount,
      },
      upcomingEvents,
      recentNotifications: recentNotifsData.notifications,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  showDashboard,
};

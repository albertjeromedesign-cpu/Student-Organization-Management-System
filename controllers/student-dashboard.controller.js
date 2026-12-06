const {
  getUpcomingRegisteredActivityCount,
  getUpcomingRegisteredActivities,
  getFeaturedUpcomingActivities,
} = require('../services/activity.service');
const { getCompletedParticipationCount } = require('../services/participation.service');
const { getUserNotifications, getUnreadNotificationCount } = require('../services/notification.service');
const { getUserMemberships } = require('../services/user.service');
const { EVENT_PUBLICATION_VISIBILITY_CONDITION } = require('../utils/event-publication-visibility');
const { getDashboardClockLabels } = require('../public/js/student-dashboard-clock');

async function showDashboard(req, res, next) {
  const userId = req.currentUser.id;

  try {
    // 1. Fetch live metrics directly from MySQL
    const upcomingRegistrationsCount = await getUpcomingRegisteredActivityCount(userId);

    const unreadNotifsCount = await getUnreadNotificationCount(userId);
    const verifiedParticipationCount = await getCompletedParticipationCount(userId);

    // 2. Fetch upcoming registered events
    const upcomingRegistered = await getUpcomingRegisteredActivities(userId, { limit: 4 });

    // 3. Fetch featured discoverable activities
    const featuredActivities = await getFeaturedUpcomingActivities({ limit: 3, currentUserId: userId });

    // 4. Fetch recent notifications
    const recentNotifsData = await getUserNotifications(userId, { page: 1, limit: 3 });

    // 5. Fetch student's organization memberships
    const memberships = await getUserMemberships(userId);
    const activeOrganizationCount = memberships.filter((membership) =>
      membership.membership_status === 'active'
      && membership.organization_status === 'active'
    ).length;

    res.renderPage('student/dashboard', {
      pageTitle: 'Student Dashboard',
      activeNav: 'dashboard',
      extraScripts: ['/js/student-dashboard-clock.js'],
      user: req.currentUser,
      dashboardClock: getDashboardClockLabels(new Date()),
      metrics: {
        myOrganizations: activeOrganizationCount,
        eventRegistrations: upcomingRegistrationsCount,
        unreadNotifications: unreadNotifsCount,
        verifiedParticipation: verifiedParticipationCount,
      },
      upcomingRegistered,
      featuredActivities,
      recentNotifications: recentNotifsData.notifications,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  showDashboard,
};

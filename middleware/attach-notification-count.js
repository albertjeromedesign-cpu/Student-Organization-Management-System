const { getNotificationNavigationData } = require('../services/notification.service');

async function attachNotificationCount(req, res, next) {
  res.locals.unreadNotificationCount = 0;
  res.locals.recentNotifications = [];

  if (!req.currentUser) return next();

  try {
    const data = await getNotificationNavigationData(req.currentUser.id);
    res.locals.unreadNotificationCount = data.unreadCount;
    res.locals.recentNotifications = data.notifications;
    return next();
  } catch (error) {
    return next(error);
  }
}

module.exports = attachNotificationCount;

const {
  InvalidNotificationCursorError,
  getUserNotificationBatch,
  groupNotificationsByDate,
  getUserNotificationById,
  getUnreadNotificationCount,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  getNotificationNavigationData,
} = require('../services/notification.service');

async function listNotifications(req, res, next) {
  try {
    const data = await getUserNotificationBatch(req.currentUser.id);

    res.renderPage('student/notifications', {
      pageTitle: 'Notifications',
      activeNav: 'notifications',
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/notifications.js'],
      notifications: data.notifications,
      notificationGroups: groupNotificationsByDate(data.notifications),
      hasMore: data.hasMore,
      nextCursor: data.nextCursor,
      unreadCount: data.unreadCount,
    });
  } catch (error) {
    next(error);
  }
}

async function loadMoreNotifications(req, res, next) {
  try {
    const data = await getUserNotificationBatch(req.currentUser.id, {
      cursor: {
        createdAt: req.query.cursorCreatedAt,
        id: req.query.cursorId,
      },
    });
    const notificationGroups = groupNotificationsByDate(data.notifications);

    res.render('student/partials/notification-groups', {
      notificationGroups,
      csrfToken: res.locals.csrfToken || '',
    }, (renderError, html) => {
      if (renderError) return next(renderError);
      res.set('Cache-Control', 'no-store');
      return res.json({
        html,
        hasMore: data.hasMore,
        nextCursor: data.nextCursor,
      });
    });
  } catch (error) {
    if (error instanceof InvalidNotificationCursorError) {
      res.set('Cache-Control', 'no-store');
      return res.status(400).json({ error: 'Invalid notification cursor.' });
    }
    return next(error);
  }
}

async function getUnreadCount(req, res, next) {
  try {
    const unreadCount = await getUnreadNotificationCount(req.currentUser.id);
    res.set('Cache-Control', 'no-store');
    return res.json({ unreadCount: Number(unreadCount) });
  } catch (error) {
    return next(error);
  }
}

async function getRecentNotifications(req, res, next) {
  try {
    const data = Array.isArray(res.locals.recentNotifications)
      ? {
        notifications: res.locals.recentNotifications,
        unreadCount: res.locals.unreadNotificationCount,
      }
      : await getNotificationNavigationData(req.currentUser.id);
    res.set('Cache-Control', 'no-store');
    return res.json(data);
  } catch (error) {
    return next(error);
  }
}

async function processMarkAsRead(req, res, next) {
  try {
    const notificationId = req.params.id;
    await markNotificationAsRead(notificationId, req.currentUser.id);

    if (req.accepts(['html', 'json']) === 'json') {
      return res.json({
        success: true,
        unreadCount: await getUnreadNotificationCount(req.currentUser.id),
      });
    }

    res.redirect('/notifications');
  } catch (error) {
    next(error);
  }
}

async function processOpenNotification(req, res, next) {
  try {
    const notification = await getUserNotificationById(req.params.id, req.currentUser.id);

    if (!notification) {
      res.status(404);
      return res.renderPage('pages/404', {
        pageTitle: 'Notification Not Found',
        pageDescription: 'The requested notification does not exist.',
      });
    }

    await markNotificationAsRead(notification.id, req.currentUser.id);

    const targetId = String(notification.target_id || '');
    let destination = notification.destination_path || '/notifications';

    if (!notification.destination_path && /^[1-9]\d*$/.test(targetId)) {
      if (notification.target_type === 'event') {
        destination = `/student/activities/${targetId}`;
      } else if (notification.target_type === 'organization') {
        destination = `/student/organizations/${targetId}`;
      } else if (
        notification.target_type === 'user' &&
        targetId === String(req.currentUser.id)
      ) {
        destination = '/student/profile';
      }
    }

    if (!notification.destination_path && notification.target_type === 'membership_application') {
      destination = '/student/membership-applications';
    }

    if (!destination.startsWith('/') || destination.startsWith('//') ||
      destination.includes('\\') || /[\u0000-\u001f\u007f]/.test(destination)) {
      destination = '/notifications';
    }
    return res.redirect(destination);
  } catch (error) {
    return next(error);
  }
}

async function processMarkAllAsRead(req, res, next) {
  try {
    await markAllNotificationsAsRead(req.currentUser.id);

    req.session.flash = {
      type: 'success',
      message: 'All notifications marked as read.',
    };

    res.redirect('/notifications');
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listNotifications,
  loadMoreNotifications,
  getUnreadCount,
  getRecentNotifications,
  processMarkAsRead,
  processOpenNotification,
  processMarkAllAsRead,
};

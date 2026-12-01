const express = require('express');
const requireAuth = require('../middleware/require-auth');
const restrictSystemAdmin = require('../middleware/restrict-system-admin');
const controller = require('../controllers/notifications.controller');

const router = express.Router();
router.use(requireAuth);
router.use(restrictSystemAdmin);
router.get('/', controller.listNotifications);
router.get('/load-more', controller.loadMoreNotifications);
router.get('/unread-count', controller.getUnreadCount);
router.get('/recent', controller.getRecentNotifications);
router.post('/read-all', controller.processMarkAllAsRead);
router.post('/:id/open', controller.processOpenNotification);
router.post('/:id/read', controller.processMarkAsRead);

module.exports = router;

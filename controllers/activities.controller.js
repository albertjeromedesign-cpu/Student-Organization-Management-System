const {
  getPublishedActivities,
  getActivityById,
} = require('../services/activity.service');

async function listActivities(req, res, next) {
  try {
    const { keyword, orgId, category, availability, sort, page } = req.query;

    const data = await getPublishedActivities({
      keyword,
      orgId,
      category,
      availability,
      sort,
      page,
      currentUserId: req.currentUser?.id || null,
    });

    res.renderPage('student/activities', {
      pageTitle: 'Campus Activities & Events',
      activeNav: 'activities',
      events: data.events,
      totalCount: data.totalCount,
      page: data.page,
      totalPages: data.totalPages,
      rangeStart: data.rangeStart,
      rangeEnd: data.rangeEnd,
      categories: data.categories,
      organizations: data.organizations,
      filters: {
        keyword: keyword || '',
        orgId: orgId || '',
        category: category || '',
        availability: availability || '',
        sort: data.sort,
      },
    });
  } catch (error) {
    next(error);
  }
}

async function showActivityDetail(req, res, next) {
  try {
    const event = await getActivityById(req.params.id, {
      currentUserId: req.currentUser?.id || null,
    });

    if (!event) {
      res.status(404);
      return res.renderPage('pages/404', {
        pageTitle: 'Activity Not Found',
        pageDescription: 'The requested activity does not exist or has not been published.',
      });
    }

    res.renderPage('student/event-detail', {
      pageTitle: `${event.title}`,
      activeNav: 'activities',
      extraStyles: ['/css/event-detail.css'],
      event,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listActivities,
  showActivityDetail,
};

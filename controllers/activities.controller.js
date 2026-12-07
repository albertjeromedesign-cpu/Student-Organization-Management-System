const {
  getPublishedActivities,
  getActivityById,
} = require('../services/activity.service');
const { sanitizeReturnUrl } = require('../utils/validation');

function getSameOriginReferrer(req) {
  const referrer = req.get('referer');
  const requestHost = req.get('host');
  if (!referrer || !requestHost) return '';

  try {
    const referrerUrl = new URL(referrer);
    const requestOrigin = new URL(`${req.protocol}://${requestHost}`).origin;
    if (
      !['http:', 'https:'].includes(referrerUrl.protocol)
      || referrerUrl.origin !== requestOrigin
    ) {
      return '';
    }

    return `${referrerUrl.pathname}${referrerUrl.search}${referrerUrl.hash}`;
  } catch {
    return '';
  }
}

function resolveActivityReturnTo(req) {
  const fallback = '/student/activities';
  const currentEventPath = `/student/activities/${encodeURIComponent(String(req.params.id))}`;
  const localOrigin = 'http://cspc-orbit.local';
  const candidates = [req.query.returnTo, getSameOriginReferrer(req)];

  for (const candidate of candidates) {
    const safeCandidate = sanitizeReturnUrl(candidate, '');
    if (!safeCandidate) continue;

    try {
      const returnUrl = new URL(safeCandidate, localOrigin);
      if (returnUrl.origin !== localOrigin || returnUrl.pathname === currentEventPath) continue;
      return `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}`;
    } catch {
      continue;
    }
  }

  return fallback;
}

async function listActivities(req, res, next) {
  try {
    const { keyword, orgId, category, availability, sort, page } = req.query;
    const readOnly = req.currentUser?.roles?.includes('system_admin') === true;

    const data = await getPublishedActivities({
      keyword,
      orgId,
      category,
      availability,
      sort,
      page,
      currentUserId: readOnly ? null : req.currentUser?.id || null,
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
    const readOnly = req.currentUser?.roles?.includes('system_admin') === true;
    const event = await getActivityById(req.params.id, {
      currentUserId: readOnly ? null : req.currentUser?.id || null,
    });

    if (!event) {
      res.status(404);
      return res.renderPage('pages/404', {
        pageTitle: 'Activity Not Found',
        pageDescription: 'The requested activity does not exist or has not been published.',
      });
    }

    const canScanAttendance = !readOnly
      && req.currentUser?.accountStatus === 'active'
      && req.currentUser?.roles?.includes('student') === true
      && event.status === 'published'
      && Number(event.attendance_enabled) === 1;
    res.renderPage('student/event-detail', {
      pageTitle: `${event.title}`,
      activeNav: 'activities',
      extraStyles: ['/css/event-detail.css', '/css/event-attendance.css'],
      extraScripts: canScanAttendance ? ['/js/event-attendance-scanner.js'] : [],
      canScanAttendance,
      event,
      returnTo: resolveActivityReturnTo(req),
      readOnly,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  listActivities,
  showActivityDetail,
  resolveActivityReturnTo,
};

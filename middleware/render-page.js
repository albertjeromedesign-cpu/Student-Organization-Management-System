const DEFAULT_DESCRIPTION =
  'CSPC ORBIT is a platform for CSPC Student Organizations at Camarines Sur Polytechnic Colleges, designed to help them coordinate responsibilities, organize information, and follow structured workflows.';
const { resolveActiveNav } = require('../utils/navigation');
const {
  logRequestOperation,
  recordStage,
} = require('./request-performance');

const PUBLIC_PAGE_VIEWS = new Set([
  'pages/home',
  'student/organizations',
  'student/organization-detail',
  'student/organization-members',
  'student/activities',
  'student/event-detail',
]);

/**
 * Adds res.renderPage(view, options, onError).
 *
 * The page template is rendered first, then wrapped by views/layouts/main.ejs,
 * which receives the result as `body`. This is the small layout mechanism the
 * project uses instead of an extra EJS layout package.
 *
 * Options understood by the layout:
 *   pageTitle, pageDescription, activeNav, extraStyles[], extraScripts[]
 */
function renderPage(req, res, next) {
  const requestPath = req.path;
  res.renderPage = (view, options = {}, onError = next) => {
    const renderStartedAt = process.hrtime.bigint();
    const isDocumentsPage = view === 'organization/documents'
      && req.method === 'GET'
      && /^\/organizations\/\d+\/documents\/?$/.test((req.originalUrl || '').split('?')[0]);
    let renderRecorded = false;
    const recordRender = (outcome) => {
      if (renderRecorded) return;
      renderRecorded = true;
      const durationMs = recordStage(req, 'render', renderStartedAt);
      if (isDocumentsPage) {
        logRequestOperation(req, 'ejs_render', durationMs, outcome);
      }
    };

    if (view.startsWith('pages/auth/') && options.hideChrome === undefined) options.hideChrome = true;
    const showPublicFooter = options.pageKind === 'public'
      ? true
      : options.pageKind === 'application'
        ? false
        : PUBLIC_PAGE_VIEWS.has(view);
    const locals = {
      pageTitle: 'CSPC ORBIT',
      pageDescription: DEFAULT_DESCRIPTION,
      activeNav: resolveActiveNav(requestPath) || null,
      currentPath: requestPath,
      showPublicFooter,
      workspaceReturnId: req.session?.lastOrganizationWorkspaceId || null,
      extraStyles: [],
      extraScripts: [],
      flash: null,
      ...res.locals,
      ...options,
      activeNav: resolveActiveNav(req.originalUrl || requestPath) || options.activeNav || res.locals.activeNav || null,
      currentPath: requestPath,
    };

    try {
      res.render(view, locals, (viewError, body) => {
        if (viewError) {
          recordRender('error');
          return onError(viewError);
        }

        res.render('layouts/main', { ...locals, body }, (layoutError, html) => {
          recordRender(layoutError ? 'error' : 'success');
          if (layoutError) return onError(layoutError);
          res.send(html);
        });
      });
    } catch (error) {
      if (renderRecorded) throw error;
      recordRender('error');
      return onError(error);
    }
  };

  next();
}

module.exports = renderPage;

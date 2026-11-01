const DEFAULT_DESCRIPTION =
  'CSPC ORBIT is a Student Organization Management System for Camarines Sur Polytechnic Colleges, designed to help student organizations coordinate responsibilities, organize information, and follow structured workflows.';
const { resolveActiveNav, resolveBreadcrumbs } = require('../utils/navigation');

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
      if (view.startsWith('pages/auth/') && options.hideChrome === undefined) options.hideChrome = true;
    const locals = {
      pageTitle: 'CSPC ORBIT',
      pageDescription: DEFAULT_DESCRIPTION,
      activeNav: resolveActiveNav(requestPath) || null,
      currentPath: requestPath,
      workspaceReturnId: req.session?.lastOrganizationWorkspaceId || null,
      extraStyles: [],
      extraScripts: [],
      flash: null,
      ...res.locals,
      ...options,
      activeNav: resolveActiveNav(req.originalUrl || requestPath) || options.activeNav || res.locals.activeNav || null,
      currentPath: requestPath,
      breadcrumbs: options.breadcrumbs || resolveBreadcrumbs(
        requestPath,
        options.currentUser || res.locals.currentUser
      ),
    };

    res.render(view, locals, (viewError, body) => {
      if (viewError) return onError(viewError);

      res.render('layouts/main', { ...locals, body }, (layoutError, html) => {
        if (layoutError) return onError(layoutError);
        res.send(html);
      });
    });
  };

  next();
}

module.exports = renderPage;

/**
 * Session-backed flash message middleware.
 * Exposes req.session.flash to res.locals.flash on the next request and deletes it.
 */
function flashMiddleware(req, res, next) {
  if (req.session && req.session.flash) {
    res.locals.flash = req.session.flash;
    delete req.session.flash;
  }
  next();
}

module.exports = flashMiddleware;


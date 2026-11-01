function notFound(req, res) {
  res.status(404);

  if (req.accepts(['html', 'json']) === 'json') {
    return res.json({ status: 'error', message: 'Resource not found.' });
  }

  res.renderPage('pages/404', {
    pageTitle: 'Page not found | CSPC ORBIT',
    pageDescription: 'The page you are looking for does not exist.',
  });
}

module.exports = notFound;

const express = require('express');

function createUploadStaticMiddleware(storagePath) {
  const router = express.Router();

  router.use(express.static(storagePath));
  router.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') {
      return res.sendStatus(404);
    }
    return next();
  });

  return router;
}

module.exports = createUploadStaticMiddleware;

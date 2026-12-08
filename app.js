const path = require('path');
const express = require('express');
const helmet = require('helmet');

const { loadConfig } = require('./config/env');
const createUploadStaticMiddleware = require('./middleware/upload-static');
const { sessionMiddleware } = require('./config/session');
const requestPerformance = require('./middleware/request-performance');
const { csrfProtection, attachCsrfToken, handleCsrfError } = require('./middleware/csrf');
const attachCurrentUser = require('./middleware/attach-current-user');
const attachWorkspaceNavigation = require('./middleware/attach-workspace-navigation');
const attachNotificationCount = require('./middleware/attach-notification-count');
const flashMiddleware = require('./middleware/flash');
const renderPage = require('./middleware/render-page');
const notFound = require('./middleware/not-found');
const errorHandler = require('./middleware/error-handler');

const publicRoutes = require('./routes/public.routes');
const authRoutes = require('./routes/auth.routes');
const accountRoutes = require('./routes/account.routes');
const studentRoutes = require('./routes/student.routes');
const notificationRoutes = require('./routes/notifications.routes');
const organizationWorkspaceRoutes = require('./routes/organization-workspace.routes');
const devRoutes = require('./routes/dev.routes');

const config = loadConfig();
const app = express();

app.use(requestPerformance.beginRequest);

// Configure trusted reverse proxy narrowly if enabled
if (config.trustProxy) {
  app.set('trust proxy', 1);
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Allows the Inter font and stock imagery used by the landing page Drift Wall.
// The upgrade-insecure-requests directive is only useful behind HTTPS, so it
// is skipped in development where the app is served over plain http://localhost.
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'", 'https://challenges.cloudflare.com'],
        'frame-src': ["'self'", 'https://challenges.cloudflare.com'],
        'style-src': ["'self'", 'https://fonts.googleapis.com'],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        'img-src': [
          "'self'",
          'data:',
          'blob:',
          'https://googleusercontent.com',
          'https://*.googleusercontent.com',
          'https://picsum.photos',
          'https://fastly.picsum.photos',
        ],
        'upgrade-insecure-requests': config.isProduction ? [] : null,
      },
    },
  })
);

app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
app.use('/uploads', createUploadStaticMiddleware(config.uploads.storagePath));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/favicon.ico', (req, res, next) => {
  res.sendFile(path.join(__dirname, 'public', 'images', 'favicon.png'), (error) => {
    if (error) next(error);
  });
});
app.use(requestPerformance.trackRequest);
app.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
  });
  next();
});
// Missing static assets should not fall through to session and auth middleware.
app.use((req, res, next) => {
  if (
    !['GET', 'HEAD'].includes(req.method)
    || !/^\/(?:css|js|images)(?:\/|$)/.test(req.path)
  ) {
    return next();
  }
  return res.sendStatus(404);
});
app.use(renderPage);

// 1. Session store (persistent MySQL)
app.use(requestPerformance.measureMiddleware('session', sessionMiddleware));

// 2. Load the authenticated user before CSRF checks so unauthenticated requests
// to protected routes can be handled by those routes' authentication guards.
app.use(requestPerformance.measureMiddleware('user_auth', attachCurrentUser));
app.use(requestPerformance.measureMiddleware('workspace_navigation', attachWorkspaceNavigation));

// 3. CSRF protection & token exposure to templates
app.use(csrfProtection);
app.use(attachCsrfToken);

// 4. User authentication context & session flash consumer
app.use(requestPerformance.measureMiddleware('notification_navigation', attachNotificationCount));
app.use(flashMiddleware);

// 5. Application routes
app.use(requestPerformance.startRoute);
app.use(publicRoutes);
app.use(authRoutes);
app.use('/account', accountRoutes);
app.use('/notifications', notificationRoutes);
app.use('/student', studentRoutes);
app.use('/organizations', organizationWorkspaceRoutes);
// Register admin routes
const adminRoutes = require('./routes/admin.routes');
app.use('/admin', adminRoutes);

if (!config.isProduction) {
  app.use('/dev', devRoutes);
}

// 6. Error handling pipeline
app.use(handleCsrfError);
app.use(notFound);
app.use(errorHandler);

module.exports = app;

const { checkConnection } = require('../config/database');
const { getFeaturedUpcomingActivities } = require('../services/activity.service');
const { listActiveOrganizations } = require('../services/organization.service');

async function home(req, res, next) {
  try {
    const database = await checkConnection();
    let organizations = [];
    let upcomingActivities = [];

    if (database.connected) {
      [organizations, upcomingActivities] = await Promise.all([
        listActiveOrganizations(),
        getFeaturedUpcomingActivities({ limit: 3 }),
      ]);
    }

    res.renderPage('pages/home', {
      pageTitle: 'CSPC ORBIT',
      pageDescription: 'Discover student organizations, meet their officers, explore campus events, and access official organizational documents through CSPC ORBIT.',
      activeNav: 'home',
      organizations,
      upcomingActivities,
      homeContentUnavailable: !database.connected,
      extraStyles: ['/css/hero-showcase.css'],
      extraScripts: ['/js/hero-gradient-ascii.js'],
    });
  } catch (error) {
    next(error);
  }
}

function accessDenied(req, res) {
  res.status(403).renderPage('pages/403', {
    pageTitle: 'Access Denied',
    forbiddenTitle: 'Access Denied',
    forbiddenMessage: 'You do not have permission to access the requested resource.',
  });
}

function buildDatabaseStatus(result) {
  return result.connected
    ? { status: 'connected' }
    : { status: 'unavailable', code: result.errorCode };
}

// Reports the web application and the database separately, so a running
// Express server is never mistaken for a fully working system.
async function health(req, res) {
  const database = buildDatabaseStatus(await checkConnection());

  res.json({
    status: database.status === 'connected' ? 'ok' : 'degraded',
    app: { status: 'running', uptimeSeconds: Math.round(process.uptime()) },
    database,
    timestamp: new Date().toISOString(),
  });
}

async function databaseHealth(req, res) {
  const result = await checkConnection();
  const database = buildDatabaseStatus(result);

  if (!result.connected) {
    console.error(`[database] Health check failed (${result.errorCode}).`);
  }

  res.status(result.connected ? 200 : 503).json({
    status: result.connected ? 'ok' : 'unavailable',
    database,
    timestamp: new Date().toISOString(),
  });
}

module.exports = { home, accessDenied, health, databaseHealth };

const { randomUUID } = require('crypto');

const requestTimings = new WeakMap();

function now() {
  return process.hrtime.bigint();
}

function elapsedMilliseconds(startedAt) {
  return Number(now() - startedAt) / 1e6;
}

function roundedMilliseconds(value) {
  return Math.round(value * 100) / 100;
}

function logRequestOperation(req, operation, durationMs, outcome) {
  const timing = requestTimings.get(req);
  if (!timing || !timing.requestId) return;

  console.info('[documents-navigation-diagnostic]', JSON.stringify({
    operation,
    request_id: timing.requestId,
    duration_ms: roundedMilliseconds(durationMs),
    outcome,
  }));
}

function beginRequestOperation(req, operation) {
  const startedAt = now();
  let completed = false;
  return (outcome = 'success') => {
    if (completed) return;
    completed = true;
    const durationMs = elapsedMilliseconds(startedAt);
    logRequestOperation(req, operation, durationMs, outcome);
    return durationMs;
  };
}

function beginRequest(req, res, next) {
  requestTimings.set(req, {
    startedAt: now(),
    stages: Object.create(null),
    routeStartedAt: null,
    logged: false,
  });
  next();
}

function recordStage(req, name, startedAt) {
  const durationMs = elapsedMilliseconds(startedAt);
  const timing = requestTimings.get(req);
  if (timing) timing.stages[name] = (timing.stages[name] || 0) + durationMs;
  return durationMs;
}

function measureMiddleware(name, middleware) {
  return function measuredMiddleware(req, res, next) {
    const startedAt = now();
    let recorded = false;
    const record = () => {
      if (recorded) return;
      recorded = true;
      recordStage(req, name, startedAt);
    };

    let result;
    try {
      result = middleware(req, res, (error) => {
        record();
        return next(error);
      });
    } catch (error) {
      record();
      throw error;
    }

    if (result && typeof result.then === 'function') {
      return Promise.resolve(result).catch((error) => {
        record();
        throw error;
      });
    }
    return result;
  };
}

function trackRequest(req, res, next) {
  const timing = requestTimings.get(req);
  if (!timing) return next();
  timing.requestId = randomUUID();

  const logRequest = () => {
    if (timing.logged) return;
    if (!req.currentUser && !(req.session && req.session.userId)) return;
    timing.logged = true;

    const finishedAt = now();
    const stages = Object.fromEntries(
      Object.entries(timing.stages).map(([name, value]) => [name, roundedMilliseconds(value)])
    );
    if (timing.routeStartedAt) {
      stages.route = roundedMilliseconds(Number(finishedAt - timing.routeStartedAt) / 1e6);
    }

    const routePath = req.route && typeof req.route.path === 'string'
      ? req.route.path
      : '<unmatched>';

    console.info('[request-performance]', JSON.stringify({
      request_id: timing.requestId,
      method: req.method,
      route: routePath,
      status: res.statusCode,
      total_ms: roundedMilliseconds(Number(finishedAt - timing.startedAt) / 1e6),
      stages_ms: stages,
    }));
  };

  res.once('finish', logRequest);
  return next();
}

function startRoute(req, res, next) {
  const timing = requestTimings.get(req);
  if (timing) timing.routeStartedAt = now();
  return next();
}

module.exports = {
  beginRequestOperation,
  beginRequest,
  logRequestOperation,
  measureMiddleware,
  recordStage,
  startRoute,
  trackRequest,
};

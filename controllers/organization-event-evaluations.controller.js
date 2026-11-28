const {
  EventEvaluationError,
  getEventEvaluation,
  getPublishedEvaluationVersions,
  publishEvaluationDraft,
  saveEvaluationDraft,
} = require('../services/event-evaluation.service');

function handleEvaluationError(error, res, next) {
  if (error instanceof EventEvaluationError) {
    return res.status(error.status).json({ status: 'error', message: error.message });
  }
  return next(error);
}

async function showEvaluation(req, res, next) {
  try {
    const evaluation = await getEventEvaluation({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
    });
    return res.json({ status: 'success', evaluation });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

async function showPublishedVersions(req, res, next) {
  try {
    const versions = await getPublishedEvaluationVersions({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
    });
    return res.json({ status: 'success', versions });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

async function saveDraft(req, res, next) {
  try {
    const result = await saveEvaluationDraft({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
      input: req.body,
    });
    return res.json({ status: 'success', ...result });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

async function publishDraft(req, res, next) {
  try {
    const version = await publishEvaluationDraft({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
    });
    return res.json({ status: 'success', version });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

module.exports = {
  publishDraft,
  saveDraft,
  showEvaluation,
  showPublishedVersions,
};

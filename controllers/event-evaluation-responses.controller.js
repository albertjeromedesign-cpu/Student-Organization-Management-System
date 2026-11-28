const { EventEvaluationError } = require('../services/event-evaluation.service');
const {
  getEventEvaluationResponses,
  getParticipantEvaluationAvailability,
  submitEventEvaluation,
} = require('../services/event-evaluation-responses.service');
const { createEventEvaluationCsv } = require('../utils/event-evaluation-csv');

function handleEvaluationError(error, res, next) {
  if (error instanceof EventEvaluationError) {
    return res.status(error.status).json({ status: 'error', message: error.message });
  }
  return next(error);
}

async function processSubmitEvaluation(req, res, next) {
  try {
    const submission = await submitEventEvaluation({
      eventId: req.params.id,
      userId: req.currentUser.id,
      answers: req.body && req.body.answers,
    });
    return res.status(201).json({ status: 'success', submission });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

async function showParticipantEvaluation(req, res, next) {
  try {
    const evaluation = await getParticipantEvaluationAvailability({
      eventId: req.params.id,
      userId: req.currentUser.id,
    });
    return res.json({ status: 'success', evaluation });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

async function showEvaluationResponses(req, res, next) {
  try {
    const result = await getEventEvaluationResponses({
      organizationId: req.currentOrganization.id,
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
    });
    if (req.query && req.query.format === 'csv') {
      const csv = createEventEvaluationCsv(result);
      return res.set({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csv.filename}"`,
        'Cache-Control': 'no-store',
      }).send(csv.content);
    }
    return res.json({ status: 'success', ...result });
  } catch (error) {
    return handleEvaluationError(error, res, next);
  }
}

module.exports = {
  processSubmitEvaluation,
  showParticipantEvaluation,
  showEvaluationResponses,
};

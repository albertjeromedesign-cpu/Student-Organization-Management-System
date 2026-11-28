const {
  EventFeedbackError,
  submitEventFeedback,
} = require('../services/event-feedback.service');

async function processSubmitEventFeedback(req, res, next) {
  const eventId = req.params.id;
  const returnToFeedback = `/student/activities/${encodeURIComponent(eventId)}#event-feedback`;

  try {
    await submitEventFeedback({
      eventId,
      userId: req.currentUser.id,
      rating: req.body.rating,
      reviewText: req.body.review,
    });

    req.session.flash = {
      type: 'success',
      message: 'Your feedback has been submitted.',
    };
    return res.redirect(returnToFeedback);
  } catch (error) {
    if (error instanceof EventFeedbackError) {
      req.session.flash = {
        type: 'error',
        message: error.message,
      };
      return res.redirect(returnToFeedback);
    }
    return next(error);
  }
}

module.exports = {
  processSubmitEventFeedback,
};

const {
  registerForEvent,
  cancelRegistration,
  RegistrationError,
} = require('../services/event-registration.service');

async function processRegister(req, res, next) {
  const eventId = req.params.id;
  const userId = req.currentUser.id;

  try {
    const result = await registerForEvent(eventId, userId, { ipAddress: req.ip });

    if (result.status === 'registered') {
      req.session.flash = {
        type: 'success',
        message: `Registration confirmed for "${result.eventTitle}". We look forward to seeing you there!`,
      };
    } else if (result.status === 'waitlisted') {
      req.session.flash = {
        type: 'info',
        message: `The event is currently full. You have been added to the waitlist at position #${result.waitlistPosition}.`,
      };
    }

    res.redirect(`/student/activities/${eventId}`);
  } catch (error) {
    if (error instanceof RegistrationError) {
      req.session.flash = {
        type: 'error',
        message: error.message,
      };
      return res.redirect(`/student/activities/${eventId}`);
    }
    next(error);
  }
}

async function processCancelRegistration(req, res, next) {
  const eventId = req.params.id;
  const userId = req.currentUser.id;

  try {
    const result = await cancelRegistration(eventId, userId, { ipAddress: req.ip });

    req.session.flash = {
      type: 'info',
      message: `Your registration for "${result.eventTitle}" has been cancelled.`,
    };

    res.redirect(`/student/activities/${eventId}`);
  } catch (error) {
    if (error instanceof RegistrationError) {
      req.session.flash = {
        type: 'error',
        message: error.message,
      };
      return res.redirect(`/student/activities/${eventId}`);
    }
    next(error);
  }
}

module.exports = {
  processRegister,
  processCancelRegistration,
};


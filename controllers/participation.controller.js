const { getStudentMyEvents } = require('../services/student-my-events.service');

async function showParticipation(req, res, next) {
  try {
    const myEventsData = await getStudentMyEvents(req.currentUser.id);

    res.renderPage('student/participation', {
      pageTitle: 'My Events',
      activeNav: 'participation',
      extraStyles: ['/css/student-my-events.css'],
      extraScripts: ['/js/student-my-events.js'],
      myEventsData,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  showParticipation,
};

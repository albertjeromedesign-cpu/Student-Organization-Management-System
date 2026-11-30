const {
  getUserParticipation,
} = require('../services/participation.service');

async function showParticipation(req, res, next) {
  try {
    const participationRecords = await getUserParticipation(req.currentUser.id);

    res.renderPage('student/participation', {
      pageTitle: 'My Events',
      activeNav: 'participation',
      extraStyles: ['/css/organization.css'],
      participationRecords,
    });
  } catch (error) {
    next(error);
  }
}

module.exports = {
  showParticipation,
};

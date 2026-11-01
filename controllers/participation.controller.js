const {
  getUserVerifiedParticipation,
} = require('../services/participation.service');

async function showParticipation(req, res, next) {
  try {
    const participationRecords = await getUserVerifiedParticipation(req.currentUser.id);

    res.renderPage('student/participation', {
      pageTitle: 'My Participation History',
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

const { findUserProfileById } = require('../services/user.service');
const { listCollegeDepartments } = require('../services/college-department.service');

async function showProfile(req, res, next) {
  try {
    const user = await findUserProfileById(req.currentUser.id);
    if (!user) return res.redirect('/login');
    const collegeDepartments = req.session?.googleAuthenticated && !user.college_department_id
      ? await listCollegeDepartments()
      : [];

    return res.renderPage('student/profile', {
      pageTitle: 'My Profile',
      activeNav: 'profile',
      extraStyles: ['/css/organization.css', '/css/student-profile.css', '/js/profile-lanyard.css'],
      extraScripts: ['/js/profile-lanyard.js', '/js/organization-branding.js'],
      user: {
        ...req.currentUser,
        firstName: user.first_name,
        middleName: user.middle_name,
        lastName: user.last_name,
        studentId: user.student_id,
        email: user.email,
        googleLinked: req.currentUser.googleLinked,
        profilePhotoUrl: req.currentUser.profilePhotoUrl,
        collegeDepartmentName: user.college_department_name,
      },
      errors: {},
      collegeDepartments,
      isProfileCompletion: Boolean(
        req.session?.googleAuthenticated &&
        (!user.first_name?.trim() || !user.last_name?.trim() || !user.college_department_id)
      ),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { showProfile };

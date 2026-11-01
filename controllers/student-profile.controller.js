const { findUserProfileById } = require('../services/user.service');
const { updateStudentProfile, ProfileError } = require('../services/student-profile.service');
const { listCollegeDepartments } = require('../services/college-department.service');

async function showProfile(req, res, next) {
  try {
    const user = await findUserProfileById(req.currentUser.id);
    if (!user) {
      return res.redirect('/login');
    }

    const needsDepartment = Boolean(req.session?.googleAuthenticated && !user.college_department_id);
    const collegeDepartments = needsDepartment ? await listCollegeDepartments() : [];
    const isProfileCompletion = Boolean(
      req.session?.googleAuthenticated &&
      (!user.first_name?.trim() || !user.last_name?.trim() || !user.college_department_id)
    );
    res.renderPage('student/profile', {
      pageTitle: 'My Profile',
      activeNav: 'profile',
      extraStyles: ['/css/organization.css', '/js/profile-lanyard.css'],
      extraScripts: ['/js/profile-lanyard.js'],
      user: {
        ...req.currentUser,
        firstName: user.first_name,
        middleName: user.middle_name,
        lastName: user.last_name,
        studentId: user.student_id,
        collegeDepartmentId: user.college_department_id,
        email: user.email,
        googleLinked: req.currentUser.googleLinked,
        profilePhotoUrl: req.currentUser.profilePhotoUrl,
        collegeDepartmentName: user.college_department_name,
      },
      errors: {},
      collegeDepartments,
      isProfileCompletion,
    });
  } catch (error) {
    next(error);
  }
}

async function processProfileUpdate(req, res, next) {
  const userId = req.currentUser.id;

  try {
    await updateStudentProfile(userId, req.body, {
      ipAddress: req.ip,
      allowDepartmentCompletion: Boolean(
        req.session.googleAuthenticated && !req.currentUser.collegeDepartmentId
      ),
    });

    req.session.flash = {
      type: 'success',
      message: 'Profile information updated successfully.',
    };

    res.redirect(req.session.googleAuthenticated
      ? '/student/dashboard'
      : (req.baseUrl === '/account' ? '/account/profile' : '/student/profile'));
  } catch (error) {
    if (error instanceof ProfileError) {
      const user = await findUserProfileById(userId);
      return res.status(400).renderPage('student/profile', {
        pageTitle: 'My Profile',
        activeNav: 'profile',
        extraStyles: ['/css/organization.css', '/js/profile-lanyard.css'],
        extraScripts: ['/js/profile-lanyard.js'],
        user: {
          ...req.currentUser,
          collegeDepartmentName: user?.college_department_name,
          collegeDepartmentId: user?.college_department_id,
          email: user?.email,
          googleLinked: req.currentUser.googleLinked,
          profilePhotoUrl: req.currentUser.profilePhotoUrl,
          firstName: req.body.firstName || req.currentUser.firstName,
          middleName: req.body.middleName || req.currentUser.middleName,
          lastName: req.body.lastName || req.currentUser.lastName,
          studentId: req.body.studentId !== undefined ? req.body.studentId : req.currentUser.studentId,
        },
        errors: error.errors,
        values: req.body,
        isProfileCompletion: Boolean(
          req.session.googleAuthenticated &&
          (!user?.first_name?.trim() || !user?.last_name?.trim() || !user?.college_department_id)
        ),
        collegeDepartments: req.session.googleAuthenticated && !user?.college_department_id
          ? await listCollegeDepartments()
          : [],
      });
    }
    next(error);
  }
}

module.exports = {
  showProfile,
  processProfileUpdate,
};

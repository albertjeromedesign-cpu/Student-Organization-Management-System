const {
  findUserProfileById,
  updateCustomProfilePhoto,
} = require('../services/user.service');
const { updateStudentProfile, ProfileError } = require('../services/student-profile.service');
const { listCollegeDepartments } = require('../services/college-department.service');
const {
  removeProfilePhoto,
  storeProfilePhoto,
} = require('../utils/profile-photo');
const { removeStagedPhoto } = require('./profile-photo.controller');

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
      extraStyles: ['/css/organization.css', '/css/student-profile.css', '/js/profile-lanyard.css'],
      extraScripts: ['/js/profile-lanyard.js', '/js/organization-branding.js'],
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
  const isPhotoOnlyUpdate = req.body?.profilePhotoOnly === 'true';
  let storedPhotoFilename = null;

  try {
    if (isPhotoOnlyUpdate && !req.profilePhotoUpload) {
      req.session.flash = {
        type: 'error',
        message: 'Choose a photo before saving.',
      };
      return res.redirect('/account/profile');
    }

    if (!isPhotoOnlyUpdate) {
      await updateStudentProfile(userId, req.body, {
        ipAddress: req.ip,
        allowDepartmentCompletion: Boolean(
          req.session.googleAuthenticated && !req.currentUser.collegeDepartmentId
        ),
      });
    }

    if (req.profilePhotoUpload) {
      storedPhotoFilename = await storeProfilePhoto(
        req.profilePhotoUpload.file.path,
        req.profilePhotoUpload.extension
      );
      const previousPhotoFilename = await updateCustomProfilePhoto(
        userId,
        storedPhotoFilename,
        req.ip
      );
      req.profilePhotoUpload.file.path = null;
      storedPhotoFilename = null;
      if (previousPhotoFilename) {
        try {
          await removeProfilePhoto(previousPhotoFilename);
        } catch (cleanupError) {
          console.error('[profile-photo] Replaced profile image could not be removed.', cleanupError);
        }
      }
    }

    req.session.flash = {
      type: 'success',
      message: isPhotoOnlyUpdate
        ? 'Profile photo updated successfully.'
        : req.profilePhotoUpload
          ? 'Profile information and photo updated successfully.'
          : 'Profile information updated successfully.',
    };

    const redirectPath = req.profilePhotoUpload
      ? '/account/profile'
      : req.session.googleAuthenticated
        ? '/student/dashboard'
        : (req.baseUrl === '/account' ? '/account/profile' : '/student/profile');
    res.redirect(redirectPath);
  } catch (error) {
    if (error instanceof ProfileError) {
      if (storedPhotoFilename) {
        try {
          await removeProfilePhoto(storedPhotoFilename);
        } catch (cleanupError) {
          console.error('[profile-photo] Uncommitted profile image could not be removed.', cleanupError);
        }
      }
      await removeStagedPhoto(req.profilePhotoUpload?.file);
      const user = await findUserProfileById(userId);
      return res.status(400).renderPage('student/profile', {
        pageTitle: 'My Profile',
        activeNav: 'profile',
        extraStyles: ['/css/organization.css', '/css/student-profile.css', '/js/profile-lanyard.css'],
        extraScripts: ['/js/profile-lanyard.js', '/js/organization-branding.js'],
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
          studentId: req.body.studentId !== undefined
            ? req.body.studentId
            : user?.student_id || req.currentUser.studentId,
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
    if (storedPhotoFilename) {
      try {
        await removeProfilePhoto(storedPhotoFilename);
      } catch (cleanupError) {
        console.error('[profile-photo] Uncommitted profile image could not be removed.', cleanupError);
      }
    }
    await removeStagedPhoto(req.profilePhotoUpload?.file);
    next(error);
  }
}

module.exports = {
  showProfile,
  processProfileUpdate,
};

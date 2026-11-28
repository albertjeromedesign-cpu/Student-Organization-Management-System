const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { multipartCsrfProtection } = require('../middleware/csrf');
const {
  MAX_PROFILE_PHOTO_BYTES,
  PROFILE_PHOTO_STAGING_DIRECTORY,
  resolveProfilePhotoPath,
  validateProfilePhoto,
} = require('../utils/profile-photo');

fsSync.mkdirSync(PROFILE_PHOTO_STAGING_DIRECTORY, { recursive: true });

const imageUpload = multer({
  limits: { fileSize: MAX_PROFILE_PHOTO_BYTES, files: 1 },
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => callback(null, PROFILE_PHOTO_STAGING_DIRECTORY),
    filename: (_req, _file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (_req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    const expectedMimeType = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
    }[extension];
    if (!expectedMimeType || expectedMimeType !== file.mimetype) {
      const error = new Error('Choose a JPG, PNG, or WebP image.');
      error.status = 400;
      return callback(error);
    }
    return callback(null, true);
  },
});

async function removeStagedPhoto(file) {
  if (!file?.path) return;
  try {
    await fs.unlink(file.path);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[profile-photo] Failed to remove a staged image.', error);
    }
  }
}

function uploadProfilePhoto(req, res, next) {
  imageUpload.single('profilePhoto')(req, res, async (uploadError) => {
    if (uploadError) {
      await removeStagedPhoto(req.file);
      req.session.flash = {
        type: 'error',
        message: uploadError.code === 'LIMIT_FILE_SIZE'
          ? 'The image must be 5 MB or smaller.'
          : uploadError.message,
      };
      return res.redirect('/account/profile');
    }

    const continueAfterCsrf = async (csrfError) => {
      if (csrfError) {
        await removeStagedPhoto(req.file);
        return next(csrfError);
      }
      if (!req.file) return next();

      try {
        const imageType = await validateProfilePhoto(req.file);
        req.profilePhotoUpload = { file: req.file, extension: imageType.extension };
        return next();
      } catch (error) {
        await removeStagedPhoto(req.file);
        if (error.status) {
          req.session.flash = { type: 'error', message: error.message };
          return res.redirect('/account/profile');
        }
        return next(error);
      }
    };

    if (typeof req.is === 'function' && req.is('multipart/form-data')) {
      return multipartCsrfProtection(req, res, continueAfterCsrf);
    }
    return continueAfterCsrf();
  });
}

function serveProfilePhoto(req, res, next) {
  const filename = req.params.filename;
  const photoPath = resolveProfilePhotoPath(filename);
  if (!photoPath || req.currentUser.profilePhotoPath !== filename) {
    return res.status(404).end();
  }

  const extension = path.extname(filename).toLowerCase();
  res.type(extension === '.jpg' ? 'image/jpeg' : `image/${extension.slice(1)}`);
  res.set('Cache-Control', 'private, max-age=3600');
  return res.sendFile(photoPath, (error) => {
    if (error && !res.headersSent) next(error);
  });
}

module.exports = {
  removeStagedPhoto,
  serveProfilePhoto,
  uploadProfilePhoto,
};

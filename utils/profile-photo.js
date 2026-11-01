const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { readImageInfo } = require('./event-poster');

const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_PROFILE_PHOTO_PIXELS = 40000000;
const PROFILE_PHOTO_DIRECTORY = path.join(loadConfig().documents.storagePath, 'profile-photos');
const PROFILE_PHOTO_STAGING_DIRECTORY = path.join(
  loadConfig().documents.storagePath,
  '.uploads',
  'profile-photos'
);
const PROFILE_PHOTO_TYPES = Object.freeze({
  '.jpg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.jpeg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.png': { mimeType: 'image/png', extension: '.png' },
  '.webp': { mimeType: 'image/webp', extension: '.webp' },
});
const PROFILE_PHOTO_FILENAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/i;

function resolveProfilePhotoPath(filename) {
  if (typeof filename !== 'string' || !PROFILE_PHOTO_FILENAME.test(filename)) return null;
  return path.join(PROFILE_PHOTO_DIRECTORY, filename);
}

async function validateProfilePhoto(file) {
  if (Number.isFinite(file.size) && file.size > MAX_PROFILE_PHOTO_BYTES) {
    throw Object.assign(new Error('The image must be 5 MB or smaller.'), { status: 413 });
  }

  const imageType = PROFILE_PHOTO_TYPES[path.extname(file.originalname).toLowerCase()];
  if (!imageType || imageType.mimeType !== file.mimetype) {
    throw Object.assign(new Error('Choose a JPG, PNG, or WebP image.'), { status: 400 });
  }

  const image = readImageInfo(await fs.readFile(file.path));
  if (!image || image.mimeType !== imageType.mimeType) {
    throw Object.assign(new Error('The selected file is not a valid JPG, PNG, or WebP image.'), { status: 400 });
  }
  if (
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0 ||
    image.width * image.height > MAX_PROFILE_PHOTO_PIXELS
  ) {
    throw Object.assign(new Error('The image dimensions are invalid or too large.'), { status: 400 });
  }

  return imageType;
}

async function storeProfilePhoto(filePath, extension) {
  if (!Object.values(PROFILE_PHOTO_TYPES).some((imageType) => imageType.extension === extension)) {
    throw new TypeError('Unsupported profile photo extension.');
  }

  await fs.mkdir(PROFILE_PHOTO_DIRECTORY, { recursive: true });
  const filename = `${randomUUID()}${extension}`;
  const destination = resolveProfilePhotoPath(filename);
  try {
    await fs.copyFile(filePath, destination, fs.constants.COPYFILE_EXCL);
    await fs.unlink(filePath);
  } catch (error) {
    try {
      await fs.unlink(destination);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        console.error('[profile-photo] Failed to remove an incomplete profile image copy.', cleanupError);
      }
    }
    throw error;
  }
  return filename;
}

async function removeProfilePhoto(filename) {
  const photoPath = resolveProfilePhotoPath(filename);
  if (!photoPath) return;
  try {
    await fs.unlink(photoPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

module.exports = {
  MAX_PROFILE_PHOTO_BYTES,
  MAX_PROFILE_PHOTO_PIXELS,
  PROFILE_PHOTO_DIRECTORY,
  PROFILE_PHOTO_STAGING_DIRECTORY,
  PROFILE_PHOTO_TYPES,
  removeProfilePhoto,
  resolveProfilePhotoPath,
  storeProfilePhoto,
  validateProfilePhoto,
};

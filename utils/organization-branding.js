const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { readImageInfo } = require('./event-poster');

const MAX_ORGANIZATION_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ORGANIZATION_IMAGE_PIXELS = 40000000;
const UPLOAD_STORAGE_PATH = loadConfig().uploads.storagePath;
const ORGANIZATION_BRANDING_DIRECTORY = path.join(UPLOAD_STORAGE_PATH, 'organizations');
const ORGANIZATION_BRANDING_URL_PREFIX = '/uploads/organizations/';
const IMAGE_TYPES = Object.freeze({
  '.jpg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.jpeg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.png': { mimeType: 'image/png', extension: '.png' },
  '.webp': { mimeType: 'image/webp', extension: '.webp' },
});

async function validateOrganizationImage(file) {
  if (Number.isFinite(file.size) && file.size > MAX_ORGANIZATION_IMAGE_BYTES) {
    throw Object.assign(new Error('The image must be 5 MB or smaller.'), { status: 413 });
  }

  const imageType = IMAGE_TYPES[path.extname(file.originalname).toLowerCase()];
  if (!imageType || imageType.mimeType !== file.mimetype) {
    throw Object.assign(new Error('Choose a JPG, JPEG, PNG, or WebP image.'), { status: 400 });
  }

  const image = readImageInfo(await fs.readFile(file.path));
  if (!image || image.mimeType !== imageType.mimeType) {
    throw Object.assign(new Error('The selected file is not a valid JPG, JPEG, PNG, or WebP image.'), { status: 400 });
  }
  if (
    !Number.isSafeInteger(image.width) ||
    !Number.isSafeInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0 ||
    image.width * image.height > MAX_ORGANIZATION_IMAGE_PIXELS
  ) {
    throw Object.assign(new Error('The image dimensions are invalid or too large.'), { status: 400 });
  }

  return { ...image, extension: imageType.extension };
}

async function storeOrganizationImage(filePath, extension, storageRoot = UPLOAD_STORAGE_PATH) {
  if (!Object.values(IMAGE_TYPES).some((imageType) => imageType.extension === extension)) {
    throw new TypeError('Unsupported organization image extension.');
  }

  const brandingDirectory = path.join(storageRoot, 'organizations');
  await fs.mkdir(brandingDirectory, { recursive: true });
  const filename = `${randomUUID()}${extension}`;
  const destination = path.join(brandingDirectory, filename);
  try {
    await fs.copyFile(filePath, destination, fs.constants.COPYFILE_EXCL);
    await fs.unlink(filePath);
  } catch (error) {
    try {
      await fs.unlink(destination);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        console.error('[organization-branding] Failed to remove an incomplete image copy.', cleanupError);
      }
    }
    throw error;
  }

  return `${ORGANIZATION_BRANDING_URL_PREFIX}${filename}`;
}

async function removeOrganizationImage(imagePath, storageRoot = UPLOAD_STORAGE_PATH) {
  if (typeof imagePath !== 'string' || !imagePath.startsWith(ORGANIZATION_BRANDING_URL_PREFIX)) return;
  const filename = imagePath.slice(ORGANIZATION_BRANDING_URL_PREFIX.length);
  if (!/^[0-9a-f-]{36}\.(?:jpg|png|webp)$/i.test(filename)) return;

  try {
    await fs.unlink(path.join(storageRoot, 'organizations', filename));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

module.exports = {
  MAX_ORGANIZATION_IMAGE_BYTES,
  MAX_ORGANIZATION_IMAGE_PIXELS,
  ORGANIZATION_BRANDING_DIRECTORY,
  ORGANIZATION_BRANDING_URL_PREFIX,
  removeOrganizationImage,
  storeOrganizationImage,
  validateOrganizationImage,
};

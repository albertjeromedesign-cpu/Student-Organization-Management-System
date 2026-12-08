const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');

const MAX_EVENT_POSTER_BYTES = 5 * 1024 * 1024;
const UPLOAD_STORAGE_PATH = loadConfig().uploads.storagePath;
const EVENT_POSTER_DIRECTORY = path.join(UPLOAD_STORAGE_PATH, 'events');
const EVENT_POSTER_URL_PREFIX = '/uploads/events/';
const IMAGE_TYPES = {
  '.jpg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.jpeg': { mimeType: 'image/jpeg', extension: '.jpg' },
  '.png': { mimeType: 'image/png', extension: '.png' },
  '.webp': { mimeType: 'image/webp', extension: '.webp' },
};

function jpegDimensions(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (buffer[offset] === 0xff) offset += 1;
    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) return null;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) return null;
    const isStartOfFrame = [
      0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
    ].includes(marker);
    if (isStartOfFrame) {
      if (segmentLength < 7) return null;
      return {
        height: buffer.readUInt16BE(offset + 3),
        width: buffer.readUInt16BE(offset + 5),
      };
    }
    offset += segmentLength;
  }
  return null;
}

function webpDimensions(buffer) {
  if (
    buffer.length < 30 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WEBP'
  ) return null;

  const chunk = buffer.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
    };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30 && buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L' && buffer[20] === 0x2f) {
    return {
      width: 1 + buffer[21] + ((buffer[22] & 0x3f) << 8),
      height: 1 + ((buffer[22] & 0xc0) >> 6) + (buffer[23] << 2) + ((buffer[24] & 0x0f) << 10),
    };
  }
  return null;
}

function readImageInfo(buffer) {
  if (
    buffer.length >= 24 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    buffer.toString('ascii', 12, 16) === 'IHDR'
  ) {
    return {
      mimeType: 'image/png',
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }
  const jpeg = jpegDimensions(buffer);
  if (jpeg) return { ...jpeg, mimeType: 'image/jpeg' };
  const webp = webpDimensions(buffer);
  if (webp) return { ...webp, mimeType: 'image/webp' };
  return null;
}

async function validateEventPoster(file) {
  if (Number.isFinite(file.size) && file.size > MAX_EVENT_POSTER_BYTES) {
    throw Object.assign(new Error('The event poster must be 5 MB or smaller.'), { status: 413 });
  }
  const extension = path.extname(file.originalname).toLowerCase();
  const declaredType = IMAGE_TYPES[extension];
  if (!declaredType || declaredType.mimeType !== file.mimetype) {
    throw Object.assign(new Error('Choose a JPG, JPEG, PNG, or WebP image.'), { status: 400 });
  }

  const image = readImageInfo(await fs.readFile(file.path));
  if (!image || image.mimeType !== declaredType.mimeType) {
    throw Object.assign(new Error('The selected file is not a valid JPG, PNG, or WebP image.'), { status: 400 });
  }
  if (!image.width || !image.height || image.width <= image.height) {
    throw Object.assign(new Error('The event poster must use a landscape 16:9 aspect ratio.'), { status: 400 });
  }
  if (Math.abs(image.width / image.height - 16 / 9) > 0.02) {
    throw Object.assign(new Error('The event poster must use a landscape 16:9 aspect ratio.'), { status: 400 });
  }
  return { ...image, extension: declaredType.extension };
}

async function storeEventPoster(filePath, extension, storageRoot = UPLOAD_STORAGE_PATH) {
  const eventPosterDirectory = path.join(storageRoot, 'events');
  await fs.mkdir(eventPosterDirectory, { recursive: true });
  const filename = `${randomUUID()}${extension}`;
  const destination = path.join(eventPosterDirectory, filename);
  try {
    await fs.copyFile(filePath, destination, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    try {
      await fs.unlink(destination);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        console.error('[event-posters] Failed to remove an incomplete poster copy.', cleanupError);
      }
    }
    throw error;
  }
  try {
    await fs.unlink(filePath);
  } catch (error) {
    try {
      await fs.unlink(destination);
    } catch (cleanupError) {
      if (cleanupError.code !== 'ENOENT') {
        console.error('[event-posters] Failed to remove a poster after staging cleanup failed.', cleanupError);
      }
    }
    throw error;
  }
  return `${EVENT_POSTER_URL_PREFIX}${filename}`;
}

async function removeEventPoster(posterPath, storageRoot = UPLOAD_STORAGE_PATH) {
  if (typeof posterPath !== 'string' || !posterPath.startsWith(EVENT_POSTER_URL_PREFIX)) return;
  const filename = posterPath.slice(EVENT_POSTER_URL_PREFIX.length);
  if (!/^[0-9a-f-]{36}\.(?:jpg|png|webp)$/i.test(filename)) return;
  try {
    await fs.unlink(path.join(storageRoot, 'events', filename));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

module.exports = {
  EVENT_POSTER_DIRECTORY,
  EVENT_POSTER_URL_PREFIX,
  MAX_EVENT_POSTER_BYTES,
  readImageInfo,
  removeEventPoster,
  storeEventPoster,
  validateEventPoster,
};

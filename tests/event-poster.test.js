const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');
const {
  EVENT_POSTER_DIRECTORY,
  MAX_EVENT_POSTER_BYTES,
  readImageInfo,
  removeEventPoster,
  storeEventPoster,
  validateEventPoster,
} = require('../utils/event-poster');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function makePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const scanlines = Buffer.alloc(height * (width * 3 + 1));
  const data = zlib.deflateSync(scanlines);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', data),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeJpegHeader(width, height) {
  const frame = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  return frame;
}

function makeWebpHeader(width, height) {
  const data = Buffer.alloc(10);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  const header = Buffer.alloc(20);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(22, 4);
  header.write('WEBP', 8, 'ascii');
  header.write('VP8X', 12, 'ascii');
  header.writeUInt32LE(10, 16);
  return Buffer.concat([header, data]);
}

test('event poster validation enforces supported image types and a landscape 16:9 ratio', async (t) => {
  assert.equal(MAX_EVENT_POSTER_BYTES, 5 * 1024 * 1024);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cspc-orbit-posters-'));
  const validPath = path.join(directory, 'poster.png');
  const widePath = path.join(directory, 'wide.png');
  const invalidPath = path.join(directory, 'invalid.png');

  try {
    await fs.writeFile(validPath, makePng(160, 90));
    await fs.writeFile(widePath, makePng(160, 100));
    await fs.writeFile(invalidPath, Buffer.from('not an image'));

    const image = await validateEventPoster({
      path: validPath,
      originalname: 'student-poster.png',
      mimetype: 'image/png',
    });
    assert.deepEqual(
      { width: image.width, height: image.height, extension: image.extension },
      { width: 160, height: 90, extension: '.png' }
    );

    await assert.rejects(
      validateEventPoster({ path: widePath, originalname: 'poster.png', mimetype: 'image/png' }),
      /landscape 16:9/
    );
    await assert.rejects(
      validateEventPoster({ path: invalidPath, originalname: 'poster.png', mimetype: 'image/png' }),
      /not a valid/
    );
    await assert.rejects(
      validateEventPoster({ path: validPath, originalname: 'poster.png', mimetype: 'image/jpeg' }),
      /Choose a JPG/
    );
    await assert.rejects(
      validateEventPoster({ path: validPath, originalname: 'poster.png', mimetype: 'image/png', size: MAX_EVENT_POSTER_BYTES + 1 }),
      /5 MB or smaller/
    );
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('event poster dimension reader recognizes JPEG and WebP headers', () => {
  assert.deepEqual(readImageInfo(makeJpegHeader(160, 90)), {
    width: 160,
    height: 90,
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(readImageInfo(makeWebpHeader(160, 90)), {
    width: 160,
    height: 90,
    mimeType: 'image/webp',
  });
});

test('event poster storage uses a generated public path and removes only generated poster files', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cspc-orbit-poster-stage-'));
  const stagedFile = path.join(directory, 'untrusted-original-name.png');
  await fs.writeFile(stagedFile, makePng(160, 90));
  let posterPath;
  try {
    posterPath = await storeEventPoster(stagedFile, '.png');
    assert.match(posterPath, /^\/uploads\/events\/[0-9a-f-]{36}\.png$/i);
    assert.equal(path.dirname(path.join(EVENT_POSTER_DIRECTORY, path.basename(posterPath))), EVENT_POSTER_DIRECTORY);
    await fs.access(path.join(EVENT_POSTER_DIRECTORY, path.basename(posterPath)));
    await removeEventPoster(posterPath);
    await assert.rejects(fs.access(path.join(EVENT_POSTER_DIRECTORY, path.basename(posterPath))), { code: 'ENOENT' });
    await removeEventPoster('/uploads/events/../../package.json');
  } finally {
    if (posterPath) await removeEventPoster(posterPath);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

const fs = require('fs/promises');
const path = require('path');
const { loadConfig } = require('../config/env');

const DOCUMENT_TYPES = Object.freeze({
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
});

const MIME_TYPES = new Set(Object.values(DOCUMENT_TYPES));
const PREVIEWABLE_MIME_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);
const OLE_SIGNATURE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const ZIP_SIGNATURES = [
  Buffer.from('504b0304', 'hex'),
  Buffer.from('504b0506', 'hex'),
  Buffer.from('504b0708', 'hex'),
];

function isValidDocumentContent(extension, content) {
  switch (extension) {
    case '.pdf':
      return content.subarray(0, 5).toString() === '%PDF-';
    case '.png':
      return content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case '.jpg':
    case '.jpeg':
      return content.length >= 3 && content.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    case '.doc':
    case '.xls':
      return content.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE);
    case '.docx':
    case '.xlsx': {
      const isZip = ZIP_SIGNATURES.some((signature) => content.subarray(0, signature.length).equals(signature));
      const requiredEntry = extension === '.docx' ? 'word/document.xml' : 'xl/workbook.xml';
      return isZip
        && content.includes(Buffer.from('[Content_Types].xml'))
        && content.includes(Buffer.from(requiredEntry));
    }
    default:
      return false;
  }
}

function storedDocumentPathCandidates(storedFilename, originalFilename) {
  if (
    typeof storedFilename !== 'string'
    || !storedFilename
    || storedFilename === '.'
    || storedFilename === '..'
    || storedFilename.includes('/')
    || storedFilename.includes('\\')
    || path.isAbsolute(storedFilename)
  ) {
    throw new TypeError('Invalid stored document filename.');
  }

  const storageDirectory = path.resolve(loadConfig().documents.storagePath);
  const candidates = [path.resolve(storageDirectory, storedFilename)];
  if (!candidates[0].startsWith(`${storageDirectory}${path.sep}`)) {
    throw new TypeError('Invalid stored document filename.');
  }

  if (!path.extname(storedFilename)) {
    const extension = path.extname(String(originalFilename || '')).toLowerCase();
    if (Object.hasOwn(DOCUMENT_TYPES, extension)) {
      candidates.push(path.resolve(storageDirectory, `${storedFilename}${extension}`));
    }
  }
  return candidates;
}

async function resolveStoredDocumentPath(storedFilename, originalFilename) {
  const candidates = storedDocumentPathCandidates(storedFilename, originalFilename);
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return candidates[0];
}

function safeFilename(filename) {
  const basename = path.posix.basename(String(filename || '').replace(/\\/g, '/'));
  return basename.replace(/[\u0000-\u001f\u007f"\\]/g, '_') || 'download';
}

function inlineContentDisposition(filename) {
  const safeName = safeFilename(filename);
  const asciiFallback = safeName.replace(/[^\x20-\x7e]/g, '_');
  const encodedName = encodeURIComponent(safeName).replace(/['()*]/g, (character) =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  );
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`;
}

function sendDocumentFile(res, next, { filePath, filename, mimeType, forceDownload = false }) {
  const safeName = safeFilename(filename);
  const responseMimeType = MIME_TYPES.has(mimeType) ? mimeType : 'application/octet-stream';
  res.set('X-Content-Type-Options', 'nosniff');

  if (forceDownload || !PREVIEWABLE_MIME_TYPES.has(responseMimeType)) {
    res.type(responseMimeType);
    return res.download(filePath, safeName, (error) => {
      if (error && !res.headersSent) next(error);
    });
  }

  res.set({
    'Content-Type': responseMimeType,
    'Content-Disposition': inlineContentDisposition(safeName),
  });
  return res.sendFile(filePath, (error) => {
    if (error && !res.headersSent) next(error);
  });
}

module.exports = {
  DOCUMENT_TYPES,
  isValidDocumentContent,
  resolveStoredDocumentPath,
  sendDocumentFile,
  storedDocumentPathCandidates,
  safeFilename,
};

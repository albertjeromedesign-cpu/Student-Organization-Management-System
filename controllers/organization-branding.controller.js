const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const { logAuditEvent } = require('../services/audit.service');
const {
  isPublicRelationsOfficer,
  updateOrganizationImage,
} = require('../services/organization-branding.service');
const { sanitizeReturnUrl } = require('../utils/validation');
const {
  MAX_ORGANIZATION_IMAGE_BYTES,
  validateOrganizationImage,
  storeOrganizationImage,
  removeOrganizationImage,
} = require('../utils/organization-branding');

const ASSET_LABELS = Object.freeze({ logo: 'logo', cover: 'cover photo' });
const BRANDING_STAGING_DIRECTORY = path.join(
  loadConfig().documents.storagePath,
  '.uploads',
  'organization-branding'
);
fsSync.mkdirSync(BRANDING_STAGING_DIRECTORY, { recursive: true });
const imageUpload = multer({
  limits: { fileSize: MAX_ORGANIZATION_IMAGE_BYTES, files: 1 },
  storage: multer.diskStorage({
    destination: (req, file, callback) => callback(null, BRANDING_STAGING_DIRECTORY),
    filename: (req, file, callback) => callback(null, randomUUID()),
  }),
  fileFilter: (req, file, callback) => {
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
    callback(null, true);
  },
});

function validateAsset(req, res, next) {
  if (!Object.hasOwn(ASSET_LABELS, req.params.asset)) {
    const error = new Error('Organization image type not found.');
    error.status = 404;
    return next(error);
  }
  return next();
}

async function removeStagedFile(file) {
  if (!file?.path) return;
  try {
    await fs.unlink(file.path);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[organization-branding] Failed to remove a staged image.', error);
    }
  }
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function uploadRedirectPath(req) {
  const organizationId = Number(req.params.organizationId || req.params.orgId);
  if (req.params.orgId) return `/admin/organizations/${organizationId}`;

  const workspacePath = `/organizations/${organizationId}/workspace`;
  const profilePath = `/student/organizations/${organizationId}`;
  const requestedPath = sanitizeReturnUrl(req.body?.returnTo, workspacePath);
  return requestedPath === profilePath ? profilePath : workspacePath;
}

function uploadBranding(req, res, next) {
  imageUpload.single('image')(req, res, (uploadError) => {
    const redirectPath = uploadRedirectPath(req);

    if (uploadError) {
      const status = uploadError.code === 'LIMIT_FILE_SIZE' ? 413 : (uploadError.status || 400);
      setFlash(req, 'error', status === 413 ? 'The image must be 5 MB or smaller.' : uploadError.message);
      return res.redirect(redirectPath);
    }

    multipartCsrfProtection(req, res, async (csrfError) => {
      if (csrfError) {
        await removeStagedFile(req.file);
        return next(csrfError);
      }
      if (!req.file) {
        setFlash(req, 'error', 'Choose an image to upload.');
        return res.redirect(redirectPath);
      }

      let storedPath;
      try {
        const image = await validateOrganizationImage(req.file);
        storedPath = await storeOrganizationImage(req.file.path, image.extension);
        const organizationId = Number(req.params.organizationId || req.params.orgId);
        await updateOrganizationImage({
          organizationId,
          asset: req.params.asset,
          imagePath: storedPath,
          actorId: req.currentUser.id,
          ipAddress: req.ip,
        });
        setFlash(req, 'success', `Organization ${ASSET_LABELS[req.params.asset]} updated.`);
        return res.redirect(redirectPath);
      } catch (error) {
        if (storedPath) {
          try {
            await removeOrganizationImage(storedPath);
          } catch (cleanupError) {
            console.error('[organization-branding] Failed to remove an uncommitted image.', cleanupError);
          }
        }
        if (error.status) {
          setFlash(req, 'error', error.message);
          return res.redirect(redirectPath);
        }
        return next(error);
      } finally {
        await removeStagedFile(req.file);
      }
    });
  });
}

async function requireBrandingPermission(req, res, next) {
  const hasPermission = (req.currentOrganizationPermissions || []).includes('organization.branding_manage');
  const isSystemAdmin = req.isSystemAdminForOrganization === true
    && Number(req.currentOrganization?.id) === Number(req.params.organizationId);
  const hasPosition = isPublicRelationsOfficer(req.currentMembership?.position_title);
  if (hasPermission && (isSystemAdmin || hasPosition)) {
    return next();
  }

  await logAuditEvent({
    actorUserId: req.currentUser.id,
    action: 'auth.permission_denied',
    targetType: 'organization',
    targetId: req.currentOrganization.id,
    details: {
      permission: 'organization.branding_manage',
      requiredPosition: 'Public Relations Officer',
      hasPermission,
      actualPosition: req.currentMembership?.position_title || null,
      requestedPath: req.originalUrl,
    },
    ipAddress: req.ip,
  });
  const error = new Error('Branding permission and the active Public Relations Officer position are both required.');
  error.status = 403;
  return next(error);
}

module.exports = { requireBrandingPermission, uploadBranding, validateAsset };

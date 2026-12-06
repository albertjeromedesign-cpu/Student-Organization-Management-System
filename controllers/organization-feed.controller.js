const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const multer = require('multer');
const { randomUUID } = require('crypto');
const { loadConfig } = require('../config/env');
const { multipartCsrfProtection } = require('../middleware/csrf');
const feedService = require('../services/organization-feed.service');
const { MAX_ORGANIZATION_POST_IMAGES } = feedService;
const academicYearService = require('../services/organization-academic-year.service');
const { baseLocals } = require('../utils/organization-workspace-locals');
const {
  MAX_ORGANIZATION_IMAGE_BYTES,
  removeOrganizationImage,
  storeOrganizationImage,
  validateOrganizationImage,
} = require('../utils/organization-branding');

const STAGING_DIRECTORY = path.join(
  loadConfig().documents.storagePath,
  '.uploads',
  'organization-feed'
);
fsSync.mkdirSync(STAGING_DIRECTORY, { recursive: true });

const imageUpload = multer({
  limits: { fileSize: MAX_ORGANIZATION_IMAGE_BYTES, files: MAX_ORGANIZATION_POST_IMAGES },
  storage: multer.diskStorage({
    destination: (req, file, callback) => callback(null, STAGING_DIRECTORY),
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
      const error = new Error('Choose a JPG, JPEG, PNG, or WebP image.');
      error.status = 400;
      return callback(error);
    }
    return callback(null, true);
  },
});

async function removeStagedFile(file) {
  if (!file?.path) return;
  try {
    await fs.unlink(file.path);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('[organization-feed] Failed to remove a staged image.', error);
    }
  }
}

async function removeStagedFiles(files) {
  await Promise.all((Array.isArray(files) ? files : []).map(removeStagedFile));
}

async function removeStoredImage(imagePath) {
  if (!imagePath) return;
  try {
    await removeOrganizationImage(imagePath);
  } catch (error) {
    console.error('[organization-feed] Failed to remove a replaced or deleted image.', error);
  }
}

async function removeUnreferencedImages(imagePaths) {
  for (const imagePath of new Set(Array.isArray(imagePaths) ? imagePaths : [])) {
    try {
      if (!(await feedService.isOrganizationPostImageReferenced(imagePath))) {
        await removeOrganizationImage(imagePath);
      }
    } catch (error) {
      console.error('[organization-feed] Failed to clean up an unused post image.', error);
    }
  }
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function wantsJson(req) {
  return typeof req.accepts === 'function' && req.accepts(['html', 'json']) === 'json';
}

function profilePath(organizationIdValue, page = 1, isSystemAdmin = false, academicYearId = null) {
  const organizationId = Number(organizationIdValue);
  if (isSystemAdmin) {
    return `/organizations/${organizationId}/workspace`;
  }
  const normalizedPage = Number(page);
  const query = new URLSearchParams();
  if (Number.isSafeInteger(normalizedPage) && normalizedPage > 1) {
    query.set('postsPage', String(normalizedPage));
  }
  const yearId = Number(academicYearId);
  if (Number.isSafeInteger(yearId) && yearId > 0) query.set('academicYearId', String(yearId));
  const queryString = query.size ? `?${query.toString()}` : '';
  return `/student/organizations/${organizationId}${queryString}#posts`;
}

function postActionPath(req, page = 1) {
  const organizationId = Number(req.params.organizationId || req.params.id);
  if (req.body?.feedContext === 'workspace') {
    const normalizedPage = Number(page);
    const query = Number.isSafeInteger(normalizedPage) && normalizedPage > 1
      ? `?page=${normalizedPage}`
      : '';
    return `/organizations/${organizationId}/posts${query}`;
  }
  return profilePath(
    organizationId,
    page,
    req.isSystemAdminForOrganization,
    req.body?.academicYearId
  );
}

async function showWorkspacePosts(req, res, next) {
  try {
    const organizationId = req.currentOrganization.id;
    const isSystemAdmin = req.isSystemAdminForOrganization === true;
    const [postData, currentAcademicYear, academicYears, currentYearAssignment] = await Promise.all([
      feedService.listPublishedOrganizationPosts(organizationId, {
        page: req.query.page,
        currentUserId: req.currentUser?.accountStatus === 'active'
          && Array.isArray(req.currentUser.roles)
          && req.currentUser.roles.includes('student')
          ? req.currentUser.id
          : null,
      }),
      academicYearService.getCurrentOrganizationYear(organizationId),
      isSystemAdmin ? academicYearService.listOrganizationDirectoryYears(organizationId) : [],
      isSystemAdmin
        ? Promise.resolve(null)
        : academicYearService.getCurrentOrganizationYearAssignment(organizationId, req.currentUser.id),
    ]);
    const canManagePosts = isSystemAdmin
      || (
        req.currentUser?.accountStatus === 'active'
        && req.currentMembership?.membership_status === 'active'
        && Boolean(currentYearAssignment)
      );
    const canLikePosts = req.currentUser?.accountStatus === 'active'
      && Array.isArray(req.currentUser.roles)
      && req.currentUser.roles.includes('student');

    return res.renderPage('organization/posts', {
      ...baseLocals(req),
      pageTitle: `Posts | ${req.currentOrganization.name}`,
      organizationPosts: postData.posts,
      organizationPostsPage: postData.page,
      organizationPostsTotalPages: postData.totalPages,
      organizationPostsTotalCount: postData.totalCount,
      organizationCurrentAcademicYearId: currentYearAssignment?.academic_year_id || currentAcademicYear?.id || null,
      academicYears,
      canManagePosts,
      canManageHistoricalPosts: isSystemAdmin,
      canLikePosts,
      extraScripts: ['/js/public-organization-profile.js'],
    });
  } catch (error) {
    return next(error);
  }
}

function handleImageUpload(req, res, next, operation) {
  imageUpload.array('images', MAX_ORGANIZATION_POST_IMAGES)(req, res, async (uploadError) => {
    if (uploadError) {
      const tooManyFiles = uploadError.code === 'LIMIT_FILE_COUNT'
        || uploadError.code === 'LIMIT_UNEXPECTED_FILE';
      const status = uploadError.code === 'LIMIT_FILE_SIZE' ? 413 : (uploadError.status || 400);
      const message = status === 413
        ? 'Each image must be 5 MB or smaller.'
        : tooManyFiles
          ? `Posts can have up to ${MAX_ORGANIZATION_POST_IMAGES} photos.`
          : uploadError.message;
      await removeStagedFiles(req.files);
      if (wantsJson(req)) {
        return res.status(status).json({ success: false, message });
      }
      setFlash(
        req,
        'error',
        message
      );
      return res.redirect(postActionPath(req, req.body?.postsPage || req.body?.page));
    }

    multipartCsrfProtection(req, res, async (csrfError) => {
      if (csrfError) {
        await removeStagedFiles(req.files);
        return next(csrfError);
      }

      const storedPaths = [];
      let result;
      try {
        const files = Array.isArray(req.files) ? req.files : [];
        for (const file of files) {
          const image = await validateOrganizationImage(file);
          storedPaths.push(await storeOrganizationImage(file.path, image.extension));
        }

        result = await operation(storedPaths);
      } catch (error) {
        await Promise.all(storedPaths.map(removeStoredImage));
        if (error.status === 400 || error.status === 413) {
          if (wantsJson(req)) {
            return res.status(error.status).json({ success: false, message: error.message });
          }
          setFlash(req, 'error', error.message);
          return res.redirect(postActionPath(req, req.body?.postsPage || req.body?.page));
        }
        return next(error);
      } finally {
        await removeStagedFiles(req.files);
      }

      try {
        await removeUnreferencedImages(result.removedImagePaths || []);
        if (!wantsJson(req) && result.successMessage) {
          setFlash(req, 'success', result.successMessage);
        }
        if (wantsJson(req) && result.jsonResponse) {
          res.set('Cache-Control', 'no-store');
          return res.json({ success: true, ...result.jsonResponse });
        }
        return res.redirect(postActionPath(req, result.redirectPage));
      } catch (error) {
        return next(error);
      }
    });
  });
}

function createPost(req, res, next) {
  return handleImageUpload(req, res, next, async (imagePaths) => {
    const created = await feedService.createOrganizationPost({
      organizationId: req.params.organizationId,
      actorId: req.currentUser.id,
      content: req.body.content,
      imagePaths,
      requestedAcademicYearId: req.body.academicYearId,
      ipAddress: req.ip,
    });
    return {
      ...created,
      redirectPage: 1,
      profileAcademicYearId: req.body.academicYearId,
      successMessage: 'Your post is now published.',
    };
  });
}

function updatePost(req, res, next) {
  return handleImageUpload(req, res, next, async (imagePaths) => {
    const updated = await feedService.updateOrganizationPost({
      organizationId: req.params.organizationId,
      postId: req.params.postId,
      actorId: req.currentUser.id,
      content: req.body.content,
      imageListSubmitted: req.body.imageListSubmitted === '1',
      existingImagePaths: req.body.existingImagePaths,
      newImagePaths: imagePaths,
      ipAddress: req.ip,
    });
    return {
      ...updated,
      redirectPage: req.body.postsPage,
      profileAcademicYearId: req.body.academicYearId,
      successMessage: 'Post updated.',
      jsonResponse: {
        content: updated.content,
        imagePath: updated.imagePath,
        images: updated.imagePaths,
      },
    };
  });
}

async function deletePost(req, res, next) {
  try {
    const deleted = await feedService.deleteOrganizationPost({
      organizationId: req.params.organizationId,
      postId: req.params.postId,
      actorId: req.currentUser.id,
      ipAddress: req.ip,
    });
    await removeUnreferencedImages(
      deleted.imagePaths || (deleted.imagePath ? [deleted.imagePath] : [])
    );
    if (wantsJson(req)) {
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, postId: Number(req.params.postId) });
    }
    setFlash(req, 'success', 'Post deleted.');
    return res.redirect(postActionPath(req, req.body.postsPage || req.body.page));
  } catch (error) {
    return next(error);
  }
}

async function toggleLike(req, res, next) {
  try {
    const result = await feedService.toggleOrganizationPostLike({
      organizationId: req.params.id,
      postId: req.params.postId,
      actorId: req.currentUser.id,
    });
    if (wantsJson(req)) {
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, ...result });
    }
    return res.redirect(postActionPath(req, req.body.postsPage || req.body.page));
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createPost,
  deletePost,
  showWorkspacePosts,
  toggleLike,
  updatePost,
};

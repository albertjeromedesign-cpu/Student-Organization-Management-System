const { resolveActiveNav } = require('../utils/navigation');
const {
  EventManagementError,
  getEventPublicationQueue,
  getEventPublicationReview,
  getEventPublicationDocument,
  transitionEventPublication,
} = require('../services/organization-events.service');
const { sendDocumentFile } = require('../utils/document-files');

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function redirectError(req, res, next, error, destination) {
  if (error instanceof EventManagementError && [400, 403, 404, 409].includes(error.status)) {
    setFlash(req, 'error', error.message);
    return res.redirect(destination);
  }
  return next(error);
}

function pageLocals(req) {
  return {
    activeNav: resolveActiveNav(req.originalUrl.split('?')[0]),
    extraStyles: ['/css/organization.css'],
  };
}

async function showQueue(req, res, next) {
  try {
    const events = await getEventPublicationQueue(req.currentUser.id);
    return res.renderPage('admin/event-publications', {
      ...pageLocals(req),
      events,
      pageTitle: 'Event Publication Review',
    });
  } catch (error) {
    return next(error);
  }
}

async function showReview(req, res, next) {
  try {
    const result = await getEventPublicationReview(req.currentUser.id, req.params.eventId);
    return res.renderPage('admin/event-publication-detail', {
      ...pageLocals(req),
      ...result,
      pageTitle: `${result.event.title} | Publication Review`,
    });
  } catch (error) {
    return next(error);
  }
}

async function downloadProposalDocument(req, res, next) {
  return deliverProposalDocument(req, res, next, true);
}

async function openProposalDocument(req, res, next) {
  return deliverProposalDocument(req, res, next, false);
}

async function deliverProposalDocument(req, res, next, asDownload) {
  try {
    const file = await getEventPublicationDocument(req.currentUser.id, req.params.eventId);
    return sendDocumentFile(res, next, {
      filePath: file.filePath,
      filename: file.original_filename,
      mimeType: file.mime_type,
      forceDownload: asDownload,
    });
  } catch (error) {
    if (error instanceof EventManagementError && [403, 404].includes(error.status)) {
      return res.status(error.status).send(error.message);
    }
    return next(error);
  }
}

async function processDecision(req, res, next, action) {
  const destination = `/admin/event-publications/${encodeURIComponent(req.params.eventId)}`;
  try {
    await transitionEventPublication({
      eventId: req.params.eventId,
      actorId: req.currentUser.id,
      action,
      comment: req.body.reviewNote,
      ipAddress: req.ip,
    });
    setFlash(
      req,
      'success',
      action === 'approve'
        ? 'Publication approved. The event is now visible to students.'
        : 'Event returned to the organization for corrections.'
    );
    return res.redirect('/admin/event-publications');
  } catch (error) {
    return redirectError(req, res, next, error, destination);
  }
}

function approveEvent(req, res, next) {
  return processDecision(req, res, next, 'approve');
}

function returnEvent(req, res, next) {
  return processDecision(req, res, next, 'return');
}

module.exports = {
  showQueue,
  showReview,
  openProposalDocument,
  downloadProposalDocument,
  approveEvent,
  returnEvent,
};

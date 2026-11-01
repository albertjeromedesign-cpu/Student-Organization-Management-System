const {
  ProposalApprovalError,
  getProposalReviewQueue,
  getProposalReview,
  transitionProposalStage,
  reviewProposalCompliance,
  getProposalComplianceDocument,
} = require('../services/proposal-approval.service');
const { sendDocumentFile } = require('../utils/document-files');

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function pageLocals(activeNav = 'proposal-review') {
  return { extraStyles: ['/css/organization.css'], activeNav };
}

async function showQueue(req, res, next) {
  try {
    const result = await getProposalReviewQueue(req.currentUser.id, req.query);
    return res.renderPage('proposal-review/queue', {
      ...pageLocals(),
      ...result,
      pageTitle: 'My Proposal Reviews',
    });
  } catch (error) {
    return next(error);
  }
}

async function showProposal(req, res, next) {
  try {
    const result = await getProposalReview(req.currentUser.id, req.params.proposalId);
    return res.renderPage('proposal-review/detail', {
      ...pageLocals(),
      ...result,
      pageTitle: `${result.proposal.title} | Proposal Review`,
    });
  } catch (error) {
    return next(error);
  }
}

async function processReview(req, res, next) {
  const destination = `/proposal-review/${encodeURIComponent(req.params.proposalId)}`;
  try {
    const result = await transitionProposalStage({
      proposalId: req.params.proposalId,
      actorId: req.currentUser.id,
      action: req.body.action,
      note: req.body.reviewNote,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', result.status === 'approved'
      ? 'All required approval stages are complete. The proposal is approved but not published.'
      : `Review recorded. Current status: ${result.status.replaceAll('_', ' ')}.`);
    return res.redirect(destination);
  } catch (error) {
    if (error instanceof ProposalApprovalError && [400, 403, 404, 409].includes(error.status)) {
      setFlash(req, 'error', error.message);
      return res.redirect(destination);
    }
    return next(error);
  }
}

async function processComplianceReview(req, res, next) {
  const destination = `/proposal-review/${encodeURIComponent(req.params.proposalId)}`;
  try {
    await reviewProposalCompliance({
      proposalId: req.params.proposalId,
      itemId: req.params.itemId,
      actorId: req.currentUser.id,
      decision: req.body.decision,
      note: req.body.reviewNote,
      ipAddress: req.ip,
    });
    setFlash(req, 'success', 'Supporting document review recorded.');
    return res.redirect(destination);
  } catch (error) {
    if (error instanceof ProposalApprovalError && [400, 403, 404, 409].includes(error.status)) {
      setFlash(req, 'error', error.message);
      return res.redirect(destination);
    }
    return next(error);
  }
}

async function downloadComplianceDocument(req, res, next) {
  return deliverComplianceDocument(req, res, next, true);
}

async function openComplianceDocument(req, res, next) {
  return deliverComplianceDocument(req, res, next, false);
}

async function deliverComplianceDocument(req, res, next, asDownload) {
  try {
    const file = await getProposalComplianceDocument({
      actorId: req.currentUser.id,
      proposalId: req.params.proposalId,
      itemId: req.params.itemId,
    });
    return sendDocumentFile(res, next, {
      filePath: file.filepath,
      filename: file.filename,
      mimeType: file.mimeType,
      forceDownload: asDownload,
    });
  } catch (error) {
    if (error instanceof ProposalApprovalError && [403, 404].includes(error.status)) {
      return res.status(error.status).send(error.message);
    }
    return next(error);
  }
}

module.exports = {
  showQueue,
  showProposal,
  processReview,
  processComplianceReview,
  openComplianceDocument,
  downloadComplianceDocument,
};

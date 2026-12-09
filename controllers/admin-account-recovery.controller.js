const accountRecoveryService = require('../services/account-recovery.service');
const { logAuditEvent } = require('../services/audit.service');

const VERIFICATION_LABELS = {
  in_person_student_id: 'Institutional student ID checked in person',
  in_person_official_document: 'Official identity document checked in person',
  in_person_authorized_records: 'Authorized institutional records checked in person',
};

function noStore(res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.set('Pragma', 'no-cache');
  res.set('Referrer-Policy', 'no-referrer');
}

function renderDetail(res, recoveryRequest, {
  status = 200,
  error = '',
  issuedCode = '',
  reissued = false,
  rejectionReason = '',
} = {}) {
  noStore(res);
  return res.status(status).renderPage('admin/account-recovery/detail', {
    pageTitle: 'ICTU Recovery Request',
    recoveryRequest,
    verificationLabels: VERIFICATION_LABELS,
    error,
    issuedCode,
    reissued,
    rejectionReason,
    extraStyles: ['/css/auth-password-reset.css', '/css/admin-account-recovery.css'],
    extraScripts: ['/js/admin-account-recovery.js'],
  });
}

async function showRequests(req, res, next) {
  try {
    const rawPage = typeof req.query?.page === 'string' ? req.query.page : '';
    const page = /^[1-9]\d*$/.test(rawPage) && Number.isSafeInteger(Number(rawPage))
      ? Number(rawPage)
      : 1;
    const rawPageSize = typeof req.query?.pageSize === 'string' ? req.query.pageSize : '';
    const pageSize = [10, 25, 50, 100].includes(Number(rawPageSize))
      ? Number(rawPageSize)
      : 25;
    const result = await accountRecoveryService.listAdminRecoveryRequests({ page, pageSize });
    noStore(res);
    return res.renderPage('admin/account-recovery/index', {
      pageTitle: 'ICTU-Assisted Password Recovery',
      recoveryRequests: result.requests,
      pagination: {
        page: result.page,
        pageCount: Math.max(1, Math.ceil(result.total / result.pageSize)),
        total: result.total,
        pageSize: result.pageSize,
        rangeStart: result.total ? ((result.page - 1) * result.pageSize) + 1 : 0,
        rangeEnd: Math.min(result.page * result.pageSize, result.total),
      },
      pageSizeOptions: [10, 25, 50, 100],
      extraStyles: ['/css/admin-account-recovery.css'],
      extraScripts: ['/js/admin-account-recovery.js'],
    });
  } catch (error) {
    return next(error);
  }
}

async function showRequest(req, res, next) {
  try {
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    if (!recoveryRequest) return res.status(404).renderPage('pages/404', { pageTitle: 'Request Not Found' });
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'auth.account_recovery.admin_viewed',
      targetType: 'account_recovery_request',
      targetId: recoveryRequest.id,
      ipAddress: req.ip,
    });
    return renderDetail(res, recoveryRequest);
  } catch (error) {
    return next(error);
  }
}

async function approveRequest(req, res, next) {
  const confirmed = req.body?.confirmIdentity === 'yes';
  const verificationMethod = typeof req.body?.verificationMethod === 'string'
    ? req.body.verificationMethod
    : '';
  if (!confirmed) {
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    if (!recoveryRequest) return res.status(404).renderPage('pages/404', { pageTitle: 'Request Not Found' });
    return renderDetail(res, recoveryRequest, {
      status: 400,
      error: 'Confirm that the requester was verified in person before approval.',
    });
  }

  try {
    const result = await accountRecoveryService.approveRecoveryRequest({
      requestId: req.params.requestId,
      actorUserId: req.currentUser.id,
      verificationMethod,
      identityVerified: confirmed,
      ipAddress: req.ip,
    });
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    return renderDetail(res, recoveryRequest, {
      issuedCode: result.code,
      reissued: result.reissued,
    });
  } catch (error) {
    if (!(error instanceof accountRecoveryService.AccountRecoveryError)) return next(error);
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    if (!recoveryRequest) return res.status(404).renderPage('pages/404', { pageTitle: 'Request Not Found' });
    return renderDetail(res, recoveryRequest, {
      status: error.status,
      error: error.message,
    });
  }
}

async function rejectRequest(req, res, next) {
  const rejectionReason = typeof req.body?.rejectionReason === 'string'
    ? req.body.rejectionReason.trim()
    : '';
  if (
    rejectionReason.length < 10
    || rejectionReason.length > 1000
    || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(rejectionReason)
  ) {
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    if (!recoveryRequest) return res.status(404).renderPage('pages/404', { pageTitle: 'Request Not Found' });
    return renderDetail(res, recoveryRequest, {
      status: 400,
      error: 'Enter a non-sensitive rejection reason between 10 and 1,000 characters.',
      rejectionReason,
    });
  }

  try {
    await accountRecoveryService.rejectRecoveryRequest({
      requestId: req.params.requestId,
      actorUserId: req.currentUser.id,
      reason: rejectionReason,
      ipAddress: req.ip,
    });
    return res.redirect(`/admin/account-recovery/${req.params.requestId}`);
  } catch (error) {
    if (!(error instanceof accountRecoveryService.AccountRecoveryError)) return next(error);
    const recoveryRequest = await accountRecoveryService.getAdminRecoveryRequest(req.params.requestId);
    if (!recoveryRequest) return res.status(404).renderPage('pages/404', { pageTitle: 'Request Not Found' });
    return renderDetail(res, recoveryRequest, {
      status: error.status,
      error: error.message,
      rejectionReason,
    });
  }
}

module.exports = {
  showRequests,
  showRequest,
  approveRequest,
  rejectRequest,
};

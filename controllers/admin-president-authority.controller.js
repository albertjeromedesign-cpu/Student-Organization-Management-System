const presidentAuthorityService = require('../services/organization-president-authority.service');
const {
  OrganizationPresidentAuthorityError,
} = presidentAuthorityService;

class PresidentAuthorityRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PresidentAuthorityRequestError';
    this.status = 400;
  }
}

function parsePositiveId(value, label) {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value)
    ? Number(value)
    : value;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new PresidentAuthorityRequestError(`Choose a valid ${label}.`);
  }
  return parsed;
}

function readReplacementReason(body) {
  if (body.replacementReason === undefined || body.replacementReason === null) return null;
  if (typeof body.replacementReason !== 'string' || body.replacementReason.length > 255) {
    throw new PresidentAuthorityRequestError('Replacement reason must be text of at most 255 characters.');
  }
  return body.replacementReason;
}

function handleError(error, res, next) {
  if (
    error instanceof PresidentAuthorityRequestError
    || error instanceof OrganizationPresidentAuthorityError
  ) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  return next(error);
}

function getScopeIds(req) {
  return {
    organizationId: parsePositiveId(req.params.orgId, 'organization'),
    academicYearId: parsePositiveId(req.params.academicYearId, 'academic year'),
  };
}

function getActorId(req) {
  return parsePositiveId(req.currentUser.id, 'acting System Admin');
}

async function designatePresident(req, res, next) {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};
    const result = await presidentAuthorityService.designatePresidentAuthority({
      ...getScopeIds(req),
      actorId: getActorId(req),
      membershipId: parsePositiveId(body.membershipId, 'organization membership'),
      assignmentId: parsePositiveId(body.assignmentId, 'academic-year assignment'),
      userId: parsePositiveId(body.userId, 'member'),
      ipAddress: req.ip,
    });
    return res.status(201).json({ success: true, authorityId: result });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function replacePresident(req, res, next) {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};
    const result = await presidentAuthorityService.replacePresidentAuthority({
      ...getScopeIds(req),
      actorId: getActorId(req),
      currentAuthorityId: parsePositiveId(req.params.presidentAuthorityId, 'President Authority'),
      membershipId: parsePositiveId(body.membershipId, 'organization membership'),
      assignmentId: parsePositiveId(body.assignmentId, 'academic-year assignment'),
      userId: parsePositiveId(body.userId, 'member'),
      replacementReason: readReplacementReason(body),
      ipAddress: req.ip,
    });
    return res.json({ success: true, authorityId: result });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function revokePresident(req, res, next) {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body
      : {};
    const result = await presidentAuthorityService.revokePresidentAuthority({
      ...getScopeIds(req),
      actorId: getActorId(req),
      authorityId: parsePositiveId(req.params.presidentAuthorityId, 'President Authority'),
      replacementReason: readReplacementReason(body),
      ipAddress: req.ip,
    });
    return res.json({ success: true, authorityId: result });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function endPresidentTerm(req, res, next) {
  try {
    const result = await presidentAuthorityService.endPresidentAuthorityTerm({
      ...getScopeIds(req),
      actorId: getActorId(req),
      authorityId: parsePositiveId(req.params.presidentAuthorityId, 'President Authority'),
      ipAddress: req.ip,
    });
    return res.json({ success: true, authorityId: result });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function getActivePresident(req, res, next) {
  try {
    const { organizationId, academicYearId } = getScopeIds(req);
    const designation = await presidentAuthorityService.getActivePresidentAuthority({
      organizationId,
      academicYearId,
    });
    return res.json({ success: true, designation: designation || null });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function getPresidentHistory(req, res, next) {
  try {
    const { organizationId, academicYearId } = getScopeIds(req);
    const history = await presidentAuthorityService.listPresidentAuthorityHistory({
      organizationId,
      academicYearId,
    });
    return res.json({ success: true, history });
  } catch (error) {
    return handleError(error, res, next);
  }
}

module.exports = {
  designatePresident,
  endPresidentTerm,
  getActivePresident,
  getPresidentHistory,
  replacePresident,
  revokePresident,
};

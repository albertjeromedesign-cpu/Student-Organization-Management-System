const { pool } = require('../config/database');
const { createNotification } = require('./notification.service');
const { logAuditEvent } = require('./audit.service');
const fs = require('node:fs/promises');
const { resolveStoredDocumentPath } = require('../utils/document-files');
const {
  getProposalApprovalStages,
  getProposalStageStatus,
  getNextProposalStage,
} = require('../utils/proposal-approval');

const STAGE_ASSIGNMENT_PERMISSIONS = Object.freeze({
  council_head: 'organization.proposal_head_review',
  council_adviser: 'organization.proposal_adviser_review',
  ssc: 'organization.proposal_ssc_stage_review',
  saso: 'organization.proposal_saso_review',
  ssc_policy: 'organization.proposal_ssc_policy_review',
});

const STAGE_LABELS = Object.freeze({
  council_head: 'College Council Head',
  council_adviser: 'College Council Adviser',
  ssc: 'Supreme Student Council',
  saso: 'Student Affairs and Services Office',
  ssc_policy: 'Designated SSC Policy Authority',
});

class ProposalApprovalError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'ProposalApprovalError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new ProposalApprovalError(`Invalid ${label}.`);
  return id;
}

function assignmentScope(stage, organizationId) {
  return ['council_head', 'council_adviser'].includes(stage)
    ? `organization:${organizationId}:${stage}`
    : `global:${stage}`;
}

async function getAssignment(executor, stage, organizationId) {
  const [rows] = await executor.execute(
    `SELECT assignment_scope, primary_user_id, alternate_user_id
     FROM proposal_stage_assignments WHERE assignment_scope = ? LIMIT 1`,
    [assignmentScope(stage, organizationId)]
  );
  return rows[0] || null;
}

async function isEligibleReviewer(
  executor,
  userId,
  stage,
  organizationId,
  slot,
  creatorId,
  { enforceProposalScope = false, enforceOrganizationConflict = false } = {}
) {
  if (!userId || Number(userId) === Number(creatorId)) return false;
  const [users] = await executor.execute(
    `SELECT u.id
     FROM users u
     WHERE u.id = ? AND u.account_status = 'active'
       AND EXISTS (SELECT 1 FROM organizations o WHERE o.id = ? AND o.organization_status = 'active')
     LIMIT 1`,
    [userId, organizationId]
  );
  if (!users.length) return false;

  if (['council_head', 'council_adviser'].includes(stage)) {
    const [memberships] = await executor.execute(
      `SELECT om.membership_role
       FROM organization_members om
       WHERE om.organization_id = ? AND om.user_id = ? AND om.membership_status = 'active'
       LIMIT 1`,
      [organizationId, userId]
    );
    if (!memberships.length) return false;
    const role = memberships[0].membership_role;
    if (slot === 'primary') {
      return stage === 'council_head' ? role === 'president' : role === 'adviser';
    }
    const roleAllowed = stage === 'council_head'
      ? ['officer', 'president', 'vice_president'].includes(role)
      : ['adviser', 'officer', 'president', 'vice_president'].includes(role);
    if (!roleAllowed) return false;
  }

  if (stage === 'ssc' || stage === 'ssc_policy') {
    const [roles] = await executor.execute(
      `SELECT 1
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       INNER JOIN organization_members om ON om.user_id = ur.user_id
         AND om.membership_status = 'active'
       INNER JOIN organizations ssc ON ssc.id = om.organization_id
         AND ssc.organization_code = 'SSC' AND ssc.organization_status = 'active'
       WHERE ur.user_id = ? AND r.name IN ('ssc_staff', 'ssc_admin') LIMIT 1`,
      [userId]
    );
    if (!roles.length) return false;
  }

  if (stage === 'ssc') {
    const [scopes] = await executor.execute(
      `SELECT 1 FROM ssc_governance_scopes s
       INNER JOIN organizations o ON o.id = s.organization_id
       WHERE s.user_id = ? AND s.scope_status = 'active'
         AND o.organization_status = 'active' LIMIT 1`,
      [userId]
    );
    if (!scopes.length) return false;
  }

  const [permissions] = await executor.execute(
    'SELECT 1 FROM user_permissions WHERE user_id = ? AND permission_key = ? LIMIT 1',
    [userId, STAGE_ASSIGNMENT_PERMISSIONS[stage]]
  );
  if (stage === 'ssc_policy') return permissions.length > 0;
  if (stage === 'ssc' && enforceProposalScope) {
    const [scopes] = await executor.execute(
      `SELECT 1 FROM ssc_governance_scopes s
       INNER JOIN organizations o ON o.id = s.organization_id
       WHERE s.user_id = ? AND s.organization_id = ? AND s.scope_status = 'active'
         AND o.organization_status = 'active' LIMIT 1`,
      [userId, organizationId]
    );
    if (!scopes.length) return false;
  }
  if (stage === 'ssc' && enforceOrganizationConflict) {
    const [conflicts] = await executor.execute(
      `SELECT 1 FROM organization_members
       WHERE organization_id = ? AND user_id = ? AND membership_status = 'active'
         AND membership_role IN ('officer', 'president') LIMIT 1`,
      [organizationId, userId]
    );
    if (conflicts.length) return false;
  }
  if (stage === 'council_head' && slot === 'primary') return true;
  if (stage === 'council_adviser' && slot === 'primary') return true;
  return permissions.length > 0;
}

async function resolveStageReviewer(executor, stage, organizationId, creatorId) {
  const assignment = await getAssignment(executor, stage, organizationId);
  if (!assignment) return { assignment: null, userId: null, slot: null };
  for (const slot of ['primary', 'alternate']) {
    const userId = assignment[`${slot}_user_id`];
    if (await isEligibleReviewer(executor, userId, stage, organizationId, slot, creatorId, {
      enforceProposalScope: stage === 'ssc',
      enforceOrganizationConflict: stage === 'ssc',
    })) {
      return { assignment, userId: Number(userId), slot };
    }
  }
  return { assignment, userId: null, slot: null };
}

async function isProposalStageConfigured(executor, proposal, stage) {
  if (stage !== 'ssc_policy') {
    return getProposalApprovalStages({
      organizationType: proposal.organization_type,
      sscRequired: Number(proposal.ssc_approval_required) === 1,
      sasoRequired: Number(proposal.saso_approval_required) === 1,
    }).includes(stage);
  }
  const [rows] = await executor.execute(
    `SELECT ssc_request_authority_required FROM proposal_category_workflows
     WHERE category = ? AND is_active = 1 LIMIT 1`,
    [proposal.workflow_category]
  );
  return rows.length > 0 && Number(rows[0].ssc_request_authority_required) === 1;
}

async function notifyAdmins(connection, organizationId, proposalId, title, stage) {
  const [admins] = await connection.execute(
    `SELECT DISTINCT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id
     WHERE u.account_status = 'active' AND r.name = 'system_admin'`
  );
  for (const admin of admins) {
    await createNotification({
      userId: admin.id,
      type: 'proposal_reviewer_missing',
      title: 'Proposal needs a reviewer assignment',
      message: `"${title}" is pending ${STAGE_LABELS[stage]} review, but no eligible reviewer is assigned. Assign an authorized reviewer; the proposal will not be auto-approved.`,
      targetType: 'organization',
      targetId: organizationId,
      destinationPath: '/admin/proposal-reviewers',
      connection,
    });
  }
  await logAuditEvent({
    actorUserId: null,
    action: 'proposal.reviewer.unassigned',
    targetType: 'event_proposal',
    targetId: proposalId,
    details: { organizationId, stage },
    connection,
  });
}

async function notifyStageReviewer(connection, proposal, stage, { notifyFallback = false } = {}) {
  const resolved = await resolveStageReviewer(connection, stage, proposal.organization_id, proposal.created_by);
  if (!resolved.userId) {
    await notifyAdmins(connection, proposal.organization_id, proposal.id, proposal.title, stage);
    return resolved;
  }
  const [statusRows] = await connection.execute(
    'SELECT status FROM event_proposals WHERE id = ? AND organization_id = ? LIMIT 1',
    [proposal.id, proposal.organization_id]
  );
  const assignmentStatus = statusRows[0] ? statusRows[0].status : null;
  await recordHistory(connection, {
    proposalId: proposal.id,
    organizationId: proposal.organization_id,
    actorId: null,
    action: resolved.slot === 'alternate' ? 'fallback_activated' : 'reviewer_assigned',
    stage,
    actorRole: 'system',
    comment: `${STAGE_LABELS[stage]} assigned to user ${resolved.userId}${resolved.slot === 'alternate' ? ' as the designated alternate' : ' as the primary reviewer'}.`,
    previousStatus: assignmentStatus,
    newStatus: assignmentStatus,
  });
  await createNotification({
    userId: resolved.userId,
    type: 'proposal_stage_assigned',
    title: `${STAGE_LABELS[stage]} review requested`,
    message: `"${proposal.title}" is waiting for your review.`,
    targetType: 'organization',
    targetId: proposal.organization_id,
    destinationPath: `/proposal-review/${proposal.id}`,
    connection,
  });
  if (notifyFallback && resolved.slot === 'alternate') {
    await createNotification({
      userId: resolved.userId,
      type: 'proposal_fallback_activated',
      title: 'Alternate reviewer activated',
      message: `You are reviewing "${proposal.title}" because the primary reviewer is unavailable or ineligible.`,
      targetType: 'organization',
      targetId: proposal.organization_id,
      destinationPath: `/proposal-review/${proposal.id}`,
      connection,
    });
  }
  return resolved;
}

async function recordHistory(connection, {
  proposalId, organizationId, actorId, action, stage, actorRole, comment, previousStatus, newStatus,
}) {
  await connection.execute(
    `INSERT INTO proposal_review_history
     (proposal_id, organization_id, actor_user_id, action, stage_key, actor_role, comment, previous_status, new_status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [proposalId, organizationId, actorId, action, stage, actorRole, comment || null, previousStatus, newStatus]
  );
}

async function notifyOrganizationLeaders(connection, organizationId, proposalId, title, type, message, creatorId) {
  const [rows] = await connection.execute(
    `SELECT DISTINCT u.id
     FROM users u
     INNER JOIN organization_members om ON om.user_id = u.id
     INNER JOIN user_permissions up
       ON up.user_id = u.id AND up.permission_key = 'organization.activity_view'
     WHERE om.organization_id = ? AND om.membership_status = 'active'
       AND om.membership_role IN ('officer', 'president', 'adviser') AND u.account_status = 'active'`,
    [organizationId]
  );
  const userIds = new Set([Number(creatorId), ...rows.map((row) => Number(row.id))]);
  for (const userId of userIds) {
    if (!userId) continue;
    await createNotification({
      userId,
      type,
      title,
      message,
      targetType: 'organization',
      targetId: organizationId,
      destinationPath: `/organizations/${organizationId}/proposals/${proposalId}`,
      connection,
    });
  }
}

async function submitProposal({ organizationId, proposalId, actorId, ipAddress }) {
  organizationId = positiveId(organizationId, 'organization');
  proposalId = positiveId(proposalId, 'proposal');
  actorId = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [memberRows] = await connection.execute(
      `SELECT 1 FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.user_id = ? AND om.membership_status = 'active'
         AND om.membership_role IN ('officer', 'president') AND u.account_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [organizationId, actorId]
    );
    if (!memberRows.length) throw new ProposalApprovalError('Only active organization leaders can submit a proposal.', 403);
    const [permissionRows] = await connection.execute(
      `SELECT 1 FROM user_permissions
       WHERE user_id = ? AND permission_key = 'organization.activity_submit' LIMIT 1 FOR UPDATE`,
      [actorId]
    );
    if (!permissionRows.length) throw new ProposalApprovalError('Your account cannot submit proposals.', 403);

    const [proposalRows] = await connection.execute(
      `SELECT p.id, p.organization_id, p.created_by, p.status, p.title, p.workflow_category,
              p.event_scope, o.organization_type
       FROM event_proposals p
       INNER JOIN organizations o ON o.id = p.organization_id
       WHERE p.id = ? AND p.organization_id = ? AND p.deleted_at IS NULL
       FOR UPDATE`,
      [proposalId, organizationId]
    );
    if (!proposalRows.length) throw new ProposalApprovalError('Proposal not found.', 404);
    const proposal = proposalRows[0];
    if (!['draft', 'revision_requested', 'rejected'].includes(proposal.status)) {
      throw new ProposalApprovalError('Only a draft, returned, or rejected proposal can be submitted.', 409);
    }
    const [periodRows] = await connection.execute(
      `SELECT id FROM academic_periods
       WHERE start_date <= (SELECT DATE(proposed_start_at) FROM event_proposals WHERE id = ?)
         AND end_date >= (SELECT DATE(proposed_end_at) FROM event_proposals WHERE id = ?)
       ORDER BY start_date DESC LIMIT 2`,
      [proposalId, proposalId]
    );
    if (periodRows.length > 1) {
      throw new ProposalApprovalError('More than one academic period contains this activity. Ask an administrator to resolve the overlapping period configuration.', 409);
    }
    const [workflowRows] = await connection.execute(
      `SELECT saso_review_required FROM proposal_category_workflows
       WHERE category = ? AND is_active = 1 LIMIT 1`,
      [proposal.workflow_category]
    );
    if (!workflowRows.length) throw new ProposalApprovalError('This proposal category is no longer active.', 409);
    const [participantRows] = await connection.execute(
      'SELECT organization_id FROM event_proposal_participants WHERE proposal_id = ?',
      [proposalId]
    );
    const scopes = new Set([proposal.event_scope]);
    if (participantRows.length) scopes.add('multi_organization');
    const [sscRules] = await connection.execute(
      `SELECT event_scope FROM proposal_category_ssc_scopes
       WHERE category = ? AND event_scope IN (${[...scopes].map(() => '?').join(',')})`,
      [proposal.workflow_category, ...scopes]
    );
    const [sscRequestRows] = await connection.execute(
      `SELECT id FROM proposal_review_history
       WHERE proposal_id = ? AND action IN ('ssc_approval_requested', 'ssc_policy_confirmed')
       LIMIT 1`,
      [proposalId]
    );
    const sscRequired = proposal.organization_type !== 'central_council' &&
      (sscRules.length > 0 || sscRequestRows.length > 0);
    const sasoRequired = proposal.organization_type === 'central_council'
      ? Number(workflowRows[0].saso_review_required) === 1
      : true;
    const stages = getProposalApprovalStages({
      organizationType: proposal.organization_type,
      sscRequired,
      sasoRequired,
    });
    if (!stages.length) {
      throw new ProposalApprovalError('This proposal has no configured approval stages and cannot be submitted.', 409);
    }
    const [approvedRows] = await connection.execute(
      `SELECT DISTINCT stage_key FROM proposal_review_history
       WHERE proposal_id = ? AND action = 'stage_approved' AND stage_key IS NOT NULL`,
      [proposalId]
    );
    const completedStages = new Set(approvedRows.map((row) => row.stage_key));
    const firstStage = stages.find((stage) => !completedStages.has(stage));
    if (!firstStage) throw new ProposalApprovalError('All configured approval stages are already complete.', 409);
    const firstStatus = getProposalStageStatus(firstStage);
    await connection.execute(
      `UPDATE event_proposals
       SET status = ?, current_review_stage = ?, ssc_approval_required = ?,
           saso_approval_required = ?, submitted_at = CURRENT_TIMESTAMP, academic_period_id = ?
       WHERE id = ? AND organization_id = ?`,
      [firstStatus, firstStage, sscRequired ? 1 : 0, sasoRequired ? 1 : 0,
        periodRows[0] ? periodRows[0].id : null, proposalId, organizationId]
    );
    await connection.execute(
      `INSERT IGNORE INTO proposal_compliance_items (proposal_id, organization_id, requirement_id)
       SELECT ?, ?, id FROM activity_compliance_requirements
       WHERE is_active = 1 AND requirement_type = 'pre_event'`,
      [proposalId, organizationId]
    );
    await recordHistory(connection, {
      proposalId, organizationId, actorId, action: proposal.status === 'draft' ? 'submitted' : 'resubmitted', stage: firstStage,
      actorRole: 'organization_leader', previousStatus: proposal.status, newStatus: firstStatus,
    });
    const currentProposal = { ...proposal, id: proposalId, organization_id: organizationId };
    await notifyOrganizationLeaders(
      connection, organizationId, proposalId, proposal.title,
      proposal.status === 'draft' ? 'proposal_submitted' : 'proposal_resubmitted',
      proposal.status === 'draft' ? 'Organization proposal submitted' : 'Organization proposal resubmitted',
      `The proposal "${proposal.title}" was submitted. It is not approved or published until all required stages are complete.`,
      proposal.created_by
    );
    await notifyStageReviewer(connection, currentProposal, firstStage, { notifyFallback: true });
    await logAuditEvent({
      actorUserId: actorId,
      action: 'organization.proposal.submitted',
      targetType: 'event_proposal',
      targetId: proposalId,
      details: { organizationId, firstStage, sscRequired, sasoRequired },
      ipAddress,
      connection,
    });
    await connection.commit();
    return { organizationId, proposalId, status: firstStatus, currentStage: firstStage };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

const PENDING_STATUSES = [
  'pending_head_review',
  'pending_adviser_review',
  'pending_ssc_review',
  'pending_saso_review',
  'pending_policy_review',
];

async function getProposalReviewQueue(userId, filters = {}) {
  userId = positiveId(userId, 'user');
  const searchText = typeof filters.q === 'string' ? filters.q.trim().slice(0, 100) : '';
  const keyword = searchText.toLowerCase();
  const stage = ['council_head', 'council_adviser', 'ssc', 'saso', 'ssc_policy'].includes(filters.stage)
    ? filters.stage
    : '';
  const [rows] = await pool.execute(
    `SELECT p.id, p.organization_id, p.title, p.summary, p.category, p.workflow_category,
            p.event_scope, p.status, p.current_review_stage, p.proposed_start_at, p.submitted_at,
           o.name AS organization_name, o.organization_type, p.created_by,
           p.ssc_approval_required, p.saso_approval_required
     FROM event_proposals p
     INNER JOIN organizations o ON o.id = p.organization_id
     INNER JOIN proposal_stage_assignments a
       ON a.assignment_scope = CASE
         WHEN p.current_review_stage IN ('council_head', 'council_adviser')
           THEN CONCAT('organization:', p.organization_id, ':', p.current_review_stage)
         ELSE CONCAT('global:', p.current_review_stage)
       END
     WHERE p.deleted_at IS NULL AND p.status IN (${PENDING_STATUSES.map(() => '?').join(',')})
       AND (a.primary_user_id = ? OR a.alternate_user_id = ?)
       AND (p.created_by IS NULL OR p.created_by <> ?)
       AND (? = '' OR p.current_review_stage = ?)
       AND (? = '' OR LOWER(p.title) LIKE ? OR LOWER(o.name) LIKE ? OR LOWER(p.summary) LIKE ?)
     ORDER BY p.submitted_at ASC, p.id ASC`,
    [
      ...PENDING_STATUSES, userId, userId, userId, stage, stage,
      keyword, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`,
    ]
  );
  const assigned = [];
  for (const proposal of rows) {
    if (!await isProposalStageConfigured(pool, proposal, proposal.current_review_stage)) continue;
    const reviewer = await resolveStageReviewer(pool, proposal.current_review_stage, proposal.organization_id, proposal.created_by);
    if (reviewer.userId === userId) assigned.push(proposal);
  }
  return { proposals: assigned, pendingCount: assigned.length, filters: { q: searchText, stage } };
}

async function getProposalReview(userId, proposalId) {
  userId = positiveId(userId, 'user');
  proposalId = positiveId(proposalId, 'proposal');
  const [rows] = await pool.execute(
    `SELECT p.*, o.name AS organization_name, o.organization_type,
            CONCAT(u.first_name, ' ', u.last_name) AS creator_name
     FROM event_proposals p
     INNER JOIN organizations o ON o.id = p.organization_id
     LEFT JOIN users u ON u.id = p.created_by
     WHERE p.id = ? AND p.deleted_at IS NULL LIMIT 1`,
    [proposalId]
  );
  if (!rows.length) throw new ProposalApprovalError('Proposal not found.', 404);
  const proposal = rows[0];
  if (!await isProposalStageConfigured(pool, proposal, proposal.current_review_stage)) {
    throw new ProposalApprovalError('This approval stage is not required by the proposal workflow.', 409);
  }
  const currentReviewer = await resolveStageReviewer(
    pool, proposal.current_review_stage, proposal.organization_id, proposal.created_by
  );
  if (!PENDING_STATUSES.includes(proposal.status) || currentReviewer.userId !== userId) {
    throw new ProposalApprovalError('This proposal is not assigned to your account for its current stage.', 403);
  }
  const [history] = await pool.execute(
    `SELECT h.action, h.stage_key, h.actor_role, h.comment, h.previous_status, h.new_status, h.created_at,
            CONCAT(actor.first_name, ' ', actor.last_name) AS actor_name
     FROM proposal_review_history h
     LEFT JOIN users actor ON actor.id = h.actor_user_id
     WHERE h.proposal_id = ? AND h.organization_id = ?
     ORDER BY h.created_at DESC, h.id DESC LIMIT 100`,
    [proposalId, proposal.organization_id]
  );
  const [participants] = await pool.execute(
    `SELECT o.id, o.name, o.organization_code
     FROM event_proposal_participants ep
     INNER JOIN organizations o ON o.id = ep.organization_id
     WHERE ep.proposal_id = ? ORDER BY o.name`,
    [proposalId]
  );
  const [complianceItems] = await pool.execute(
    `SELECT ci.id, ci.status, ci.organization_note, ci.review_note, ci.submitted_at, ci.reviewed_at,
            ci.document_id, cr.name AS requirement_name, cr.description AS requirement_description,
            cr.is_required, d.original_filename
     FROM proposal_compliance_items ci
     INNER JOIN activity_compliance_requirements cr ON cr.id = ci.requirement_id
     LEFT JOIN organization_documents d ON d.id = ci.document_id
     WHERE ci.proposal_id = ? AND ci.organization_id = ?
     ORDER BY cr.is_required DESC, cr.name`,
    [proposalId, proposal.organization_id]
  );
  const completedStages = new Set(
    history.filter((entry) => entry.action === 'stage_approved').map((entry) => entry.stage_key)
  );
  const availableStages = getProposalApprovalStages({
    organizationType: proposal.organization_type,
    sscRequired: Number(proposal.ssc_approval_required) === 1,
    sasoRequired: Number(proposal.saso_approval_required) === 1,
  });
  if (proposal.current_review_stage === 'ssc_policy') {
    const adviserIndex = availableStages.indexOf('council_adviser');
    availableStages.splice(adviserIndex < 0 ? 0 : adviserIndex + 1, 0, 'ssc_policy');
  }
  return {
    proposal,
    history,
    participants,
    complianceItems,
    completedStages: [...completedStages],
    availableStages,
    reviewerSlot: currentReviewer.slot,
  };
}

async function getCurrentProposalReviewer(proposal) {
  if (!proposal || !PENDING_STATUSES.includes(proposal.status) || !proposal.current_review_stage) return null;
  if (!await isProposalStageConfigured(pool, proposal, proposal.current_review_stage)) return null;
  const reviewer = await resolveStageReviewer(
    pool, proposal.current_review_stage, proposal.organization_id, proposal.created_by
  );
  if (!reviewer.userId) return null;
  const [rows] = await pool.execute(
    `SELECT CONCAT(first_name, ' ', last_name) AS name
     FROM users WHERE id = ? AND account_status = 'active' LIMIT 1`,
    [reviewer.userId]
  );
  if (!rows.length) return null;
  return {
    name: rows[0].name,
    slot: reviewer.slot,
    stage: proposal.current_review_stage,
    stageLabel: STAGE_LABELS[proposal.current_review_stage],
  };
}

async function transitionProposalStage({ proposalId, actorId, action, note, ipAddress }) {
  proposalId = positiveId(proposalId, 'proposal');
  actorId = positiveId(actorId, 'user');
  if (!['approve', 'request_revision', 'request_ssc', 'reject', 'confirm_ssc_required', 'confirm_ssc_not_required'].includes(action)) {
    throw new ProposalApprovalError('Choose a valid review action.');
  }
  const comment = typeof note === 'string' ? note.trim().slice(0, 2000) : '';
  if (['request_revision', 'request_ssc', 'reject', 'confirm_ssc_required', 'confirm_ssc_not_required'].includes(action) && !comment) {
    throw new ProposalApprovalError('A reason is required for a return, SSC approval request, or rejection.');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT p.id, p.organization_id, p.created_by, p.title, p.status, p.current_review_stage,
              p.workflow_category,
              p.ssc_approval_required, p.saso_approval_required, o.organization_type
       FROM event_proposals p
       INNER JOIN organizations o ON o.id = p.organization_id
       WHERE p.id = ? AND p.deleted_at IS NULL FOR UPDATE`,
      [proposalId]
    );
    if (!rows.length) throw new ProposalApprovalError('Proposal not found.', 404);
    const proposal = rows[0];
    const stage = proposal.current_review_stage;
    const expectedStatus = getProposalStageStatus(stage);
    if (!expectedStatus || proposal.status !== expectedStatus) {
      throw new ProposalApprovalError('The proposal is not awaiting a decision at its recorded approval stage.', 409);
    }
    if (!await isProposalStageConfigured(connection, proposal, stage)) {
      throw new ProposalApprovalError('This approval stage is not required by the proposal workflow.', 409);
    }
    const assigned = await resolveStageReviewer(connection, stage, proposal.organization_id, proposal.created_by);
    if (!assigned.userId || assigned.userId !== actorId) {
      throw new ProposalApprovalError('This proposal is not assigned to your account for review.', 403);
    }
    if (action === 'request_ssc' && (stage !== 'saso' || Number(proposal.ssc_approval_required) === 1)) {
      throw new ProposalApprovalError('An SSC approval request is only available to SASO when SSC review has not yet been completed.', 409);
    }
    if (stage === 'ssc_policy' && !['confirm_ssc_required', 'confirm_ssc_not_required'].includes(action)) {
      throw new ProposalApprovalError('The designated policy authority must decide whether SSC review is required.', 409);
    }
    if (stage !== 'ssc_policy' && ['confirm_ssc_required', 'confirm_ssc_not_required'].includes(action)) {
      throw new ProposalApprovalError('Only the designated SSC policy authority can decide whether SSC review is required.', 403);
    }

    let newStatus;
    let nextStage = stage;
    let nextCurrentStage = stage;
    let sscApprovalRequired = Number(proposal.ssc_approval_required) === 1;
    if (action === 'approve') {
      if (stage === 'saso' || (stage === 'ssc' && Number(proposal.saso_approval_required) === 0)) {
        if (stage === 'saso') {
          const [missingRows] = await connection.execute(
            `SELECT COUNT(*) AS missing
             FROM activity_compliance_requirements cr
             LEFT JOIN proposal_compliance_items ci
               ON ci.requirement_id = cr.id AND ci.proposal_id = ? AND ci.organization_id = ?
             WHERE cr.requirement_type = 'pre_event' AND cr.is_active = 1 AND cr.is_required = 1
               AND (ci.id IS NULL OR ci.status <> 'accepted')`,
            [proposalId, proposal.organization_id]
          );
          if (Number(missingRows[0].missing) > 0) {
            throw new ProposalApprovalError('All required supporting documents must be accepted before final approval.', 409);
          }
        }
        newStatus = 'approved';
        nextCurrentStage = null;
        nextStage = null;
      } else {
        const stages = getProposalApprovalStages({
          organizationType: proposal.organization_type,
          sscRequired: Number(proposal.ssc_approval_required) === 1,
          sasoRequired: Number(proposal.saso_approval_required) === 1,
        });
        nextStage = getNextProposalStage(stages, stage);
        if (!nextStage) throw new ProposalApprovalError('The configured workflow has no valid next stage.', 409);
        newStatus = getProposalStageStatus(nextStage);
        nextCurrentStage = nextStage;
      }
    } else if (action === 'request_revision') {
      newStatus = 'revision_requested';
    } else if (action === 'request_ssc') {
      const [policyRows] = await connection.execute(
        `SELECT ssc_request_authority_required FROM proposal_category_workflows
         WHERE category = ? AND is_active = 1 LIMIT 1`,
        [proposal.workflow_category]
      );
      if (!policyRows.length) throw new ProposalApprovalError('The proposal category workflow is no longer active.', 409);
      if (Number(policyRows[0].ssc_request_authority_required) === 1) {
        newStatus = 'pending_policy_review';
        nextStage = 'ssc_policy';
        nextCurrentStage = 'ssc_policy';
      } else {
        newStatus = 'revision_requested';
        nextStage = 'ssc';
        nextCurrentStage = 'ssc';
        sscApprovalRequired = true;
      }
    } else if (action === 'confirm_ssc_required') {
      newStatus = 'revision_requested';
      nextStage = 'ssc';
      nextCurrentStage = 'ssc';
      sscApprovalRequired = true;
    } else if (action === 'confirm_ssc_not_required') {
      newStatus = 'pending_saso_review';
      nextStage = 'saso';
      nextCurrentStage = 'saso';
      sscApprovalRequired = false;
    } else {
      newStatus = 'rejected';
    }

    await connection.execute(
      `UPDATE event_proposals
       SET status = ?, current_review_stage = ?,
           ssc_approval_required = ?
       WHERE id = ? AND status = ? AND current_review_stage = ?`,
      [newStatus, nextCurrentStage, sscApprovalRequired ? 1 : 0,
        proposalId, proposal.status, stage]
    );
    const actorRole = `${stage}${assigned.slot === 'alternate' ? '_alternate' : '_primary'}`;
    const historyAction = action === 'request_ssc' ? 'ssc_approval_requested' :
      action === 'request_revision' ? 'revision_requested' :
        action === 'confirm_ssc_required' ? 'ssc_policy_confirmed' :
          action === 'confirm_ssc_not_required' ? 'ssc_policy_not_required' :
        action === 'approve' ? 'stage_approved' : 'rejected';
    const historyComment = action === 'request_ssc' ? `SSC Approval Required. ${comment}` : comment;
    await recordHistory(connection, {
      proposalId, organizationId: proposal.organization_id, actorId, action: historyAction,
      stage, actorRole, comment: historyComment,
      previousStatus: proposal.status, newStatus,
    });
    const noticeTitle = action === 'approve'
      ? (newStatus === 'approved' ? 'Proposal approved' : `${STAGE_LABELS[nextStage]} review requested`)
      : action === 'reject' ? 'Proposal rejected'
        : action === 'request_ssc' ? 'SSC approval required'
          : action === 'confirm_ssc_required' ? 'SSC review required'
            : action === 'confirm_ssc_not_required' ? 'Returned to SASO review'
          : 'Proposal returned for revision';
    const noticeMessage = action === 'approve'
      ? (newStatus === 'approved'
        ? `"${proposal.title}" completed all required approval stages. It is approved but remains unpublished until a separately controlled event is published.`
        : `"${proposal.title}" passed ${STAGE_LABELS[stage]} review and is waiting for ${STAGE_LABELS[nextStage]}.`)
      : action === 'request_ssc'
        ? `"${proposal.title}" was returned with the reason "SSC Approval Required." Reviewer explanation: ${comment}`
        : action === 'confirm_ssc_required'
          ? `The designated policy authority determined that SSC approval is required for "${proposal.title}". It will return to the proposer for revision and resubmission to SSC.`
          : action === 'confirm_ssc_not_required'
            ? `The designated policy authority determined that SSC approval is not required for "${proposal.title}". It is returning to SASO for further review.`
        : action === 'reject'
          ? `"${proposal.title}" was rejected at ${STAGE_LABELS[stage]}: ${comment}`
          : `"${proposal.title}" was returned by ${STAGE_LABELS[stage]} for revision: ${comment}`;
    await notifyOrganizationLeaders(
      connection, proposal.organization_id, proposalId, proposal.title,
      `proposal_${historyAction}`, noticeTitle, noticeMessage, proposal.created_by
    );
    if (nextStage && newStatus === getProposalStageStatus(nextStage)) {
      await notifyStageReviewer(connection, proposal, nextStage, { notifyFallback: true });
    }
    await logAuditEvent({
      actorUserId: actorId,
      action: `proposal.approval.${historyAction}`,
      targetType: 'event_proposal',
      targetId: proposalId,
      details: { organizationId: proposal.organization_id, stage, nextStage, previousStatus: proposal.status, newStatus },
      ipAddress,
      connection,
    });
    await connection.commit();
    return { organizationId: proposal.organization_id, status: newStatus, currentStage: nextCurrentStage };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function reviewProposalCompliance({ proposalId, itemId, actorId, decision, note, ipAddress }) {
  proposalId = positiveId(proposalId, 'proposal');
  itemId = positiveId(itemId, 'compliance item');
  actorId = positiveId(actorId, 'user');
  if (!['accepted', 'revision_requested'].includes(decision)) {
    throw new ProposalApprovalError('Choose a valid supporting-document decision.');
  }
  const reviewNote = typeof note === 'string' ? note.trim().slice(0, 1000) : '';
  if (decision === 'revision_requested' && !reviewNote) {
    throw new ProposalApprovalError('Add a reason when requesting a supporting-document revision.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [proposalRows] = await connection.execute(
      `SELECT p.id, p.organization_id, p.created_by, p.title, p.status, p.current_review_stage,
              p.workflow_category, p.ssc_approval_required, p.saso_approval_required,
              o.organization_type
       FROM event_proposals p
       INNER JOIN organizations o ON o.id = p.organization_id
       WHERE p.id = ? AND p.deleted_at IS NULL FOR UPDATE`,
      [proposalId]
    );
    if (!proposalRows.length) throw new ProposalApprovalError('Proposal not found.', 404);
    const proposal = proposalRows[0];
    if (proposal.status !== getProposalStageStatus(proposal.current_review_stage)) {
      throw new ProposalApprovalError('Supporting documents can only be reviewed during an active assigned stage.', 409);
    }
    if (!await isProposalStageConfigured(connection, proposal, proposal.current_review_stage)) {
      throw new ProposalApprovalError('This approval stage is not required by the proposal workflow.', 409);
    }
    const reviewer = await resolveStageReviewer(
      connection, proposal.current_review_stage, proposal.organization_id, proposal.created_by
    );
    if (reviewer.userId !== actorId) {
      throw new ProposalApprovalError('This proposal is not assigned to your account for review.', 403);
    }
    const [items] = await connection.execute(
      `SELECT ci.id, ci.status, ci.document_id, cr.name
       FROM proposal_compliance_items ci
       INNER JOIN activity_compliance_requirements cr ON cr.id = ci.requirement_id
       WHERE ci.id = ? AND ci.proposal_id = ? AND ci.organization_id = ? AND cr.is_active = 1
       FOR UPDATE`,
      [itemId, proposalId, proposal.organization_id]
    );
    if (!items.length || !items[0].document_id) {
      throw new ProposalApprovalError('A submitted supporting document is required before it can be reviewed.', 404);
    }
    if (!['submitted', 'revision_requested'].includes(items[0].status)) {
      throw new ProposalApprovalError('This supporting document is not awaiting review.', 409);
    }
    await connection.execute(
      `UPDATE proposal_compliance_items
       SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
       WHERE id = ? AND proposal_id = ? AND organization_id = ?`,
      [decision, reviewNote || null, actorId, itemId, proposalId, proposal.organization_id]
    );
    await recordHistory(connection, {
      proposalId,
      organizationId: proposal.organization_id,
      actorId,
      action: `compliance_${decision}`,
      stage: proposal.current_review_stage,
      actorRole: `${proposal.current_review_stage}${reviewer.slot === 'alternate' ? '_alternate' : '_primary'}`,
      comment: `${items[0].name}: ${reviewNote || decision}`,
      previousStatus: items[0].status,
      newStatus: decision,
    });
    await notifyOrganizationLeaders(
      connection,
      proposal.organization_id,
      proposalId,
      proposal.title,
      `proposal_compliance_${decision}`,
      decision === 'accepted' ? 'Supporting document accepted' : 'Supporting document revision requested',
      decision === 'accepted'
        ? `The ${items[0].name} document for "${proposal.title}" was accepted.`
        : `A revision was requested for ${items[0].name} on "${proposal.title}": ${reviewNote}`,
      proposal.created_by
    );
    await logAuditEvent({
      actorUserId: actorId,
      action: `proposal.compliance.${decision}`,
      targetType: 'proposal_compliance_item',
      targetId: itemId,
      details: { proposalId, organizationId: proposal.organization_id, stage: proposal.current_review_stage },
      ipAddress,
      connection,
    });
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function getProposalComplianceDocument({ actorId, proposalId, itemId }) {
  actorId = positiveId(actorId, 'user');
  proposalId = positiveId(proposalId, 'proposal');
  itemId = positiveId(itemId, 'compliance item');
  const proposal = await getProposalReview(actorId, proposalId);
  const [rows] = await pool.execute(
    `SELECT d.original_filename, d.stored_filename, d.mime_type
     FROM proposal_compliance_items ci
     INNER JOIN organization_documents d ON d.id = ci.document_id
     WHERE ci.id = ? AND ci.proposal_id = ? AND ci.organization_id = ?
       AND d.archived_at IS NULL AND d.visibility = 'organization'
     LIMIT 1`,
    [itemId, proposalId, proposal.proposal.organization_id]
  );
  if (!rows.length) throw new ProposalApprovalError('Supporting document not found.', 404);
  let filepath;
  try {
    filepath = await resolveStoredDocumentPath(rows[0].stored_filename, rows[0].original_filename);
  } catch (error) {
    if (error instanceof TypeError) {
      throw new ProposalApprovalError('Supporting document path is invalid.', 500);
    }
    throw error;
  }
  if (!filepath) {
    throw new ProposalApprovalError('Supporting document path is invalid.', 500);
  }
  try {
    await fs.access(filepath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new ProposalApprovalError('Supporting document not found.', 404);
    }
    throw error;
  }
  return { filepath, filename: rows[0].original_filename, mimeType: rows[0].mime_type };
}

module.exports = {
  ProposalApprovalError,
  submitProposal,
  getProposalReviewQueue,
  getProposalReview,
  getCurrentProposalReviewer,
  transitionProposalStage,
  reviewProposalCompliance,
  getProposalComplianceDocument,
  isEligibleReviewer,
  resolveStageReviewer,
  isProposalStageConfigured,
  assignmentScope,
};

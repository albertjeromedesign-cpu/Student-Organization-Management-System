const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const { pool } = require('../config/database');
const {
  ProposalApprovalError,
  isEligibleReviewer,
  resolveStageReviewer,
  submitProposal,
  transitionProposalStage,
} = require('../services/proposal-approval.service');
const { getProposalApprovalStages, getProposalStageStatus, getNextProposalStage } = require('../utils/proposal-approval');
const { validateProposal } = require('../utils/organization-validation');

function createAssignedSscReviewConnection({ failOn = null } = {}) {
  const statements = [];
  let committed = false;
  let rolledBack = false;
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (failOn && sql.includes(failOn)) {
        const error = new Error(`Simulated ${failOn} failure`);
        error.code = 'TEST_FAILURE';
        throw error;
      }
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          title: 'Student Forum',
          status: 'pending_ssc_review',
          current_review_stage: 'ssc',
          workflow_category: 'General',
          ssc_approval_required: 1,
          saso_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      if (sql.includes('FROM proposal_stage_assignments')) {
        const assignedUser = params[0] === 'global:ssc' ? 33 : 44;
        return [[{
          assignment_scope: params[0],
          primary_user_id: assignedUser,
          alternate_user_id: null,
        }]];
      }
      if (sql.includes('FROM users u')) return [[{ id: params[0] }]];
      if (sql.includes('FROM user_roles ur')) return [[{ id: 1 }]];
      if (sql.includes('INNER JOIN organizations ssc')) return [[{ id: 1 }]];
      if (sql.includes('FROM ssc_governance_scopes s')) return [[{ id: 1 }]];
      if (sql.includes('FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('FROM organization_members')) return [[]];
      if (sql.includes('SELECT status FROM event_proposals')) return [[{ status: 'pending_saso_review' }]];
      if (sql.includes('SELECT DISTINCT u.id')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  return {
    connection,
    statements,
    get committed() { return committed; },
    get rolledBack() { return rolledBack; },
  };
}

test('proposal stage sequences preserve the council-specific default route', () => {
  assert.deepEqual(
    getProposalApprovalStages({ organizationType: 'college_council', sscRequired: false, sasoRequired: true }),
    ['council_head', 'council_adviser', 'saso']
  );
  assert.deepEqual(
    getProposalApprovalStages({ organizationType: 'college_council', sscRequired: true, sasoRequired: true }),
    ['council_head', 'council_adviser', 'ssc', 'saso']
  );
  assert.deepEqual(
    getProposalApprovalStages({ organizationType: 'central_council', sscRequired: false, sasoRequired: true }),
    ['saso']
  );
  assert.deepEqual(
    getProposalApprovalStages({ organizationType: 'central_council', sscRequired: false, sasoRequired: false }),
    []
  );
  assert.deepEqual(
    getProposalApprovalStages({ organizationType: 'central_council', sscRequired: true, sasoRequired: true }),
    ['ssc', 'saso']
  );
  assert.equal(getProposalStageStatus('ssc_policy'), 'pending_policy_review');
  assert.equal(getNextProposalStage(['council_head', 'council_adviser', 'ssc', 'saso'], 'council_adviser'), 'ssc');
  assert.equal(getNextProposalStage(['council_head', 'council_adviser'], 'council_adviser'), null);
});

test('proposal submission ignores client-supplied SSC approval flags', () => {
  const valid = validateProposal({
    title: 'Organization forum',
    summary: 'Council forum',
    description: 'A multi-organization forum.',
    proposedLocation: 'Campus',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T12:00',
    eventScope: 'organization',
    sscApprovalRequired: 'true',
  });

  assert.equal(valid.isValid, true);
  assert.equal(Object.hasOwn(valid.values, 'sscApprovalRequired'), false);
});

test('submission derives SSC approval only from authorized category and event-scope configuration', async (t) => {
  let configuredSscScope = false;
  let authorizedSscRequest = false;
  const submissionUpdates = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes('FROM organization_members om')) return [[{ id: 1 }]];
      if (sql.includes('FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          status: 'draft',
          title: 'Student Forum',
          workflow_category: 'General',
          event_scope: 'organization',
          ssc_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      if (sql.includes('FROM academic_periods')) return [[]];
      if (sql.includes('FROM proposal_category_workflows')) return [[{ saso_review_required: 1 }]];
      if (sql.includes('FROM event_proposal_participants')) return [[]];
      if (sql.includes('FROM proposal_category_ssc_scopes')) {
        return [configuredSscScope ? [{ event_scope: 'organization' }] : []];
      }
      if (sql.includes("action IN ('ssc_approval_requested', 'ssc_policy_confirmed')")) {
        return [authorizedSscRequest ? [{ id: 1 }] : []];
      }
      if (sql.includes('FROM proposal_stage_assignments')) return [[]];
      if (sql.includes('SELECT DISTINCT u.id')) return [[]];
      if (sql.includes('SELECT DISTINCT stage_key FROM proposal_review_history')) return [[]];
      if (sql.includes('UPDATE event_proposals') && sql.includes('current_review_stage')) {
        submissionUpdates.push(params);
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const submitProposalRoute = async (sscScopeConfigured, sscRequestAuthorized = false) => {
    configuredSscScope = sscScopeConfigured;
    authorizedSscRequest = sscRequestAuthorized;
    return submitProposal({ organizationId: 7, proposalId: 14, actorId: 33 });
  };

  const noSscResult = await submitProposalRoute(false);
  assert.equal(noSscResult.currentStage, 'council_head');
  assert.equal(submissionUpdates[0][2], 0);
  assert.deepEqual(
    getProposalApprovalStages({
      organizationType: 'college_council',
      sscRequired: false,
      sasoRequired: true,
    }),
    ['council_head', 'council_adviser', 'saso']
  );

  const sscRequiredResult = await submitProposalRoute(true);
  assert.equal(sscRequiredResult.currentStage, 'council_head');
  assert.equal(submissionUpdates[1][2], 1);
  assert.deepEqual(
    getProposalApprovalStages({
      organizationType: 'college_council',
      sscRequired: true,
      sasoRequired: true,
    }),
    ['council_head', 'council_adviser', 'ssc', 'saso']
  );

  await submitProposalRoute(false, true);
  assert.equal(submissionUpdates[2][2], 1);
});

test('SSC stage eligibility requires active SSC membership, exact permission, scope, and no organization conflict', async () => {
  const makeExecutor = ({
    activeUser = true,
    sscRoleAndMembership = true,
    hasAnyScope = true,
    hasProposalScope = true,
    hasPermission = true,
    organizationConflict = false,
  } = {}) => ({
    execute: async (sql) => {
      if (sql.includes('FROM users u')) return [activeUser ? [{ id: 88 }] : []];
      if (sql.includes('FROM proposal_stage_assignments')) {
        return [[{ assignment_scope: 'global:ssc', primary_user_id: 88, alternate_user_id: null }]];
      }
      if (sql.includes('INNER JOIN organizations ssc')) return [sscRoleAndMembership ? [{ id: 1 }] : []];
      if (sql.includes('FROM ssc_governance_scopes s')) {
        const hasScope = sql.includes('AND s.organization_id = ?') ? hasProposalScope : hasAnyScope;
        return [hasScope ? [{ id: 1 }] : []];
      }
      if (sql.includes('FROM user_permissions')) return [hasPermission ? [{ id: 1 }] : []];
      if (sql.includes("membership_role IN ('officer', 'president')")) {
        return [organizationConflict ? [{ id: 1 }] : []];
      }
      return [[]];
    },
  });
  const isEligible = (overrides = {}) => isEligibleReviewer(
    makeExecutor(overrides),
    88,
    'ssc',
    7,
    'primary',
    2,
    { enforceProposalScope: true, enforceOrganizationConflict: true }
  );
  const resolve = (overrides = {}) =>
    resolveStageReviewer(makeExecutor(overrides), 'ssc', 7, 2);

  assert.equal((await resolve()).userId, 88);
  assert.equal((await resolve({ sscRoleAndMembership: false })).userId, null);
  assert.equal((await resolve({ hasPermission: false })).userId, null);
  assert.equal((await resolve({ hasAnyScope: false })).userId, null);
  assert.equal((await resolve({ hasProposalScope: false })).userId, null);
  assert.equal((await resolve({ organizationConflict: true })).userId, null);
  assert.equal((await resolve({ activeUser: false })).userId, null);
  assert.equal(await isEligible(), true);
  assert.equal(await isEligibleReviewer(makeExecutor(), 2, 'ssc', 7, 'primary', 2), false);
});

test('SSC policy reviewer requires its explicit permission and active SSC membership', async () => {
  const makeExecutor = ({ sscRoleAndMembership = true, hasPermission = true } = {}) => ({
    execute: async (sql) => {
      if (sql.includes('FROM users u')) return [[{ id: 88 }]];
      if (sql.includes('INNER JOIN organizations ssc')) return [sscRoleAndMembership ? [{ id: 1 }] : []];
      if (sql.includes('FROM user_permissions')) return [hasPermission ? [{ id: 1 }] : []];
      return [[]];
    },
  });

  assert.equal(await isEligibleReviewer(makeExecutor(), 88, 'ssc_policy', 7, 'primary', 2), true);
  assert.equal(await isEligibleReviewer(
    makeExecutor({ sscRoleAndMembership: false }), 88, 'ssc_policy', 7, 'primary', 2
  ), false);
  assert.equal(await isEligibleReviewer(
    makeExecutor({ hasPermission: false }), 88, 'ssc_policy', 7, 'primary', 2
  ), false);
});

test('a forged pending SSC stage is rejected when SSC is not in the configured proposal route', async (t) => {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          title: 'Student Forum',
          status: 'pending_ssc_review',
          current_review_stage: 'ssc',
          workflow_category: 'General',
          ssc_approval_required: 0,
          saso_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    transitionProposalStage({
      proposalId: 14,
      actorId: 33,
      action: 'approve',
      note: '',
      stage: 'saso',
    }),
    (error) => error instanceof ProposalApprovalError &&
      error.status === 409 && /stage is not required/.test(error.message)
  );
  assert.ok(!statements.some((sql) => sql.includes('FROM proposal_stage_assignments')));
  assert.ok(!statements.some((sql) => sql.includes('UPDATE event_proposals')));
});

test('a proposal status inconsistent with its recorded current stage cannot be reviewed', async (t) => {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql) => {
      statements.push(sql);
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          title: 'Student Forum',
          status: 'pending_saso_review',
          current_review_stage: 'ssc',
          workflow_category: 'General',
          ssc_approval_required: 1,
          saso_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    transitionProposalStage({ proposalId: 14, actorId: 33, action: 'approve', note: '' }),
    (error) => error instanceof ProposalApprovalError &&
      error.status === 409 && /not awaiting a decision at its recorded approval stage/.test(error.message)
  );
  assert.ok(!statements.some((sql) => sql.includes('FROM proposal_stage_assignments')));
  assert.ok(!statements.some((sql) => sql.includes('UPDATE event_proposals')));
});

test('an approved SSC stage advances to the next required SASO stage', async (t) => {
  const { connection, statements } = createAssignedSscReviewConnection();
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await transitionProposalStage({
    proposalId: 14,
    actorId: 33,
    action: 'approve',
    note: '',
  });

  assert.deepEqual(result, {
    organizationId: 7,
    status: 'pending_saso_review',
    currentStage: 'saso',
  });
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('UPDATE event_proposals') && params[0] === 'pending_saso_review' && params[1] === 'saso'
  ));
});

test('a proposal without SSC approval advances from council adviser directly to SASO', async (t) => {
  const statements = [];
  const connection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes('FROM event_proposals p')) {
        return [[{
          id: 14,
          organization_id: 7,
          created_by: 2,
          title: 'Student Forum',
          status: 'pending_adviser_review',
          current_review_stage: 'council_adviser',
          workflow_category: 'General',
          ssc_approval_required: 0,
          saso_approval_required: 1,
          organization_type: 'college_council',
        }]];
      }
      if (sql.includes('FROM proposal_stage_assignments')) {
        return [[{
          assignment_scope: 'organization:7:council_adviser',
          primary_user_id: 33,
          alternate_user_id: null,
        }]];
      }
      if (sql.includes('FROM users u')) return [[{ id: 33 }]];
      if (sql.includes('FROM organization_members')) return [[{ membership_role: 'adviser' }]];
      if (sql.includes('FROM user_permissions')) return [[{ id: 1 }]];
      if (sql.includes('SELECT status FROM event_proposals')) return [[{ status: 'pending_saso_review' }]];
      if (sql.includes('SELECT DISTINCT u.id')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await transitionProposalStage({
    proposalId: 14,
    actorId: 33,
    action: 'approve',
    note: '',
  });

  assert.deepEqual(result, {
    organizationId: 7,
    status: 'pending_saso_review',
    currentStage: 'saso',
  });
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('UPDATE event_proposals') && params[0] === 'pending_saso_review' && params[1] === 'saso'
  ));
});

test('assigned SSC reviewers can request revisions or reject with recorded reasons', async (t) => {
  const { connection, statements } = createAssignedSscReviewConnection();
  t.mock.method(pool, 'getConnection', async () => connection);

  const revision = await transitionProposalStage({
    proposalId: 14,
    actorId: 33,
    action: 'request_revision',
    note: 'Please update the proposal details.',
  });
  assert.equal(revision.status, 'revision_requested');
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO proposal_review_history') && params.includes('revision_requested')
  ));

  statements.length = 0;
  const rejection = await transitionProposalStage({
    proposalId: 14,
    actorId: 33,
    action: 'reject',
    note: 'The proposal does not meet the requirements.',
  });
  assert.equal(rejection.status, 'rejected');
  assert.ok(statements.some(({ sql, params }) =>
    sql.includes('INSERT INTO proposal_review_history') && params.includes('rejected')
  ));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO notifications')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
});

test('notification failure rolls back an otherwise authorized proposal approval', async (t) => {
  const fake = createAssignedSscReviewConnection({ failOn: 'INSERT INTO notifications' });
  const { connection, statements } = fake;
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    transitionProposalStage({
      proposalId: 14,
      actorId: 33,
      action: 'approve',
      note: '',
    }),
    /Simulated INSERT INTO notifications failure/
  );

  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO proposal_review_history')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO notifications')));
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('audit failure rolls back an otherwise authorized proposal approval', async (t) => {
  const fake = createAssignedSscReviewConnection({ failOn: 'INSERT INTO audit_logs' });
  const { connection, statements } = fake;
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    transitionProposalStage({
      proposalId: 14,
      actorId: 33,
      action: 'approve',
      note: '',
    }),
    /Simulated INSERT INTO audit_logs failure/
  );

  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO notifications')));
  assert.ok(statements.some(({ sql }) => sql.includes('INSERT INTO audit_logs')));
  assert.equal(fake.committed, false);
  assert.equal(fake.rolledBack, true);
});

test('proposal validation accepts budget and participants and derives multi-organization scope', () => {
  const input = {
    title: 'Organization forum',
    summary: 'Council forum',
    description: 'A multi-organization forum.',
    proposedLocation: 'Campus',
    category: 'Academic',
    proposedStartAt: '2026-11-10T09:00',
    proposedEndAt: '2026-11-10T12:00',
    eventScope: 'college_wide',
    proposedBudget: '1250.50',
    participantOrganizationIds: ['2', '3', '2'],
  };
  const valid = validateProposal(input);
  assert.equal(valid.isValid, true);
  assert.equal(valid.values.eventScope, 'multi_organization');
  assert.deepEqual(valid.values.participantOrganizationIds, ['2', '3']);
  assert.equal(valid.values.proposedBudget, '1250.50');

  assert.ok(validateProposal({ ...input, proposedBudget: '-1' }).errors.proposedBudget);
  assert.ok(validateProposal({ ...input, eventScope: 'multi_organization', participantOrganizationIds: [] }).errors.participantOrganizationIds);
});

test('staged proposal review pages render their queue and designated policy decision', async () => {
  const queue = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'proposal-review', 'queue.ejs'),
    { proposals: [], filters: { q: '', stage: '' } }
  );
  assert.match(queue, /No proposals assigned/);
  assert.match(queue, /All assigned stages/);

  const assignmentPage = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'proposal-stage-assignments.ejs'),
    { csrfToken: 'test-token', assignmentGroups: [], unassignedProposals: [], stageLabels: {} }
  );
  assert.match(assignmentPage, /Pending without an eligible reviewer/);
  assert.match(assignmentPage, /All pending proposals have an eligible assigned reviewer/);
  const populatedAssignmentPage = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'proposal-stage-assignments.ejs'),
    {
      csrfToken: 'test-token',
      assignmentGroups: [{
        stage: 'council_head',
        organization: { id: 6 },
        label: 'College Council · College Council Head',
        assignment: { primary_user_id: 21, alternate_user_id: null },
        options: [{ id: 21, label: 'Reviewer · reviewer@example.test', primaryEligible: true, alternateEligible: true }],
      }],
      unassignedProposals: [{
        id: 14,
        title: 'Organization forum',
        organization_name: 'College Council',
        current_review_stage: 'saso',
        status: 'pending_saso_review',
      }],
      stageLabels: { saso: 'SASO reviewer' },
    }
  );
  assert.match(populatedAssignmentPage, /Save reviewer assignment/);
  assert.match(populatedAssignmentPage, /Pending without an eligible reviewer/);
  assert.match(populatedAssignmentPage, /SASO reviewer/);

  const date = new Date('2026-11-10T09:00:00.000Z');
  const detail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'proposal-review', 'detail.ejs'),
    {
      csrfToken: 'test-token',
      proposal: {
        id: 14,
        title: 'Organization forum',
        summary: 'A forum.',
        organization_name: 'College Council',
        current_review_stage: 'ssc_policy',
        status: 'pending_policy_review',
        poster_path: null,
        description: 'A detailed description.',
        objectives: null,
        requirements: null,
        event_scope: 'multi_organization',
        proposed_budget: '1250.50',
        responsible_officers: 'Governor',
        proposed_start_at: date,
        proposed_end_at: date,
        category: 'General',
        workflow_category: 'General',
        creator_name: null,
        ssc_approval_required: 0,
      },
      participants: [],
      reviewerSlot: 'primary',
      availableStages: ['council_head', 'council_adviser', 'ssc_policy', 'saso'],
      completedStages: ['council_head', 'council_adviser'],
      complianceItems: [],
      history: [],
    }
  );
  assert.match(detail, /Confirm SSC approval is required/);
  assert.match(detail, /Confirm SSC approval is not required/);
  assert.match(detail, /Former account/);
  assert.doesNotMatch(detail, /Reject proposal/);
});

test('legacy governance proposal page does not offer final approval', async () => {
  const date = new Date('2026-11-10T09:00:00.000Z');
  const detail = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'governance', 'proposal-detail.ejs'),
    {
      csrfToken: 'test-token',
      proposal: {
        id: 14,
        title: 'Legacy forum',
        status: 'under_review',
        organization_name: 'College Council',
        summary: 'A forum.',
        poster_path: null,
        description: 'A detailed description.',
        proposed_location: 'Campus',
        category: 'General',
        workflow_category: 'General',
        proposed_start_at: date,
        proposed_end_at: date,
        registration_opens_at: null,
        registration_closes_at: null,
        capacity: null,
        expected_participants: null,
        objectives: null,
        academic_period_name: null,
        creator_name: 'Former account',
        submitted_at: null,
      },
      conflicts: [],
      complianceItems: [],
      history: [],
      canReviewCategory: true,
      canStartReview: false,
      canRequestRevision: true,
      canRejectProposal: true,
      canApproveCategory: true,
      canFinanceReview: false,
      canRecordDecision: false,
      financeReviewComplete: false,
      decisionRecordComplete: false,
      workflow: { finance_review_required: 0, decision_record_required: 0 },
    }
  );
  assert.match(detail, /resubmitted into the configured review stages/);
  assert.doesNotMatch(detail, /name="action" value="approve"/);
});

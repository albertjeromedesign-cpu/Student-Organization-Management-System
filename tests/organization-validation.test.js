const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const ejs = require('ejs');
const {
  isValidDateTime,
  validateProposal,
  validateTask,
  toSqlDateTime,
} = require('../utils/organization-validation');
const { transitionProposalStatus, intervalsOverlap } = require('../utils/ssc-governance');

const validProposal = {
  title: 'Student technology workshop',
  summary: 'A workshop for organization members.',
  description: 'A longer description for the activity proposal.',
  proposedLocation: 'Academic Hall',
  category: 'Academic',
  proposedStartAt: '2026-11-10T09:00',
  proposedEndAt: '2026-11-10T12:00',
  registrationOpensAt: '2026-10-20T09:00',
  registrationClosesAt: '2026-11-09T17:00',
  capacity: '25',
  expectedParticipants: '20',
  objectives: '',
  requirements: '',
};

test('organization proposal validation', async (t) => {
  await t.test('accepts valid dates and optional counts', () => {
    const result = validateProposal(validProposal);
    assert.equal(result.isValid, true);
    assert.equal(result.values.capacity, 25);
    assert.equal(result.values.expectedParticipants, 20);
  });

  await t.test('rejects end dates before or equal to start dates', () => {
    const result = validateProposal({ ...validProposal, proposedEndAt: validProposal.proposedStartAt });
    assert.equal(result.errors.proposedEndAt, 'The end must be after the start.');
  });

  await t.test('rejects registration windows that extend beyond the activity start', () => {
    const result = validateProposal({
      ...validProposal,
      registrationOpensAt: '2026-11-11T09:00',
      registrationClosesAt: '2026-11-12T09:00',
    });
    assert.ok(result.errors.registrationOpensAt);
    assert.ok(result.errors.registrationClosesAt);
  });

  await t.test('rejects invalid numeric counts and missing required fields', () => {
    const result = validateProposal({ ...validProposal, title: '', capacity: '-1' });
    assert.ok(result.errors.title);
    assert.ok(result.errors.capacity);
  });

  await t.test('accepts configured routing categories and rejects unconfigured routing values', () => {
    assert.equal(validateProposal({ ...validProposal, workflowCategory: 'Budget Request' }).isValid, true);
    const invalid = validateProposal({ ...validProposal, workflowCategory: 'Finance override' });
    assert.equal(invalid.errors.workflowCategory, 'Choose a supported proposal review category.');
  });
});

test('proposal workflow administration view renders seeded workflow settings', async () => {
  const file = path.join(__dirname, '..', 'views', 'admin', 'proposal-workflows.ejs');
  const html = await ejs.renderFile(file, {
    csrfToken: 'test-token',
    workflows: [{
      category: 'Budget Request',
      review_permission_key: 'organization.proposal_review_finance',
      finance_review_required: 1,
      decision_record_required: 1,
      is_active: 1,
    }],
    categories: ['General', 'Budget Request'],
    reviewPermissions: ['organization.proposal_review', 'organization.proposal_review_finance'],
    approvalPermissions: ['organization.proposal_approve', 'organization.proposal_approve_finance'],
    sscScopes: [],
    eventScopes: ['organization', 'college_wide', 'campus_wide', 'multi_organization'],
    permissionDetails: {
      'organization.proposal_review': { label: 'General review' },
      'organization.proposal_review_finance': { label: 'Finance review' },
      'organization.proposal_approve': { label: 'General approval' },
      'organization.proposal_approve_finance': { label: 'Finance approval' },
    },
  });
  assert.match(html, /Budget Request/);
  assert.match(html, /Require a finance review before final approval/);
  assert.match(html, /Save workflow/);
});

test('organization task validation', () => {
  const validAssigneeAndReviewer = { assignedTo: '66', reviewerId: '55' };
  assert.equal(validateTask({ ...validAssigneeAndReviewer, title: 'Prepare agenda', priority: 'high' }).isValid, true);
  assert.equal(validateTask({ ...validAssigneeAndReviewer, title: 'Task', priority: 'urgent' }).isValid, true);
  assert.equal(validateTask({ ...validAssigneeAndReviewer, title: 'Task', priority: 'medium' }).values.priority, 'normal');
  assert.equal(validateTask({ title: 'Task', assignedTo: '-1' }).isValid, false);
  assert.equal(validateTask({ ...validAssigneeAndReviewer, title: 'Task', eventId: 'invalid' }).isValid, false);
  assert.equal(validateTask({ ...validAssigneeAndReviewer, title: 'Task', eventId: '91' }).isValid, true);
});

test('organization date helpers reject impossible calendar times and format SQL datetimes', () => {
  assert.equal(isValidDateTime('2026-02-30T10:00'), false);
  assert.equal(isValidDateTime('2026-10-12T24:00'), false);
  assert.equal(toSqlDateTime('2026-10-12T12:30'), '2026-10-12 12:30:00');
  assert.equal(toSqlDateTime(''), null);
});

test('SSC proposal transitions only permit explicit review actions', () => {
  assert.equal(transitionProposalStatus('submitted', 'start_review'), 'under_review');
  assert.equal(transitionProposalStatus('under_review', 'approve'), 'approved');
  assert.equal(transitionProposalStatus('under_review', 'request_revision'), 'revision_requested');
  assert.equal(transitionProposalStatus('revision_requested', 'approve'), null);
  assert.equal(transitionProposalStatus('draft', 'reject'), null);
});

test('schedule conflict detection uses strict interval overlap', () => {
  assert.equal(intervalsOverlap('2026-11-10T09:00:00', '2026-11-10T12:00:00', '2026-11-10T11:00:00', '2026-11-10T13:00:00'), true);
  assert.equal(intervalsOverlap('2026-11-10T09:00:00', '2026-11-10T12:00:00', '2026-11-10T12:00:00', '2026-11-10T13:00:00'), false);
  assert.equal(intervalsOverlap('invalid', '2026-11-10T12:00:00', '2026-11-10T11:00:00', '2026-11-10T13:00:00'), false);
});

test('organization workspace pages render their empty and populated states', async (t) => {
  const organization = {
    id: 4,
    organization_code: 'TEST_ORG',
    name: 'Test Organization',
    description: 'A test organization.',
    organization_status: 'active',
  };
  const membership = { membership_role: 'president' };
  const common = {
    organization,
    membership,
    isLeadership: true,
    isPresident: true,
    canManageMembers: false,
    canManageMembershipApplications: true,
    membershipApplicationsOpen: true,
    canViewActivities: false,
    canViewEvents: false,
    canViewTasks: false,
    canManageTasks: false,
    canViewDocuments: false,
    canManageDocuments: false,
    canManageBranding: false,
    canCreateEvent: false,
    csrfToken: 'test-token',
    currentUser: { id: 1 },
    page: 1,
    totalPages: 1,
  };
  const date = new Date('2026-10-12T08:00:00.000Z');
  const views = [
    ['workspace', { ...common, counts: { activeMembers: 1, pendingApplications: 0, upcomingActivities: 1, openTasks: 0, documents: 0 }, upcomingActivities: [{ id: 10, title: 'Activity', poster_path: null, start_at: date, proposed_location: 'Hall', status: 'published' }], recentTasks: [], recentDocuments: [], myOpenTasks: [] }],
    ['members', { ...common, members: [{ membership_id: 1, user_id: 1, membership_role: 'officer', position_title: 'Vice Governor', membership_status: 'active', first_name: 'Demo', last_name: 'Member' }], totalCount: 1, keyword: '', pageSize: 20 }],
    ['applications', { ...common, applications: [], totalCount: 0, status: 'pending' }],
    ['proposal-detail', { ...common, proposal: { id: 1, title: 'Proposal', poster_path: null, summary: '', description: '', proposed_location: 'Hall', category: 'General', event_scope: 'organization', proposed_budget: null, responsible_officers: null, current_review_stage: null, ssc_approval_required: 0, proposed_start_at: date, proposed_end_at: date, registration_opens_at: null, registration_closes_at: null, capacity: null, expected_participants: null, objectives: null, requirements: null, creator_name: null, submitted_at: null, status: 'draft' }, currentReviewer: null, participants: [], history: [], complianceItems: [], documentOptions: [] }],
    ['tasks', { ...common, tasks: [], members: [], totalCount: 0, filters: { status: '', assignee: '', priority: '' }, taskErrors: {}, taskValues: {} }],
    ['documents', { ...common, documents: [{ id: 1, category: null, original_filename: 'archive.pdf', mime_type: 'application/pdf', file_size: 100, visibility: 'organization', uploader_name: null }], documentCategories: [], documentUploadCategories: [], canUploadDocuments: false, maxFileBytes: 10485760 }],
    ['events', { ...common, events: [], canCreateEvent: false, canEditEvent: false, canDeleteEvent: false, canSubmitEvent: false, canCancelEvent: false }],
    ['event-form', { ...common, values: { waitlistEnabled: '1' }, errors: {}, event: null, maxPosterBytes: 5 * 1024 * 1024 }],
    ['event-detail', {
      ...common,
      event: {
        id: 12, title: 'Event', poster_path: null, summary: 'Summary', description: 'Description',
        location: 'Hall', category: 'General', start_at: date, end_at: date,
        registration_opens_at: null, registration_closes_at: null, capacity: null,
        waitlist_enabled: 1, created_by: 1, creator_name: 'Officer', status: 'draft',
      },
      history: [],
      canCreateEvent: false,
      canEditEvent: false,
      canDeleteEvent: false,
      canSubmitEvent: false,
      canCancelEvent: false,
    }],
  ];

  for (const [view, locals] of views) {
    await t.test(`${view} page renders`, async () => {
      const file = path.join(__dirname, '..', 'views', 'organization', `${view}.ejs`);
      const html = await ejs.renderFile(file, locals);
      if (view === 'documents') {
        assert.match(html, /archive\.pdf/);
        assert.match(html, /Former account/);
      } else {
        assert.match(html, /Test Organization/);
      }
      const sscHtml = await ejs.renderFile(file, {
        ...locals,
        organization: {
          ...locals.organization,
          id: 4,
          name: 'Supreme Student Council',
          organization_code: 'SSC',
        },
        currentUser: {
          ...locals.currentUser,
          roles: ['supreme_student_council', 'ssc_staff'],
        },
      });
      const normalizeWorkspaceHtml = (markup) => markup
        .replace(/^[ \t]*<details class="workspace-nav__section" open>\r?\n[ \t]*<summary>Governance<\/summary>[\s\S]*?^[ \t]*<\/details>\r?\n/gm, '')
        .replaceAll('Supreme Student Council', 'Test Organization')
        .replaceAll('SSC', 'TEST_ORG')
        .replaceAll('orgId=4', 'orgId=TEST_ID')
        .replace(/\/organizations\/4(?=\/|")/g, '/organizations/TEST_ID')
        .replace(/\s+/g, ' ')
        .trim();
      assert.equal(normalizeWorkspaceHtml(sscHtml), normalizeWorkspaceHtml(html), `${view} SSC and College Council output`);
      if (view === 'proposal-detail' || view === 'documents') {
        assert.match(html, /Former account/);
      }
      if (view === 'members') {
        assert.match(html, /Vice Governor/);
      }
      if (view === 'proposal-detail') {
        assert.match(html, /event-poster-placeholder\.svg/);
        assert.doesNotMatch(html, /action="[^"]*\/(?:submit|update|delete|cancel)|\/edit"/);
      }
      if (view === 'workspace') {
        assert.match(html, /event-poster-placeholder\.svg/);
        assert.match(html, /Close membership applications/);
        assert.match(html, /action="\/organizations\/4\/membership-applications\/status"/);
      }
      if (view === 'calendar') {
        assert.match(html, /event-poster-placeholder\.svg/);
      }
    });
  }

  const proposalDetailLocals = views.find(([view]) => view === 'proposal-detail')[1];
  const historicalProposalHtml = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'organization', 'proposal-detail.ejs'),
    {
      ...proposalDetailLocals,
      proposal: {
        ...proposalDetailLocals.proposal,
        current_review_stage: 'council_adviser',
        status: 'pending_adviser_review',
      },
    }
  );
  assert.match(historicalProposalHtml, /Historical workflow status: pending adviser review/);
  assert.match(historicalProposalHtml, /Proposal history/);
  assert.match(historicalProposalHtml, /Historical approval entries remain for reference/);
  assert.match(historicalProposalHtml, /Event publication is handled separately/);
  assert.doesNotMatch(historicalProposalHtml, /Start review|Approve proposal|Request revision/);
});

test('SSC governance pages render queue, review, and calendar states', async (t) => {
  const proposal = {
    id: 7,
    organization_id: 4,
    organization_name: 'Test Organization',
    title: 'Student technology workshop',
    summary: 'A practical workshop.',
    description: 'A detailed workshop description.',
    proposed_location: 'Academic Hall',
    category: 'Academic',
    proposed_start_at: new Date('2026-11-10T09:00:00'),
    proposed_end_at: new Date('2026-11-10T12:00:00'),
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: 25,
    expected_participants: 20,
    objectives: 'Build practical skills',
    academic_period_name: 'Term 1',
    creator_name: null,
    submitted_at: new Date('2026-10-12T08:00:00'),
    status: 'under_review',
  };
  const common = {
    csrfToken: 'test-token',
    extraStyles: [],
    activeNav: 'governance',
    canReviewProposals: false,
    canReviewEvents: false,
    pageTitle: 'SSC review test',
  };
  const calendarItem = {
    item_type: 'published_event',
    id: 12,
    poster_path: null,
    title: 'Published activity',
    organization_name: 'Test Organization',
    status: 'published',
    starts_at: new Date('2026-11-10T09:00:00'),
    ends_at: new Date('2026-11-10T12:00:00'),
  };
  const pages = [
    ['queue', {
      ...common,
      filters: { status: 'open', organizationId: '', academicPeriodId: '', from: '', to: '', q: '' },
      organizations: [{ organization_id: 4, name: 'Test Organization' }],
      periods: [{ id: 1, name: 'Term 1' }],
      proposals: [{
        id: 7,
        title: 'Student technology workshop',
        poster_path: null,
        summary: 'A practical workshop.',
        objectives: 'Build practical skills',
        organization_name: 'Test Organization',
        proposed_start_at: new Date('2026-11-10T09:00:00'),
        proposed_end_at: new Date('2026-11-10T12:00:00'),
        academic_period_name: 'Term 1',
        status: 'submitted',
        unresolved_compliance: 1,
      }],
      totalCount: 1,
      page: 1,
      totalPages: 1,
    }],
    ['proposal-detail', {
      ...common,
      proposal,
      conflicts: [],
      complianceItems: [{
        id: 3,
        status: 'not_submitted',
        requirement_name: 'Activity program or schedule',
        requirement_description: 'Submit a schedule.',
        is_required: 1,
        document_id: null,
      }],
      history: [],
    }],
    ['calendar', {
      ...common,
      organizations: [{ organization_id: 4, name: 'Test Organization' }],
      items: [calendarItem],
      periods: [],
      month: '2026-11',
      organizationId: '',
      cells: [null, { day: 1, date: '2026-11-01', items: [calendarItem] }],
      previousMonth: '2026-10',
      nextMonth: '2026-12',
      view: 'month',
    }],
    ['calendar', {
      ...common,
      organizations: [{ organization_id: 4, name: 'Test Organization' }],
      items: [calendarItem],
      periods: [],
      month: '2026-11',
      organizationId: '',
      cells: [],
      previousMonth: '2026-10',
      nextMonth: '2026-12',
      view: 'list',
    }],
  ];
  for (const [view, locals] of pages) {
    await t.test(`${view} page renders`, async () => {
      const file = path.join(__dirname, '..', 'views', 'governance', `${view}.ejs`);
      const html = await ejs.renderFile(file, locals);
      assert.match(html, /CSPC ORBIT|Test Organization|SSC/);
      if (view === 'queue' || view === 'proposal-detail' || view === 'calendar') {
        assert.match(html, /event-poster-placeholder\.svg/);
      }
      if (view === 'proposal-detail') {
        assert.match(html, /Former account/);
      }
    });
  }
});

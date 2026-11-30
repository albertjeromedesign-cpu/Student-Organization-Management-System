// Admin controller for System Administrator functionality
const { pool } = require('../config/database');
const { logAuditEvent } = require('../services/audit.service');
const { createNotification } = require('../services/notification.service');
const { isEligibleReviewer, resolveStageReviewer, assignmentScope } = require('../services/proposal-approval.service');
const { GLOBAL_PERMISSION_KEYS, PERMISSION_DETAILS } = require('../config/permission-keys');
const { SYSTEM_ROLE_NAMES } = require('../config/system-roles');
const { removeProfilePhoto } = require('../utils/profile-photo');
const { syncOrganizationMemberRole } = require('../services/system-role.service');
const {
  getCollegeDepartmentName,
  listCollegeDepartments,
} = require('../services/college-department.service');

const VALID_ACCOUNT_STATUSES = ['active', 'pending', 'suspended'];
const VALID_MEMBERSHIP_ROLES = ['member', 'officer', 'president', 'vice_president', 'secretary', 'treasurer', 'adviser'];
const VALID_ORGANIZATION_TYPES = ['central_office', 'college_council', 'campus_council'];
const VALID_ORGANIZATION_STATUSES = ['active', 'pending', 'inactive'];
const SYSTEM_ADMIN_PERMISSION = 'system.permission_manage';

function parsePositiveInteger(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) {
    return Number(value);
  }
  return null;
}

function setFlash(req, type, message) {
  req.session.flash = { type, message };
}

function isAjaxRequest(req) {
  return req.get?.('X-Requested-With') === 'XMLHttpRequest';
}

async function withMembershipRoleSync(operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const userId = await operation(connection);
    if (userId) await syncOrganizationMemberRole(connection, userId);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function respondToUserDeletion(req, res, { status = 200, type = 'success', message, redirectUrl = '/admin/users' }) {
  if (isAjaxRequest(req)) {
    return res.status(status).json({
      success: status < 400,
      message,
      redirectUrl: status < 400 ? redirectUrl : undefined,
    });
  }
  setFlash(req, type, message);
  return res.redirect(redirectUrl);
}

async function fetchUserPermissionKeys(userId, executor = pool) {
  const [rows] = await executor.execute(
    'SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key',
    [userId]
  );
  return rows.map((row) => row.permission_key);
}

function hasPermission(req, permissionKey) {
  return (req.currentUser.permissions || []).includes(permissionKey);
}

async function hasOtherActivePermissionManagingAdministrator(executor, userId) {
  const [rows] = await executor.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
     INNER JOIN user_permissions up ON up.user_id = u.id AND up.permission_key = ?
     WHERE u.account_status = 'active' AND u.id <> ?
     LIMIT 1
     FOR UPDATE`,
    [SYSTEM_ADMIN_PERMISSION, userId]
  );
  return rows.length > 0;
}

async function preservesActiveAdministratorAccess(executor, {
  userId,
  wasAccessManager,
  accountStatus,
  roleNames,
  permissionKeys,
}) {
  if (!wasAccessManager) return true;
  const retainsAccess = accountStatus === 'active' &&
    roleNames.includes('system_admin') &&
    permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
  return retainsAccess || hasOtherActivePermissionManagingAdministrator(executor, userId);
}

async function getUserFull(userId) {
  const [userRows] = await pool.execute('SELECT * FROM users WHERE id = ? LIMIT 1', [userId]);
  const user = userRows[0];
  if (!user) return null;

  const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [roleRows] = await pool.execute(
    `SELECT r.id, r.name, r.description
     FROM roles r INNER JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = ? AND r.name IN (${roleNamePlaceholders})
       AND (
         r.name <> 'organization_member'
         OR EXISTS (
           SELECT 1 FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ur.user_id
             AND om.membership_status = 'active'
             AND o.organization_status = 'active'
         )
       )
     ORDER BY r.name`,
    [userId, ...SYSTEM_ROLE_NAMES]
  );

  const [membershipRows] = await pool.execute(
    `SELECT om.id AS membership_id, om.organization_id, o.organization_code, o.name AS organization_name, om.membership_role, om.position_title, om.membership_status, om.joined_at
     FROM organization_members om
     INNER JOIN organizations o ON o.id = om.organization_id
     WHERE om.user_id = ? ORDER BY o.name`,
    [userId]
  );

  const currentPermissions = await fetchUserPermissionKeys(userId);
  const [departmentRows] = await pool.execute(
    `SELECT name, organization_code FROM organizations WHERE id = ?`,
    [user.college_department_id]
  );

  return {
    ...user,
    college_department_name: getCollegeDepartmentName({
      organization_code: departmentRows[0]?.organization_code,
    }),
    roles: roleRows,
    roleNames: roleRows.map((row) => row.name),
    memberships: membershipRows,
    permissions: currentPermissions,
  };
}

async function getRoleList() {
  const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => '?').join(', ');
  const [rows] = await pool.execute(
    `SELECT id, name, description FROM roles WHERE name IN (${roleNamePlaceholders}) ORDER BY name`,
    [...SYSTEM_ROLE_NAMES]
  );
  return rows;
}

async function showDashboard(req, res, next) {
  try {
    const [[{ count: userCount }]] = await pool.execute('SELECT COUNT(*) AS count FROM users');
    const [[{ count: orgCount }]] = await pool.execute('SELECT COUNT(*) AS count FROM organizations');
    const [[{ count: activeOrg }]] = await pool.execute("SELECT COUNT(*) AS count FROM organizations WHERE organization_status = 'active'");
    const canReviewEventPublications = (req.currentUser.permissions || []).includes('system.event_publication_review');
    const canViewUserAdministration = hasPermission(req, 'system.user_manage') || hasPermission(req, 'system.permission_manage');
    const canManageOrganizations = hasPermission(req, 'system.organization_manage');
    let pendingEventPublicationCount = 0;
    if (canReviewEventPublications) {
      const [[{ count }]] = await pool.execute(
        "SELECT COUNT(*) AS count FROM events WHERE status = 'pending_approval' AND deleted_at IS NULL"
      );
      pendingEventPublicationCount = count;
    }
    res.renderPage('admin/dashboard', {
      pageTitle: 'System Administrator Dashboard',
      stats: { userCount, orgCount, activeOrg, pendingEventPublicationCount },
      canReviewEventPublications,
      canViewUserAdministration,
      canManageOrganizations,
    });
  } catch (err) {
    next(err);
  }
}

const PROPOSAL_WORKFLOW_CATEGORIES = Object.freeze([
    'General',
    'Internal Activity',
    'External Partnership',
    'Inter-Organization Activity',
    'Budget Request',
  ]);

const PROPOSAL_REVIEW_PERMISSIONS = Object.freeze([
    'organization.proposal_review',
    'organization.proposal_review_internal',
    'organization.proposal_review_external',
    'organization.proposal_review_finance',
  ]);

  const PROPOSAL_APPROVAL_PERMISSIONS = Object.freeze([
    'organization.proposal_approve',
    'organization.proposal_approve_internal',
    'organization.proposal_approve_external',
    'organization.proposal_approve_finance',
  ]);

  async function showProposalWorkflows(req, res, next) {
    try {
      const [rows] = await pool.execute(
        'SELECT * FROM proposal_category_workflows ORDER BY category'
      );
      const [scopeRows] = await pool.execute(
        'SELECT category, event_scope FROM proposal_category_ssc_scopes ORDER BY category, event_scope'
      );
      res.renderPage('admin/proposal-workflows', {
        pageTitle: 'Proposal Workflow Configuration',
        workflows: rows,
        categories: PROPOSAL_WORKFLOW_CATEGORIES,
        reviewPermissions: PROPOSAL_REVIEW_PERMISSIONS,
        approvalPermissions: PROPOSAL_APPROVAL_PERMISSIONS,
        permissionDetails: PERMISSION_DETAILS,
        sscScopes: scopeRows,
        eventScopes: ['organization', 'college_wide', 'campus_wide', 'multi_organization'],
      });
    } catch (error) {
      next(error);
    }
  }

async function saveProposalWorkflow(req, res, next) {
    try {
      const category = typeof req.body.category === 'string' ? req.body.category.trim() : '';
      const reviewPermission = typeof req.body.reviewPermission === 'string' ? req.body.reviewPermission : '';
      const approvalPermission = typeof req.body.approvalPermission === 'string' ? req.body.approvalPermission : '';
      const financeReviewRequired = req.body.financeReviewRequired === '1';
      const decisionRecordRequired = req.body.decisionRecordRequired === '1';
      const sasoReviewRequired = req.body.sasoReviewRequired === '1';
      const sscRequestAuthorityRequired = req.body.sscRequestAuthorityRequired === '1';
      const rawSscScopes = req.body.sscReviewScopes === undefined
        ? []
        : Array.isArray(req.body.sscReviewScopes) ? req.body.sscReviewScopes : [req.body.sscReviewScopes];
      const eventScopes = new Set(['organization', 'college_wide', 'campus_wide', 'multi_organization']);
      const sscReviewScopes = [...new Set(rawSscScopes.filter((scope) => eventScopes.has(scope)))];
      const active = req.body.active === '1';

      if (!PROPOSAL_WORKFLOW_CATEGORIES.includes(category) ||
        !PROPOSAL_REVIEW_PERMISSIONS.includes(reviewPermission) ||
        !PROPOSAL_APPROVAL_PERMISSIONS.includes(approvalPermission)) {
        setFlash(req, 'error', 'Choose a supported proposal category, reviewer, and final approver permission.');
        return res.redirect('/admin/proposal-workflows');
      }

      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        await connection.execute(
          `INSERT INTO proposal_category_workflows
             (category, review_permission_key, final_approval_permission_key,
              finance_review_required, decision_record_required, saso_review_required,
              ssc_request_authority_required, is_active, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE review_permission_key = VALUES(review_permission_key),
             final_approval_permission_key = VALUES(final_approval_permission_key),
             finance_review_required = VALUES(finance_review_required),
             decision_record_required = VALUES(decision_record_required),
             saso_review_required = VALUES(saso_review_required),
             ssc_request_authority_required = VALUES(ssc_request_authority_required),
             is_active = VALUES(is_active), updated_by = VALUES(updated_by)`,
          [category, reviewPermission, approvalPermission, financeReviewRequired ? 1 : 0,
            decisionRecordRequired ? 1 : 0, sasoReviewRequired ? 1 : 0,
            sscRequestAuthorityRequired ? 1 : 0, active ? 1 : 0, req.currentUser.id]
        );
        await connection.execute('DELETE FROM proposal_category_ssc_scopes WHERE category = ?', [category]);
        if (sscReviewScopes.length) {
          await connection.execute(
            `INSERT INTO proposal_category_ssc_scopes (category, event_scope, updated_by)
             VALUES ${sscReviewScopes.map(() => '(?, ?, ?)').join(', ')}`,
            sscReviewScopes.flatMap((scope) => [category, scope, req.currentUser.id])
          );
        }
        await logAuditEvent({
          actorUserId: req.currentUser.id,
          action: 'admin.proposal_workflow.updated',
          targetType: 'proposal_category',
          targetId: category,
          details: { category, reviewPermission, approvalPermission, financeReviewRequired, decisionRecordRequired, sasoReviewRequired, sscRequestAuthorityRequired, sscReviewScopes, active },
          ipAddress: req.ip,
          connection,
        });
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      } finally {
        connection.release();
      }
      setFlash(req, 'success', `Workflow for ${category} saved.`);
      return res.redirect('/admin/proposal-workflows');
    } catch (error) {
      return next(error);
  }
}

const PROPOSAL_STAGE_KEYS = ['council_head', 'council_adviser', 'ssc', 'saso', 'ssc_policy'];
const PROPOSAL_STAGE_LABELS = {
  council_head: 'College Council Head',
  council_adviser: 'College Council Adviser',
  ssc: 'Supreme Student Council reviewer',
  saso: 'SASO reviewer',
  ssc_policy: 'SSC review policy authority',
};

function userCanFillStageSlot(user, stage, organizationId, slot) {
  const memberships = user.memberships.filter((membership) => Number(membership.organization_id) === Number(organizationId));
  const hasActiveSscMembership = user.memberships.some((membership) =>
    membership.organization_code === 'SSC' &&
    membership.membership_status === 'active' &&
    membership.organization_status === 'active'
  );
  if (stage === 'council_head') {
    if (slot === 'primary') return memberships.some((membership) => membership.membership_role === 'president');
    return user.permissions.includes('organization.proposal_head_review') &&
      memberships.some((membership) => ['officer', 'president', 'vice_president'].includes(membership.membership_role));
  }
  if (stage === 'council_adviser') {
    if (slot === 'primary') return memberships.some((membership) => membership.membership_role === 'adviser');
    return user.permissions.includes('organization.proposal_adviser_review') &&
      memberships.some((membership) => ['adviser', 'officer', 'president', 'vice_president'].includes(membership.membership_role));
  }
  if (stage === 'ssc') {
    return user.permissions.includes('organization.proposal_ssc_stage_review') &&
      hasActiveSscMembership && user.governanceScopes.length > 0;
  }
  if (stage === 'ssc_policy') {
    return user.permissions.includes('organization.proposal_ssc_policy_review') &&
      hasActiveSscMembership;
  }
  return stage === 'saso' && user.permissions.includes('organization.proposal_saso_review');
}

async function showProposalStageAssignments(req, res, next) {
  try {
    const [organizations] = await pool.execute(
      `SELECT id, organization_code, name FROM organizations
       WHERE organization_status = 'active' AND organization_type IN ('college_council', 'campus_council')
       ORDER BY name`
    );
    const [sscRows] = await pool.execute(
      `SELECT id FROM organizations WHERE organization_code = 'SSC' AND organization_status = 'active' LIMIT 1`
    );
    const sscOrganizationId = sscRows[0] ? Number(sscRows[0].id) : 0;
    const [users] = await pool.execute(
      `SELECT id, first_name, last_name, email FROM users
       WHERE account_status = 'active' ORDER BY last_name, first_name`
    );
    const [membershipRows] = await pool.execute(
      `SELECT om.organization_id, om.user_id, om.membership_role,
              om.membership_status, o.organization_code, o.organization_status
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id AND o.organization_status = 'active'
       WHERE om.membership_status = 'active'`
    );
    const [roleRows] = await pool.execute(
      `SELECT ur.user_id, r.name FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id`
    );
    const [permissionRows] = await pool.execute(
      'SELECT user_id, permission_key FROM user_permissions'
    );
    const [scopeRows] = await pool.execute(
      `SELECT s.user_id, s.organization_id
       FROM ssc_governance_scopes s
       INNER JOIN organizations o ON o.id = s.organization_id AND o.organization_status = 'active'
       WHERE s.scope_status = 'active'`
    );
    const [assignmentRows] = await pool.execute('SELECT * FROM proposal_stage_assignments');
    const membershipByUser = new Map();
    for (const row of membershipRows) {
      if (!membershipByUser.has(Number(row.user_id))) membershipByUser.set(Number(row.user_id), []);
      membershipByUser.get(Number(row.user_id)).push(row);
    }
    const rolesByUser = new Map();
    for (const row of roleRows) {
      if (!rolesByUser.has(Number(row.user_id))) rolesByUser.set(Number(row.user_id), []);
      rolesByUser.get(Number(row.user_id)).push(row.name);
    }
    const permissionsByUser = new Map();
    for (const row of permissionRows) {
      if (!permissionsByUser.has(Number(row.user_id))) permissionsByUser.set(Number(row.user_id), []);
      permissionsByUser.get(Number(row.user_id)).push(row.permission_key);
    }
    const scopesByUser = new Map();
    for (const row of scopeRows) {
      if (!scopesByUser.has(Number(row.user_id))) scopesByUser.set(Number(row.user_id), []);
      scopesByUser.get(Number(row.user_id)).push(Number(row.organization_id));
    }
    const reviewerUsers = users.map((user) => ({
      ...user,
      memberships: membershipByUser.get(Number(user.id)) || [],
      roles: rolesByUser.get(Number(user.id)) || [],
      permissions: permissionsByUser.get(Number(user.id)) || [],
      governanceScopes: scopesByUser.get(Number(user.id)) || [],
      label: `${user.first_name} ${user.last_name} · ${user.email}`,
    }));
    const assignments = new Map(assignmentRows.map((row) => [row.assignment_scope, row]));
    const assignmentGroups = [
      { stage: 'ssc', organization: null, organizationId: sscOrganizationId, scope: 'global:ssc', label: 'SSC proposals and configured SSC reviews' },
      { stage: 'saso', organization: null, organizationId: sscOrganizationId, scope: 'global:saso', label: 'All proposals routed to SASO' },
      { stage: 'ssc_policy', organization: null, organizationId: sscOrganizationId, scope: 'global:ssc_policy', label: 'SSC review policy decisions requested by SASO' },
      ...organizations.flatMap((organization) => ['council_head', 'council_adviser'].map((stage) => ({
        stage,
        organization,
        organizationId: Number(organization.id),
        scope: `organization:${organization.id}:${stage}`,
        label: `${organization.name} · ${PROPOSAL_STAGE_LABELS[stage]}`,
      }))),
    ].map((group) => ({
      ...group,
      assignment: assignments.get(group.scope) || {},
      options: reviewerUsers.map((user) => ({
        ...user,
        primaryEligible: userCanFillStageSlot(user, group.stage, group.organizationId, 'primary'),
        alternateEligible: userCanFillStageSlot(user, group.stage, group.organizationId, 'alternate'),
      })).filter((user) => user.primaryEligible || user.alternateEligible),
    }));
    const [pendingRows] = await pool.execute(
      `SELECT p.id, p.organization_id, p.created_by, p.title, p.status, p.current_review_stage,
              o.name AS organization_name
       FROM event_proposals p
       INNER JOIN organizations o ON o.id = p.organization_id
       WHERE p.deleted_at IS NULL
         AND p.status IN ('pending_head_review', 'pending_adviser_review', 'pending_ssc_review', 'pending_saso_review', 'pending_policy_review')
       ORDER BY p.submitted_at ASC`
    );
    const unassignedProposals = [];
    for (const proposal of pendingRows) {
      const reviewer = await resolveStageReviewer(
        pool, proposal.current_review_stage, proposal.organization_id, proposal.created_by
      );
      if (!reviewer.userId) unassignedProposals.push(proposal);
    }
    return res.renderPage('admin/proposal-stage-assignments', {
      pageTitle: 'Proposal Reviewer Assignments',
      assignmentGroups,
      stageLabels: PROPOSAL_STAGE_LABELS,
      unassignedProposals,
    });
  } catch (error) {
    return next(error);
  }
}

async function saveProposalStageAssignment(req, res, next) {
  const destination = '/admin/proposal-reviewers';
  try {
    const stage = typeof req.body.stageKey === 'string' ? req.body.stageKey : '';
    const organizationId = req.body.organizationId ? Number(req.body.organizationId) : null;
    if (!PROPOSAL_STAGE_KEYS.includes(stage) ||
      (['council_head', 'council_adviser'].includes(stage) &&
        (!Number.isSafeInteger(organizationId) || organizationId <= 0)) ||
      (!['council_head', 'council_adviser'].includes(stage) && organizationId !== null)) {
      setFlash(req, 'error', 'Choose a valid proposal reviewer stage and organization scope.');
      return res.redirect(destination);
    }
    const scope = assignmentScope(stage, organizationId);
    const [organizationRows] = await pool.execute(
      `SELECT id FROM organizations
       WHERE id = ? AND organization_status = 'active'
         AND organization_type IN ('college_council', 'campus_council') LIMIT 1`,
      [organizationId || 0]
    );
    let eligibilityOrganizationId = organizationId;
    if (['council_head', 'council_adviser'].includes(stage) && !organizationRows.length) {
      setFlash(req, 'error', 'Reviewer assignments are limited to active college or campus councils.');
      return res.redirect(destination);
    }
    if (stage === 'ssc' || stage === 'saso' || stage === 'ssc_policy') {
      const [sscRows] = await pool.execute(
        `SELECT id FROM organizations WHERE organization_code = 'SSC' AND organization_status = 'active' LIMIT 1`
      );
      if (!sscRows.length) throw new Error('The active Supreme Student Council organization is not configured.');
      eligibilityOrganizationId = Number(sscRows[0].id);
    }
    const parseOptionalUserId = (value) => {
      if (!value) return null;
      const id = Number(value);
      return Number.isSafeInteger(id) && id > 0 ? id : undefined;
    };
    const primaryUserId = parseOptionalUserId(req.body.primaryUserId);
    const alternateUserId = parseOptionalUserId(req.body.alternateUserId);
    if (primaryUserId === undefined || alternateUserId === undefined ||
      (primaryUserId && alternateUserId && primaryUserId === alternateUserId)) {
      setFlash(req, 'error', 'Choose distinct valid primary and alternate reviewers.');
      return res.redirect(destination);
    }
    if (primaryUserId && !(await isEligibleReviewer(pool, primaryUserId, stage, eligibilityOrganizationId, 'primary', 0))) {
      setFlash(req, 'error', `The selected primary reviewer is not eligible for ${PROPOSAL_STAGE_LABELS[stage]}.`);
      return res.redirect(destination);
    }
    if (alternateUserId && !(await isEligibleReviewer(pool, alternateUserId, stage, eligibilityOrganizationId, 'alternate', 0))) {
      setFlash(req, 'error', `The selected alternate reviewer lacks the required active role or explicit permission for ${PROPOSAL_STAGE_LABELS[stage]}.`);
      return res.redirect(destination);
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [oldRows] = await connection.execute(
        'SELECT primary_user_id, alternate_user_id FROM proposal_stage_assignments WHERE assignment_scope = ? FOR UPDATE',
        [scope]
      );
      await connection.execute(
        `INSERT INTO proposal_stage_assignments
         (assignment_scope, organization_id, stage_key, primary_user_id, alternate_user_id, updated_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE primary_user_id = VALUES(primary_user_id),
           alternate_user_id = VALUES(alternate_user_id), updated_by = VALUES(updated_by)`,
        [scope, organizationId, stage, primaryUserId, alternateUserId, req.currentUser.id]
      );
      const predicates = [
        'p.current_review_stage = ?',
        "p.status IN ('pending_head_review', 'pending_adviser_review', 'pending_ssc_review', 'pending_saso_review', 'pending_policy_review')",
      ];
      const params = [stage];
      if (organizationId) {
        predicates.push('p.organization_id = ?');
        params.push(organizationId);
      }
      const [pending] = await connection.execute(
        `SELECT p.id, p.organization_id, p.created_by, p.title, p.status
         FROM event_proposals p
         WHERE p.deleted_at IS NULL AND ${predicates.join(' AND ')}
         FOR UPDATE`,
        params
      );
      const oldAssignment = oldRows[0] || {};
      for (const proposal of pending) {
        const changeDescription = `Reviewer assignment changed by System Administrator (primary ${oldAssignment.primary_user_id || 'none'} → ${primaryUserId || 'none'}; alternate ${oldAssignment.alternate_user_id || 'none'} → ${alternateUserId || 'none'}).`;
        await connection.execute(
          `INSERT INTO proposal_review_history
           (proposal_id, organization_id, actor_user_id, action, stage_key, actor_role, comment, previous_status, new_status)
           VALUES (?, ?, ?, 'reviewer_reassigned', ?, 'system_admin', ?, ?, ?)`,
          [proposal.id, proposal.organization_id, req.currentUser.id, stage, changeDescription, proposal.status, proposal.status]
        );
        const reviewer = await resolveStageReviewer(connection, stage, proposal.organization_id, proposal.created_by);
        if (reviewer.userId) {
          await createNotification({
            userId: reviewer.userId,
            type: 'proposal_reviewer_reassigned',
            title: 'Proposal review assigned to you',
            message: `"${proposal.title}" is waiting for your ${PROPOSAL_STAGE_LABELS[stage]} review.`,
            targetType: 'organization',
            targetId: proposal.organization_id,
            destinationPath: `/proposal-review/${proposal.id}`,
            connection,
          });
        }
        await createNotification({
          userId: proposal.created_by,
          type: 'proposal_reviewer_reassigned',
          title: 'Proposal reviewer assignment updated',
          message: `The reviewer assignment for "${proposal.title}" was updated.`,
          targetType: 'organization',
          targetId: proposal.organization_id,
          destinationPath: `/organizations/${proposal.organization_id}/proposals/${proposal.id}`,
          connection,
        });
      }
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.proposal_reviewer_assignment.updated',
        targetType: 'proposal_stage_assignment',
        targetId: scope,
        details: { scope, stage, organizationId, primaryUserId, alternateUserId },
        ipAddress: req.ip,
        connection,
      });
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    setFlash(req, 'success', `Reviewer assignment saved for ${PROPOSAL_STAGE_LABELS[stage]}.`);
    return res.redirect(destination);
  } catch (error) {
    return next(error);
  }
}

async function listUsers(req, res, next) {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const roleFilter = typeof req.query.role === 'string' ? req.query.role.trim() : '';
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';

    let sql = `
      SELECT u.id, u.first_name, u.last_name, u.username, u.email, u.account_status, u.created_at,
             GROUP_CONCAT(DISTINCT r.name ORDER BY r.name SEPARATOR ', ') AS role_names,
             GROUP_CONCAT(DISTINCT CASE WHEN om.position_title IS NOT NULL
               THEN CONCAT(o.organization_code, ': ', om.position_title) END
               ORDER BY CASE WHEN om.position_title IS NOT NULL
                 THEN CONCAT(o.organization_code, ': ', om.position_title) END SEPARATOR ' | ') AS position_titles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
        AND r.name IN ('student', 'organization_member', 'system_admin')
        AND (
          r.name <> 'organization_member'
          OR EXISTS (
            SELECT 1 FROM organization_members active_om
            INNER JOIN organizations active_o ON active_o.id = active_om.organization_id
            WHERE active_om.user_id = u.id
              AND active_om.membership_status = 'active'
              AND active_o.organization_status = 'active'
          )
        )
      LEFT JOIN organization_members om ON om.user_id = u.id
      LEFT JOIN organizations o ON o.id = om.organization_id
      WHERE 1 = 1
    `;
    const params = [];

    if (search) {
      sql += ' AND (u.email LIKE ? OR u.username LIKE ? OR CONCAT(u.first_name, " ", u.last_name) LIKE ? OR u.student_id LIKE ?)';
      const likeSearch = `%${search}%`;
      params.push(likeSearch, likeSearch, likeSearch, likeSearch);
    }

    if (roleFilter) {
      sql += ' AND r.name = ?';
      params.push(roleFilter);
    }

    if (statusFilter) {
      sql += ' AND u.account_status = ?';
      params.push(statusFilter);
    }

    sql += ' GROUP BY u.id, u.first_name, u.last_name, u.username, u.email, u.account_status, u.created_at ORDER BY u.created_at DESC';

    const [rows] = await pool.execute(sql, params);
    const [roleRows] = await pool.execute('SELECT name FROM roles ORDER BY name');

    res.renderPage('admin/users', {
      pageTitle: 'User Management',
      extraStyles: ['/css/organization.css'],
      extraScripts: ['/js/admin-user-delete.js'],
      users: rows,
      roleOptions: roleRows,
      filters: { search, role: roleFilter, status: statusFilter },
      accountStatuses: VALID_ACCOUNT_STATUSES,
      canViewUserAdministration: hasPermission(req, 'system.user_manage') || hasPermission(req, 'system.permission_manage'),
      canManageUsers: hasPermission(req, 'system.user_manage'),
    });
  } catch (err) {
    next(err);
  }
}

async function showUser(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const user = await getUserFull(userId);
    if (!user) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'User Not Found' });
    }

    const [orgRows] = await pool.execute('SELECT id, organization_code, name FROM organizations ORDER BY name');
    const collegeDepartmentRows = await listCollegeDepartments();
    const [councilAffiliations] = await pool.execute(
      `SELECT DISTINCT o.id
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.user_id = ?
         AND om.membership_status = 'active'
         AND o.organization_status = 'active'
         AND o.organization_type = 'college_council'`,
      [userId]
    );
    const roles = await getRoleList();
    const [permissionRows] = await pool.execute('SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key', [userId]);

    res.renderPage('admin/user-detail', {
      pageTitle: `${user.email} | User Detail`,
      extraScripts: ['/js/admin-user-delete.js'],
      user,
      accountStatuses: VALID_ACCOUNT_STATUSES,
      collegeDepartments: collegeDepartmentRows,
      hasAmbiguousCollegeDepartment: councilAffiliations.length > 1,
      allRoles: roles,
      allOrganizations: orgRows,
      allPermissions: GLOBAL_PERMISSION_KEYS,
      permissionDetails: PERMISSION_DETAILS,
      userPermissions: permissionRows.map((row) => row.permission_key),
      canManageUsers: hasPermission(req, 'system.user_manage'),
      canManagePermissions: hasPermission(req, 'system.permission_manage'),
    });
  } catch (err) {
    next(err);
  }
}

async function updateUserCollegeDepartment(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = parsePositiveInteger(req.params.userId);
    const collegeDepartmentId = parsePositiveInteger(req.body.collegeDepartmentId);
    if (!userId || !collegeDepartmentId) {
      setFlash(req, 'error', 'Select a valid College Department.');
      return res.redirect(`/admin/users/${req.params.userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [departmentRows] = await connection.execute(
      `SELECT id FROM organizations
       WHERE id = ? AND organization_type = 'college_council' AND organization_status = 'active'
       FOR UPDATE`,
      [collegeDepartmentId]
    );
    if (!departmentRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'The selected College Department does not exist or is inactive.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const [userRows] = await connection.execute(
      'SELECT id, college_department_id FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!userRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }

    await connection.execute(
      'UPDATE users SET college_department_id = ? WHERE id = ?',
      [collegeDepartmentId, userId]
    );
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.college_department.update',
      targetType: 'user',
      targetId: userId,
      details: {
        previousCollegeDepartmentId: userRows[0].college_department_id,
        collegeDepartmentId,
      },
      ipAddress: req.ip,
      connection,
    });

    await connection.commit();
    transactionStarted = false;
    setFlash(req, 'success', 'College Department updated successfully.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (error) {
    if (transactionStarted && connection) {
      await connection.rollback();
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
}

async function deleteUser(req, res, next) {
  let connection;
  let transactionStarted = false;
  let deletionUserId = null;
  try {
    const userId = parsePositiveInteger(req.params.userId);
    deletionUserId = userId;
    if (!userId) {
      return respondToUserDeletion(req, res, {
        status: 400,
        type: 'error',
        message: 'Choose a valid user account.',
      });
    }
    if (userId === Number(req.currentUser.id)) {
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot delete your own account from the admin console.',
      });
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [lockedRows] = await connection.execute(
      'SELECT id, email, account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!lockedRows.length) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 404,
        type: 'error',
        message: 'User not found.',
      });
    }

    const [targetRoleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? FOR UPDATE`,
      [userId]
    );
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);
    const roleNames = targetRoleRows.map((row) => row.name);
    const account = lockedRows[0];
    const bootstrapAdminEmail = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
    if (
      bootstrapAdminEmail &&
      String(account.email).toLowerCase() === bootstrapAdminEmail
    ) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'The configured bootstrap System Administrator account is protected and cannot be deleted here.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

    const hasSystemAdminRole = roleNames.includes('system_admin');
    if (hasSystemAdminRole) {
      const [adminRows] = await connection.execute(
        `SELECT u.id
         FROM users u
         INNER JOIN user_roles ur ON ur.user_id = u.id
         INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
         ORDER BY u.id
         FOR UPDATE`
      );
      if (adminRows.length <= 1) {
        await connection.rollback();
        transactionStarted = false;
        return respondToUserDeletion(req, res, {
          status: 409,
          type: 'error',
          message: 'You cannot delete the last remaining System Administrator.',
          redirectUrl: `/admin/users/${userId}`,
        });
      }
    }

    const wasAccessManager = account.account_status === 'active' &&
      hasSystemAdminRole &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    if (wasAccessManager && !(await hasOtherActivePermissionManagingAdministrator(connection, userId))) {
      await connection.rollback();
      transactionStarted = false;
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'You cannot delete the last active System Administrator with system.permission_manage.',
        redirectUrl: `/admin/users/${userId}`,
      });
    }

    const [profilePhotoRows] = await connection.execute(
      'SELECT profile_photo_path FROM users WHERE id = ?',
      [userId]
    );

    await connection.execute(
      `DELETE FROM sessions
       WHERE CASE
         WHEN JSON_VALID(data) THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.userId')) = ?
         ELSE 0
       END`,
      [String(userId)]
    );
    await connection.execute('UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id = ?', [userId]);
    await connection.execute('UPDATE event_review_history SET actor_user_id = NULL WHERE actor_user_id = ?', [userId]);
    await connection.execute('UPDATE proposal_review_history SET actor_user_id = NULL WHERE actor_user_id = ?', [userId]);
    await connection.execute('UPDATE events SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE event_proposals SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE organization_documents SET uploaded_by = NULL WHERE uploaded_by = ?', [userId]);
    await connection.execute('UPDATE organization_tasks SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE organization_meeting_minutes SET created_by = NULL WHERE created_by = ?', [userId]);
    await connection.execute('UPDATE proposal_category_workflows SET updated_by = NULL WHERE updated_by = ?', [userId]);
    await connection.execute('UPDATE proposal_category_ssc_scopes SET updated_by = NULL WHERE updated_by = ?', [userId]);
    await connection.execute('UPDATE proposal_stage_assignments SET primary_user_id = NULL WHERE primary_user_id = ?', [userId]);
    await connection.execute('UPDATE proposal_stage_assignments SET alternate_user_id = NULL WHERE alternate_user_id = ?', [userId]);
    await connection.execute('UPDATE proposal_stage_assignments SET updated_by = NULL WHERE updated_by = ?', [userId]);
    await connection.execute('UPDATE proposal_compliance_items SET submitted_by = NULL WHERE submitted_by = ?', [userId]);
    await connection.execute('UPDATE proposal_compliance_items SET reviewed_by = NULL WHERE reviewed_by = ?', [userId]);
    await connection.execute('UPDATE event_approved_proposal_documents SET linked_by = NULL WHERE linked_by = ?', [userId]);
    await connection.execute(
      `UPDATE membership_applications
       SET status = 'withdrawn', review_note = 'Applicant account deleted'
       WHERE user_id = ? AND status = 'pending'`,
      [userId]
    );
    await connection.execute('UPDATE membership_applications SET reviewed_by = NULL WHERE reviewed_by = ?', [userId]);
    await connection.execute('UPDATE event_attendance SET verified_by = NULL WHERE verified_by = ?', [userId]);
    await connection.execute('DELETE FROM event_registrations WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE event_attendance SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE membership_applications SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE organization_year_members SET user_id = NULL WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM notifications WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM organization_members WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM ssc_governance_scopes WHERE user_id = ?', [userId]);
    await connection.execute('UPDATE user_roles SET assigned_by = NULL WHERE assigned_by = ?', [userId]);
    await connection.execute('UPDATE user_permissions SET granted_by = NULL WHERE granted_by = ?', [userId]);
    await connection.execute('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    const [deleteResult] = await connection.execute('DELETE FROM users WHERE id = ?', [userId]);
    if (Number(deleteResult.affectedRows) !== 1) {
      throw Object.assign(new Error('The selected user account was not deleted.'), {
        code: 'ADMIN_USER_DELETE_NOT_APPLIED',
      });
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.deleted',
      targetType: 'user',
      targetId: userId,
      details: { deletedUserId: userId },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (profilePhotoRows?.[0]?.profile_photo_path) {
      try {
        await removeProfilePhoto(profilePhotoRows[0].profile_photo_path);
      } catch (cleanupError) {
        console.error('[admin] Deleted account profile photo could not be removed.', cleanupError);
      }
    }

    setFlash(req, 'success', 'User deleted successfully.');
    if (isAjaxRequest(req)) {
      return respondToUserDeletion(req, res, {
        message: 'User deleted successfully.',
        redirectUrl: '/admin/users',
      });
    }
    return res.redirect('/admin/users');
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'User deletion failed and its transaction could not be rolled back.'));
      }
    }
    if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_NO_REFERENCED_ROW_2') {
      console.error('[admin] Account deletion was blocked by a foreign-key constraint.', {
        userId: deletionUserId,
        code: err.code,
      });
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'This account is still referenced by records that cannot be safely removed. No changes were committed.',
      });
    }
    if (err.code === 'ADMIN_USER_DELETE_NOT_APPLIED') {
      return respondToUserDeletion(req, res, {
        status: 409,
        type: 'error',
        message: 'The account was not deleted because it no longer exists. Refresh the user list and try again.',
      });
    }
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR' || err.code === 'ER_BAD_NULL_ERROR') {
      console.error('[admin] Account deletion requires a database migration.', {
        userId: deletionUserId,
        code: err.code,
      });
      return respondToUserDeletion(req, res, {
        status: 503,
        type: 'error',
        message: 'User deletion is unavailable because the database schema is missing a required migration. Contact the database administrator.',
      });
    }
    return next(err);
  } finally {
    if (connection) {
      connection.release();
    }
  }
}

async function updateUserStatus(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const { status } = req.body;
    if (!VALID_ACCOUNT_STATUSES.includes(status)) {
      setFlash(req, 'error', 'Invalid account status.');
      return res.redirect(`/admin/users/${userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }
    const [roleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const roleNames = roleRows.map((row) => row.name);
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);

    const [activeAdminRows] = await connection.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
       WHERE u.account_status = 'active'
       ORDER BY u.id
       FOR UPDATE`
    );
    if (
      status !== 'active' &&
      roleNames.includes('system_admin') &&
      activeAdminRows.length === 1 &&
      Number(activeAdminRows[0].id) === userId
    ) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'You cannot deactivate the last active system administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const wasAccessManager = targetRows[0].account_status === 'active' &&
      roleNames.includes('system_admin') &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: status,
      roleNames,
      permissionKeys,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep at least one active System Administrator with system.permission_manage.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute('UPDATE users SET account_status = ? WHERE id = ?', [status, userId]);
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.status_updated',
      targetType: 'user',
      targetId: userId,
      details: { newStatus: status },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (Number(req.currentUser.id) === userId && status !== 'active') {
      req.session.destroy(() => res.redirect(`/login?account=${encodeURIComponent(status)}`));
      return;
    }

    setFlash(req, 'success', `Account status updated to ${status}.`);
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Account status update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function updateUserRole(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const incoming = Array.isArray(req.body.roles) ? req.body.roles : (req.body.role ? [req.body.role] : []);
    if (!incoming.length || incoming.some((role) => typeof role !== 'string' || !SYSTEM_ROLE_NAMES.includes(role)) ||
        new Set(incoming).size !== incoming.length) {
      setFlash(req, 'error', 'Select valid system roles without duplicates.');
      return res.redirect(`/admin/users/${userId}`);
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }

    const [allRoles] = await connection.execute('SELECT id, name FROM roles WHERE name IN (?)', [incoming]);
    if (allRoles.length !== incoming.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'One or more selected roles do not exist.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const selectedRoleNames = allRoles.map((role) => role.name);
    const [activeMembershipRows] = await connection.execute(
      `SELECT 1
       FROM organization_members om
       INNER JOIN organizations o ON o.id = om.organization_id
       WHERE om.user_id = ? AND om.membership_status = 'active'
         AND o.organization_status = 'active'
       LIMIT 1 FOR UPDATE`,
      [userId]
    );
    if (Boolean(activeMembershipRows.length) !== selectedRoleNames.includes('organization_member')) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(
        req,
        'error',
        activeMembershipRows.length
          ? 'Organization Member is assigned automatically while an active organization membership exists.'
          : 'Organization Member can only be assigned to a user with an active organization membership.'
      );
      return res.redirect(`/admin/users/${userId}`);
    }
    const [currentRoleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const currentRoleNames = currentRoleRows.map((row) => row.name);
    const permissionKeys = await fetchUserPermissionKeys(userId, connection);
    const [activeAdminRows] = await connection.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
       WHERE u.account_status = 'active'
       ORDER BY u.id
       FOR UPDATE`
    );

    if (targetRows[0].account_status === 'active' &&
        currentRoleNames.includes('system_admin') &&
        !selectedRoleNames.includes('system_admin') &&
        activeAdminRows.length === 1 &&
        Number(activeAdminRows[0].id) === userId) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'You cannot remove the last system administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const wasAccessManager = targetRows[0].account_status === 'active' &&
      currentRoleNames.includes('system_admin') &&
      permissionKeys.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: targetRows[0].account_status,
      roleNames: selectedRoleNames,
      permissionKeys,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep at least one active System Administrator with system.permission_manage.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    const roleAssignments = allRoles.map((role) => [userId, role.id]);
    if (roleAssignments.length) {
      await connection.execute(
        'INSERT INTO user_roles (user_id, role_id) VALUES ?',
        [roleAssignments]
      );
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.role_updated',
      targetType: 'user',
      targetId: userId,
      details: { roles: selectedRoleNames },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    if (Number(req.currentUser.id) === userId && !selectedRoleNames.includes('system_admin')) {
      req.session.destroy(() => res.redirect('/login?role_change=applied'));
      return;
    }

    setFlash(req, 'success', 'System roles updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Role update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function updateUserPermissions(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const userId = Number(req.params.userId);
    const selectedPermissions = Array.isArray(req.body.permissions) ? req.body.permissions : (req.body.permissions ? [req.body.permissions] : []);
    if (selectedPermissions.some((permissionName) =>
      typeof permissionName !== 'string' || !GLOBAL_PERMISSION_KEYS.includes(permissionName)
    )) {
      setFlash(req, 'error', 'One or more selected permissions are not supported.');
      return res.redirect(`/admin/users/${userId}`);
    }
    const valid = [...new Set(selectedPermissions)];

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [targetRows] = await connection.execute(
      'SELECT account_status FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!targetRows.length) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'User not found.');
      return res.redirect('/admin/users');
    }
    const [currentRoles] = await connection.execute(
      `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ?`,
      [userId]
    );
    const roleNames = currentRoles.map((row) => row.name);
    const currentPermissions = await fetchUserPermissionKeys(userId, connection);
    const wasAccessManager = targetRows[0].account_status === 'active' &&
      roleNames.includes('system_admin') &&
      currentPermissions.includes(SYSTEM_ADMIN_PERMISSION);
    const retainsAccess = await preservesActiveAdministratorAccess(connection, {
      userId,
      wasAccessManager,
      accountStatus: targetRows[0].account_status,
      roleNames,
      permissionKeys: valid,
    });
    if (!retainsAccess) {
      await connection.rollback();
      transactionStarted = false;
      setFlash(req, 'error', 'Keep system.permission_manage assigned to at least one active System Administrator.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await connection.execute('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
    if (valid.length) {
      const values = valid.map(() => '(?, ?, ?, CURRENT_TIMESTAMP)').join(', ');
      const params = valid.flatMap((permissionName) => [userId, permissionName, req.currentUser.id]);
      await connection.execute(`INSERT INTO user_permissions (user_id, permission_key, granted_by, granted_at) VALUES ${values}`, params);
    }

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.user.permissions_updated',
      targetType: 'user',
      targetId: userId,
      details: { permissions: valid },
      connection,
    });
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'User permissions updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    if (connection && transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        return next(new AggregateError([err, rollbackError], 'Permission update failed and its transaction could not be rolled back.'));
      }
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function addUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const orgId = parsePositiveInteger(req.body.organizationId);
    const role = typeof req.body.role === 'string' ? req.body.role.trim() : '';
    const status = typeof req.body.status === 'string' ? req.body.status.trim() : 'active';

    if (!orgId || !VALID_MEMBERSHIP_ROLES.includes(role)) {
      setFlash(req, 'error', 'Select a valid organization and membership role.');
      return res.redirect(`/admin/users/${userId}`);
    }

    const [userRows] = await pool.execute('SELECT id FROM users WHERE id = ? LIMIT 1', [userId]);
    const [organizationRows] = await pool.execute('SELECT id FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!userRows.length || !organizationRows.length) {
      setFlash(req, 'error', 'Select an existing user and organization.');
      return res.redirect(`/admin/users/${userId}`);
    }

    if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
      setFlash(req, 'error', 'Invalid membership status.');
      return res.redirect(`/admin/users/${userId}`);
    }

    await withMembershipRoleSync(async (connection) => {
      await connection.execute(
        `INSERT INTO organization_members (organization_id, user_id, membership_role, membership_status, joined_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE membership_role = VALUES(membership_role), membership_status = VALUES(membership_status)`,
        [orgId, userId, role, status]
      );
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.added',
        targetType: 'membership',
        details: { userId, organizationId: orgId, role, status },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership added.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function updateUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const membershipId = Number(req.params.membershipId);
    const { role, status } = req.body;
    const updates = [];
    const params = [];

    if (role) {
      if (!VALID_MEMBERSHIP_ROLES.includes(role)) {
        setFlash(req, 'error', 'Invalid membership role.');
        return res.redirect(`/admin/users/${userId}`);
      }
      updates.push('membership_role = ?');
      params.push(role);
    }

    if (status) {
      if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
        setFlash(req, 'error', 'Invalid membership status.');
        return res.redirect(`/admin/users/${userId}`);
      }
      updates.push('membership_status = ?');
      params.push(status);
    }

    if (!updates.length) {
      setFlash(req, 'error', 'No membership fields were updated.');
      return res.redirect(`/admin/users/${userId}`);
    }

    params.push(membershipId, userId);
    const sql = `UPDATE organization_members SET ${updates.join(', ')} WHERE id = ? AND user_id = ?`;
    await withMembershipRoleSync(async (connection) => {
      await connection.execute(sql, params);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.updated',
        targetType: 'membership',
        details: { userId, membershipId, role, status },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership updated.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function removeUserMembership(req, res, next) {
  try {
    const userId = Number(req.params.userId);
    const membershipId = Number(req.params.membershipId);
    await withMembershipRoleSync(async (connection) => {
      await connection.execute('DELETE FROM organization_members WHERE id = ? AND user_id = ?', [membershipId, userId]);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.removed',
        targetType: 'membership',
        details: { userId, membershipId },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Membership removed.');
    return res.redirect(`/admin/users/${userId}`);
  } catch (err) {
    return next(err);
  }
}

async function listOrganizations(req, res, next) {
  try {
    const [rows] = await pool.execute('SELECT id, organization_code, name, organization_type, organization_status FROM organizations ORDER BY name');
    res.renderPage('admin/organizations', {
      pageTitle: 'Organization Management',
      organizations: rows,
      canManageOrganizations: hasPermission(req, 'system.organization_manage'),
    });
  } catch (err) {
    next(err);
  }
}

function showCreateOrganizationForm(req, res) {
  res.renderPage('admin/organization-create', {
    pageTitle: 'Create Organization',
    organizationTypes: ['central_office', 'college_council', 'campus_council'],
  });
}

async function createOrganization(req, res, next) {
  try {
    const code = typeof req.body.code === 'string' ? req.body.code.trim() : '';
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body.description === 'string' ? req.body.description.trim() : '';
    const type = typeof req.body.type === 'string' ? req.body.type.trim() : 'college_council';
    const status = typeof req.body.status === 'string' ? req.body.status.trim() : 'active';

    if (!code || code.length > 50 || !name || name.length > 255 ||
        description.length > 65535 ||
        !VALID_ORGANIZATION_TYPES.includes(type) ||
        !VALID_ORGANIZATION_STATUSES.includes(status)) {
      setFlash(req, 'error', 'Provide a valid organization code, name, type, and status.');
      return res.redirect('/admin/organizations/create');
    }

    const [existing] = await pool.execute('SELECT id FROM organizations WHERE organization_code = ? LIMIT 1', [code]);
    if (existing.length) {
      setFlash(req, 'error', 'An organization with that code already exists.');
      return res.redirect('/admin/organizations/create');
    }

    await pool.execute(
      'INSERT INTO organizations (organization_code, name, description, organization_type, organization_status) VALUES (?, ?, ?, ?, ?)',
      [code, name, description || '', type, status]
    );

    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.organization.created',
      targetType: 'organization',
      details: { code, name, type, status },
    });

    setFlash(req, 'success', 'Organization created.');
    return res.redirect('/admin/organizations');
  } catch (err) {
    return next(err);
  }
}

async function showOrganization(req, res, next) {
  try {
    const orgId = Number(req.params.orgId);
    const [orgRows] = await pool.execute('SELECT * FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    const organization = orgRows[0];
    if (!organization) {
      return res.status(404).renderPage('pages/404', { pageTitle: 'Organization Not Found' });
    }

    const [members] = await pool.execute(
      `SELECT om.id AS membership_id, u.id AS user_id, CONCAT(u.first_name, ' ', u.last_name) AS full_name, u.email, om.membership_role, om.position_title, om.membership_status
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? ORDER BY u.last_name, u.first_name`,
      [orgId]
    );

    res.renderPage('admin/organization-detail', {
      pageTitle: `${organization.name} | Details`,
      organization,
      members,
      membershipRoles: VALID_MEMBERSHIP_ROLES,
      canManageBranding: true,
      brandingAction: `/admin/organizations/${orgId}/branding`,
      extraStyles: ['/css/organization.css'],
    });
  } catch (err) {
    next(err);
  }
}

async function addMembership(req, res, next) {
  try {
    const orgId = Number(req.params.orgId);
    const userId = parsePositiveInteger(req.body.userId);
    const normalizedRole = typeof req.body.role === 'string' ? req.body.role.trim() : '';
    const normalizedStatus = typeof req.body.status === 'string' ? req.body.status.trim() : 'active';

    if (!userId || !VALID_MEMBERSHIP_ROLES.includes(normalizedRole)) {
      setFlash(req, 'error', 'Select a valid user and membership role.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [userRows] = await pool.execute('SELECT id FROM users WHERE id = ? LIMIT 1', [userId]);
    const [organizationRows] = await pool.execute('SELECT id FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!userRows.length || !organizationRows.length) {
      setFlash(req, 'error', 'Select an existing user and organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    if (!['active', 'pending', 'inactive', 'rejected'].includes(normalizedStatus)) {
      setFlash(req, 'error', 'Invalid membership status.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    await withMembershipRoleSync(async (connection) => {
      await connection.execute(
        `INSERT INTO organization_members (organization_id, user_id, membership_role, membership_status, joined_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE membership_role = VALUES(membership_role), membership_status = VALUES(membership_status)`,
        [orgId, userId, normalizedRole, normalizedStatus]
      );
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.added',
        targetType: 'membership',
        details: { organizationId: orgId, userId, role: normalizedRole, status: normalizedStatus },
        connection,
      });
      return userId;
    });

    setFlash(req, 'success', 'Organization membership updated.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    return next(err);
  }
}

async function updateMembership(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const orgId = Number(req.params.orgId);
    const membershipId = Number(req.params.membershipId);
    const role = (req.body.role || '').trim();
    const status = (req.body.status || '').trim();
    const updates = [];
    const params = [];

    if (role) {
      if (!VALID_MEMBERSHIP_ROLES.includes(role)) {
        setFlash(req, 'error', 'Invalid membership role.');
        return res.redirect(`/admin/organizations/${orgId}`);
      }
      updates.push('membership_role = ?');
      params.push(role);
    }

    if (status) {
      if (!['active', 'pending', 'inactive', 'rejected'].includes(status)) {
        setFlash(req, 'error', 'Invalid membership status.');
        return res.redirect(`/admin/organizations/${orgId}`);
      }
      updates.push('membership_status = ?');
      params.push(status);
    }

    if (!updates.length) {
      setFlash(req, 'error', 'No membership updates were supplied.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    params.push(membershipId, orgId);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const [membershipRows] = await connection.execute(
      'SELECT user_id FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE',
      [membershipId, orgId]
    );
    if (membershipRows.length) {
      await connection.execute(
        `UPDATE organization_members SET ${updates.join(', ')} WHERE id = ? AND organization_id = ?`,
        params
      );
      await syncOrganizationMemberRole(connection, membershipRows[0].user_id);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.updated',
        targetType: 'membership',
        details: { organizationId: orgId, membershipId, role, status },
        connection,
      });
    }
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Membership updated.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    if (transactionStarted && connection) await connection.rollback();
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function removeMembership(req, res, next) {
  let connection;
  let transactionStarted = false;
  try {
    const orgId = Number(req.params.orgId);
    const membershipId = Number(req.params.membershipId);
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const [membershipRows] = await connection.execute(
      'SELECT user_id FROM organization_members WHERE id = ? AND organization_id = ? FOR UPDATE',
      [membershipId, orgId]
    );
    if (membershipRows.length) {
      await connection.execute('DELETE FROM organization_members WHERE id = ? AND organization_id = ?', [membershipId, orgId]);
      await syncOrganizationMemberRole(connection, membershipRows[0].user_id);
      await logAuditEvent({
        actorUserId: req.currentUser.id,
        action: 'admin.membership.removed',
        targetType: 'membership',
        details: { organizationId: orgId, membershipId },
        connection,
      });
    }
    await connection.commit();
    transactionStarted = false;

    setFlash(req, 'success', 'Membership removed.');
    return res.redirect(`/admin/organizations/${orgId}`);
  } catch (err) {
    if (transactionStarted && connection) {
      await connection.rollback();
      transactionStarted = false;
    }
    return next(err);
  } finally {
    if (connection) connection.release();
  }
}

async function deleteOrganization(req, res, next) {
  let orgId;
  try {
    orgId = Number(req.params.orgId);
    const [orgRows] = await pool.execute('SELECT id, name FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!orgRows.length) {
      setFlash(req, 'error', 'Organization not found.');
      return res.redirect('/admin/organizations');
    }

    const [memberRows] = await pool.execute('SELECT id FROM organization_members WHERE organization_id = ? LIMIT 1', [orgId]);
    if (memberRows.length) {
      setFlash(req, 'error', 'Remove all organization memberships before deleting the organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    const [departmentUsers] = await pool.execute(
      'SELECT id FROM users WHERE college_department_id = ? LIMIT 1',
      [orgId]
    );
    if (departmentUsers.length) {
      setFlash(req, 'error', 'Reassign users to another College Department before deleting this organization.');
      return res.redirect(`/admin/organizations/${orgId}`);
    }

    await pool.execute('DELETE FROM organizations WHERE id = ?', [orgId]);
    await logAuditEvent({
      actorUserId: req.currentUser.id,
      action: 'admin.organization.deleted',
      targetType: 'organization',
      targetId: orgId,
      details: { organizationId: orgId, name: orgRows[0].name },
    });

    setFlash(req, 'success', 'Organization deleted successfully.');
    return res.redirect('/admin/organizations');
  } catch (err) {
    if (err.code === 'ER_ROW_IS_REFERENCED_2') {
      setFlash(req, 'error', 'This organization is still referenced by user or historical records and cannot be deleted.');
      return res.redirect(orgId ? `/admin/organizations/${orgId}` : '/admin/organizations');
    }
    return next(err);
  }
}

module.exports = {
  showDashboard,
  listUsers,
  showUser,
  updateUserCollegeDepartment,
  deleteUser,
  updateUserStatus,
  updateUserRole,
  updateUserPermissions,
  addUserMembership,
  updateUserMembership,
  removeUserMembership,
  listOrganizations,
  showCreateOrganizationForm,
  createOrganization,
  showOrganization,
  deleteOrganization,
  addMembership,
  updateMembership,
  removeMembership,
};

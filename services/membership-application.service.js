const { pool } = require('../config/database');
const { logAuditEvent } = require('./audit.service');
const { createNotification } = require('./notification.service');
const { listCollegeDepartments } = require('./college-department.service');

class ApplicationError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'ApplicationError';
    this.statusCode = statusCode;
  }
}

/**
 * Submits a membership application for a student to join an active organization.
 */
async function submitApplication(orgId, userId, message = '', { ipAddress = null } = {}) {
  const safeOrgId = parseInt(orgId, 10);
  if (!Number.isInteger(safeOrgId) || safeOrgId <= 0) {
    throw new ApplicationError('Invalid organization identifier.', 400);
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    // 1. Verify organization exists and is active
    const [orgRows] = await connection.execute(
      `SELECT id, name, join_eligibility, join_department_id,
              organization_status, membership_applications_open
       FROM organizations WHERE id = ? FOR UPDATE`,
      [safeOrgId]
    );

    if (orgRows.length === 0 || orgRows[0].organization_status !== 'active') {
      throw new ApplicationError('Organization not found or is not currently accepting applications.', 404);
    }

    const org = orgRows[0];
    const [userRows] = await connection.execute(
      'SELECT college_department_id FROM users WHERE id = ? FOR UPDATE',
      [userId]
    );
    if (!userRows.length) {
      throw new ApplicationError('Your account could not be found. Please sign in again.', 404);
    }

    if (org.join_eligibility === 'department_only') {
      const departments = await listCollegeDepartments(connection);
      const configuredDepartment = departments.find(
        (department) => Number(department.id) === Number(org.join_department_id)
      );
      const studentDepartment = departments.find(
        (department) => Number(department.id) === Number(userRows[0].college_department_id)
      );

      if (!configuredDepartment) {
        throw new ApplicationError(
          "This organization's College Department restriction is unavailable. Please contact an administrator.",
          403
        );
      }
      if (!studentDepartment) {
        throw new ApplicationError(
          'Your saved College Department is missing or inactive. Update your profile before applying to this organization.',
          403
        );
      }
      if (Number(studentDepartment.id) !== Number(configuredDepartment.id)) {
        throw new ApplicationError(
          `Only students from ${configuredDepartment.name} can apply to this organization.`,
          403
        );
      }
    } else if (org.join_eligibility !== 'all_students') {
      throw new ApplicationError(
        "This organization's join eligibility is not configured correctly. Please contact an administrator.",
        403
      );
    }

    if (Number(org.membership_applications_open) !== 1) {
      throw new ApplicationError(
        'Organization membership applications are currently closed. Please check back later.',
        403
      );
    }

    // 2. Check if the user is already an active member
    const [memberRows] = await connection.execute(
      'SELECT id, membership_status, membership_role FROM organization_members WHERE organization_id = ? AND user_id = ? FOR UPDATE',
      [safeOrgId, userId]
    );

    if (memberRows.length > 0 && memberRows[0].membership_status === 'active') {
      throw new ApplicationError('You are already an active member of this organization.', 409);
    }

    // 3. Check if there is already a pending application
    const [appRows] = await connection.execute(
      'SELECT id FROM membership_applications WHERE organization_id = ? AND user_id = ? AND status = ? FOR UPDATE',
      [safeOrgId, userId, 'pending']
    );

    if (appRows.length > 0) {
      throw new ApplicationError('You already have a pending application under review for this organization.', 409);
    }

    // 4. Insert new pending application
    const cleanMessage = typeof message === 'string' ? message.trim().slice(0, 1000) : null;
    const [insertResult] = await connection.execute(
      `INSERT INTO membership_applications (organization_id, user_id, message, status)
       VALUES (?, ?, ?, 'pending')`,
      [safeOrgId, userId, cleanMessage || null]
    );

    const applicationId = insertResult.insertId;

    const [reviewers] = await connection.execute(
      `SELECT DISTINCT u.id
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.membership_role = 'president'
         AND om.membership_status = 'active' AND u.account_status = 'active'
        AND u.id <> ?
        AND EXISTS (
          SELECT 1 FROM organization_permission_grants allow_grant
          WHERE allow_grant.organization_id = om.organization_id
            AND allow_grant.permission_key = 'organization.membership_manage'
            AND allow_grant.effect = 'allow'
            AND (allow_grant.expires_at IS NULL OR allow_grant.expires_at > CURRENT_TIMESTAMP)
        )
        AND NOT EXISTS (
          SELECT 1 FROM organization_permission_grants deny_grant
          WHERE deny_grant.organization_id = om.organization_id
            AND deny_grant.permission_key = 'organization.membership_manage'
            AND deny_grant.effect = 'deny'
            AND (deny_grant.expires_at IS NULL OR deny_grant.expires_at > CURRENT_TIMESTAMP)
        )`,
      [safeOrgId, userId]
    );

    // 5. Log audit event
    await logAuditEvent({
      actorUserId: userId,
      action: 'organization.application_submitted',
      targetType: 'membership_application',
      targetId: applicationId,
      details: { organizationId: safeOrgId, organizationName: org.name },
      ipAddress,
      connection,
    });

    // 6. Notify user
    await createNotification({
      userId,
      type: 'membership_application',
      title: `Application Submitted: ${org.name}`,
      message: `Your membership application to ${org.name} has been submitted and is pending review by organization officers.`,
      targetType: 'organization',
      targetId: String(safeOrgId),
      destinationPath: '/student/membership-applications',
      dedupeKey: `membership-application:${applicationId}:submitted:${userId}`,
      connection,
    });

    for (const reviewer of reviewers) {
      await createNotification({
        userId: reviewer.id,
        type: 'membership_application_review',
        title: `Membership application: ${org.name}`,
        message: `A student submitted a membership application to ${org.name}.`,
        targetType: 'membership_application',
        targetId: applicationId,
        destinationPath: `/organizations/${safeOrgId}/applications`,
        dedupeKey: `membership-application:${applicationId}:submitted:${reviewer.id}`,
        connection,
      });
    }

    await connection.commit();

    return {
      id: applicationId,
      organizationName: org.name,
      status: 'pending',
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Withdraws a student's own pending membership application.
 */
async function withdrawApplication(orgId, userId, { ipAddress = null } = {}) {
  const safeOrgId = parseInt(orgId, 10);
  if (!Number.isInteger(safeOrgId) || safeOrgId <= 0) {
    throw new ApplicationError('Invalid organization identifier.', 400);
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const [appRows] = await connection.execute(
      `SELECT ma.id, o.name AS organization_name
       FROM membership_applications ma
       INNER JOIN organizations o ON o.id = ma.organization_id
       WHERE ma.organization_id = ? AND ma.user_id = ? AND ma.status = 'pending'
       FOR UPDATE`,
      [safeOrgId, userId]
    );

    if (appRows.length === 0) {
      throw new ApplicationError('No pending application found to withdraw.', 404);
    }

    const app = appRows[0];

    const [reviewers] = await connection.execute(
      `SELECT DISTINCT u.id
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.membership_role = 'president'
         AND om.membership_status = 'active' AND u.account_status = 'active'
        AND u.id <> ?
        AND EXISTS (
          SELECT 1 FROM organization_permission_grants allow_grant
          WHERE allow_grant.organization_id = om.organization_id
            AND allow_grant.permission_key = 'organization.membership_manage'
            AND allow_grant.effect = 'allow'
            AND (allow_grant.expires_at IS NULL OR allow_grant.expires_at > CURRENT_TIMESTAMP)
        )
        AND NOT EXISTS (
          SELECT 1 FROM organization_permission_grants deny_grant
          WHERE deny_grant.organization_id = om.organization_id
            AND deny_grant.permission_key = 'organization.membership_manage'
            AND deny_grant.effect = 'deny'
            AND (deny_grant.expires_at IS NULL OR deny_grant.expires_at > CURRENT_TIMESTAMP)
        )`,
      [safeOrgId, userId]
    );

    await connection.execute(
      "UPDATE membership_applications SET status = 'withdrawn' WHERE id = ?",
      [app.id]
    );

    await logAuditEvent({
      actorUserId: userId,
      action: 'organization.application_withdrawn',
      targetType: 'membership_application',
      targetId: app.id,
      details: { organizationId: safeOrgId, organizationName: app.organization_name },
      ipAddress,
      connection,
    });

    await createNotification({
      userId,
      type: 'membership_application',
      title: `Application Withdrawn: ${app.organization_name}`,
      message: `Your pending membership application to ${app.organization_name} has been withdrawn.`,
      targetType: 'organization',
      targetId: String(safeOrgId),
      destinationPath: '/student/membership-applications',
      dedupeKey: `membership-application:${app.id}:withdrawn:${userId}`,
      connection,
    });
    for (const reviewer of reviewers) {
      await createNotification({
        userId: reviewer.id,
        type: 'membership_application_withdrawn',
        title: `Application withdrawn: ${app.organization_name}`,
        message: `A pending membership application to ${app.organization_name} was withdrawn by the applicant.`,
        targetType: 'membership_application',
        targetId: app.id,
        destinationPath: `/organizations/${safeOrgId}/applications`,
        dedupeKey: `membership-application:${app.id}:withdrawn:${reviewer.id}`,
        connection,
      });
    }

    await connection.commit();

    return {
      success: true,
      organizationName: app.organization_name,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Retrieves all membership applications submitted by a specific student.
 */
async function getUserMembershipApplications(userId) {
  const sql = `
    SELECT
      ma.id, ma.organization_id, ma.message, ma.status,
      ma.submitted_at, ma.reviewed_at, ma.review_note,
      o.name AS organization_name, o.organization_status
    FROM membership_applications ma
    INNER JOIN organizations o ON o.id = ma.organization_id
    WHERE ma.user_id = ?
    ORDER BY ma.submitted_at DESC
  `;
  const [rows] = await pool.execute(sql, [userId]);
  return rows;
}

/**
 * Counts pending membership applications for the authenticated student.
 */
async function getPendingApplicationsCount(userId) {
  const [rows] = await pool.execute(
    "SELECT COUNT(*) AS count FROM membership_applications WHERE user_id = ? AND status = 'pending'",
    [userId]
  );
  return rows[0].count;
}

module.exports = {
  ApplicationError,
  submitApplication,
  withdrawApplication,
  getUserMembershipApplications,
  getPendingApplicationsCount,
};

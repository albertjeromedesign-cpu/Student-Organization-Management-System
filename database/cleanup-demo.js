/**
 * CSPC ORBIT Database Cleanup Script
 * Cleans up demo accounts and obsolete demo organizations safely in a transaction.
 *
 * Requirements:
 * 1. Keep exactly one SSC organization (ID 4) with all 10 SSC position accounts.
 * 2. Keep the Super Admin account and legitimate student accounts.
 * 3. Remove obsolete demo accounts (student.demo@cspc.edu.ph, officer.demo@cspc.edu.ph).
 * 4. Replace obsolete demo organizations with the 6 CSPC College Student Councils:
 *    - CAS-CSC: College of Arts and Sciences – College Student Council (CAS-CSC)
 *    - CCS-SC: College of Computer Studies – Student Council (CCS-SC)
 *    - CEA-CSC: College of Engineering and Architecture – College Student Council (CEA-CSC)
 *    - CTDE-CSC: College of Technological and Developmental Education – College Student Council (CTDE-CSC)
 *    - CTHBM-CSC: College of Tourism, Hospitality and Business Management – College Student Council (CTHBM-CSC)
 *    - CHS-SC: College of Health Sciences – Student Council (CHS-SC)
 * 5. Final organization count must be exactly 7 (1 SSC + 6 College Student Councils).
 */

const { pool, closePool } = require('../config/database');
const { logAuditEvent } = require('../services/audit.service');

const TARGET_COLLEGE_COUNCILS = [
  {
    currentCode: 'COL_ARTS',
    targetCode: 'CAS-CSC',
    name: 'College of Arts and Sciences – College Student Council (CAS-CSC)',
    description: 'College of Arts and Sciences – College Student Council',
    type: 'college_council',
  },
  {
    currentCode: 'COL_CS',
    targetCode: 'CCS-SC',
    name: 'College of Computer Studies – Student Council (CCS-SC)',
    description: 'College of Computer Studies – Student Council',
    type: 'college_council',
  },
  {
    currentCode: 'COL_ENG',
    targetCode: 'CEA-CSC',
    name: 'College of Engineering and Architecture – College Student Council (CEA-CSC)',
    description: 'College of Engineering and Architecture – College Student Council',
    type: 'college_council',
  },
  {
    currentCode: 'COL_HS',
    targetCode: 'CHS-SC',
    name: 'College of Health Sciences – Student Council (CHS-SC)',
    description: 'College of Health Sciences – Student Council',
    type: 'college_council',
  },
  {
    currentCode: 'COL_TDE',
    targetCode: 'CTDE-CSC',
    name: 'College of Technological and Developmental Education – College Student Council (CTDE-CSC)',
    description: 'College of Technological and Developmental Education – College Student Council',
    type: 'college_council',
  },
  {
    currentCode: 'COL_THBM',
    targetCode: 'CTHBM-CSC',
    name: 'College of Tourism, Hospitality and Business Management – College Student Council (CTHBM-CSC)',
    description: 'College of Tourism, Hospitality and Business Management – College Student Council',
    type: 'college_council',
  },
];

const REQUIRED_SSC_EMAILS = [
  'ssc.president@cspc-orbit.test',
  'ssc.vp.internal@cspc-orbit.test',
  'ssc.vp.external@cspc-orbit.test',
  'ssc.secretary@cspc-orbit.test',
  'ssc.finance@cspc-orbit.test',
  'ssc.deputy.finance@cspc-orbit.test',
  'ssc.audit@cspc-orbit.test',
  'ssc.business@cspc-orbit.test',
  'ssc.pro@cspc-orbit.test',
  'ssc.ethics@cspc-orbit.test',
];

const OBSOLETE_DEMO_EMAILS = [
  'student.demo@cspc.edu.ph',
  'officer.demo@cspc.edu.ph',
];

const OBSOLETE_ORG_CODES = [
  'DEMO_CSPS',
  'DEMO_JEC',
  'DEMO_SSC',
  'CAMP_BUHI',
];

async function cleanupDemoData() {
  const connection = await pool.getConnection();
  console.log('[cleanup] Starting database demo data cleanup...');

  try {
    await connection.beginTransaction();

    // 1. Verify canonical SSC organization
    const [sscRows] = await connection.execute(
      "SELECT id, organization_code, name, organization_type FROM organizations WHERE organization_code = 'SSC' LIMIT 1"
    );
    if (!sscRows.length) {
      throw new Error('[cleanup] Aborted: Canonical SSC organization (code: SSC) not found.');
    }
    const sscOrgId = sscRows[0].id;
    console.log(`[cleanup] Canonical SSC Organization verified (ID: ${sscOrgId}).`);

    // Verify all 10 SSC accounts exist and are in the canonical SSC org
    const [sscMembers] = await connection.execute(
      `SELECT u.id, u.email, om.membership_role 
       FROM organization_members om
       JOIN users u ON om.user_id = u.id
       WHERE om.organization_id = ? AND u.email IN (${REQUIRED_SSC_EMAILS.map(() => '?').join(', ')})`,
      [sscOrgId, ...REQUIRED_SSC_EMAILS]
    );

    if (sscMembers.length !== REQUIRED_SSC_EMAILS.length) {
      const foundEmails = new Set(sscMembers.map(m => m.email));
      const missing = REQUIRED_SSC_EMAILS.filter(e => !foundEmails.has(e));
      throw new Error(`[cleanup] Aborted: Missing SSC position accounts in retained SSC organization: ${missing.join(', ')}`);
    }
    console.log(`[cleanup] All 10 SSC position accounts verified in retained SSC organization.`);

    // 2. Verify Super Admin exists
    const [adminRows] = await connection.execute(
      "SELECT id, email FROM users WHERE email = 'admin.bootstrap@cspc.edu.ph' LIMIT 1"
    );
    if (!adminRows.length) {
      console.warn('[cleanup] Warning: Super Admin admin.bootstrap@cspc.edu.ph was not found; checking for any system_admin...');
      const [sysAdmins] = await connection.execute(
        `SELECT u.id, u.email FROM users u 
         JOIN user_roles ur ON u.id = ur.user_id 
         JOIN roles r ON ur.role_id = r.id 
         WHERE r.name = 'system_admin' LIMIT 1`
      );
      if (!sysAdmins.length) {
        throw new Error('[cleanup] Aborted: No Super Admin account found.');
      }
    } else {
      console.log(`[cleanup] Super Admin verified: ${adminRows[0].email} (ID: ${adminRows[0].id}).`);
    }

    // 3. Find IDs of obsolete organizations
    const [obsoleteOrgs] = await connection.execute(
      `SELECT id, organization_code, name FROM organizations WHERE organization_code IN (${OBSOLETE_ORG_CODES.map(() => '?').join(', ')})`,
      OBSOLETE_ORG_CODES
    );
    const obsoleteOrgIds = obsoleteOrgs.map(o => o.id);
    const obsoleteOrgMap = new Map(obsoleteOrgs.map(o => [o.organization_code, o.id]));
    console.log(`[cleanup] Found ${obsoleteOrgs.length} obsolete organizations to remove:`, obsoleteOrgs.map(o => `${o.organization_code} (ID: ${o.id})`));

    // 4. Find IDs of obsolete demo users
    const [demoUsers] = await connection.execute(
      `SELECT id, email, first_name, last_name FROM users WHERE email IN (${OBSOLETE_DEMO_EMAILS.map(() => '?').join(', ')})`,
      OBSOLETE_DEMO_EMAILS
    );
    const demoUserIds = demoUsers.map(u => u.id);
    console.log(`[cleanup] Found ${demoUsers.length} obsolete demo user accounts to remove:`, demoUsers.map(u => `${u.email} (ID: ${u.id})`));

    // 5. Update the 6 College Student Councils to official names and codes
    for (const college of TARGET_COLLEGE_COUNCILS) {
      const [result] = await connection.execute(
        `UPDATE organizations 
         SET organization_code = ?, name = ?, description = ?, organization_type = ?, organization_status = 'active'
         WHERE organization_code = ? OR organization_code = ?`,
        [college.targetCode, college.name, college.description, college.type, college.currentCode, college.targetCode]
      );
      console.log(`[cleanup] College Council updated: ${college.targetCode} - "${college.name}" (${result.affectedRows} affected)`);
    }

    // Find the ID of CCS-SC (Computer Studies) and CTDE-CSC (Education) for reassigning computing/education demo events
    const [ccsRows] = await connection.execute("SELECT id FROM organizations WHERE organization_code = 'CCS-SC' LIMIT 1");
    const [ctdeRows] = await connection.execute("SELECT id FROM organizations WHERE organization_code = 'CTDE-CSC' LIMIT 1");
    const ccsOrgId = ccsRows.length ? ccsRows[0].id : null;
    const ctdeOrgId = ctdeRows.length ? ctdeRows[0].id : null;

    // 6. Reconcile / Reassign events from obsolete demo organizations
    const demoSscId = obsoleteOrgMap.get('DEMO_SSC');
    const demoCspsId = obsoleteOrgMap.get('DEMO_CSPS');
    const demoJecId = obsoleteOrgMap.get('DEMO_JEC');

    if (demoSscId) {
      const [reassignedEvents] = await connection.execute(
        'UPDATE events SET organization_id = ? WHERE organization_id = ?',
        [sscOrgId, demoSscId]
      );
      console.log(`[cleanup] Reassigned ${reassignedEvents.affectedRows} events from DEMO_SSC to retained SSC organization.`);

      await connection.execute(
        'UPDATE event_review_history SET organization_id = ? WHERE organization_id = ?',
        [sscOrgId, demoSscId]
      );
    }

    if (demoCspsId && ccsOrgId) {
      const [reassignedEvents] = await connection.execute(
        'UPDATE events SET organization_id = ? WHERE organization_id = ?',
        [ccsOrgId, demoCspsId]
      );
      console.log(`[cleanup] Reassigned ${reassignedEvents.affectedRows} events from DEMO_CSPS to CCS-SC.`);

      await connection.execute(
        'UPDATE event_review_history SET organization_id = ? WHERE organization_id = ?',
        [ccsOrgId, demoCspsId]
      );
    }

    if (demoJecId && ctdeOrgId) {
      const [reassignedEvents] = await connection.execute(
        'UPDATE events SET organization_id = ? WHERE organization_id = ?',
        [ctdeOrgId, demoJecId]
      );
      console.log(`[cleanup] Reassigned ${reassignedEvents.affectedRows} events from DEMO_JEC to CTDE-CSC.`);

      await connection.execute(
        'UPDATE event_review_history SET organization_id = ? WHERE organization_id = ?',
        [ctdeOrgId, demoJecId]
      );
    }

    // 7. Reconcile / Reassign legitimate membership applications
    // Check if real students had applications to DEMO_SSC or DEMO_CSPS
    if (demoSscId) {
      const [reassignedApps] = await connection.execute(
        `UPDATE membership_applications 
         SET organization_id = ? 
         WHERE organization_id = ? AND user_id NOT IN (${demoUserIds.length ? demoUserIds.map(() => '?').join(', ') : '0'})`,
        [sscOrgId, demoSscId, ...(demoUserIds.length ? demoUserIds : [])]
      );
      console.log(`[cleanup] Reassigned ${reassignedApps.affectedRows} legitimate membership applications from DEMO_SSC to retained SSC.`);
    }

    if (demoCspsId && ccsOrgId) {
      const [reassignedApps] = await connection.execute(
        `UPDATE membership_applications 
         SET organization_id = ? 
         WHERE organization_id = ? AND user_id NOT IN (${demoUserIds.length ? demoUserIds.map(() => '?').join(', ') : '0'})`,
        [ccsOrgId, demoCspsId, ...(demoUserIds.length ? demoUserIds : [])]
      );
      console.log(`[cleanup] Reassigned ${reassignedApps.affectedRows} legitimate membership applications from DEMO_CSPS to CCS-SC.`);
    }

    // 8. Delete child records referencing obsolete demo users
    if (demoUserIds.length > 0) {
      const userPlaceholders = demoUserIds.map(() => '?').join(', ');

      const [deletedRegs] = await connection.execute(
        `DELETE FROM event_registrations WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedRegs.affectedRows} event registrations for demo users.`);

      const [deletedAtt] = await connection.execute(
        `DELETE FROM event_attendance WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedAtt.affectedRows} event attendance records for demo users.`);

      const [deletedApps] = await connection.execute(
        `DELETE FROM membership_applications WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedApps.affectedRows} membership applications for demo users.`);

      const [deletedNotifs] = await connection.execute(
        `DELETE FROM notifications WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedNotifs.affectedRows} notifications for demo users.`);

      const [deletedMembers] = await connection.execute(
        `DELETE FROM organization_members WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedMembers.affectedRows} organization memberships for demo users.`);

      const [deletedTasks] = await connection.execute(
        `DELETE FROM organization_tasks WHERE created_by IN (${userPlaceholders}) OR assigned_to IN (${userPlaceholders})`,
        [...demoUserIds, ...demoUserIds]
      );
      console.log(`[cleanup] Deleted ${deletedTasks.affectedRows} organization tasks for demo users.`);

      // Update audit logs actor to NULL rather than deleting audit history
      const [updatedLogs] = await connection.execute(
        `UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Set actor_user_id to NULL on ${updatedLogs.affectedRows} audit logs.`);

      const [deletedUserRoles] = await connection.execute(
        `DELETE FROM user_roles WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedUserRoles.affectedRows} user_roles entries for demo users.`);

      const [deletedUserPerms] = await connection.execute(
        `DELETE FROM user_permissions WHERE user_id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedUserPerms.affectedRows} user_permissions entries for demo users.`);

      // Finally, delete the demo users
      const [deletedUsers] = await connection.execute(
        `DELETE FROM users WHERE id IN (${userPlaceholders})`,
        demoUserIds
      );
      console.log(`[cleanup] Deleted ${deletedUsers.affectedRows} demo user accounts from users table.`);
    }

    // 9. Clean up records referencing obsolete organizations
    if (obsoleteOrgIds.length > 0) {
      const orgPlaceholders = obsoleteOrgIds.map(() => '?').join(', ');

      // Any remaining tasks under obsolete orgs
      await connection.execute(
        `DELETE FROM organization_tasks WHERE organization_id IN (${orgPlaceholders})`,
        obsoleteOrgIds
      );

      // Any remaining membership applications under obsolete orgs
      await connection.execute(
        `DELETE FROM membership_applications WHERE organization_id IN (${orgPlaceholders})`,
        obsoleteOrgIds
      );

      // Any remaining members under obsolete orgs
      await connection.execute(
        `DELETE FROM organization_members WHERE organization_id IN (${orgPlaceholders})`,
        obsoleteOrgIds
      );

      // Governance scopes referencing obsolete orgs
      const [deletedScopes] = await connection.execute(
        `DELETE FROM ssc_governance_scopes WHERE organization_id IN (${orgPlaceholders})`,
        obsoleteOrgIds
      );
      console.log(`[cleanup] Deleted ${deletedScopes.affectedRows} governance scopes referencing obsolete organizations.`);

      // Delete the obsolete organizations
      const [deletedOrgs] = await connection.execute(
        `DELETE FROM organizations WHERE id IN (${orgPlaceholders})`,
        obsoleteOrgIds
      );
      console.log(`[cleanup] Deleted ${deletedOrgs.affectedRows} obsolete organizations from organizations table.`);
    }

    // 10. Post-cleanup Verification Checks
    const [finalOrgs] = await connection.execute(
      'SELECT id, organization_code, name, organization_type, organization_status FROM organizations ORDER BY id'
    );
    console.log('\n--- FINAL ORGANIZATIONS LIST ---');
    console.table(finalOrgs);

    if (finalOrgs.length !== 7) {
      throw new Error(`[cleanup] Verification failed: Expected exactly 7 organizations, but found ${finalOrgs.length}.`);
    }

    const expectedCodes = new Set(['SSC', 'CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CHS-SC', 'CTDE-CSC', 'CTHBM-CSC']);
    const finalCodes = new Set(finalOrgs.map(o => o.organization_code));
    for (const code of expectedCodes) {
      if (!finalCodes.has(code)) {
        throw new Error(`[cleanup] Verification failed: Expected organization ${code} not found.`);
      }
    }

    const [finalSscMembers] = await connection.execute(
      `SELECT u.id, u.email, om.membership_role 
       FROM organization_members om
       JOIN users u ON om.user_id = u.id
       WHERE om.organization_id = ? AND u.email IN (${REQUIRED_SSC_EMAILS.map(() => '?').join(', ')})`,
      [sscOrgId, ...REQUIRED_SSC_EMAILS]
    );
    if (finalSscMembers.length !== 10) {
      throw new Error(`[cleanup] Verification failed: Expected 10 SSC position accounts in SSC organization, found ${finalSscMembers.length}.`);
    }

    const [finalUsers] = await connection.execute(
      'SELECT id, student_id, email, first_name, last_name, account_status FROM users ORDER BY id'
    );
    console.log('\n--- FINAL USERS LIST ---');
    console.table(finalUsers);

    const finalEmails = new Set(finalUsers.map(u => u.email));
    for (const demoEmail of OBSOLETE_DEMO_EMAILS) {
      if (finalEmails.has(demoEmail)) {
        throw new Error(`[cleanup] Verification failed: Obsolete demo account ${demoEmail} still exists.`);
      }
    }

    // Log the successful audit event
    const adminId = adminRows.length ? adminRows[0].id : null;
    await logAuditEvent({
      actorUserId: adminId,
      action: 'database.demo_cleanup.executed',
      targetType: 'system',
      targetId: 'database',
      details: {
        removedOrganizations: OBSOLETE_ORG_CODES,
        removedUsers: OBSOLETE_DEMO_EMAILS,
        retainedOrganizationsCount: finalOrgs.length,
        sscPositionAccountsCount: finalSscMembers.length,
      },
      connection,
    });

    await connection.commit();
    console.log('\n[cleanup] Cleanup completed successfully and transaction committed.');
  } catch (error) {
    await connection.rollback();
    console.error('\n[cleanup] Cleanup failed. Transaction rolled back:', error);
    throw error;
  } finally {
    connection.release();
  }
}

if (require.main === module) {
  cleanupDemoData()
    .then(async () => {
      await closePool();
      process.exit(0);
    })
    .catch(async () => {
      await closePool();
      process.exit(1);
    });
}

module.exports = { cleanupDemoData };


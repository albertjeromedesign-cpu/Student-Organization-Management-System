const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const { readTestDatabaseConfig } = require('./helpers/president-authority-mariadb-config');

const explicitlyInvoked = process.env.ORBIT_MARIADB_TEST_RUN === 'YES';
if (explicitlyInvoked) {
  require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
}
const dbConfig = explicitlyInvoked ? readTestDatabaseConfig() : null;

if (!explicitlyInvoked) {
  test('President Authority MariaDB integration (explicit command required)', {
    skip: 'Run npm run test:president-authority:integration to opt in.',
  }, () => {});
} else if (!dbConfig) {
  test('President Authority MariaDB integration (not configured)', {
    skip: 'Set dedicated *_test settings or explicitly opt in to cspc_orbit_local testing.',
  }, () => {});
} else {
  process.env.DB_NAME = dbConfig.database;
  process.env.DB_HOST = dbConfig.host;
  process.env.DB_PORT = dbConfig.port;
  process.env.DB_USER = dbConfig.user;
  process.env.DB_PASSWORD = dbConfig.password;

  const { closePool, pool } = require('../config/database');
  const {
    designatePresidentAuthority,
    endPresidentAuthorityTerm,
    getActivePresidentAuthority,
    listPresidentAuthorityHistory,
    replacePresidentAuthority,
    revokePresidentAuthority,
  } = require('../services/organization-president-authority.service');

  const ORGANIZATION_ID = 1;
  const ACADEMIC_YEAR_ID = 1;
  const EXISTING_MEMBER_ID = 2;
  const EXISTING_ASSIGNMENT_ID = 2;
  const PARTICIPANT_USER_ID = 5;
  const SYSTEM_ADMIN_USER_ID = 1;
  const TEST_LOCK_NAME = 'orbit_president_authority_mariadb_integration';
  const TEST_AUDIT_IP = `2001:db8:${crypto.randomBytes(12).toString('hex').match(/.{4}/g).join(':')}`;
  const AUDIT_ACTIONS = [
    'admin.organization_president_authority_designated',
    'admin.organization_president_authority_replaced',
    'admin.organization_president_authority_revoked',
    'admin.organization_president_authority_ended',
  ];

  async function getAuthorityRow(id) {
    const [rows] = await pool.execute(
      `SELECT id, organization_id, academic_year_id, membership_id, assignment_id, user_id,
              designated_by, designated_at, ended_at, revoked_at, revoked_by, replacement_reason
       FROM organization_president_authorities
       WHERE id = ?`,
      [id],
    );
    return rows[0] || null;
  }

  async function assertTriggerRejected(sql, params) {
    await assert.rejects(
      pool.execute(sql, params),
      (error) => error.code === 'ER_SIGNAL_EXCEPTION' || error.sqlState === '45000',
    );
  }

  test('President Authority service persists valid lifecycle and audit history in MariaDB', async (t) => {
    const lockConnection = await pool.getConnection();
    let lockAcquired = false;
    let cleanupSafe = false;
    let replacementParticipant = null;
    const createdAuthorityIds = new Set();
    let existingHistory = [];

    t.after(async () => {
      try {
        if (cleanupSafe) {
          const cleanupConnection = await pool.getConnection();
          try {
            await cleanupConnection.beginTransaction();
            const [auditRows] = await cleanupConnection.execute(
              `SELECT target_id, details
               FROM audit_logs
               WHERE actor_user_id = ? AND target_type = 'organization_president_authority'
                 AND ip_address = ? AND action IN (?, ?, ?, ?)`,
              [SYSTEM_ADMIN_USER_ID, TEST_AUDIT_IP, ...AUDIT_ACTIONS],
            );
            for (const row of auditRows) {
              const targetId = Number(row.target_id);
              assert.ok(Number.isSafeInteger(targetId) && targetId > 0, 'test audit target must be an authority ID');
              createdAuthorityIds.add(targetId);
              const details = typeof row.details === 'string'
                ? JSON.parse(row.details)
                : row.details;
              for (const key of ['authorityId', 'previousAuthorityId', 'replacementAuthorityId']) {
                const detailId = Number(details && details[key]);
                if (Number.isSafeInteger(detailId) && detailId > 0) {
                  createdAuthorityIds.add(detailId);
                }
              }
            }

            const ids = [...createdAuthorityIds].map(String);
            if (ids.length) {
              const placeholders = ids.map(() => '?').join(', ');
              const [authorityRows] = await cleanupConnection.execute(
                `SELECT id, organization_id, academic_year_id, designated_by, user_id
                 FROM organization_president_authorities
                 WHERE id IN (${placeholders})`,
                ids,
              );
              for (const row of authorityRows) {
                assert.equal(Number(row.organization_id), ORGANIZATION_ID);
                assert.equal(Number(row.academic_year_id), ACADEMIC_YEAR_ID);
                assert.equal(Number(row.designated_by), SYSTEM_ADMIN_USER_ID);
                assert.ok([
                  PARTICIPANT_USER_ID,
                  replacementParticipant && replacementParticipant.userId,
                ].filter(Boolean).includes(Number(row.user_id)));
              }
              await cleanupConnection.execute(
                `DELETE FROM audit_logs
                 WHERE actor_user_id = ? AND target_type = 'organization_president_authority'
                   AND ip_address = ? AND action IN (?, ?, ?, ?)
                   AND target_id IN (${placeholders})`,
                [SYSTEM_ADMIN_USER_ID, TEST_AUDIT_IP, ...AUDIT_ACTIONS, ...ids],
              );
              await cleanupConnection.execute(
                `DELETE FROM organization_president_authorities
                 WHERE id IN (${placeholders})
                   AND organization_id = ? AND academic_year_id = ?
                   AND designated_by = ?`,
                [...ids, ORGANIZATION_ID, ACADEMIC_YEAR_ID, SYSTEM_ADMIN_USER_ID],
              );
              const [remainingAuthorities] = await cleanupConnection.execute(
                `SELECT id FROM organization_president_authorities
                 WHERE id IN (${placeholders})`,
                ids,
              );
              assert.equal(remainingAuthorities.length, 0, 'test-created authority rows must be cleaned up');
            }
            const [remainingAuditRows] = await cleanupConnection.execute(
              `SELECT id FROM audit_logs
               WHERE actor_user_id = ? AND target_type = 'organization_president_authority'
                 AND ip_address = ? AND action IN (?, ?, ?, ?)`,
              [SYSTEM_ADMIN_USER_ID, TEST_AUDIT_IP, ...AUDIT_ACTIONS],
            );
            assert.equal(remainingAuditRows.length, 0, 'test audit rows must be cleaned up');
            if (existingHistory.length) {
              const baselinePlaceholders = existingHistory.map(() => '?').join(', ');
              const [preservedHistory] = await cleanupConnection.execute(
                `SELECT id, organization_id, academic_year_id, membership_id, assignment_id, user_id,
                        designated_by, designated_at, ended_at, revoked_at, revoked_by, replacement_reason
                 FROM organization_president_authorities
                 WHERE id IN (${baselinePlaceholders})
                 ORDER BY id`,
                existingHistory.map((record) => record.id),
              );
              assert.deepEqual(preservedHistory, existingHistory);
            }
            await cleanupConnection.commit();
          } catch (error) {
            await cleanupConnection.rollback();
            throw error;
          } finally {
            cleanupConnection.release();
          }
        }
      } finally {
        if (lockAcquired) {
          await lockConnection.execute('SELECT RELEASE_LOCK(?)', [TEST_LOCK_NAME]);
        }
        lockConnection.release();
        await closePool();
      }
    });

    const [lockRows] = await lockConnection.execute('SELECT GET_LOCK(?, 10) AS acquired', [
      TEST_LOCK_NAME,
    ]);
    assert.equal(Number(lockRows[0].acquired), 1, 'another integration run holds the database lock');
    lockAcquired = true;

    const [serverRows] = await pool.execute(
      'SELECT DATABASE() AS database_name, VERSION() AS version',
    );
    assert.equal(serverRows[0].database_name, dbConfig.database);
    assert.match(serverRows[0].version, /MariaDB/i, 'integration tests require MariaDB');

    const [requiredTables] = await pool.execute(
      `SELECT TABLE_NAME
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME IN (
           'organization_president_authorities', 'organization_members',
           'organization_year_members', 'audit_logs'
         )`,
    );
    assert.equal(requiredTables.length, 4, 'apply the canonical schema and Migration 062 first');

    const [triggers] = await pool.execute(
      `SELECT TRIGGER_NAME
       FROM information_schema.TRIGGERS
       WHERE TRIGGER_SCHEMA = DATABASE()
         AND EVENT_OBJECT_TABLE = 'organization_president_authorities'`,
    );
    const triggerNames = new Set(triggers.map((trigger) => trigger.TRIGGER_NAME));
    assert.ok(triggerNames.has('tr_org_president_authority_insert_eligibility'));
    assert.ok(triggerNames.has('tr_org_president_authority_update_lifecycle'));
    await pool.execute(
      'EXPLAIN DELETE FROM organization_president_authorities WHERE id = -1',
    );
    await pool.execute('EXPLAIN DELETE FROM audit_logs WHERE id = -1');
    const [markerAuditRows] = await pool.execute(
      'SELECT id FROM audit_logs WHERE ip_address = ? LIMIT 1',
      [TEST_AUDIT_IP],
    );
    assert.equal(markerAuditRows.length, 0, 'unique audit cleanup marker must not already exist');

    const [adminRows] = await pool.execute(
      `SELECT u.id
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'system_admin'
       WHERE u.id = ? AND u.account_status = 'active'
       LIMIT 1`,
      [SYSTEM_ADMIN_USER_ID],
    );
    assert.equal(adminRows.length, 1, 'System Admin fixture user 1 must be active');

    const [organizationRows] = await pool.execute(
      `SELECT id, name, organization_status
       FROM organizations
       WHERE id = ? AND name = 'Supreme Student Council'
         AND organization_status = 'active'`,
      [ORGANIZATION_ID],
    );
    assert.equal(
      organizationRows.length,
      1,
      'organization 1 must be the active Supreme Student Council (SSC)',
    );

    const [academicYearRows] = await pool.execute(
      `SELECT ay.id, ay.name, ay.start_year, ay.end_year
       FROM organization_year_catalog yc
       INNER JOIN organization_academic_years ay ON ay.id = yc.academic_year_id
       WHERE yc.organization_id = ? AND ay.id = ?
         AND ay.name = '2026-2027' AND ay.start_year = 2026 AND ay.end_year = 2027`,
      [ORGANIZATION_ID, ACADEMIC_YEAR_ID],
    );
    assert.equal(
      academicYearRows.length,
      1,
      'academic year 1 must be the 2026-2027 catalog year for SSC',
    );

    const [participantRows] = await pool.execute(
      `SELECT om.id AS membership_id, ym.id AS assignment_id, ym.position_id
       FROM organization_members om
       INNER JOIN organizations o
         ON o.id = om.organization_id AND o.organization_status = 'active'
       INNER JOIN users u ON u.id = om.user_id AND u.account_status = 'active'
       INNER JOIN organization_year_members ym
         ON ym.organization_id = om.organization_id AND ym.user_id = om.user_id
       INNER JOIN organization_year_positions yp
         ON yp.id = ym.position_id
        AND yp.organization_id = ym.organization_id
        AND yp.academic_year_id = ym.academic_year_id
        AND yp.is_active = 1
       INNER JOIN organization_year_catalog yc
         ON yc.organization_id = ym.organization_id
        AND yc.academic_year_id = ym.academic_year_id
       INNER JOIN organization_academic_years ay ON ay.id = yc.academic_year_id
       WHERE om.id = ? AND om.organization_id = ? AND om.user_id = ?
         AND om.membership_status = 'active'
         AND ym.id = ? AND ym.academic_year_id = ? AND ym.position_id IS NOT NULL
       LIMIT 1`,
      [
        EXISTING_MEMBER_ID,
        ORGANIZATION_ID,
        PARTICIPANT_USER_ID,
        EXISTING_ASSIGNMENT_ID,
        ACADEMIC_YEAR_ID,
      ],
    );
    assert.equal(
      participantRows.length,
      1,
      'SSC fixture (organization 1, year 1, user 5, membership 2, assignment 2) must be eligible',
    );

    const [replacementParticipants] = await pool.execute(
      `SELECT om.id AS membership_id, ym.id AS assignment_id, ym.user_id
       FROM organization_members om
       INNER JOIN organizations o
         ON o.id = om.organization_id AND o.organization_status = 'active'
       INNER JOIN users u ON u.id = om.user_id AND u.account_status = 'active'
       INNER JOIN organization_year_members ym
         ON ym.organization_id = om.organization_id AND ym.user_id = om.user_id
       INNER JOIN organization_year_positions yp
         ON yp.id = ym.position_id
        AND yp.organization_id = ym.organization_id
        AND yp.academic_year_id = ym.academic_year_id
        AND yp.is_active = 1
       INNER JOIN organization_year_catalog yc
         ON yc.organization_id = ym.organization_id
        AND yc.academic_year_id = ym.academic_year_id
       WHERE om.organization_id = ? AND om.membership_status = 'active'
         AND ym.academic_year_id = ? AND ym.position_id IS NOT NULL
         AND om.id <> ? AND ym.id <> ? AND om.user_id <> ?
       ORDER BY om.id, ym.id
       LIMIT 1`,
      [
        ORGANIZATION_ID,
        ACADEMIC_YEAR_ID,
        EXISTING_MEMBER_ID,
        EXISTING_ASSIGNMENT_ID,
        PARTICIPANT_USER_ID,
      ],
    );
    assert.equal(
      replacementParticipants.length,
      1,
      'a second active SSC member with an active 2026-2027 assignment is required for replacement testing',
    );
    replacementParticipant = {
      membershipId: Number(replacementParticipants[0].membership_id),
      assignmentId: Number(replacementParticipants[0].assignment_id),
      userId: Number(replacementParticipants[0].user_id),
    };

    const [existingHistoryRows] = await pool.execute(
      `SELECT id, organization_id, academic_year_id, membership_id, assignment_id, user_id,
              designated_by, designated_at, ended_at, revoked_at, revoked_by, replacement_reason
       FROM organization_president_authorities
       WHERE organization_id = ? AND academic_year_id = ?
       ORDER BY id`,
      [ORGANIZATION_ID, ACADEMIC_YEAR_ID],
    );
    existingHistory = existingHistoryRows;
    const [activeHistory] = await pool.execute(
      `SELECT id FROM organization_president_authorities
       WHERE organization_id = ? AND academic_year_id = ?
         AND ended_at IS NULL AND revoked_at IS NULL
       LIMIT 1`,
      [ORGANIZATION_ID, ACADEMIC_YEAR_ID],
    );
    assert.equal(activeHistory.length, 0, 'an existing active designation cannot be used as test data');
    cleanupSafe = true;

    const designationId = await designatePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      membershipId: EXISTING_MEMBER_ID,
      assignmentId: EXISTING_ASSIGNMENT_ID,
      userId: PARTICIPANT_USER_ID,
      actorId: SYSTEM_ADMIN_USER_ID,
      ipAddress: TEST_AUDIT_IP,
    });
    createdAuthorityIds.add(Number(designationId));
    const activeDesignation = await getActivePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
    });
    assert.equal(Number(activeDesignation.id), Number(designationId));
    assert.equal(Number(activeDesignation.user_id), PARTICIPANT_USER_ID);
    assert.equal(Number(activeDesignation.designated_by), SYSTEM_ADMIN_USER_ID);

    const [otherOrganization] = await pool.execute(
      'SELECT id FROM organizations WHERE id <> ? ORDER BY id LIMIT 1',
      [ORGANIZATION_ID],
    );
    const [otherAcademicYear] = await pool.execute(
      `SELECT academic_year_id AS id
       FROM organization_year_catalog
       WHERE organization_id = ? AND academic_year_id <> ?
       ORDER BY academic_year_id
       LIMIT 1`,
      [ORGANIZATION_ID, ACADEMIC_YEAR_ID],
    );
    const otherOrganizationId = otherOrganization.length
      ? Number(otherOrganization[0].id)
      : ORGANIZATION_ID + 1;
    const otherAcademicYearId = otherAcademicYear.length
      ? Number(otherAcademicYear[0].id)
      : ACADEMIC_YEAR_ID + 1;
    const wrongOrganizationLookup = await getActivePresidentAuthority({
      organizationId: otherOrganizationId,
      academicYearId: ACADEMIC_YEAR_ID,
    });
    const wrongYearLookup = await getActivePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: otherAcademicYearId,
    });
    assert.notEqual(Number(wrongOrganizationLookup?.id), Number(designationId));
    assert.notEqual(Number(wrongYearLookup?.id), Number(designationId));
    const wrongOrganizationHistory = await listPresidentAuthorityHistory({
      organizationId: otherOrganizationId,
      academicYearId: ACADEMIC_YEAR_ID,
    });
    const wrongYearHistory = await listPresidentAuthorityHistory({
      organizationId: ORGANIZATION_ID,
      academicYearId: otherAcademicYearId,
    });
    assert.ok(!wrongOrganizationHistory.some((record) => Number(record.id) === Number(designationId)));
    assert.ok(!wrongYearHistory.some((record) => Number(record.id) === Number(designationId)));

    await assert.rejects(
      designatePresidentAuthority({
        organizationId: otherOrganizationId,
        academicYearId: ACADEMIC_YEAR_ID,
        membershipId: EXISTING_MEMBER_ID,
        assignmentId: EXISTING_ASSIGNMENT_ID,
        userId: PARTICIPANT_USER_ID,
        actorId: SYSTEM_ADMIN_USER_ID,
      }),
      (error) => [404, 409].includes(error.status),
    );
    await assert.rejects(
      designatePresidentAuthority({
        organizationId: ORGANIZATION_ID,
        academicYearId: otherAcademicYearId,
        membershipId: EXISTING_MEMBER_ID,
        assignmentId: EXISTING_ASSIGNMENT_ID,
        userId: PARTICIPANT_USER_ID,
        actorId: SYSTEM_ADMIN_USER_ID,
      }),
      (error) => [404, 409].includes(error.status),
    );

    await assert.rejects(
      designatePresidentAuthority({
        organizationId: ORGANIZATION_ID,
        academicYearId: ACADEMIC_YEAR_ID,
        membershipId: EXISTING_MEMBER_ID,
        assignmentId: EXISTING_ASSIGNMENT_ID,
        userId: PARTICIPANT_USER_ID,
        actorId: SYSTEM_ADMIN_USER_ID,
      }),
      (error) => error.status === 409,
    );

    const endedId = await endPresidentAuthorityTerm({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      authorityId: designationId,
      actorId: SYSTEM_ADMIN_USER_ID,
      ipAddress: TEST_AUDIT_IP,
    });
    assert.equal(Number(endedId), Number(designationId));
    const endedRecord = await getAuthorityRow(designationId);
    assert.ok(endedRecord.ended_at);
    assert.equal(endedRecord.revoked_at, null);
    assert.equal(endedRecord.revoked_by, null);

    const revocationCandidateId = await designatePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      membershipId: EXISTING_MEMBER_ID,
      assignmentId: EXISTING_ASSIGNMENT_ID,
      userId: PARTICIPANT_USER_ID,
      actorId: SYSTEM_ADMIN_USER_ID,
      ipAddress: TEST_AUDIT_IP,
    });
    createdAuthorityIds.add(Number(revocationCandidateId));
    await revokePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      authorityId: revocationCandidateId,
      actorId: SYSTEM_ADMIN_USER_ID,
      replacementReason: 'Integration test early removal',
      ipAddress: TEST_AUDIT_IP,
    });
    const revokedRecord = await getAuthorityRow(revocationCandidateId);
    assert.equal(revokedRecord.ended_at, null);
    assert.ok(revokedRecord.revoked_at);
    assert.equal(Number(revokedRecord.revoked_by), SYSTEM_ADMIN_USER_ID);
    assert.equal(revokedRecord.replacement_reason, 'Integration test early removal');

    const replacementSourceId = await designatePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      membershipId: EXISTING_MEMBER_ID,
      assignmentId: EXISTING_ASSIGNMENT_ID,
      userId: PARTICIPANT_USER_ID,
      actorId: SYSTEM_ADMIN_USER_ID,
      ipAddress: TEST_AUDIT_IP,
    });
    createdAuthorityIds.add(Number(replacementSourceId));
    const replacementId = await replacePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
      currentAuthorityId: replacementSourceId,
      membershipId: replacementParticipant.membershipId,
      assignmentId: replacementParticipant.assignmentId,
      userId: replacementParticipant.userId,
      actorId: SYSTEM_ADMIN_USER_ID,
      replacementReason: 'Integration test replacement',
      ipAddress: TEST_AUDIT_IP,
    });
    createdAuthorityIds.add(Number(replacementId));

    const replacedRecord = await getAuthorityRow(replacementSourceId);
    assert.equal(replacedRecord.ended_at, null);
    assert.ok(replacedRecord.revoked_at);
    assert.equal(Number(replacedRecord.revoked_by), SYSTEM_ADMIN_USER_ID);
    assert.equal(replacedRecord.replacement_reason, 'Integration test replacement');
    const replacementActive = await getActivePresidentAuthority({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
    });
    assert.equal(Number(replacementActive.id), Number(replacementId));
    assert.equal(Number(replacementActive.user_id), replacementParticipant.userId);

    const history = await listPresidentAuthorityHistory({
      organizationId: ORGANIZATION_ID,
      academicYearId: ACADEMIC_YEAR_ID,
    });
    const historyIds = new Set(history.map((record) => Number(record.id)));
    for (const id of [
      designationId,
      revocationCandidateId,
      replacementSourceId,
      replacementId,
    ]) {
      assert.ok(historyIds.has(Number(id)));
    }
    for (const record of existingHistory) {
      assert.ok(historyIds.has(Number(record.id)), 'pre-existing history remains present');
    }

    if (existingHistory.length) {
      const placeholders = existingHistory.map(() => '?').join(', ');
      const [currentHistory] = await pool.execute(
        `SELECT id, organization_id, academic_year_id, membership_id, assignment_id, user_id,
                designated_by, designated_at, ended_at, revoked_at, revoked_by, replacement_reason
         FROM organization_president_authorities
         WHERE id IN (${placeholders})
         ORDER BY id`,
        existingHistory.map((record) => record.id),
      );
      assert.deepEqual(currentHistory, existingHistory, 'pre-existing designation history is unchanged');
    }

    await assertTriggerRejected(
      `UPDATE organization_president_authorities
       SET user_id = ? WHERE id = ?`,
      [replacementParticipant.userId, designationId],
    );
    await assertTriggerRejected(
      `UPDATE organization_president_authorities
       SET replacement_reason = 'tampered' WHERE id = ?`,
      [revocationCandidateId],
    );
    assert.deepEqual(await getAuthorityRow(designationId), endedRecord);
    assert.deepEqual(await getAuthorityRow(revocationCandidateId), revokedRecord);

    const [auditRows] = await pool.execute(
      `SELECT actor_user_id, action, target_type, target_id, details
       FROM audit_logs
       WHERE actor_user_id = ? AND target_type = 'organization_president_authority'
         AND ip_address = ? AND target_id IN (?, ?, ?, ?)
       ORDER BY id`,
      [
        SYSTEM_ADMIN_USER_ID,
        TEST_AUDIT_IP,
        String(designationId),
        String(revocationCandidateId),
        String(replacementSourceId),
        String(replacementId),
      ],
    );
    const auditActions = auditRows.map((row) => row.action);
    assert.equal(auditActions.filter((action) =>
      action === 'admin.organization_president_authority_designated').length, 3);
    assert.equal(auditActions.filter((action) =>
      action === 'admin.organization_president_authority_ended').length, 1);
    assert.equal(auditActions.filter((action) =>
      action === 'admin.organization_president_authority_revoked').length, 1);
    assert.equal(auditActions.filter((action) =>
      action === 'admin.organization_president_authority_replaced').length, 1);
    for (const row of auditRows) {
      assert.equal(Number(row.actor_user_id), SYSTEM_ADMIN_USER_ID);
      assert.equal(row.target_type, 'organization_president_authority');
      const details = typeof row.details === 'string' ? JSON.parse(row.details) : row.details;
      assert.equal(Number(details.organizationId), ORGANIZATION_ID);
      assert.equal(Number(details.academicYearId), ACADEMIC_YEAR_ID);
    }
  });
}

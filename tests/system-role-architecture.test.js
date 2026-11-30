const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  SYSTEM_ROLES,
  SYSTEM_ROLE_NAMES,
  isSystemRoleName,
} = require('../config/system-roles');
const { syncOrganizationMemberRole } = require('../services/system-role.service');
const { getUserRoles } = require('../services/user.service');
const { seedRoles } = require('../database/seed');

test('system role catalog contains exactly the three approved role names', () => {
  assert.deepEqual(SYSTEM_ROLE_NAMES, ['student', 'organization_member', 'system_admin']);
  assert.deepEqual(SYSTEM_ROLES.map((role) => role.name), SYSTEM_ROLE_NAMES);
  assert.equal(new Set(SYSTEM_ROLE_NAMES).size, 3);
  assert.ok(SYSTEM_ROLE_NAMES.every(isSystemRoleName));
  assert.equal(isSystemRoleName('president'), false);
  assert.equal(isSystemRoleName('ssc_admin'), false);
});

test('organization_member synchronization grants only for active memberships', async () => {
  let activeMembership = true;
  const statements = [];
  const executor = {
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes("name = 'organization_member'")) return [[{ id: 8 }]];
      if (sql.includes('FROM organization_members om')) {
        return [activeMembership ? [{ active: 1 }] : []];
      }
      return [{ affectedRows: 1 }];
    },
  };

  await syncOrganizationMemberRole(executor, 42);
  assert.ok(statements.some(({ sql }) => sql.startsWith('INSERT IGNORE INTO user_roles')));
  assert.ok(!statements.some(({ sql }) => sql.startsWith('DELETE ur FROM user_roles')));
  assert.match(
    statements.find(({ sql }) => sql.includes('FROM organization_members om')).sql,
    /om\.membership_status = 'active'[\s\S]*o\.organization_status = 'active'/,
  );

  activeMembership = false;
  statements.length = 0;
  await syncOrganizationMemberRole(executor, 42);
  assert.ok(!statements.some(({ sql }) => sql.startsWith('INSERT IGNORE INTO user_roles')));
  assert.ok(statements.some(({ sql }) => sql.startsWith('DELETE ur FROM user_roles')));
});

test('user role retrieval is restricted to canonical roles and active organization membership', async (t) => {
  let query;
  let parameters;
  t.mock.method(pool, 'execute', async (sql, params) => {
    query = sql;
    parameters = params;
    return [[{ name: 'student', description: 'Student' }]];
  });

  const roles = await getUserRoles(42);
  assert.deepEqual(roles.map((role) => role.name), ['student']);
  assert.deepEqual(parameters, [42, ...SYSTEM_ROLE_NAMES]);
  assert.ok(parameters.every((parameter) => typeof parameter !== 'object'));
  assert.match(query, /r\.name IN \(\?, \?, \?\)/);
  assert.match(query, /om\.membership_status = 'active'/);
  assert.match(query, /o\.organization_status = 'active'/);
});

test('role seeder excludes all canonical roles with separate prepared parameters', async (t) => {
  let query;
  let parameters;
  const inserts = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.startsWith('SELECT name FROM roles')) {
      query = sql;
      parameters = params;
      const currentRoles = SYSTEM_ROLE_NAMES.map((name) => ({ name }));
      return [
        currentRoles.filter((role) => !params.includes(role.name)),
        [],
      ];
    }

    inserts.push({ sql, params });
    return [{ affectedRows: 1 }, []];
  });

  await seedRoles();

  assert.equal(
    query,
    'SELECT name FROM roles WHERE name NOT IN (?, ?, ?)',
  );
  assert.deepEqual(parameters, SYSTEM_ROLE_NAMES);
  assert.ok(parameters.every((name) => typeof name === 'string'));
  assert.equal(inserts.length, SYSTEM_ROLE_NAMES.length);
});

test('role migration validates legacy assignments before archiving or cleanup', () => {
  const migration = fs.readFileSync(
    path.join(__dirname, '..', 'database', 'migrations', '046_system_role_structure.sql'),
    'utf8',
  );
  assert.doesNotMatch(migration, /^\s*USE\s+/im);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS `schema_migrations`/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS `legacy_system_role_assignments`/);
  assert.match(migration, /CALL `apply_046_system_role_structure`\(\)/);
  assert.match(migration, /DROP PROCEDURE `apply_046_system_role_structure`/);

  const procedureStart = migration.indexOf('CREATE PROCEDURE `apply_046_system_role_structure`');
  const procedureEnd = migration.indexOf('END//', procedureStart);
  const procedure = migration.slice(procedureStart, procedureEnd);
  const startTransactionIndex = procedure.indexOf('START TRANSACTION;');
  const unknownGuardIndex = procedure.indexOf('unsupported legacy roles');
  const conflictGuardIndex = procedure.indexOf('conflicting archived assignment metadata');
  const conflictGuardStart = procedure.indexOf('  IF EXISTS (', unknownGuardIndex + 1);
  const archiveIndex = procedure.indexOf('INSERT IGNORE INTO `legacy_system_role_assignments`');
  const staleMembershipDeleteIndex = procedure.indexOf('DELETE ur');
  const legacyAssignmentDeleteIndex = procedure.indexOf('DELETE ur', staleMembershipDeleteIndex + 1);
  const roleCatalogDeleteIndex = procedure.indexOf('DELETE FROM `roles`');
  const markerIndex = procedure.indexOf("VALUES ('046_system_role_structure');");

  assert.ok(procedureStart >= 0);
  assert.ok(startTransactionIndex >= 0);
  assert.ok(unknownGuardIndex > startTransactionIndex);
  assert.ok(conflictGuardIndex > unknownGuardIndex);
  assert.ok(archiveIndex > conflictGuardIndex);
  assert.ok(staleMembershipDeleteIndex > archiveIndex);
  assert.ok(legacyAssignmentDeleteIndex > staleMembershipDeleteIndex);
  assert.ok(roleCatalogDeleteIndex > legacyAssignmentDeleteIndex);
  assert.ok(markerIndex > roleCatalogDeleteIndex);
  assert.ok(procedure.indexOf('COMMIT;') > markerIndex);
  assert.match(procedure, /DECLARE EXIT HANDLER FOR SQLEXCEPTION[\s\S]*ROLLBACK;[\s\S]*RESIGNAL;/);

  const supportedLegacyRoles = [
    'organization_officer',
    'college_council',
    'campus_council',
    'supreme_student_council',
    'ssc_staff',
    'ssc_admin',
  ];
  const unknownRoleGuard = procedure.slice(startTransactionIndex, archiveIndex);
  const conflictGuard = procedure.slice(conflictGuardStart, archiveIndex);
  for (const roleName of supportedLegacyRoles) {
    assert.ok(unknownRoleGuard.includes(`'${roleName}'`));
    assert.ok(conflictGuard.includes(`'${roleName}'`));
  }
  assert.match(unknownRoleGuard, /SIGNAL SQLSTATE '45000'/);
  assert.match(conflictGuard, /archived\.role_id <=> r\.id/);
  assert.match(conflictGuard, /archived\.role_description <=> r\.description/);
  assert.match(conflictGuard, /archived\.assigned_at <=> ur\.assigned_at/);
  assert.match(conflictGuard, /archived\.assigned_by <=> ur\.assigned_by/);
  assert.match(conflictGuard, /SIGNAL SQLSTATE '45000'/);

  assert.match(migration, /UNIQUE KEY `uq_legacy_system_role_user_name` \(`user_id`, `role_name`\)/);
  assert.match(procedure, /INSERT IGNORE INTO `legacy_system_role_assignments`/);
  assert.match(procedure, /JOIN `legacy_system_role_assignments` archived/);
  assert.match(procedure, /INSERT IGNORE INTO `schema_migrations`/);
  assert.doesNotMatch(procedure, /SELECT[\s\S]*FROM `schema_migrations`/);
  assert.doesNotMatch(procedure, /UPDATE\s+`?roles/i);

  const legacyRoleConversionIndex = procedure.indexOf(
    'INSERT IGNORE INTO `user_roles` (`user_id`, `role_id`)',
    archiveIndex + 1,
  );
  const legacyRoleConversion = procedure.slice(
    legacyRoleConversionIndex,
    procedure.indexOf(';', legacyRoleConversionIndex),
  );
  assert.match(legacyRoleConversion, /SELECT DISTINCT ur\.user_id, student_role\.id/);
  assert.match(legacyRoleConversion, /legacy_role\.name IN \(/);
  for (const roleName of supportedLegacyRoles) {
    assert.ok(legacyRoleConversion.includes(`'${roleName}'`));
  }
  assert.doesNotMatch(legacyRoleConversion, /system_admin_role|system_admin\.id/);

  const membershipGrantIndex = procedure.indexOf(
    'INSERT IGNORE INTO `user_roles` (`user_id`, `role_id`)',
    procedure.indexOf('INSERT IGNORE INTO `user_roles` (`user_id`, `role_id`)', archiveIndex + 1) + 1,
  );
  const staleMembershipDeleteWhereIndex = procedure.indexOf(
    "WHERE r.name = 'organization_member'",
    membershipGrantIndex,
  );
  const membershipGrant = procedure.slice(membershipGrantIndex, staleMembershipDeleteWhereIndex);
  assert.match(membershipGrant, /SELECT DISTINCT om\.user_id, member_role\.id/);
  assert.match(membershipGrant, /om\.membership_status = 'active'/);
  assert.match(membershipGrant, /o\.organization_status = 'active'/);

  const staleMembershipCleanup = procedure.slice(
    staleMembershipDeleteWhereIndex,
    legacyAssignmentDeleteIndex,
  );
  assert.match(staleMembershipCleanup, /NOT EXISTS/);
  assert.match(staleMembershipCleanup, /om\.user_id = ur\.user_id/);
  assert.match(staleMembershipCleanup, /om\.membership_status = 'active'/);
  assert.match(staleMembershipCleanup, /o\.organization_status = 'active'/);
  assert.doesNotMatch(staleMembershipCleanup, /om\.organization_id\s*=/);
  assert.doesNotMatch(
    procedure,
    /(?:UPDATE|DELETE FROM)\s+`?organization_members|organization_year|user_permissions/i,
  );
  assert.match(procedure, /WHERE r\.name NOT IN \('student', 'organization_member', 'system_admin'\)/);
  assert.match(procedure, /WHERE `name` NOT IN \('student', 'organization_member', 'system_admin'\)/);
  assert.match(procedure, /INSERT IGNORE INTO `roles`[\s\S]*?'student'[\s\S]*?'organization_member'[\s\S]*?'system_admin'/);

  const schema = fs.readFileSync(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
  assert.match(schema, /PRIMARY KEY \(`user_id`, `role_id`\)/);
  assert.match(schema, /INSERT IGNORE INTO `roles`[\s\S]*?'student'[\s\S]*?'organization_member'[\s\S]*?'system_admin'/);
  assert.doesNotMatch(schema, /legacy_system_role_assignments|INSERT IGNORE INTO `user_roles`/);
});

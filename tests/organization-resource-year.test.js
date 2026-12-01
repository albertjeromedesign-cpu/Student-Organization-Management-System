const assert = require('node:assert/strict');
const test = require('node:test');
const { pool } = require('../config/database');
const {
  assertOrganizationResourceMutationAllowed,
  getOrganizationYearIdForResource,
} = require('../services/organization-resource-year.service');

function installYearAuthorizationMock(t, {
  isSystemAdmin = false,
  currentYearId = 2026,
  assignment = true,
  catalogYearExists = true,
} = {}) {
  const queries = [];
  t.mock.method(pool, 'execute', async (sql) => {
    queries.push(sql);
    if (sql.includes("r.name = 'system_admin'")) {
      return [isSystemAdmin ? [{ 1: 1 }] : []];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [currentYearId === null
        ? []
        : [{ id: currentYearId, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [assignment ? [{
        id: 1,
        position_id: 3,
        position_title: 'Treasurer',
        membership_role: 'officer',
        position_is_active: 1,
      }] : []];
    }
    if (sql.includes('FROM organization_year_catalog') && !sql.includes('oy.')) {
      return [catalogYearExists ? [{ academic_year_id: 2025 }] : []];
    }
    throw new Error(`Unexpected resource-year query: ${sql}`);
  });
  return queries;
}

test('regular members can mutate only current-year resources', async (t) => {
  installYearAuthorizationMock(t);

  await assert.doesNotReject(() => assertOrganizationResourceMutationAllowed(pool, {
    organizationId: 7,
    academicYearId: 2026,
    actorId: 44,
  }));
  await assert.rejects(
    assertOrganizationResourceMutationAllowed(pool, {
      organizationId: 7,
      academicYearId: 2025,
      actorId: 44,
    }),
    { name: 'OrganizationResourceYearError', status: 403 }
  );
  await assert.rejects(
    assertOrganizationResourceMutationAllowed(pool, {
      organizationId: 7,
      academicYearId: null,
      actorId: 44,
    }),
    { name: 'OrganizationResourceYearError', status: 403 }
  );
});

test('System Admin bypasses resource-year mutation restrictions', async (t) => {
  installYearAuthorizationMock(t, { isSystemAdmin: true });

  await assert.doesNotReject(() => assertOrganizationResourceMutationAllowed(pool, {
    organizationId: 7,
    academicYearId: null,
    actorId: 44,
  }));
});

test('regular resource creation is bound to the active year and rejects submitted historical years', async (t) => {
  installYearAuthorizationMock(t);

  const academicYearId = await getOrganizationYearIdForResource({
    organizationId: 7,
    actorId: 44,
  });
  assert.equal(academicYearId, 2026);
  await assert.rejects(
    getOrganizationYearIdForResource({
      organizationId: 7,
      actorId: 44,
      requestedAcademicYearId: 2025,
    }),
    { name: 'OrganizationResourceYearError', status: 403 }
  );
});

test('a current assignment is required to create resources', async (t) => {
  installYearAuthorizationMock(t, { assignment: false });

  await assert.rejects(
    getOrganizationYearIdForResource({
      organizationId: 7,
      actorId: 44,
    }),
    { name: 'OrganizationResourceYearError', status: 403 }
  );
});

test('System Admin can assign a selected organization catalog year for resource creation', async (t) => {
  installYearAuthorizationMock(t, { isSystemAdmin: true, catalogYearExists: true });

  const academicYearId = await getOrganizationYearIdForResource({
    organizationId: 7,
    actorId: 44,
    requestedAcademicYearId: 2025,
  });
  assert.equal(academicYearId, 2025);
});


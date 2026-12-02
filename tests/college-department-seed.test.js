const assert = require("node:assert/strict");
const test = require("node:test");
const { seedCollegeDepartments } = require("../database/seed");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createSeedConnection(existingOrganizations = []) {
  const organizations = clone(existingOrganizations);
  const statements = [];
  let nextId = 100;
  let transactionSnapshot = null;
  let commitCount = 0;
  let rollbackCount = 0;

  const connection = {
    beginTransaction: async () => {
      transactionSnapshot = clone(organizations);
    },
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes("FROM organizations")) {
        return [
          organizations
            .filter(({ name }) => name === params[0])
            .slice(0, 2)
            .map((organization) => ({ ...organization })),
        ];
      }

      if (sql.startsWith("INSERT INTO organizations")) {
        const id = nextId++;
        organizations.push({
          id,
          name: params[0],
          description: params[1],
          organization_status: "active",
          join_eligibility: "department_only",
          join_department_id: null,
          is_college_department: 1,
        });
        return [{ insertId: id }];
      }

      if (sql.startsWith("UPDATE organizations")) {
        const organization = organizations.find(
          ({ id }) => Number(id) === Number(params[0]),
        );
        if (sql.includes("SET is_college_department = 1")) {
          if (
            organization?.organization_status === "active" &&
            Number(organization.is_college_department) !== 1
          ) {
            organization.is_college_department = 1;
            return [{ affectedRows: 1 }];
          }
          return [{ affectedRows: 0 }];
        }

        if (sql.includes("SET join_department_id = id")) {
          if (
            organization?.organization_status === "active" &&
            Number(organization.is_college_department) === 1 &&
            organization.join_eligibility === "department_only" &&
            organization.join_department_id === null
          ) {
            organization.join_department_id = organization.id;
            return [{ affectedRows: 1 }];
          }
          return [{ affectedRows: 0 }];
        }
      }

      throw new Error(`Unexpected seed query: ${sql}`);
    },
    commit: async () => {
      commitCount += 1;
    },
    rollback: async () => {
      organizations.splice(
        0,
        organizations.length,
        ...transactionSnapshot.map((organization) => ({ ...organization })),
      );
      rollbackCount += 1;
    },
    release: () => {},
  };

  return {
    connection,
    organizations,
    statements,
    get commitCount() { return commitCount; },
    get rollbackCount() { return rollbackCount; },
  };
}

async function getCanonicalOrganizations() {
  const fake = createSeedConnection();
  await seedCollegeDepartments(fake.connection);
  return clone(fake.organizations);
}

test("targeted seed leaves all six correctly configured departments unchanged and is idempotent", async () => {
  const canonical = await getCanonicalOrganizations();
  const fake = createSeedConnection(canonical);
  const before = clone(fake.organizations);

  assert.deepEqual(await seedCollegeDepartments(fake.connection), {
    inserted: 0,
    repaired: 0,
    alreadyPresent: 6,
  });
  assert.deepEqual(fake.organizations, before);
  assert.equal(
    fake.statements.some(({ sql }) => sql.startsWith("UPDATE organizations")),
    false,
  );
  assert.equal(fake.commitCount, 1);

  assert.deepEqual(await seedCollegeDepartments(fake.connection), {
    inserted: 0,
    repaired: 0,
    alreadyPresent: 6,
  });
  assert.deepEqual(fake.organizations, before);
  assert.equal(
    fake.statements.filter(({ sql }) => sql.startsWith("INSERT INTO organizations")).length,
    0,
  );
  assert.equal(fake.commitCount, 2);
  assert.equal(fake.rollbackCount, 0);
});

test("targeted seed repairs five exact legacy records and inserts only missing CHS", async () => {
  const canonical = await getCanonicalOrganizations();
  const chs = canonical.find(({ name }) => name.includes("Health Sciences"));
  const existingIds = [2, 3, 4, 6, 7];
  const legacyOrganizations = canonical
    .filter(({ name }) => name !== chs.name)
    .map((organization, index) => ({
      ...organization,
      id: existingIds[index],
      description: `Preserved description for ${existingIds[index]}`,
      organization_status: "active",
      is_college_department: 0,
      join_eligibility: "all_students",
      join_department_id: null,
      membership_applications_open: 1,
    }));
  const originalRows = clone(legacyOrganizations);
  const fake = createSeedConnection(legacyOrganizations);

  assert.deepEqual(await seedCollegeDepartments(fake.connection), {
    inserted: 1,
    repaired: 5,
    alreadyPresent: 0,
  });
  assert.equal(fake.organizations.length, 6);

  for (const original of originalRows) {
    const repaired = fake.organizations.find(({ name }) => name === original.name);
    assert.ok(repaired);
    assert.equal(repaired.id, original.id);
    assert.equal(repaired.name, original.name);
    assert.equal(repaired.description, original.description);
    assert.equal(repaired.organization_status, original.organization_status);
    assert.equal(repaired.membership_applications_open, original.membership_applications_open);
    assert.equal(repaired.is_college_department, 1);
    assert.equal(repaired.join_eligibility, original.join_eligibility);
    assert.equal(repaired.join_department_id, original.join_department_id);
  }

  const inserted = fake.organizations.find(({ name }) => name === chs.name);
  assert.ok(inserted);
  assert.equal(inserted.id, 100);
  assert.equal(inserted.description, chs.description);
  assert.equal(inserted.organization_status, "active");
  assert.equal(inserted.is_college_department, 1);
  assert.equal(inserted.join_eligibility, "department_only");
  assert.equal(Number(inserted.join_department_id), Number(inserted.id));

  const beforeSecondRun = clone(fake.organizations);
  const updateCount = fake.statements.filter(({ sql }) => sql.startsWith("UPDATE organizations")).length;
  const insertCount = fake.statements.filter(({ sql }) => sql.startsWith("INSERT INTO organizations")).length;
  assert.deepEqual(await seedCollegeDepartments(fake.connection), {
    inserted: 0,
    repaired: 0,
    alreadyPresent: 6,
  });
  assert.deepEqual(fake.organizations, beforeSecondRun);
  assert.equal(
    fake.statements.filter(({ sql }) => sql.startsWith("UPDATE organizations")).length,
    updateCount,
  );
  assert.equal(
    fake.statements.filter(({ sql }) => sql.startsWith("INSERT INTO organizations")).length,
    insertCount,
  );
});

test("targeted seed rejects duplicate matching names", async () => {
  const canonical = await getCanonicalOrganizations();
  const duplicate = { ...canonical[0], id: canonical[0].id + 1 };
  const fake = createSeedConnection([canonical[0], duplicate]);
  const before = clone(fake.organizations);

  await assert.rejects(
    seedCollegeDepartments(fake.connection),
    /Multiple organizations match College Department/,
  );
  assert.deepEqual(fake.organizations, before);
  assert.equal(fake.commitCount, 0);
  assert.equal(fake.rollbackCount, 1);
});

test("targeted seed rejects inactive matching organizations", async () => {
  const canonical = await getCanonicalOrganizations();
  const inactive = { ...canonical[0], organization_status: "inactive" };
  const fake = createSeedConnection([inactive]);

  await assert.rejects(
    seedCollegeDepartments(fake.connection),
    /is inactive/,
  );
  assert.equal(fake.organizations[0].organization_status, "inactive");
  assert.equal(fake.commitCount, 0);
  assert.equal(fake.rollbackCount, 1);
});

test("targeted seed classifies known departments without changing their join restrictions", async () => {
  const canonical = await getCanonicalOrganizations();
  const departmentStates = [
    { join_eligibility: "all_students", join_department_id: null },
    { join_eligibility: "department_only", join_department_id: null },
    { join_eligibility: "department_only", join_department_id: 5 },
    { join_eligibility: "all_students", join_department_id: 5 },
  ];

  for (const departmentState of departmentStates) {
    const existing = { ...canonical[0], id: 50, is_college_department: 0, ...departmentState };
    const fake = createSeedConnection([existing]);
    assert.deepEqual(await seedCollegeDepartments(fake.connection), {
      inserted: 5,
      repaired: 1,
      alreadyPresent: 0,
    });
    const repaired = fake.organizations.find(({ id }) => id === existing.id);
    assert.equal(repaired.is_college_department, 1);
    assert.equal(repaired.join_eligibility, departmentState.join_eligibility);
    assert.equal(repaired.join_department_id, departmentState.join_department_id);
  }
});

test("targeted seed rolls back earlier repairs when a later record is inconsistent", async () => {
  const canonical = await getCanonicalOrganizations();
  const firstLegacyRecord = {
    ...canonical[0],
    id: 2,
    is_college_department: 0,
    join_eligibility: "all_students",
    join_department_id: null,
  };
  const laterInconsistentRecord = {
    ...canonical[1],
    id: 3,
    organization_status: "inactive",
    is_college_department: 0,
    join_department_id: null,
  };
  const fake = createSeedConnection([firstLegacyRecord, laterInconsistentRecord]);
  const before = clone(fake.organizations);

  await assert.rejects(
    seedCollegeDepartments(fake.connection),
    /is inactive/,
  );
  assert.ok(
    fake.statements.some(
      ({ sql }) => sql.startsWith("UPDATE organizations") &&
        sql.includes("SET is_college_department = 1"),
    ),
  );
  assert.deepEqual(fake.organizations, before);
  assert.equal(fake.commitCount, 0);
  assert.equal(fake.rollbackCount, 1);
});

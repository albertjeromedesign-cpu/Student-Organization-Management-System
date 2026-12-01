const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { pool } = require("../config/database");
const {
  DEMO_ACCOUNT_ORGANIZATION_NAMES,
  getOrganizationDemoAccounts,
  seedOrganizationDemoAccounts,
} = require("../database/seed");
const { SYSTEM_ROLE_NAMES } = require("../config/system-roles");
const { hashPassword, verifyPassword } = require("../utils/password");

const originalGetConnection = pool.getConnection;
afterEach(() => {
  pool.getConnection = originalGetConnection;
});

function makeSeedDatabase() {
  let state = {
    organizations: DEMO_ACCOUNT_ORGANIZATION_NAMES.map((name, index) => ({
      id: index + 10,
      name,
      organization_status: "active",
    })),
    years: DEMO_ACCOUNT_ORGANIZATION_NAMES.map((name, index) => ({
      organization_id: index + 10,
      academic_year_id: index + 501,
      is_active: 1,
    })),
    roles: [
      { id: 1, name: "student" },
      { id: 2, name: "organization_member" },
      { id: 3, name: "system_admin" },
    ],
    users: [],
    userRoles: [],
    memberships: [],
    applications: [],
    positions: [],
    directoryMembers: [],
    audits: [],
    nextUserId: 100,
    nextMembershipId: 1,
    nextApplicationId: 1,
    nextPositionId: 1,
    nextDirectoryMemberId: 1,
  };
  let transactionSnapshot = null;
  let roleLookup = null;

  const connection = {
    async beginTransaction() {
      transactionSnapshot = JSON.parse(JSON.stringify(state));
    },
    async commit() {
      transactionSnapshot = null;
    },
    async rollback() {
      if (transactionSnapshot) state = transactionSnapshot;
      transactionSnapshot = null;
    },
    release() {},
    async execute(sql, params = []) {
      if (/^SELECT id, name, organization_status/.test(sql)) {
        const names = params;
        return [
          state.organizations.filter((row) =>
            names.includes(row.name),
          ),
        ];
      }

      if (/^SELECT organization_id, academic_year_id/.test(sql)) {
        const organizationIds = params.map(Number);
        return [
          state.years.filter(
            (row) =>
              organizationIds.includes(Number(row.organization_id)) &&
              Number(row.is_active) === 1,
          ),
        ];
      }

      if (/^SELECT id, name FROM roles/.test(sql)) {
        roleLookup = { sql, params: [...params] };
        return [[...state.roles]];
      }

      if (/^INSERT IGNORE INTO organization_year_positions/.test(sql)) {
        const [organizationId, academicYearId, title, sortOrder] = params;
        const existing = state.positions.find(
          (row) =>
            row.organization_id === organizationId &&
            row.academic_year_id === academicYearId &&
            row.title === title,
        );
        if (!existing) {
          state.positions.push({
            id: state.nextPositionId++,
            organization_id: organizationId,
            academic_year_id: academicYearId,
            title,
            sort_order: sortOrder,
            is_active: 1,
          });
        }
        return [{ affectedRows: existing ? 0 : 1 }];
      }

      if (/^SELECT id, is_active FROM organization_year_positions/.test(sql)) {
        const [organizationId, academicYearId, title] = params;
        return [
          state.positions.filter(
            (row) =>
              row.organization_id === organizationId &&
              row.academic_year_id === academicYearId &&
              row.title === title,
          ),
        ];
      }

      if (/^SELECT id, username, email, first_name/.test(sql)) {
        const [email, legacyEmail, username] = params;
        return [
          state.users.filter(
            (user) =>
              user.email === email ||
              user.email === legacyEmail ||
              (username && user.username === username),
          ),
        ];
      }

      if (/^SELECT u\.id, u\.username, u\.email/.test(sql)) {
        const [organizationId, positionTitle] = params;
        const membership = state.memberships.find(
          (row) =>
            Number(row.organization_id) === Number(organizationId) &&
            row.position_title === positionTitle,
        );
        const user = membership
          ? state.users.find((row) => Number(row.id) === Number(membership.user_id))
          : null;
        return [user ? [{ ...user }] : []];
      }

      if (/^SELECT id, organization_id, position_title/.test(sql)) {
        const [userId] = params;
        return [
          state.memberships.filter(
            (membership) => Number(membership.user_id) === Number(userId),
          ),
        ];
      }

      if (/^SELECT r.name FROM user_roles/.test(sql)) {
        const [userId] = params;
        const assignedRoleIds = state.userRoles
          .filter((row) => Number(row.user_id) === Number(userId))
          .map((row) => Number(row.role_id));
        return [
          state.roles
            .filter((role) => assignedRoleIds.includes(Number(role.id)))
            .map((role) => ({ name: role.name })),
        ];
      }

      if (/^INSERT IGNORE INTO user_roles/.test(sql)) {
        const [userId, roleId] = params;
        if (
          !state.userRoles.some(
            (row) =>
              Number(row.user_id) === Number(userId) &&
              Number(row.role_id) === Number(roleId),
          )
        ) {
          state.userRoles.push({ user_id: userId, role_id: roleId });
        }
        return [{ affectedRows: 1 }];
      }

      if (/^SELECT id, user_id FROM organization_members/.test(sql)) {
        const [organizationId, positionTitle] = params;
        return [
          state.memberships
            .filter(
              (row) =>
                Number(row.organization_id) === Number(organizationId) &&
                row.position_title === positionTitle,
            )
            .map(({ id, user_id }) => ({ id, user_id })),
        ];
      }

      if (/^SELECT id, membership_role, position_title/.test(sql)) {
        const [organizationId, userId] = params;
        return [
          state.memberships.filter(
            (row) =>
              Number(row.organization_id) === Number(organizationId) &&
              Number(row.user_id) === Number(userId),
          ),
        ];
      }

      if (/^UPDATE users/.test(sql)) {
        const [
          username,
          firstName,
          lastName,
          email,
          departmentId,
          userId,
        ] = params;
        const user = state.users.find(
          (row) => Number(row.id) === Number(userId),
        );
        Object.assign(user, {
          username,
          first_name: firstName,
          last_name: lastName,
          email,
          account_status: "active",
          college_department_id: departmentId,
        });
        return [{ affectedRows: 1 }];
      }

      if (/^INSERT INTO users/.test(sql)) {
        const [
          username,
          firstName,
          lastName,
          email,
          passwordHash,
          departmentId,
        ] = params;
        const id = state.nextUserId++;
        state.users.push({
          id,
          username,
          first_name: firstName,
          last_name: lastName,
          email,
          password_hash: passwordHash,
          account_status: "active",
          college_department_id: departmentId,
        });
        return [{ insertId: id, affectedRows: 1 }];
      }

      if (/^INSERT INTO organization_members/.test(sql)) {
        const [organizationId, userId, positionTitle] = params;
        state.memberships.push({
          id: state.nextMembershipId++,
          organization_id: organizationId,
          user_id: userId,
          membership_role: "member",
          position_title: positionTitle,
          membership_status: "active",
        });
        return [{ affectedRows: 1 }];
      }

      if (/^UPDATE organization_members/.test(sql)) {
        const [positionTitle, id] = params;
        const membership = state.memberships.find(
          (row) => Number(row.id) === Number(id),
        );
        Object.assign(membership, {
          position_title: positionTitle,
          membership_status: "active",
        });
        return [{ affectedRows: 1 }];
      }

      if (/^SELECT id, position_title, membership_status\s+FROM organization_members/.test(sql)) {
        const [organizationId, userId] = params;
        const membership = state.memberships.find(
          (row) => Number(row.organization_id) === Number(organizationId)
            && Number(row.user_id) === Number(userId),
        );
        return [
          membership
            ? [{
                id: membership.id,
                position_title: membership.position_title,
                membership_status: membership.membership_status,
              }]
            : [],
        ];
      }

      if (/^SELECT id FROM membership_applications/.test(sql)) {
        const [organizationId, userId] = params;
        const status = /status = 'approved'/.test(sql)
          ? "approved"
          : "pending";
        return [
          state.applications
            .filter(
              (row) =>
                Number(row.organization_id) === Number(organizationId) &&
                Number(row.user_id) === Number(userId) &&
                row.status === status,
            )
            .slice(0, 1),
        ];
      }

      if (/^UPDATE membership_applications/.test(sql)) {
        const [id] = params;
        const application = state.applications.find(
          (row) => Number(row.id) === Number(id),
        );
        Object.assign(application, {
          status: "approved",
          review_note: "Approved as a designated organization demo officer.",
        });
        return [{ affectedRows: 1 }];
      }

      if (/^INSERT INTO membership_applications/.test(sql)) {
        const [organizationId, userId] = params;
        state.applications.push({
          id: state.nextApplicationId++,
          organization_id: organizationId,
          user_id: userId,
          status: "approved",
          message: "Designated organization demo officer account.",
          review_note:
            "Approved as a designated organization demo officer.",
        });
        return [{ insertId: state.nextApplicationId - 1, affectedRows: 1 }];
      }

      if (/^SELECT id FROM roles WHERE name = 'organization_member'/.test(sql)) {
        return [
          state.roles.filter((role) => role.name === "organization_member"),
        ];
      }

      if (/^SELECT 1\s+FROM organization_members om/.test(sql)) {
        const [userId] = params;
        const hasActiveMembership = state.memberships.some((membership) => {
          const organization = state.organizations.find(
            (row) =>
              Number(row.id) === Number(membership.organization_id),
          );
          return (
            Number(membership.user_id) === Number(userId) &&
            membership.membership_status === "active" &&
            organization?.organization_status === "active"
          );
        });
        return [hasActiveMembership ? [{ 1: 1 }] : []];
      }

      if (/^SELECT id, user_id, position_id, is_listed\s+FROM organization_year_members/.test(sql)) {
        const [organizationId, academicYearId, userId, positionId] = params;
        return [
          state.directoryMembers.filter(
            (row) =>
              Number(row.organization_id) === Number(organizationId) &&
              Number(row.academic_year_id) === Number(academicYearId) &&
              (Number(row.user_id) === Number(userId) ||
                Number(row.position_id) === Number(positionId)),
          ),
        ];
      }

      if (/^UPDATE organization_year_members/.test(sql)) {
        if (/SET position_id =/.test(sql)) {
          const [positionId, id] = params;
          const directoryMember = state.directoryMembers.find(
            (row) => Number(row.id) === Number(id),
          );
          Object.assign(directoryMember, {
            position_id: positionId,
            is_listed: 1,
          });
        } else {
          const [userId, id] = params;
          const directoryMember = state.directoryMembers.find(
            (row) => Number(row.id) === Number(id),
          );
          Object.assign(directoryMember, { user_id: userId, is_listed: 1 });
        }
        return [{ affectedRows: 1 }];
      }

      if (/^INSERT INTO organization_year_members/.test(sql)) {
        const [organizationId, academicYearId, userId, positionId] = params;
        state.directoryMembers.push({
          id: state.nextDirectoryMemberId++,
          organization_id: organizationId,
          academic_year_id: academicYearId,
          user_id: userId,
          position_id: positionId,
          is_listed: 1,
        });
        return [{ affectedRows: 1 }];
      }

      if (/INSERT INTO audit_logs/.test(sql)) {
        state.audits.push(params);
        return [{ affectedRows: 1 }];
      }

      assert.fail(`Unexpected database query in demo-account seeder: ${sql}`);
    },
  };

  pool.getConnection = async () => connection;
  return {
    get state() {
      return state;
    },
    get roleLookup() {
      return roleLookup;
    },
  };
}

test("the seven demo organizations define 70 unique designated accounts without organization codes", () => {
  const accounts = getOrganizationDemoAccounts();
  const counts = new Map();
  for (const account of accounts) {
    counts.set(
      account.organizationName,
      (counts.get(account.organizationName) || 0) + 1,
    );
    assert.match(account.email, /^[a-z0-9.]+@my\.cspc\.edu\.ph$/);
    assert.ok(account.position);
    assert.equal(Object.hasOwn(account, "membershipRole"), false);
    assert.equal(account.firstName, "Demo");
    if (account.organizationName !== "Supreme Student Council") {
      assert.equal(account.lastName, account.position);
    }
    assert.ok(!Object.hasOwn(account, "password"));
    assert.ok(!Object.hasOwn(account, "permissions"));
    assert.ok(!Object.hasOwn(account, "organizationCode"));
    assert.ok(!Object.hasOwn(account, "collegeDepartmentCode"));
  }

  assert.equal(accounts.length, 70);
  assert.equal(new Set(accounts.map((account) => account.email)).size, 70);
  assert.deepEqual(
    [...counts.entries()].sort(),
    DEMO_ACCOUNT_ORGANIZATION_NAMES.map((name) => [name, 10]).sort(),
  );
  assert.equal(
    accounts.filter((account) => !account.isCollegeDepartmentOrganization).length,
    10,
  );
  assert.equal(
    accounts.filter((account) => account.isCollegeDepartmentOrganization).length,
    60,
  );
});

test("seeding creates approved active memberships and idempotent current-year officer assignments", async () => {
  const accounts = getOrganizationDemoAccounts();
  const database = makeSeedDatabase();
  const roleIds = new Map(
    database.state.roles.map((role) => [role.name, Number(role.id)]),
  );
  const legacyHash = await hashPassword("PreviousDemoCredential2025!");
  const legacyAccounts = [
    accounts.find((account) => account.organizationName === "Supreme Student Council"),
    accounts.find((account) => account.isCollegeDepartmentOrganization),
  ];
  const legacyIds = new Set();

  legacyAccounts.forEach((account, index) => {
    const organization = database.state.organizations.find(
      (row) => row.name === account.organizationName,
    );
    const id = index + 1;
    legacyIds.add(id);
    database.state.users.push({
      id,
      username: account.username,
      email: account.email,
      first_name: account.firstName,
      last_name: account.lastName,
      password_hash: legacyHash,
      account_status: "active",
      college_department_id: account.isCollegeDepartmentOrganization
        ? organization.id
        : null,
    });
    database.state.memberships.push({
      id,
      organization_id: organization.id,
      user_id: id,
      membership_role: "member",
      position_title: account.position,
      membership_status: "active",
    });
    database.state.userRoles.push(
      { user_id: id, role_id: roleIds.get("student") },
      { user_id: id, role_id: roleIds.get("organization_member") },
    );
    if (index === 0) {
      database.state.applications.push({
        id: 1,
        organization_id: organization.id,
        user_id: id,
        status: "pending",
      });
      database.state.nextApplicationId = 2;
    }
  });

  const firstResult = await seedOrganizationDemoAccounts(false);
  assert.equal(firstResult.created, 68);
  assert.equal(firstResult.updated, 2);
  const expectedRolePlaceholders = SYSTEM_ROLE_NAMES.map(() => "?").join(", ");
  assert.equal(
    database.roleLookup.sql,
    `SELECT id, name FROM roles WHERE name IN (${expectedRolePlaceholders})`,
  );
  assert.deepEqual(database.roleLookup.params, SYSTEM_ROLE_NAMES);
  assert.ok(database.roleLookup.params.every((name) => typeof name === "string"));
  for (const name of DEMO_ACCOUNT_ORGANIZATION_NAMES) {
    assert.equal(firstResult.byOrganization[name].created + firstResult.byOrganization[name].updated, 10);
  }

  const state = database.state;
  assert.equal(state.users.length, 70);
  assert.equal(state.memberships.length, 70);
  assert.equal(state.applications.length, 70);
  assert.equal(state.directoryMembers.length, 70);
  assert.equal(state.positions.length, 70);
  const newlyCreatedUsers = state.users.filter((user) => !legacyIds.has(user.id));
  assert.equal(new Set(newlyCreatedUsers.map((user) => user.password_hash)).size, 68);
  assert.ok(state.applications.every((application) => application.status === "approved"));
  assert.ok(
    state.memberships.every(
      (membership) => membership.membership_status === "active",
    ),
  );

  for (const account of accounts) {
    const user = state.users.find((row) => row.email === account.email);
    const organization = state.organizations.find(
      (row) => row.name === account.organizationName,
    );
    const membership = state.memberships.find(
      (row) =>
        Number(row.organization_id) === Number(organization.id) &&
        Number(row.user_id) === Number(user.id),
    );
    const application = state.applications.find(
      (row) =>
        Number(row.organization_id) === Number(organization.id) &&
        Number(row.user_id) === Number(user.id),
    );
    const directoryMember = state.directoryMembers.find(
      (row) =>
        Number(row.organization_id) === Number(organization.id) &&
        Number(row.user_id) === Number(user.id),
    );

    assert.equal(user.account_status, "active");
    assert.match(user.password_hash, /^\$2[aby]\$12\$/);
    if (legacyIds.has(user.id)) {
      assert.equal(user.password_hash, legacyHash);
      assert.equal(
        await verifyPassword("PreviousDemoCredential2025!", user.password_hash),
        true,
      );
      assert.equal(
        await verifyPassword("OrbitDemo#2026!", user.password_hash),
        false,
      );
    } else {
      assert.equal(
        await verifyPassword("OrbitDemo#2026!", user.password_hash),
        true,
      );
    }
    assert.equal(membership.position_title, account.position);
    assert.equal(membership.membership_role, "member");
    assert.equal(membership.membership_status, "active");
    assert.equal(application.status, "approved");
    assert.equal(
      Number(directoryMember.academic_year_id),
      Number(
        state.years.find((year) => year.organization_id === organization.id)
          .academic_year_id,
      ),
    );
    assert.equal(
      Number(directoryMember.position_id),
      Number(
        state.positions.find(
          (position) =>
            Number(position.organization_id) === Number(organization.id) &&
            position.title === account.position,
        ).id,
      ),
    );
    assert.equal(
      Number(user.college_department_id || 0),
      account.isCollegeDepartmentOrganization ? Number(organization.id) : 0,
    );

    const assignedRoles = state.userRoles
      .filter((row) => Number(row.user_id) === Number(user.id))
      .map(
        (row) =>
          state.roles.find(
            (role) => Number(role.id) === Number(row.role_id),
          ).name,
      )
      .sort();
    assert.deepEqual(assignedRoles, ["organization_member", "student"]);
  }

  assert.ok(SYSTEM_ROLE_NAMES.includes("student"));
  assert.ok(SYSTEM_ROLE_NAMES.includes("organization_member"));
  assert.ok(SYSTEM_ROLE_NAMES.includes("system_admin"));
  assert.equal(SYSTEM_ROLE_NAMES.length, 3);
  const hashesBeforeRerun = new Map(
    state.users.map((user) => [user.id, user.password_hash]),
  );
  const secondResult = await seedOrganizationDemoAccounts(false);
  assert.equal(secondResult.created, 0);
  assert.equal(secondResult.updated, 0);
  assert.equal(secondResult.alreadyPresent, 70);
  assert.equal(state.users.length, 70);
  assert.equal(state.memberships.length, 70);
  assert.equal(state.applications.length, 70);
  assert.equal(state.directoryMembers.length, 70);
  assert.equal(state.positions.length, 70);
  assert.ok(
    state.users.every(
      (user) => user.password_hash === hashesBeforeRerun.get(user.id),
    ),
  );
});

test("an unrelated account at a designated email causes a full rollback", async () => {
  const database = makeSeedDatabase();
  database.state.users.push({
    id: 1,
    username: null,
    email: getOrganizationDemoAccounts()[0].email,
    first_name: "Unrelated",
    last_name: "Account",
    password_hash: "not-a-demo-password",
    account_status: "active",
    college_department_id: null,
  });
  const before = JSON.stringify(database.state);

  await assert.rejects(
    seedOrganizationDemoAccounts(false),
    /does not match the designated demo identity/,
  );
  assert.equal(JSON.stringify(database.state), before);
});

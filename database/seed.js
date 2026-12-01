const { pool, closePool } = require("../config/database");
const { loadConfig } = require("../config/env");
const { hashPassword } = require("../utils/password");
const { logAuditEvent } = require("../services/audit.service");
const { SYSTEM_ROLES, SYSTEM_ROLE_NAMES } = require("../config/system-roles");
const { syncOrganizationMemberRole } = require("../services/system-role.service");
const { getCollegeDepartmentName } = require("../services/college-department.service");

const INITIAL_ROLES = SYSTEM_ROLES;

const DEMO_ORGANIZATIONS = [];

const DISALLOWED_PROD_PASSWORDS = new Set([
  "admin",
  "admin123",
  "password",
  "password123",
  "AdminBootstrap2026!",
  "12345678",
  "cspcorbit",
]);

const DEMO_ACCOUNT_PASSWORD = "OrbitDemo#2026!";
const COLLEGE_COUNCIL_POSITIONS = Object.freeze([
  { key: "governor", title: "Governor", membershipRole: "president" },
  { key: "vice_governor", title: "Vice Governor", membershipRole: "officer" },
  {
    key: "executive_secretary",
    title: "Executive Secretary",
    membershipRole: "officer",
  },
  {
    key: "deputy_secretary",
    title: "Deputy Secretary",
    membershipRole: "officer",
  },
  {
    key: "chief_finance_officer",
    title: "Chief Finance Officer",
    membershipRole: "officer",
  },
  {
    key: "deputy_finance_officer",
    title: "Deputy Finance Officer",
    membershipRole: "officer",
  },
  { key: "auditor", title: "Auditor", membershipRole: "member" },
  {
    key: "business_manager",
    title: "Business Manager",
    membershipRole: "officer",
  },
  {
    key: "public_relations_officer",
    title: "Public Relations Officer",
    membershipRole: "officer",
  },
  {
    key: "chief_ethical_standards_officer",
    title: "Chief Ethical Standards Officer",
    membershipRole: "member",
  },
]);
const COLLEGE_COUNCIL_DEMO_ORGANIZATIONS = Object.freeze([
  { name: "College of Arts and Sciences – College Student Council" },
  { name: "College of Computer Studies – Student Council" },
  { name: "College of Engineering and Architecture – College Student Council" },
  { name: "College of Technological and Developmental Education – College Student Council" },
  { name: "College of Tourism, Hospitality and Business Management – College Student Council" },
  { name: "College of Health Sciences – Student Council" },
]);
const SSC_DEMO_ACCOUNTS = [
  {
    firstName: "Demo",
    lastName: "SSC President",
    email: "ssc.president@my.cspc.edu.ph",
    position: "SSC President",
    membershipRole: "president",
  },
  {
    firstName: "Demo",
    lastName: "VP for Internal Affairs",
    email: "ssc.vp.internal@my.cspc.edu.ph",
    position: "Vice President for Internal Affairs",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "VP for External Affairs",
    email: "ssc.vp.external@my.cspc.edu.ph",
    position: "Vice President for External Affairs",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Executive Secretary",
    email: "ssc.secretary@my.cspc.edu.ph",
    position: "Executive Secretary",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Chief Finance Officer",
    email: "ssc.finance@my.cspc.edu.ph",
    position: "Chief Finance Officer",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Deputy Finance Officer",
    email: "ssc.deputy.finance@my.cspc.edu.ph",
    position: "Deputy Finance Officer",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Audit Commissioner",
    email: "ssc.audit@my.cspc.edu.ph",
    position: "Audit Commissioner",
    membershipRole: "member",
  },
  {
    firstName: "Demo",
    lastName: "Business Manager",
    email: "ssc.business@my.cspc.edu.ph",
    position: "Business Manager",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Public Relations Officer",
    email: "ssc.pro@my.cspc.edu.ph",
    position: "Public Relations Officer",
    membershipRole: "officer",
  },
  {
    firstName: "Demo",
    lastName: "Chief Ethical Standards Officer",
    email: "ssc.ethics@my.cspc.edu.ph",
    position: "Chief Ethical Standards Officer",
    membershipRole: "member",
  },
];

const DEMO_ACCOUNT_ORGANIZATION_NAMES = Object.freeze([
  "Supreme Student Council",
  ...COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map((organization) => organization.name),
]);

function getOrganizationAccountAlias(organizationName) {
  const departmentName = getCollegeDepartmentName({ name: organizationName }) || organizationName;
  return departmentName
    .toLowerCase()
    .replace(/^college of\s+/, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 16)
    .replace(/_+$/g, "");
}

function getOrganizationDemoAccounts(organizationNames = DEMO_ACCOUNT_ORGANIZATION_NAMES) {
  const requestedNames = new Set(organizationNames);
  const accounts = [];

  if (requestedNames.has("Supreme Student Council")) {
    SSC_DEMO_ACCOUNTS.forEach((account, index) => {
      accounts.push({
        ...account,
        organizationName: "Supreme Student Council",
        username: null,
        isCollegeDepartmentOrganization: false,
        sortOrder: index + 1,
      });
    });
  }

  for (const organization of COLLEGE_COUNCIL_DEMO_ORGANIZATIONS) {
    if (!requestedNames.has(organization.name)) continue;
    const accountAlias = getOrganizationAccountAlias(organization.name);
    COLLEGE_COUNCIL_POSITIONS.forEach((position, index) => {
      const username = `${accountAlias}_${position.key}`;
      accounts.push({
        firstName: "Demo",
        lastName: position.title,
        email: `council.${accountAlias.replace(/_/g, ".")}.${position.key.replace(/_/g, ".")}@my.cspc.edu.ph`,
        username,
        organizationName: organization.name,
        position: position.title,
        membershipRole: position.membershipRole,
        isCollegeDepartmentOrganization: true,
        sortOrder: index + 1,
      });
    });
  }

  return accounts;
}

function createDemoSeedResult(organizationNames) {
  return {
    created: 0,
    updated: 0,
    alreadyPresent: 0,
    byOrganization: Object.fromEntries(
      organizationNames.map((name) => [
        name,
        { created: 0, updated: 0, alreadyPresent: 0 },
      ]),
    ),
  };
}

function recordDemoSeedOutcome(result, organizationName, outcome) {
  result[outcome] += 1;
  result.byOrganization[organizationName][outcome] += 1;
}

function isExpectedDemoAccount(account, user, memberships, organizationId) {
  const matchesName =
    user.first_name === account.firstName &&
    user.last_name === account.lastName;
  const matchesUsername = account.username && user.username === account.username;
  const matchesMembership = memberships.some(
    (membership) =>
      Number(membership.organization_id) === organizationId &&
      (membership.position_title === account.position ||
        membership.position_title === null),
  );
  const matchesEmail = user.email === account.email;

  return (matchesName && matchesMembership)
    || (matchesEmail && matchesUsername);
}

async function seedOrganizationDemoAccounts(
  isProduction,
  organizationNames = DEMO_ACCOUNT_ORGANIZATION_NAMES,
) {
  if (isProduction) {
    console.log(
      "[seed] Production environment detected: skipping organization demo accounts.",
    );
    return createDemoSeedResult(organizationNames);
  }

  const accounts = getOrganizationDemoAccounts(organizationNames);
  if (accounts.length !== organizationNames.length * 10) {
    throw new Error("[seed] Every demo organization must define exactly ten officer accounts.");
  }

  const result = createDemoSeedResult(organizationNames);
  const connection = await pool.getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;

    const placeholders = organizationNames.map(() => "?").join(",");
    const [organizationRows] = await connection.execute(
      `SELECT id, name, organization_status
       FROM organizations
       WHERE name IN (${placeholders})
       FOR UPDATE`,
      organizationNames,
    );
    const organizationByName = new Map(
      organizationRows.map((organization) => [
        organization.name,
        organization,
      ]),
    );
    const missingOrganizations = organizationNames.filter((name) => {
      const organization = organizationByName.get(name);
      return (
        !organization ||
        organization.organization_status !== "active"
      );
    });
    if (missingOrganizations.length) {
      throw new Error(
        `[seed] Active demo organizations are missing or misconfigured: ${missingOrganizations.join(", ")}.`,
      );
    }

    const organizationIds = organizationNames.map(
      (name) => Number(organizationByName.get(name).id),
    );
    const [activeYearRows] = await connection.execute(
      `SELECT organization_id, academic_year_id
       FROM organization_year_catalog
       WHERE organization_id IN (${organizationIds.map(() => "?").join(",")})
         AND is_active = 1
       FOR UPDATE`,
      organizationIds,
    );
    const academicYearByOrganization = new Map();
    for (const row of activeYearRows) {
      const name = organizationNames.find(
        (organizationName) =>
          Number(organizationByName.get(organizationName).id) ===
          Number(row.organization_id),
      );
      if (!name) continue;
      const yearIds = academicYearByOrganization.get(name) || [];
      yearIds.push(Number(row.academic_year_id));
      academicYearByOrganization.set(name, yearIds);
    }
    const invalidActiveYears = organizationNames.filter(
      (name) => (academicYearByOrganization.get(name) || []).length !== 1,
    );
    if (invalidActiveYears.length) {
      throw new Error(
        `[seed] Each demo organization must have exactly one active academic year before officer accounts can be seeded: ${invalidActiveYears.join(", ")}.`,
      );
    }

    const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => "?").join(", ");
    const [roleRows] = await connection.execute(
      `SELECT id, name FROM roles WHERE name IN (${roleNamePlaceholders})`,
      [...SYSTEM_ROLE_NAMES],
    );
    const roleIds = new Map(roleRows.map((role) => [role.name, Number(role.id)]));
    if (!roleIds.has("student") || !roleIds.has("organization_member")) {
      throw new Error(
        "[seed] Required canonical system roles are missing; seed the system role catalog first.",
      );
    }

    const positionIds = new Map();
    for (const organizationName of organizationNames) {
      const organizationId = Number(organizationByName.get(organizationName).id);
      const academicYearId = academicYearByOrganization.get(organizationName)[0];
      const organizationAccounts = accounts.filter(
        (account) => account.organizationName === organizationName,
      );
      for (const account of organizationAccounts) {
        await connection.execute(
          `INSERT IGNORE INTO organization_year_positions
             (organization_id, academic_year_id, title, sort_order)
           VALUES (?, ?, ?, ?)`,
          [organizationId, academicYearId, account.position, account.sortOrder],
        );
        const [positionRows] = await connection.execute(
          `SELECT id, is_active FROM organization_year_positions
           WHERE organization_id = ? AND academic_year_id = ? AND title = ?
           LIMIT 1 FOR UPDATE`,
          [organizationId, academicYearId, account.position],
        );
        if (!positionRows.length || Number(positionRows[0].is_active) !== 1) {
          throw new Error(
            `[seed] Active academic-year position "${account.position}" is unavailable for ${organizationName}.`,
          );
        }
        positionIds.set(
          `${organizationName}:${account.position}`,
          Number(positionRows[0].id),
        );
      }
    }

    for (const account of accounts) {
      const organizationId = Number(
        organizationByName.get(account.organizationName).id,
      );
      const academicYearId =
        academicYearByOrganization.get(account.organizationName)[0];
      const positionId = positionIds.get(
        `${account.organizationName}:${account.position}`,
      );
      await seedOrganizationDemoAccount({
        connection,
        account,
        organizationId,
        academicYearId,
        positionId,
        roleIds,
        result,
      });
    }

    await connection.commit();
    transactionStarted = false;
    console.log(`[seed] Organization demo accounts: ${JSON.stringify(result)}.`);
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Organization demo account seeding failed and could not be rolled back.",
        );
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function seedOrganizationDemoAccount({
  connection,
  account,
  organizationId,
  academicYearId,
  positionId,
  roleIds,
  result,
}) {
  const [userRows] = await connection.execute(
    `SELECT id, username, email, first_name, last_name, password_hash,
            account_status, college_department_id
     FROM users
     WHERE email = ? OR username = ?
     FOR UPDATE`,
    [account.email, account.username || account.email],
  );
  if (!userRows.length) {
    const [existingPositionRows] = await connection.execute(
      `SELECT u.id, u.username, u.email, u.first_name, u.last_name,
              u.password_hash, u.account_status, u.college_department_id
       FROM organization_members om
       INNER JOIN users u ON u.id = om.user_id
       WHERE om.organization_id = ? AND om.position_title = ?
       FOR UPDATE`,
      [organizationId, account.position],
    );
    userRows.push(...existingPositionRows);
  }
  if (userRows.length > 1) {
    throw new Error(
      `[seed] Conflicting existing identities were found for demo account ${account.email}.`,
    );
  }

  let user = userRows[0] || null;
  let created = false;
  let changed = false;
  if (user) {
    const [memberships] = await connection.execute(
      `SELECT id, organization_id, membership_role, position_title, membership_status
       FROM organization_members
       WHERE user_id = ?
       FOR UPDATE`,
      [user.id],
    );
    if (!isExpectedDemoAccount(account, user, memberships, organizationId)) {
      throw new Error(
        `[seed] Existing account ${account.email} does not match the designated demo identity; it was not modified.`,
      );
    }

    const [userRoleRows] = await connection.execute(
      `SELECT r.name FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?`,
      [user.id],
    );
    if (userRoleRows.some((role) => role.name === "system_admin")) {
      throw new Error(
        `[seed] Refusing to modify designated demo identity ${account.email} because it has the system_admin role.`,
      );
    }

    const desiredUsername = account.username || user.username;
    const desiredDepartmentId = account.isCollegeDepartmentOrganization
      ? organizationId
      : user.college_department_id;
    changed =
      user.email !== account.email ||
      user.username !== desiredUsername ||
      user.first_name !== account.firstName ||
      user.last_name !== account.lastName ||
      user.account_status !== "active" ||
      Number(user.college_department_id || 0) !==
        Number(desiredDepartmentId || 0);
    if (changed) {
      await connection.execute(
        `UPDATE users
         SET username = ?, first_name = ?, last_name = ?, email = ?,
             account_status = 'active', college_department_id = ?
         WHERE id = ?`,
        [
          desiredUsername,
          account.firstName,
          account.lastName,
          account.email,
          desiredDepartmentId || null,
          user.id,
        ],
      );
    }
  } else {
    const demoPasswordHash = await hashPassword(DEMO_ACCOUNT_PASSWORD);
    const [userResult] = await connection.execute(
      `INSERT INTO users
         (username, first_name, last_name, email, password_hash, account_status, college_department_id)
       VALUES (?, ?, ?, ?, ?, 'active', ?)`,
      [
        account.username,
        account.firstName,
        account.lastName,
        account.email,
        demoPasswordHash,
        account.isCollegeDepartmentOrganization ? organizationId : null,
      ],
    );
    user = {
      id: Number(userResult.insertId),
      email: account.email,
    };
    created = true;
    changed = true;
  }

  const userId = Number(user.id);
  await connection.execute(
    "INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)",
    [userId, roleIds.get("student")],
  );

  const [occupyingMemberships] = await connection.execute(
    `SELECT id, user_id FROM organization_members
     WHERE organization_id = ? AND position_title = ?
     FOR UPDATE`,
    [organizationId, account.position],
  );
  if (
    occupyingMemberships.some(
      (membership) => Number(membership.user_id) !== userId,
    )
  ) {
    throw new Error(
      `[seed] The ${account.position} position in ${account.organizationName} is already assigned to another account.`,
    );
  }

  const [membershipRows] = await connection.execute(
    `SELECT id, membership_role, position_title, membership_status
     FROM organization_members
     WHERE organization_id = ? AND user_id = ?
     FOR UPDATE`,
    [organizationId, userId],
  );
  if (membershipRows.length > 1) {
    throw new Error(
      `[seed] Duplicate membership records were found for ${account.email} in ${account.organizationName}.`,
    );
  }
  if (membershipRows.length) {
    const membership = membershipRows[0];
    if (
      membership.membership_role !== account.membershipRole ||
      membership.position_title !== account.position ||
      membership.membership_status !== "active"
    ) {
      await connection.execute(
        `UPDATE organization_members
         SET membership_role = ?, position_title = ?, membership_status = 'active'
         WHERE id = ?`,
        [account.membershipRole, account.position, membership.id],
      );
      changed = true;
    }
  } else {
    await connection.execute(
      `INSERT INTO organization_members
         (organization_id, user_id, membership_role, position_title, membership_status, joined_at)
       VALUES (?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)`,
      [organizationId, userId, account.membershipRole, account.position],
    );
    changed = true;
  }

  const [approvedApplications] = await connection.execute(
    `SELECT id FROM membership_applications
     WHERE organization_id = ? AND user_id = ? AND status = 'approved'
     ORDER BY reviewed_at DESC, id DESC
     LIMIT 1 FOR UPDATE`,
    [organizationId, userId],
  );
  if (!approvedApplications.length) {
    const [pendingApplications] = await connection.execute(
      `SELECT id FROM membership_applications
       WHERE organization_id = ? AND user_id = ? AND status = 'pending'
       ORDER BY submitted_at DESC, id DESC
       LIMIT 1 FOR UPDATE`,
      [organizationId, userId],
    );
    if (pendingApplications.length) {
      await connection.execute(
        `UPDATE membership_applications
         SET status = 'approved', reviewed_at = CURRENT_TIMESTAMP,
             review_note = 'Approved as a designated organization demo officer.'
         WHERE id = ?`,
        [pendingApplications[0].id],
      );
    } else {
      await connection.execute(
        `INSERT INTO membership_applications
           (organization_id, user_id, message, status, reviewed_at, review_note)
         VALUES (?, ?, 'Designated organization demo officer account.', 'approved',
                 CURRENT_TIMESTAMP, 'Approved as a designated organization demo officer.')`,
        [organizationId, userId],
      );
    }
    changed = true;
  }
  await syncOrganizationMemberRole(connection, userId);

  const [directoryRows] = await connection.execute(
    `SELECT id, user_id, position_id, is_listed
     FROM organization_year_members
     WHERE organization_id = ? AND academic_year_id = ?
       AND (user_id = ? OR position_id = ?)
     FOR UPDATE`,
    [organizationId, academicYearId, userId, positionId],
  );
  const memberAssignment = directoryRows.find(
    (row) => Number(row.user_id) === userId,
  );
  const positionAssignment = directoryRows.find(
    (row) => Number(row.position_id) === positionId,
  );
  if (
    positionAssignment &&
    positionAssignment.user_id !== null &&
    Number(positionAssignment.user_id) !== userId
  ) {
    throw new Error(
      `[seed] The ${account.position} directory position in ${account.organizationName} is already assigned to another account.`,
    );
  }
  if (
    memberAssignment &&
    memberAssignment.position_id !== null &&
    Number(memberAssignment.position_id) !== positionId
  ) {
    throw new Error(
      `[seed] Account ${account.email} already has a different position in the active directory.`,
    );
  }
  if (memberAssignment) {
    if (
      Number(memberAssignment.position_id || 0) !== positionId ||
      Number(memberAssignment.is_listed) !== 1
    ) {
      await connection.execute(
        `UPDATE organization_year_members
         SET position_id = ?, is_listed = 1
         WHERE id = ?`,
        [positionId, memberAssignment.id],
      );
      changed = true;
    }
  } else if (positionAssignment) {
    await connection.execute(
      `UPDATE organization_year_members
       SET user_id = ?, is_listed = 1
       WHERE id = ?`,
      [userId, positionAssignment.id],
    );
    changed = true;
  } else {
    await connection.execute(
      `INSERT INTO organization_year_members
         (organization_id, academic_year_id, user_id, position_id)
       VALUES (?, ?, ?, ?)`,
      [organizationId, academicYearId, userId, positionId],
    );
    changed = true;
  }

  if (changed) {
    await logAuditEvent({
      actorUserId: userId,
      action: created
        ? "demo.organization_officer.created"
        : "demo.organization_officer.updated",
      targetType: "user",
      targetId: userId,
      details: {
        email: account.email,
        organizationName: account.organizationName,
        position: account.position,
        isCollegeDepartmentOrganization: account.isCollegeDepartmentOrganization,
      },
      connection,
    });
  }

  recordDemoSeedOutcome(
    result,
    account.organizationName,
    created ? "created" : changed ? "updated" : "alreadyPresent",
  );
}

async function seedSscDemoAccounts(isProduction) {
  return seedOrganizationDemoAccounts(isProduction, ["SSC"]);
}

async function seedRoles() {
  console.log("[seed] Seeding system roles...");
  const roleNamePlaceholders = SYSTEM_ROLE_NAMES.map(() => "?").join(", ");
  const [legacyRoles] = await pool.execute(
    `SELECT name FROM roles WHERE name NOT IN (${roleNamePlaceholders})`,
    SYSTEM_ROLE_NAMES,
  );
  if (legacyRoles.length) {
    throw new Error(
      "[seed] Apply database/migrations/046_system_role_structure.sql before seeding the role catalog.",
    );
  }
  for (const role of INITIAL_ROLES) {
    await pool.execute(
      `INSERT INTO roles (name, description)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE description = VALUES(description)`,
      [role.name, role.description],
    );
  }
  console.log(`[seed] ${INITIAL_ROLES.length} system roles verified.`);
}

const COUNCIL_ORGANIZATIONS = [
  {
    name: "Supreme Student Council",
    description: "Supreme Student Council governing body",
    joinEligibility: "all_students",
  },
  {
    name: "College of Arts and Sciences – College Student Council",
    description: "College of Arts and Sciences – College Student Council",
    joinEligibility: "department_only",
  },
  {
    name: "College of Computer Studies – Student Council",
    description: "College of Computer Studies – Student Council",
    joinEligibility: "department_only",
  },
  {
    name: "College of Engineering and Architecture – College Student Council",
    description:
      "College of Engineering and Architecture – College Student Council",
    joinEligibility: "department_only",
  },
  {
    name: "College of Health Sciences – Student Council",
    description: "College of Health Sciences – Student Council",
    joinEligibility: "department_only",
  },
  {
    name: "College of Technological and Developmental Education – College Student Council",
    description:
      "College of Technological and Developmental Education – College Student Council",
    joinEligibility: "department_only",
  },
  {
    name: "College of Tourism, Hospitality and Business Management – College Student Council",
    description:
      "College of Tourism, Hospitality and Business Management – College Student Council",
    joinEligibility: "department_only",
  },
];

async function seedOrganizations() {
  if (!DEMO_ORGANIZATIONS.length) {
    return;
  }
  console.log("[seed] Seeding demo organizations...");
  for (const org of DEMO_ORGANIZATIONS) {
    const [existingRows] = await pool.execute(
      "SELECT id FROM organizations WHERE name = ? LIMIT 1",
      [org.name],
    );
    if (existingRows.length) {
      await pool.execute(
        "UPDATE organizations SET description = ? WHERE id = ?",
        [org.description, existingRows[0].id],
      );
    } else {
      await pool.execute(
        `INSERT INTO organizations (name, description, organization_status)
         VALUES (?, ?, 'active')`,
        [org.name, org.description],
      );
    }
  }
  console.log(
    `[seed] ${DEMO_ORGANIZATIONS.length} demo organizations verified.`,
  );
}

async function seedCouncilOrganizations() {
  console.log("[seed] Seeding council organizations...");
  for (const org of COUNCIL_ORGANIZATIONS) {
    const [organizationRows] = await pool.execute(
      "SELECT id FROM organizations WHERE name = ? LIMIT 1",
      [org.name],
    );
    let organizationId;
    if (organizationRows.length) {
      organizationId = Number(organizationRows[0].id);
      await pool.execute(
        "UPDATE organizations SET description = ? WHERE id = ?",
        [org.description, organizationId],
      );
    } else {
      const [result] = await pool.execute(
        `INSERT INTO organizations
         (name, description, organization_status, join_eligibility, join_department_id)
         VALUES (?, ?, 'active', ?, NULL)`,
        [org.name, org.description, org.joinEligibility],
      );
      organizationId = Number(result.insertId);
    }

    if (org.joinEligibility === "department_only") {
      await pool.execute(
        `UPDATE organizations
         SET join_eligibility = 'department_only',
             join_department_id = id
         WHERE id = ?`,
        [organizationId],
      );
    }
  }
  console.log(
    `[seed] ${COUNCIL_ORGANIZATIONS.length} council organizations verified.`,
  );
}

async function seedCollegeDepartments(connection) {
  const ownsConnection = !connection;
  const executor = connection || await pool.getConnection();
  const departments = COUNCIL_ORGANIZATIONS.filter(
    (organization) => organization.joinEligibility === "department_only",
  );
  let inserted = 0;
  let repaired = 0;
  let alreadyPresent = 0;

  try {
    await executor.beginTransaction();
    for (const department of departments) {
      const [existingRows] = await executor.execute(
        `SELECT id, join_eligibility, join_department_id, organization_status
         FROM organizations
         WHERE name = ?
         ORDER BY id
         LIMIT 2
         FOR UPDATE`,
        [department.name],
      );
      if (existingRows.length > 1) {
        throw new Error(
          `[seed] Multiple organizations match College Department "${department.name}"; resolve the duplicate before seeding.`,
        );
      }

      if (existingRows.length === 1) {
        const existing = existingRows[0];
        if (existing.organization_status !== "active") {
          throw new Error(
            `[seed] Existing organization "${department.name}" is inactive; no existing data was changed.`,
          );
        }

        if (
          existing.join_eligibility === "department_only" &&
          Number(existing.join_department_id) === Number(existing.id)
        ) {
          alreadyPresent += 1;
          continue;
        }

        if (
          existing.join_eligibility === "all_students" &&
          existing.join_department_id === null
        ) {
          const [updateResult] = await executor.execute(
            `UPDATE organizations
             SET join_eligibility = 'department_only',
                 join_department_id = id
             WHERE id = ?
               AND organization_status = 'active'
               AND join_eligibility = 'all_students'
               AND join_department_id IS NULL`,
            [existing.id],
          );
          if (updateResult.affectedRows !== 1) {
            throw new Error(
              `[seed] Existing organization "${department.name}" changed during repair; no changes were committed.`,
            );
          }
          repaired += 1;
          continue;
        }

        throw new Error(
          `[seed] Existing organization "${department.name}" has an unexpected eligibility or department link; no changes were committed.`,
        );
      }

      const [result] = await executor.execute(
        `INSERT INTO organizations
         (name, description, organization_status, join_eligibility, join_department_id)
         VALUES (?, ?, 'active', 'department_only', NULL)`,
        [department.name, department.description],
      );
      const [updateResult] = await executor.execute(
        `UPDATE organizations
         SET join_department_id = id
         WHERE id = ?
           AND organization_status = 'active'
           AND join_eligibility = 'department_only'
           AND join_department_id IS NULL`,
        [result.insertId],
      );
      if (updateResult.affectedRows !== 1) {
        throw new Error(
          `[seed] Could not self-link the new College Department "${department.name}".`,
        );
      }
      inserted += 1;
    }

    await executor.commit();
    return { inserted, repaired, alreadyPresent };
  } catch (error) {
    await executor.rollback();
    throw error;
  } finally {
    if (ownsConnection) executor.release();
  }
}

async function seedCouncilAccounts(isProduction) {
  console.log(
    "[seed] Generic council account seeding is disabled; the dedicated 70-account organization seed is used.",
  );
}

async function seedCollegeCouncilPositionAccounts(isProduction) {
  const organizationNames = COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map(
    (organization) => organization.name,
  );
  return seedOrganizationDemoAccounts(isProduction, organizationNames);
}

async function seedEvents() {
  console.log(
    "[seed] Event seeding is disabled; events are created through the organization workflow.",
  );
}

async function seedDevelopmentAccounts(isProduction) {
  // Obsolete demo accounts (student.demo@cspc.edu.ph, officer.demo@cspc.edu.ph)
  // have been cleaned up and are not re-seeded.
  return;
}

async function seedDevelopmentSampleData(isProduction) {
  if (isProduction) {
    console.log(
      "[seed] Production environment detected: skipping development sample records.",
    );
    return;
  }
  // Development sample records previously attached to obsolete demo accounts/organizations
  // are skipped per database cleanup requirements.
  return;
}

async function seedAdminUser(config) {
  const email = config.seed.adminEmail;
  const password = config.seed.adminPassword;

  if (!email || !password) {
    console.log(
      "[seed] Notice: SEED_ADMIN_EMAIL or SEED_ADMIN_PASSWORD is not set.",
    );
    console.log("[seed] Skipping bootstrap administrator creation.");
    console.log(
      '[seed] To provision an admin, set both variables in your .env file and run "npm run db:seed".',
    );
    return;
  }

  if (config.isProduction) {
    if (password.length < 12) {
      console.error(
        "[seed] Refusing to seed administrator: SEED_ADMIN_PASSWORD must be at least 12 characters in production.",
      );
      return;
    }
    if (DISALLOWED_PROD_PASSWORDS.has(password)) {
      console.error(
        "[seed] Refusing to seed administrator: weak or predictable default password rejected in production.",
      );
      return;
    }
  }

  // Never promote existing accounts silently
  const [existing] = await pool.execute(
    "SELECT id FROM users WHERE email = ?",
    [email],
  );
  if (existing.length > 0) {
    console.log(`[seed] An account with email "${email}" already exists.`);
    console.log(
      "[seed] Refusing to modify or silently promote an existing account. Skipping.",
    );
    return;
  }

  console.log(
    `[seed] Provisioning bootstrap administrator account for "${email}"...`,
  );
  const passwordHash = await hashPassword(password);

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [res] = await connection.execute(
      `INSERT INTO users (first_name, last_name, email, password_hash, account_status)
       VALUES ('System', 'Administrator', ?, ?, 'active')`,
      [email, passwordHash],
    );
    const userId = res.insertId;

    const [adminRole] = await connection.execute(
      "SELECT id FROM roles WHERE name = 'system_admin' LIMIT 1",
    );
    if (adminRole.length > 0) {
      await connection.execute(
        "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
        [userId, adminRole[0].id],
      );
    }
    await connection.execute(
      `INSERT IGNORE INTO user_permissions (user_id, permission_key, granted_by, granted_at)
       VALUES (?, 'system.permission_manage', NULL, CURRENT_TIMESTAMP)`,
      [userId],
    );

    await logAuditEvent({
      actorUserId: userId,
      action: "auth.role.assigned",
      targetType: "user",
      targetId: userId,
      details: { role: "system_admin", method: "cli_bootstrap_seed" },
      connection,
    });

    await connection.commit();
    console.log(
      `[seed] Successfully created bootstrap system administrator (${email}).`,
    );
    console.log(
      "[seed] IMPORTANT: Remove or clear SEED_ADMIN_PASSWORD from your .env file to prevent unintended re-seeding.",
    );
  } catch (error) {
    await connection.rollback();
    console.error("[seed] Error provisioning administrator:", error.message);
    throw error;
  } finally {
    connection.release();
  }
}

async function ensureDevelopmentBootstrap(configOverride) {
  const config = configOverride || loadConfig();
  if (config.isProduction) {
    return;
  }

  console.log(
    `[seed] Ensuring local development bootstrap data for ${config.nodeEnv}...`,
  );
  await seedRoles();
  await seedCouncilOrganizations();
  await seedOrganizations();
  await seedEvents();
  await seedDevelopmentAccounts(false);
  await seedDevelopmentSampleData(false);
  await seedAdminUser(config);
  await seedOrganizationDemoAccounts(false);
}

async function main() {
  const config = loadConfig();
  console.log(
    `[seed] Starting CSPC ORBIT database seeding (${config.nodeEnv})...`,
  );

  try {
    await seedRoles();
    await seedCouncilOrganizations();
    await seedOrganizations();
    await seedEvents();
    await seedDevelopmentAccounts(config.isProduction);
    await seedDevelopmentSampleData(config.isProduction);
    await seedAdminUser(config);
    await seedOrganizationDemoAccounts(config.isProduction);
    console.log("[seed] Seeding completed successfully.");
  } catch (error) {
    console.error("[seed] Seeding failed:", error);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("[seed] Fatal error:", err);
    process.exit(1);
  });
}

module.exports = {
  ensureDevelopmentBootstrap,
  seedRoles,
  seedCouncilOrganizations,
  seedCollegeDepartments,
  seedCouncilAccounts,
  seedOrganizationDemoAccounts,
  seedCollegeCouncilPositionAccounts,
  seedSscDemoAccounts,
  SSC_DEMO_ACCOUNTS,
  COLLEGE_COUNCIL_DEMO_ORGANIZATIONS,
  COLLEGE_COUNCIL_POSITIONS,
  DEMO_ACCOUNT_ORGANIZATION_NAMES,
  getOrganizationDemoAccounts,
  seedOrganizations,
  seedEvents,
  seedDevelopmentAccounts,
  seedDevelopmentSampleData,
  seedAdminUser,
  main,
};

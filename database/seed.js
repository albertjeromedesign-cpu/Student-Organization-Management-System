const { pool, closePool } = require("../config/database");
const { loadConfig } = require("../config/env");
const { hashPassword, validatePasswordPolicy } = require("../utils/password");
const { logAuditEvent } = require("../services/audit.service");

const INITIAL_ROLES = [
  {
    name: "student",
    description: "Regular student member of the CSPC campus community",
  },
  {
    name: "organization_officer",
    description:
      "Authorized officer representing a recognized student organization",
  },
  {
    name: "ssc_staff",
    description:
      "Supreme Student Council staff member assisting in student affairs",
  },
  {
    name: "ssc_admin",
    description:
      "Supreme Student Council administrative officer with oversight responsibilities",
  },
  {
    name: "system_admin",
    description:
      "Central IT and system administrator responsible for platform infrastructure",
  },
  {
    name: "saso_reviewer",
    description: "Student Affairs and Services Office proposal reviewer",
  },
];

const DEMO_ORGANIZATIONS = [];

const DEMO_SAMPLE_TASKS = [
  {
    title: "DEMO SAMPLE: Confirm workshop facilitators",
    description:
      "Confirm student facilitators and collect their workshop availability.",
    priority: "high",
    status: "in_progress",
    dueDaysFromNow: 7,
  },
  {
    title: "DEMO SAMPLE: Prepare project exhibit checklist",
    description:
      "Draft a checklist for display tables, power access, and project descriptions.",
    priority: "normal",
    status: "todo",
    dueDaysFromNow: 14,
  },
  {
    title: "DEMO SAMPLE: Review last term activity notes",
    description: "Review prior planning notes and list items to carry forward.",
    priority: "low",
    status: "completed",
    dueDaysFromNow: -3,
  },
];

const DISALLOWED_PROD_PASSWORDS = new Set([
  "admin",
  "admin123",
  "password",
  "password123",
  "AdminBootstrap2026!",
  "12345678",
  "cspcorbit",
]);

const REVIEWER_DEMO_ACCOUNTS = Object.freeze([
  {
    role: "College Council Adviser",
    organizationCode: "CAS-CSC",
    username: "cas_csc_adviser",
    email: "cas_csc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CAS-CSC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "College Council Adviser",
    organizationCode: "CCS-SC",
    username: "ccs_sc_adviser",
    email: "ccs_sc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CCS-SC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "College Council Adviser",
    organizationCode: "CEA-CSC",
    username: "cea_csc_adviser",
    email: "cea_csc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CEA-CSC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "College Council Adviser",
    organizationCode: "CTDE-CSC",
    username: "ctde_csc_adviser",
    email: "ctde_csc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CTDE-CSC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "College Council Adviser",
    organizationCode: "CTHBM-CSC",
    username: "cthbm_csc_adviser",
    email: "cthbm_csc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CTHBM-CSC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "College Council Adviser",
    organizationCode: "CHS-SC",
    username: "chs_sc_adviser",
    email: "chs_sc_adviser@cspc-orbit.test",
    firstName: "Demo",
    lastName: "CHS-SC Adviser",
    globalRole: "college_council",
    membershipRole: "adviser",
    positionTitle: "Council Adviser",
    permissions: [],
  },
  {
    role: "SASO Reviewer",
    organizationCode: "SASO",
    username: "saso_reviewer",
    email: "saso_reviewer@cspc-orbit.test",
    firstName: "Demo",
    lastName: "SASO Reviewer",
    globalRole: "saso_reviewer",
    permissions: [],
  },
]);

const COLLEGE_COUNCIL_POSITION_PERMISSIONS = Object.freeze({
  governor: [
    "organization.membership_manage",
    "organization.branding_manage",
    "organization.activity_view",
    "organization.event_view",
    "organization.task_view",
    "organization.task_manage",
    "organization.document_view",
    "organization.document_manage",
    "organization.activity_create",
    "organization.activity_edit",
    "organization.activity_delete",
    "organization.activity_submit",
    "organization.activity_cancel",
    "organization.event_cancel",
  ],
  vice_governor: [
    "organization.activity_view",
    "organization.event_view",
    "organization.task_view",
    "organization.document_view",
  ],
  executive_secretary: [
    "organization.activity_view",
    "organization.document_view",
    "organization.document_manage",
    "organization.minutes_view",
    "organization.minutes_manage",
  ],
  deputy_secretary: [
    "organization.activity_view",
    "organization.document_view",
    "organization.document_manage",
    "organization.minutes_view",
    "organization.minutes_manage",
  ],
  chief_finance_officer: ["organization.activity_view"],
  deputy_finance_officer: ["organization.activity_view"],
  auditor: [],
  business_manager: [],
  public_relations_officer: [
    "organization.event_view",
    "organization.event_create",
    "organization.event_edit",
    "organization.event_delete",
  ],
  chief_ethical_standards_officer: [],
});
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
  { code: "CAS-CSC", usernameCode: "cas_csc" },
  { code: "CCS-SC", usernameCode: "ccs_sc" },
  { code: "CEA-CSC", usernameCode: "cea_csc" },
  { code: "CTDE-CSC", usernameCode: "ctde_csc" },
  { code: "CTHBM-CSC", usernameCode: "cthbm_csc" },
  { code: "CHS-SC", usernameCode: "chs_sc" },
]);
const SSC_DEMO_ACCOUNTS = [
  {
    firstName: "Alexis",
    lastName: "SSC President",
    email: "ssc.president@cspc-orbit.test",
    position: "SSC President",
    positionPermissionSet: "governor",
    membershipRole: "president",
    globalRole: "ssc_admin",
    governanceScope: "councils",
  },
  {
    firstName: "Bailey",
    lastName: "Internal Affairs",
    email: "ssc.vp.internal@cspc-orbit.test",
    position: "Vice President for Internal Affairs",
    positionPermissionSet: "vice_governor",
    membershipRole: "officer",
    globalRole: "ssc_staff",
    governanceScope: "councils",
  },
  {
    firstName: "Cameron",
    lastName: "External Affairs",
    email: "ssc.vp.external@cspc-orbit.test",
    position: "Vice President for External Affairs",
    positionPermissionSet: "vice_governor",
    membershipRole: "officer",
    globalRole: "ssc_staff",
    governanceScope: "councils",
  },
  {
    firstName: "Dakota",
    lastName: "SSC Secretary",
    email: "ssc.secretary@cspc-orbit.test",
    position: "Executive Secretary",
    positionPermissionSet: "executive_secretary",
    membershipRole: "officer",
    globalRole: "ssc_staff",
  },
  {
    firstName: "Emery",
    lastName: "Chief Finance",
    email: "ssc.finance@cspc-orbit.test",
    position: "Chief Finance Officer",
    positionPermissionSet: "chief_finance_officer",
    membershipRole: "officer",
    globalRole: "ssc_staff",
    governanceScope: "councils",
  },
  {
    firstName: "Finley",
    lastName: "Deputy Finance",
    email: "ssc.deputy.finance@cspc-orbit.test",
    position: "Deputy Finance Officer",
    positionPermissionSet: "deputy_finance_officer",
    membershipRole: "officer",
    globalRole: "ssc_staff",
    governanceScope: "councils",
  },
  {
    firstName: "Gray",
    lastName: "Audit Commissioner",
    email: "ssc.audit@cspc-orbit.test",
    position: "Audit Commissioner",
    positionPermissionSet: "auditor",
    membershipRole: "member",
    globalRole: "ssc_staff",
  },
  {
    firstName: "Harper",
    lastName: "Business Manager",
    email: "ssc.business@cspc-orbit.test",
    position: "Business Manager",
    positionPermissionSet: "business_manager",
    membershipRole: "officer",
    globalRole: "ssc_staff",
  },
  {
    firstName: "Indigo",
    lastName: "Public Relations",
    email: "ssc.pro@cspc-orbit.test",
    position: "Public Relations Officer",
    positionPermissionSet: "public_relations_officer",
    membershipRole: "officer",
    globalRole: "ssc_staff",
    governanceScope: "ssc",
  },
  {
    firstName: "Jordan",
    lastName: "Ethics Officer",
    email: "ssc.ethics@cspc-orbit.test",
    position: "Chief Ethical Standards Officer",
    positionPermissionSet: "chief_ethical_standards_officer",
    membershipRole: "member",
    globalRole: "ssc_staff",
  },
];

function collegeCouncilDemoPasswordEnv(organization, position) {
  return `SEED_DEMO_COLLEGE_COUNCIL_${organization.usernameCode.toUpperCase()}_${position.key.toUpperCase()}_PASSWORD`;
}

function reviewerDemoPasswordEnv(account) {
  return `SEED_DEMO_REVIEWER_${account.username.toUpperCase()}_PASSWORD`;
}

function sscDemoPasswordEnv(account) {
  const accountKey = account.email
    .split("@")[0]
    .replace(/^ssc\./, "")
    .replace(/[^a-z0-9]+/gi, "_")
    .toUpperCase();
  return `SEED_DEMO_SSC_${accountKey}_PASSWORD`;
}

const DEMO_PASSWORD_ENV_VARS = [
  ...SSC_DEMO_ACCOUNTS.map(sscDemoPasswordEnv),
  ...COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.flatMap((organization) =>
    COLLEGE_COUNCIL_POSITIONS.map((position) =>
      collegeCouncilDemoPasswordEnv(organization, position),
    ),
  ),
  ...REVIEWER_DEMO_ACCOUNTS.map(reviewerDemoPasswordEnv),
];

function getDemoAccountPassword(environmentVariable, accountLabel) {
  const password = process.env[environmentVariable];
  if (!password) {
    console.warn(
      `[seed] Skipping demo account ${accountLabel}: required ${environmentVariable} is missing.`,
    );
    return null;
  }

  const policy = validatePasswordPolicy(password);
  if (
    password.length < 12 ||
    Buffer.byteLength(password, "utf8") > 72 ||
    !policy.isValid
  ) {
    console.warn(
      `[seed] Skipping demo account ${accountLabel}: ${environmentVariable} must be 12-72 UTF-8 bytes and satisfy the password policy.`,
    );
    return null;
  }

  const duplicateVariable = DEMO_PASSWORD_ENV_VARS.find(
    (name) =>
      name !== environmentVariable &&
      process.env[name] &&
      process.env[name] === password,
  );
  if (duplicateVariable) {
    console.warn(
      `[seed] Skipping demo account ${accountLabel}: ${environmentVariable} must contain a unique password; it matches ${duplicateVariable}.`,
    );
    return null;
  }

  return password;
}

async function seedSscDemoAccounts(isProduction) {
  if (isProduction) {
    console.log(
      "[seed] Production environment detected: skipping SSC demo accounts.",
    );
    return;
  }

  const [organizations] = await pool.execute(
    "SELECT id FROM organizations WHERE organization_code = 'SSC' AND organization_status = 'active' LIMIT 1",
  );
  if (!organizations.length) {
    console.warn(
      "[seed] SSC demo accounts skipped: the active SSC organization was not found.",
    );
    return;
  }
  const organizationId = organizations[0].id;
  const [governanceOrganizations] = await pool.execute(
    `SELECT id FROM organizations
     WHERE organization_status = 'active'
       AND organization_type IN ('college_council', 'campus_council')
     ORDER BY id`,
  );
  const governanceOrganizationIds = governanceOrganizations.map(
    (organization) => Number(organization.id),
  );
  const [roleRows] = await pool.execute(
    "SELECT id, name FROM roles WHERE name IN ('supreme_student_council', 'ssc_staff', 'ssc_admin')",
  );
  const roleIds = new Map(roleRows.map((role) => [role.name, role.id]));
  const requiredRoles = new Set([
    "supreme_student_council",
    ...SSC_DEMO_ACCOUNTS.map((account) => account.globalRole),
  ]);
  const missingRoles = [...requiredRoles].filter((role) => !roleIds.has(role));
  if (missingRoles.length) {
    throw new Error(
      `[seed] Missing SSC demo account roles: ${missingRoles.join(", ")}.`,
    );
  }

  const [scopeTables] = await pool.execute(
    `SELECT 1 FROM information_schema.tables
     WHERE table_schema = DATABASE() AND table_name = 'ssc_governance_scopes' LIMIT 1`,
  );
  const hasGovernanceScopes = scopeTables.length > 0;
  if (!hasGovernanceScopes) {
    console.warn(
      "[seed] SSC governance scopes were not seeded: apply migration 005_ssc_governance.sql first.",
    );
  } else if (!governanceOrganizationIds.length) {
    console.warn(
      "[seed] Oversight scopes were not seeded: no active college or campus councils were found.",
    );
  }

  for (const account of SSC_DEMO_ACCOUNTS) {
    const accountGovernanceOrganizationIds =
      account.governanceScope === "ssc"
        ? [Number(organizationId)]
        : account.governanceScope === "councils"
          ? governanceOrganizationIds
          : [];
    const [existing] = await pool.execute(
      "SELECT id FROM users WHERE email = ? LIMIT 1",
      [account.email],
    );
    if (existing.length) {
      const permissions =
        COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet];
      await alignLegacySscDemoAccount({
        account,
        userId: Number(existing[0].id),
        organizationId: Number(organizationId),
        permissions,
      });
      console.log(
        `[seed] SSC demo account ${account.email} already exists; preserving its password, roles, and governance scopes.`,
      );
      continue;
    }
    const [positionRows] = await pool.execute(
      `SELECT id FROM organization_members
       WHERE organization_id = ? AND position_title = ? LIMIT 1`,
      [organizationId, account.position],
    );
    if (positionRows.length) {
      console.warn(
        `[seed] Position conflict in SSC for ${account.position}; existing membership was not modified.`,
      );
      continue;
    }

    const password = getDemoAccountPassword(
      sscDemoPasswordEnv(account),
      account.email,
    );
    if (!password) continue;
    const passwordHash = await hashPassword(password);

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [userResult] = await connection.execute(
        `INSERT INTO users (first_name, last_name, email, password_hash, account_status)
         VALUES (?, ?, ?, ?, 'active')`,
        [account.firstName, account.lastName, account.email, passwordHash],
      );
      const userId = userResult.insertId;
      await connection.execute(
        "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?), (?, ?)",
        [
          userId,
          roleIds.get("supreme_student_council"),
          userId,
          roleIds.get(account.globalRole),
        ],
      );
      await connection.execute(
        `INSERT INTO organization_members
           (organization_id, user_id, membership_role, position_title, membership_status, joined_at)
         VALUES (?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)`,
        [organizationId, userId, account.membershipRole, account.position],
      );

      if (hasGovernanceScopes && accountGovernanceOrganizationIds.length) {
        for (const scopedOrganizationId of accountGovernanceOrganizationIds) {
          await connection.execute(
            `INSERT INTO ssc_governance_scopes (user_id, organization_id, scope_status, granted_by)
             VALUES (?, ?, 'active', NULL)
             ON DUPLICATE KEY UPDATE scope_status = 'active'`,
            [userId, scopedOrganizationId],
          );
        }
      }
      const permissions = COLLEGE_COUNCIL_POSITION_PERMISSIONS[account.positionPermissionSet];
      if (!permissions) {
        throw new Error(
          `[seed] No workspace permission set is defined for SSC position ${account.position}.`,
        );
      }
      for (const permission of permissions) {
        await connection.execute(
          `INSERT IGNORE INTO user_permissions (user_id, permission_key, granted_by, granted_at)
           VALUES (?, ?, NULL, CURRENT_TIMESTAMP)`,
          [userId, permission],
        );
      }
      await logAuditEvent({
        actorUserId: userId,
        action: "demo.ssc_account.seeded",
        targetType: "user",
        targetId: userId,
        details: {
          email: account.email,
          position: account.position,
          globalRoles: ["supreme_student_council", account.globalRole],
          membershipRole: account.membershipRole,
          hasOversightScope: accountGovernanceOrganizationIds.length > 0,
          permissions,
          governanceScopeCount: hasGovernanceScopes
            ? accountGovernanceOrganizationIds.length
            : 0,
        },
        connection,
      });
      await connection.commit();
      console.log(
        `[seed] Created SSC demo account ${account.email} (${account.position}).`,
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

async function seedRoles() {
  console.log("[seed] Seeding system roles...");
  // Base roles defined in INITIAL_ROLES
  const baseRoles = [...INITIAL_ROLES];
  // Council-specific roles to ensure they exist
  const councilRoles = [
    {
      name: "supreme_student_council",
      description: "Supreme Student Council governing body",
    },
    {
      name: "college_council",
      description: "College or Campus Student Council role",
    },
    { name: "campus_council", description: "Campus Student Council role" },
  ];
  // Merge without duplicates
  const allRoles = baseRoles.concat(
    councilRoles.filter((cr) => !baseRoles.some((br) => br.name === cr.name)),
  );
  for (const role of allRoles) {
    await pool.execute(
      `INSERT INTO roles (name, description)
       VALUES (?, ?)
       ON DUPLICATE KEY UPDATE description = VALUES(description)`,
      [role.name, role.description],
    );
  }
  console.log(`[seed] ${allRoles.length} system roles verified.`);
}

const COUNCIL_ORGANIZATIONS = [
  {
    code: "SSC",
    name: "Supreme Student Council",
    description: "Supreme Student Council governing body",
    type: "central_council",
  },
  {
    code: "CAS-CSC",
    name: "College of Arts and Sciences – College Student Council (CAS-CSC)",
    description: "College of Arts and Sciences – College Student Council",
    type: "college_council",
  },
  {
    code: "CCS-SC",
    name: "College of Computer Studies – Student Council (CCS-SC)",
    description: "College of Computer Studies – Student Council",
    type: "college_council",
  },
  {
    code: "CEA-CSC",
    name: "College of Engineering and Architecture – College Student Council (CEA-CSC)",
    description:
      "College of Engineering and Architecture – College Student Council",
    type: "college_council",
  },
  {
    code: "CHS-SC",
    name: "College of Health Sciences – Student Council (CHS-SC)",
    description: "College of Health Sciences – Student Council",
    type: "college_council",
  },
  {
    code: "CTDE-CSC",
    name: "College of Technological and Developmental Education – College Student Council (CTDE-CSC)",
    description:
      "College of Technological and Developmental Education – College Student Council",
    type: "college_council",
  },
  {
    code: "CTHBM-CSC",
    name: "College of Tourism, Hospitality and Business Management – College Student Council (CTHBM-CSC)",
    description:
      "College of Tourism, Hospitality and Business Management – College Student Council",
    type: "college_council",
  },
];

async function seedOrganizations() {
  if (!DEMO_ORGANIZATIONS.length) {
    return;
  }
  console.log("[seed] Seeding demo organizations...");
  for (const org of DEMO_ORGANIZATIONS) {
    const type =
      org.code === "DEMO_SSC" ? "central_council" : "college_council";

    await pool.execute(
      `INSERT INTO organizations (organization_code, name, description, organization_status, organization_type)
       VALUES (?, ?, ?, 'active', ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), organization_type = VALUES(organization_type)`,
      [org.code, org.name, org.description, type],
    );
  }
  console.log(
    `[seed] ${DEMO_ORGANIZATIONS.length} demo organizations verified.`,
  );
}

async function ensureOrganizationTypeColumn() {
  const [rows] = await pool.execute(
    `SELECT 1
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'organizations'
       AND column_name = 'organization_type'
     LIMIT 1`,
  );

  if (rows.length > 0) {
    return;
  }

  console.log(
    "[seed] Adding missing organization_type column to organizations table...",
  );
  await pool.execute(
    "ALTER TABLE organizations ADD COLUMN organization_type VARCHAR(50) NOT NULL DEFAULT 'college_council'",
  );

  const [migrationRows] = await pool.execute(
    `SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'schema_migrations' LIMIT 1`,
  );

  if (migrationRows.length > 0) {
    await pool.execute(
      "INSERT IGNORE INTO schema_migrations (migration_key) VALUES (?)",
      ["006_add_organization_type"],
    );
  }
}

async function seedCouncilOrganizations() {
  console.log("[seed] Seeding council organizations...");
  for (const org of COUNCIL_ORGANIZATIONS) {
    await pool.execute(
      `INSERT INTO organizations (organization_code, name, description, organization_status, organization_type)
       VALUES (?, ?, ?, 'active', ?)
       ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description), organization_type = VALUES(organization_type)`,
      [org.code, org.name, org.description, org.type],
    );
  }
  console.log(
    `[seed] ${COUNCIL_ORGANIZATIONS.length} council organizations verified.`,
  );
}

async function seedCouncilAccounts(isProduction) {
  console.log("[seed] Seeding council accounts...");
  const roleMap = {
    supreme_student_council: "supreme_student_council",
    college_council: "college_council",
    campus_council: "campus_council",
  };
  for (const org of COUNCIL_ORGANIZATIONS) {
    if (
      COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.some(
        (college) => college.code === org.code,
      )
    ) {
      console.log(
        `[seed] Skipping single-account seed for ${org.code}; use the ten-position college-council seed.`,
      );
      continue;
    }
    const envPrefix = org.code; // use org code as env variable prefix
    const emailVar = `SEED_${envPrefix}_EMAIL`;
    const passVar = `SEED_${envPrefix}_PASSWORD`;
    const email = process.env[emailVar];
    const password = process.env[passVar];
    if (!email || !password) {
      console.log(
        `[seed] Skipping ${org.code} council account: missing ${emailVar} or ${passVar}`,
      );
      continue;
    }
    // check existing user
    const [existing] = await pool.execute(
      "SELECT id FROM users WHERE email = ?",
      [email],
    );
    let userId;
    if (existing.length === 0) {
      if (isProduction && password.length < 12) {
        console.warn(
          `[seed] Skipping ${org.code} council account: password too short for production.`,
        );
        continue;
      }
      const pwdHash = await hashPassword(password);
      const [res] = await pool.execute(
        `INSERT INTO users (first_name, last_name, email, password_hash, account_status)
         VALUES (?, ?, ?, ?, 'active')`,
        [org.name.split(" ")[0], "Council", email, pwdHash],
      );
      userId = res.insertId;
      console.log(`[seed] Created council user ${email}`);
    } else {
      userId = existing[0].id;
      console.log(`[seed] Council user ${email} already exists.`);
    }
    // assign global role based on org type
    const roleName =
      org.type === "central_council"
        ? roleMap.supreme_student_council
        : org.type === "college_council"
          ? roleMap.college_council
          : roleMap.campus_council;
    const [roleRows] = await pool.execute(
      "SELECT id FROM roles WHERE name = ? LIMIT 1",
      [roleName],
    );
    if (roleRows.length > 0) {
      await pool.execute(
        "INSERT IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)",
        [userId, roleRows[0].id],
      );
    }
    // organization membership as officer
    const [orgRows] = await pool.execute(
      "SELECT id FROM organizations WHERE organization_code = ?",
      [org.code],
    );
    if (orgRows.length > 0) {
      await pool.execute(
        `INSERT INTO organization_members (organization_id, user_id, membership_role, membership_status, joined_at)
         VALUES (?, ?, 'officer', 'active', CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE membership_status = 'active'`,
        [orgRows[0].id, userId],
      );
    }
  }
  console.log("[seed] Council accounts seeding completed.");
}

async function seedCollegeCouncilPositionAccounts(isProduction) {
  if (isProduction) {
    console.log(
      "[seed] Production environment detected: skipping college-council demo accounts.",
    );
    return { created: 0, alreadyPresent: 0, conflicts: 0, byOrganization: {} };
  }

  const [columns] = await pool.execute(
    `SELECT TABLE_NAME, COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'users' AND COLUMN_NAME = 'username')
         OR (TABLE_NAME = 'organization_members' AND COLUMN_NAME = 'position_title'))`,
  );
  const availableColumns = new Set(
    columns.map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`),
  );
  if (
    !availableColumns.has("users.username") ||
    !availableColumns.has("organization_members.position_title")
  ) {
    throw new Error(
      "[seed] Apply database/migrations/015_college_council_position_accounts.sql before seeding college-council accounts.",
    );
  }

  const organizationCodes = COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map(
    (organization) => organization.code,
  );
  const [organizations] = await pool.execute(
    `SELECT id, organization_code, organization_type, organization_status
     FROM organizations WHERE organization_code IN (${organizationCodes.map(() => "?").join(",")})`,
    organizationCodes,
  );
  const organizationByCode = new Map(
    organizations.map((organization) => [
      organization.organization_code,
      organization,
    ]),
  );
  const missingOrganizations = organizationCodes.filter((code) => {
    const organization = organizationByCode.get(code);
    return (
      !organization ||
      organization.organization_type !== "college_council" ||
      organization.organization_status !== "active"
    );
  });
  if (missingOrganizations.length) {
    throw new Error(
      `[seed] Expected active college-council organization records were not found: ${missingOrganizations.join(", ")}.`,
    );
  }

  const [roleRows] = await pool.execute(
    "SELECT id FROM roles WHERE name = 'college_council' LIMIT 1",
  );
  if (!roleRows.length)
    throw new Error(
      "[seed] Required college_council role is missing; run the role seeder first.",
    );
  const collegeRoleId = roleRows[0].id;
  const result = {
    created: 0,
    alreadyPresent: 0,
    conflicts: 0,
    byOrganization: {},
  };

  for (const organizationConfig of COLLEGE_COUNCIL_DEMO_ORGANIZATIONS) {
    const organization = organizationByCode.get(organizationConfig.code);
    const organizationId = Number(organization.id);
    result.byOrganization[organizationConfig.code] = {
      created: 0,
      alreadyPresent: 0,
      conflicts: 0,
    };
    for (const position of COLLEGE_COUNCIL_POSITIONS) {
      const username = `${organizationConfig.usernameCode}_${position.key}`;
      const email = `${username}@cspc-orbit.test`;
      const permissions = COLLEGE_COUNCIL_POSITION_PERMISSIONS[position.key];
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const [identityRows] = await connection.execute(
          `SELECT id, username, email, first_name, last_name, account_status
           FROM users WHERE username = ? OR email = ? FOR UPDATE`,
          [username, email],
        );
        if (identityRows.length) {
          const existing = identityRows[0];
          const [membershipRows] = await connection.execute(
            `SELECT organization_id, membership_role, position_title, membership_status
             FROM organization_members WHERE user_id = ? ORDER BY organization_id`,
            [existing.id],
          );
          const [existingRoleRows] = await connection.execute(
            `SELECT r.name FROM user_roles ur INNER JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = ? ORDER BY r.name`,
            [existing.id],
          );
          const [permissionRows] = await connection.execute(
            "SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key",
            [existing.id],
          );
          const existingPermissions = permissionRows
            .map((row) => row.permission_key)
            .sort();
          const expectedPermissions = [...permissions].sort();
          const isExpectedAccount =
            existing.username === username &&
            existing.email === email &&
            existing.first_name === "Demo" &&
            existing.last_name ===
              `${organizationConfig.code} ${position.title}` &&
            existing.account_status === "active" &&
            membershipRows.length === 1 &&
            Number(membershipRows[0].organization_id) === organizationId &&
            membershipRows[0].membership_role === position.membershipRole &&
            membershipRows[0].position_title === position.title &&
            membershipRows[0].membership_status === "active" &&
            existingRoleRows.length === 1 &&
            existingRoleRows[0].name === "college_council" &&
            JSON.stringify(existingPermissions) ===
              JSON.stringify(expectedPermissions);
          await connection.rollback();
          const outcome = isExpectedAccount ? "alreadyPresent" : "conflicts";
          result[outcome] += 1;
          result.byOrganization[organizationConfig.code][outcome] += 1;
          console.log(
            `[seed] ${isExpectedAccount ? "Verified existing" : "Conflict; left unchanged"} college-council account ${username}.`,
          );
          continue;
        }

        const [positionRows] = await connection.execute(
          `SELECT u.username FROM organization_members om
           INNER JOIN users u ON u.id = om.user_id
           WHERE om.organization_id = ? AND om.position_title = ? LIMIT 1 FOR UPDATE`,
          [organizationId, position.title],
        );
        if (positionRows.length) {
          await connection.rollback();
          result.conflicts += 1;
          result.byOrganization[organizationConfig.code].conflicts += 1;
          console.warn(
            `[seed] Position conflict in ${organizationConfig.code} for ${position.title}; existing membership was not modified.`,
          );
          continue;
        }

        const passwordEnv = collegeCouncilDemoPasswordEnv(
          organizationConfig,
          position,
        );
        const password = getDemoAccountPassword(passwordEnv, username);
        if (!password) {
          await connection.rollback();
          continue;
        }
        const passwordHash = await hashPassword(password);

        const [userResult] = await connection.execute(
          `INSERT INTO users (username, first_name, last_name, email, password_hash, account_status)
           VALUES (?, 'Demo', ?, ?, ?, 'active')`,
          [
            username,
            `${organizationConfig.code} ${position.title}`,
            email,
            passwordHash,
          ],
        );
        const userId = Number(userResult.insertId);
        await connection.execute(
          "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
          [userId, collegeRoleId],
        );
        await connection.execute(
          `INSERT INTO organization_members
             (organization_id, user_id, membership_role, position_title, membership_status, joined_at)
           VALUES (?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)`,
          [organizationId, userId, position.membershipRole, position.title],
        );
        for (const permission of permissions) {
          await connection.execute(
            `INSERT INTO user_permissions (user_id, permission_key, granted_by, granted_at)
             VALUES (?, ?, NULL, CURRENT_TIMESTAMP)`,
            [userId, permission],
          );
        }
        await logAuditEvent({
          actorUserId: userId,
          action: "demo.college_council_position_account.seeded",
          targetType: "user",
          targetId: userId,
          details: {
            username,
            organizationCode: organizationConfig.code,
            position: position.title,
            membershipRole: position.membershipRole,
            permissions,
          },
          connection,
        });
        await connection.commit();
        result.created += 1;
        result.byOrganization[organizationConfig.code].created += 1;
        console.log(
          `[seed] Created college-council demo account ${username} for ${position.title}.`,
        );
      } catch (error) {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          throw new AggregateError(
            [error, rollbackError],
            `Could not roll back college-council account seed for ${username}.`,
          );
        }
        if (error.code === "ER_DUP_ENTRY") {
          result.conflicts += 1;
          result.byOrganization[organizationConfig.code].conflicts += 1;
          console.warn(
            `[seed] Identity or position conflict for ${username}; no existing record was modified.`,
          );
          continue;
        }
        throw error;
      } finally {
        connection.release();
      }
    }
  }

  console.log(
    `[seed] College-council position accounts: ${JSON.stringify(result)}.`,
  );
  return result;
}

async function seedReviewerDemoAccounts(isProduction) {
  if (isProduction) {
    console.log(
      "[seed] Production environment detected: skipping adviser and SASO demo accounts.",
    );
    return { created: 0, alreadyPresent: 0, conflicts: 0 };
  }

  const [columns] = await pool.execute(
    `SELECT TABLE_NAME, COLUMN_NAME
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND ((TABLE_NAME = 'users' AND COLUMN_NAME = 'username')
         OR (TABLE_NAME = 'organization_members' AND COLUMN_NAME = 'position_title'))`,
  );
  const availableColumns = new Set(
    columns.map((column) => `${column.TABLE_NAME}.${column.COLUMN_NAME}`),
  );
  if (
    !availableColumns.has("users.username") ||
    !availableColumns.has("organization_members.position_title")
  ) {
    throw new Error(
      "[seed] Apply database/migrations/015_college_council_position_accounts.sql before seeding reviewer demo accounts.",
    );
  }

  await pool.execute(
    `INSERT IGNORE INTO roles (name, description)
     VALUES ('saso_reviewer', 'Student Affairs and Services Office proposal reviewer')`,
  );
  const organizationCodes = COLLEGE_COUNCIL_DEMO_ORGANIZATIONS.map(
    (organization) => organization.code,
  );
  const [organizations] = await pool.execute(
    `SELECT id, organization_code, organization_type, organization_status
     FROM organizations WHERE organization_code IN (${organizationCodes.map(() => "?").join(",")})`,
    organizationCodes,
  );
  const organizationByCode = new Map(
    organizations.map((organization) => [
      organization.organization_code,
      organization,
    ]),
  );
  const missingOrganizations = organizationCodes.filter((code) => {
    const organization = organizationByCode.get(code);
    return (
      !organization ||
      organization.organization_type !== "college_council" ||
      organization.organization_status !== "active"
    );
  });
  if (missingOrganizations.length) {
    throw new Error(
      `[seed] Expected active college-council organization records were not found: ${missingOrganizations.join(", ")}.`,
    );
  }

  const [roleRows] = await pool.execute(
    "SELECT id, name FROM roles WHERE name IN ('college_council', 'saso_reviewer')",
  );
  const roleIds = new Map(roleRows.map((role) => [role.name, Number(role.id)]));
  const missingRoles = ["college_council", "saso_reviewer"].filter(
    (name) => !roleIds.has(name),
  );
  if (missingRoles.length)
    throw new Error(
      `[seed] Required reviewer demo account roles are missing: ${missingRoles.join(", ")}.`,
    );

  const result = { created: 0, alreadyPresent: 0, conflicts: 0 };
  for (const account of REVIEWER_DEMO_ACCOUNTS) {
    const organization =
      account.organizationCode === "SASO"
        ? null
        : organizationByCode.get(account.organizationCode);
    const organizationId = organization ? Number(organization.id) : null;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [identityRows] = await connection.execute(
        `SELECT id, username, first_name, last_name, email, account_status
         FROM users WHERE username = ? OR email = ? FOR UPDATE`,
        [account.username, account.email],
      );
      if (identityRows.length) {
        const existing = identityRows[0];
        const [membershipRows] = await connection.execute(
          `SELECT o.organization_code, om.membership_role, om.position_title, om.membership_status
           FROM organization_members om
           INNER JOIN organizations o ON o.id = om.organization_id
           WHERE om.user_id = ? ORDER BY o.organization_code`,
          [existing.id],
        );
        const [existingRoleRows] = await connection.execute(
          `SELECT r.name FROM user_roles ur
           INNER JOIN roles r ON r.id = ur.role_id
           WHERE ur.user_id = ? ORDER BY r.name`,
          [existing.id],
        );
        const [permissionRows] = await connection.execute(
          "SELECT permission_key FROM user_permissions WHERE user_id = ? ORDER BY permission_key",
          [existing.id],
        );
        const expectedMembership = organization
          ? [
              {
                organization_code: account.organizationCode,
                membership_role: account.membershipRole,
                position_title: account.positionTitle,
                membership_status: "active",
              },
            ]
          : [];
        const expectedPermissions = [...account.permissions].sort();
        const actualPermissions = permissionRows
          .map((row) => row.permission_key)
          .sort();
        const isExpectedAccount =
          identityRows.length === 1 &&
          existing.username === account.username &&
          existing.email === account.email &&
          existing.first_name === account.firstName &&
          existing.last_name === account.lastName &&
          existing.account_status === "active" &&
          JSON.stringify(membershipRows) ===
            JSON.stringify(expectedMembership) &&
          JSON.stringify(existingRoleRows.map((row) => row.name)) ===
            JSON.stringify([account.globalRole]) &&
          JSON.stringify(actualPermissions) ===
            JSON.stringify(expectedPermissions);
        await connection.rollback();
        const outcome = isExpectedAccount ? "alreadyPresent" : "conflicts";
        result[outcome] += 1;
        console.log(
          `[seed] ${isExpectedAccount ? "Verified existing; password preserved" : "Conflict; left unchanged"} reviewer demo account ${account.username}.`,
        );
        continue;
      }

      if (organization) {
        const [positionRows] = await connection.execute(
          `SELECT u.username FROM organization_members om
           INNER JOIN users u ON u.id = om.user_id
           WHERE om.organization_id = ?
             AND (om.membership_role = 'adviser' OR om.position_title = ?)
           LIMIT 1 FOR UPDATE`,
          [organizationId, account.positionTitle],
        );
        if (positionRows.length) {
          await connection.rollback();
          result.conflicts += 1;
          console.warn(
            `[seed] Adviser position conflict in ${account.organizationCode}; existing membership was not modified.`,
          );
          continue;
        }
      }

      const passwordEnv = reviewerDemoPasswordEnv(account);
      const password = getDemoAccountPassword(passwordEnv, account.username);
      if (!password) {
        await connection.rollback();
        continue;
      }
      const passwordHash = await hashPassword(password);
      const [userResult] = await connection.execute(
        `INSERT INTO users (username, first_name, last_name, email, password_hash, account_status)
         VALUES (?, ?, ?, ?, ?, 'active')`,
        [
          account.username,
          account.firstName,
          account.lastName,
          account.email,
          passwordHash,
        ],
      );
      const userId = Number(userResult.insertId);
      await connection.execute(
        "INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)",
        [userId, roleIds.get(account.globalRole)],
      );
      if (organization) {
        await connection.execute(
          `INSERT INTO organization_members
             (organization_id, user_id, membership_role, position_title, membership_status, joined_at)
           VALUES (?, ?, ?, ?, 'active', CURRENT_TIMESTAMP)`,
          [
            organizationId,
            userId,
            account.membershipRole,
            account.positionTitle,
          ],
        );
      }
      for (const permission of account.permissions) {
        await connection.execute(
          `INSERT INTO user_permissions (user_id, permission_key, granted_by, granted_at)
           VALUES (?, ?, NULL, CURRENT_TIMESTAMP)`,
          [userId, permission],
        );
      }
      await logAuditEvent({
        actorUserId: userId,
        action: "demo.organization_account.seeded",
        targetType: "user",
        targetId: userId,
        details: {
          username: account.username,
          organizationCode: account.organizationCode,
          role: account.role,
          permissions: account.permissions,
        },
        connection,
      });
      await connection.commit();
      result.created += 1;
      console.log(`[seed] Created reviewer demo account ${account.username}.`);
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `Could not roll back reviewer demo account seed for ${account.username}.`,
        );
      }
      if (error.code === "ER_DUP_ENTRY") {
        result.conflicts += 1;
        console.warn(
          `[seed] Identity or adviser-position conflict for ${account.username}; no existing record was modified.`,
        );
        continue;
      }
      throw error;
    } finally {
      connection.release();
    }
  }

  console.log(
    `[seed] Adviser and SASO reviewer demo accounts: ${JSON.stringify(result)}.`,
  );
  return result;
}

async function alignLegacySscDemoAccount({
  account,
  userId,
  organizationId,
  permissions,
}) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute(
      `SELECT first_name, last_name, email, account_status
       FROM users WHERE id = ? FOR UPDATE`,
      [userId],
    );
    const [memberships] = await connection.execute(
      `SELECT id, organization_id, membership_role, membership_status, position_title
       FROM organization_members WHERE user_id = ? FOR UPDATE`,
      [userId],
    );
    const [roles] = await connection.execute(
      `SELECT r.name FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?`,
      [userId],
    );
    const user = users[0];
    const membership = memberships[0];
    const roleNames = new Set(roles.map((role) => role.name));
    const matchesSeededSscIdentity =
      user &&
      user.first_name === account.firstName &&
      user.last_name === account.lastName &&
      user.email === account.email &&
      user.account_status === "active" &&
      memberships.length === 1 &&
      Number(membership.organization_id) === organizationId &&
      membership.membership_role === account.membershipRole &&
      membership.membership_status === "active" &&
      membership.position_title === null &&
      roleNames.has("supreme_student_council") &&
      roleNames.has(account.globalRole);

    if (!matchesSeededSscIdentity) {
      await connection.rollback();
      return;
    }

    await connection.execute(
      `UPDATE organization_members SET position_title = ?
       WHERE organization_id = ? AND user_id = ? AND position_title IS NULL`,
      [account.position, organizationId, userId],
    );
    for (const permission of permissions) {
      await connection.execute(
        `INSERT IGNORE INTO user_permissions (user_id, permission_key, granted_by, granted_at)
         VALUES (?, ?, NULL, CURRENT_TIMESTAMP)`,
        [userId, permission],
      );
    }
    await logAuditEvent({
      actorUserId: userId,
      action: "demo.ssc_workspace_permissions.aligned",
      targetType: "organization_membership",
      targetId: membership.id,
      details: {
        organizationId,
        position: account.position,
        permissions,
      },
      connection,
    });
    await connection.commit();
    console.log(
      `[seed] Aligned legacy SSC demo workspace permissions for ${account.email}.`,
    );
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function seedEvents() {
  console.log("[seed] Event seeding is disabled; events are created through the organization workflow.");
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
  await ensureOrganizationTypeColumn();
  await seedRoles();
  await seedCouncilOrganizations();
  await seedCouncilAccounts(false);
  await seedCollegeCouncilPositionAccounts(false);
  await seedReviewerDemoAccounts(false);
  await seedOrganizations();
  await seedSscDemoAccounts(false);
  await seedEvents();
  await seedDevelopmentAccounts(false);
  await seedDevelopmentSampleData(false);
  await seedAdminUser(config);
}

async function main() {
  const config = loadConfig();
  console.log(
    `[seed] Starting CSPC ORBIT database seeding (${config.nodeEnv})...`,
  );

  try {
    await ensureOrganizationTypeColumn();
    await seedRoles();
    await seedCouncilOrganizations();
    await seedCouncilAccounts(config.isProduction);
    await seedCollegeCouncilPositionAccounts(config.isProduction);
    await seedReviewerDemoAccounts(config.isProduction);
    await seedOrganizations();
    await seedSscDemoAccounts(config.isProduction);
    await seedEvents();
    await seedDevelopmentAccounts(config.isProduction);
    await seedDevelopmentSampleData(config.isProduction);
    await seedAdminUser(config);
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
  ensureOrganizationTypeColumn,
  seedRoles,
  seedCouncilOrganizations,
  seedCouncilAccounts,
  seedCollegeCouncilPositionAccounts,
  seedReviewerDemoAccounts,
  seedSscDemoAccounts,
  REVIEWER_DEMO_ACCOUNTS,
  SSC_DEMO_ACCOUNTS,
  COLLEGE_COUNCIL_DEMO_ORGANIZATIONS,
  COLLEGE_COUNCIL_POSITIONS,
  COLLEGE_COUNCIL_POSITION_PERMISSIONS,
  seedOrganizations,
  seedEvents,
  seedDevelopmentAccounts,
  seedDevelopmentSampleData,
  DEMO_SAMPLE_TASKS,
  seedAdminUser,
  main,
};

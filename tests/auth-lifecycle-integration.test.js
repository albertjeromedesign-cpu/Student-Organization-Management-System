const assert = require("node:assert/strict");
const test = require("node:test");
const auditService = require("../services/audit.service");
const passwordUtils = require("../utils/password");
const userService = require("../services/user.service");
const { pool } = require("../config/database");
const turnstileService = require("../services/turnstile.service");
const {
  resolvePostLoginRedirect,
  showLogin,
} = require("../controllers/auth.controller");

test("post-login routing preserves only workspace destinations with current-year assignments", async (t) => {
  const assignments = [
    { organizationId: 4, academicYearId: 2027, userId: 44 },
    { organizationId: 9, academicYearId: 2027, userId: 44 },
    { organizationId: 12, academicYearId: 2027, userId: 44 },
  ];
  const activeYears = new Map();
  t.mock.method(pool, "execute", async (sql, params = []) => {
    if (sql.includes("FROM organization_year_catalog oy")) {
      const activeYearId = activeYears.get(Number(params[0])) || 2027;
      return [[{ id: activeYearId, name: `${activeYearId}-${activeYearId + 1}` }]];
    }
    if (sql.includes("FROM organization_year_members m")) {
      const assignment = assignments.find((item) =>
        item.organizationId === Number(params[0])
        && item.academicYearId === Number(params[1])
        && item.userId === Number(params[2])
      );
      return [assignment ? [{
        id: 1,
        position_id: 3,
        position_title: "Officer",
        position_is_active: 1,
      }] : []];
    }
    return [[]];
  });
  const resolve = (destination, roles, memberships) =>
    resolvePostLoginRedirect(destination, roles, memberships, 44);

  assert.equal(
    await resolve("/admin/users?search=alex", ["system_admin"]),
    "/admin/users?search=alex",
  );
  assert.equal(await resolve("", ["system_admin"]), "/admin");
  assert.equal(
    await resolve("/student/activities", ["system_admin"]),
    "/admin",
  );
  assert.equal(await resolve("/", ["system_admin"]), "/admin");
  assert.equal(
    await resolve("/admin/users", ["student", "system_admin"]),
    "/admin/users",
  );
  const sscMembership = [
    {
      organization_id: 4,
      organization_name: "Supreme Student Council",
      membership_role: "officer",
      membership_status: "active",
      organization_status: "active",
    },
  ];
  assert.equal(
    await resolve("", ["student", "organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(
    await resolve("", ["organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(await resolve("", ["student"]), "/student/dashboard");
  assert.equal(
    await resolve(
      "",
      ["student", "organization_member"],
      [
        {
          organization_id: 9,
          membership_role: "officer",
          membership_status: "active",
          organization_status: "active",
        },
      ],
    ),
    "/organizations/9/workspace",
  );
  assert.equal(
    await resolve("/organizations/4/workspace", ["student"], sscMembership),
    "/organizations/4/workspace",
    "a current officer retains an intended workspace destination",
  );
  assert.equal(
    await resolve("/organizations/4/workspace", ["student"], [
      { ...sscMembership[0], organization_id: 12 },
    ]),
    "/organizations/12/workspace",
    "a stale destination falls back only to another eligible organization",
  );
  activeYears.set(4, 2028);
  assert.equal(
    await resolve("/organizations/4/workspace", ["student"], sscMembership),
    "/student/dashboard",
    "a former officer's remembered destination is discarded after the active year changes",
  );
  assert.equal(
    await resolve("", ["student", "organization_member"], sscMembership),
    "/student/dashboard",
    "an active membership without an active-year assignment is not sufficient",
  );
  activeYears.delete(4);
  assert.equal(
    await resolve("/ssc/dashboard", ["organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(
    await resolve("/ssc/dashboard", ["student", "organization_member"], [{
      organization_id: 9,
      organization_name: "Another Organization",
      membership_role: "officer",
      membership_status: "active",
      organization_status: "active",
    }]),
    "/student/dashboard",
  );
  assert.equal(
    await resolve(
      "",
      ["organization_member"],
      [{
        organization_id: 12,
        membership_role: "officer",
        membership_status: "active",
        organization_status: "active",
      }],
    ),
    "/organizations/12/workspace",
  );
  assert.equal(
    await resolve("//external.example/path", ["system_admin"]),
    "/admin",
  );
  assert.equal(await resolve("", ["student"]), "/student/dashboard");
  assert.equal(
    await resolve("/student/activities", ["student"]),
    "/student/activities",
  );
  assert.equal(
    await resolve(
      "/student/profile",
      ["organization_member"],
      [
        {
          organization_id: 12,
          membership_role: "member",
          membership_status: "active",
          organization_status: "active",
        },
      ],
    ),
    "/student/profile",
  );
});

test("authenticated visitors to sign-in are returned to the requested local page", async () => {
  let destination;
  await showLogin(
    {
      currentUser: { roles: ["system_admin"], memberships: [] },
      query: { returnTo: "/admin/users" },
    },
    {
      redirect: (url) => {
        destination = url;
      },
    },
  );
  assert.equal(destination, "/admin/users");

  await showLogin(
    {
      currentUser: { roles: ["system_admin"], memberships: [] },
      query: { returnTo: "/student/activities" },
    },
    {
      redirect: (url) => {
        destination = url;
      },
    },
  );
  assert.equal(destination, "/admin");
});

test("only pending system administrators bypass activation during password login", async (t) => {
  t.mock.method(turnstileService, "verifyTurnstileToken", async () => true);
  const originalFindUserByEmail = userService.findUserByEmail;
  const originalGetUserRoles = userService.getUserRoles;
  const originalUpdateLastLogin = userService.updateLastLogin;
  const originalVerifyPassword = passwordUtils.verifyPassword;
  const originalLogAuditEvent = auditService.logAuditEvent;
  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  let accountStatus = "pending";
  let accountRoles = [];
  let auditEvents = 0;
  let passwordValid = true;

  userService.findUserByEmail = async () => ({
    id: 71,
    email: "account@example.test",
    password_hash: "fixture-hash",
    account_status: accountStatus,
  });
  userService.getUserRoles = async () => accountRoles.map((name) => ({ name }));
  userService.updateLastLogin = async () => {};

  passwordUtils.verifyPassword = async () => passwordValid;
  auditService.logAuditEvent = async () => {
    auditEvents += 1;
  };
  delete require.cache[controllerPath];
  const { processLogin } = require("../controllers/auth.controller");

  try {
    for (const [status, message] of [
      ["pending", /pending review or activation/],
      ["suspended", /account has been suspended/],
      ["deleted", /account has been deleted/],
    ]) {
      accountStatus = status;
      accountRoles = status === "suspended" ? ["system_admin"] : [];
      let responseStatus;
      let rendered;
      let regenerated = false;
      const req = {
        body: {
          email: "account@example.test",
          password: "correct-password",
          "cf-turnstile-response": "test-token",
        },
        ip: "127.0.0.1",
        session: {
          regenerate: () => {
            regenerated = true;
          },
        },
      };
      const res = {
        status(value) {
          responseStatus = value;
          return this;
        },
        renderPage(view, locals) {
          rendered = { view, locals };
        },
      };

      await processLogin(req, res, (error) => assert.ifError(error));
      assert.equal(responseStatus, 403, `${status} account must be denied`);
      assert.equal(rendered.view, "pages/auth/login");
      assert.match(rendered.locals.errors.general, message);
      assert.equal(
        regenerated,
        false,
        `${status} account must not receive a session`,
      );
    }

    accountStatus = "pending";
    accountRoles = ["system_admin"];
    let redirected;
    let regenerated = false;
    const req = {
      body: {
        email: "account@example.test",
        password: "correct-password",
        "cf-turnstile-response": "test-token",
      },
      ip: "127.0.0.1",
      session: {
        regenerate(callback) {
          regenerated = true;
          callback(null);
        },
        save(callback) {
          callback(null);
        },
      },
    };
    const res = {
      redirect(url) {
        redirected = url;
      },
    };
    await processLogin(req, res, (error) => assert.ifError(error));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(regenerated, true);
    assert.equal(req.session.userId, 71);
    assert.equal(redirected, "/admin");

    passwordValid = false;
    let invalidStatus;
    let invalidMessage;
    let invalidSessionRegenerated = false;
    await processLogin(
      {
        body: {
          email: "account@example.test",
          password: "wrong-password",
          "cf-turnstile-response": "test-token",
        },
        ip: "127.0.0.1",
        session: {
          regenerate() {
            invalidSessionRegenerated = true;
          },
        },
      },
      {
        status(value) {
          invalidStatus = value;
          return this;
        },
        renderPage(_view, locals) {
          invalidMessage = locals.errors.general;
        },
      },
      (error) => assert.ifError(error),
    );
    assert.equal(invalidStatus, 401);
    assert.match(invalidMessage, /Invalid email address or password/);
    assert.equal(invalidSessionRegenerated, false);
    assert.equal(auditEvents, 5);
  } finally {
    userService.findUserByEmail = originalFindUserByEmail;
    userService.getUserRoles = originalGetUserRoles;
    userService.updateLastLogin = originalUpdateLastLogin;
    passwordUtils.verifyPassword = originalVerifyPassword;
    auditService.logAuditEvent = originalLogAuditEvent;
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }
});

test("successful logins honor safe destinations and validate workspace assignments", async (t) => {
  t.mock.method(turnstileService, "verifyTurnstileToken", async () => true);
  const originalFindUserByEmail = userService.findUserByEmail;
  const originalGetUserRoles = userService.getUserRoles;
  const originalGetUserMemberships = userService.getUserMemberships;
  const originalUpdateLastLogin = userService.updateLastLogin;
  const originalVerifyPassword = passwordUtils.verifyPassword;
  const originalLogAuditEvent = auditService.logAuditEvent;
  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  let roles;
  let memberships;
  let activeAssignments = [];
  let activeYears = new Map();

  t.mock.method(pool, "execute", async (sql, params = []) => {
    if (sql.includes("FROM organization_year_catalog oy")) {
      const activeYearId = activeYears.get(Number(params[0])) || 2027;
      return [[{ id: activeYearId, name: `${activeYearId}-${activeYearId + 1}` }]];
    }
    if (sql.includes("FROM organization_year_members m")) {
      const assignment = activeAssignments.find((item) =>
        item.organizationId === Number(params[0])
        && item.academicYearId === Number(params[1])
        && item.userId === 81
      );
      return [assignment ? [{
        id: 1,
        position_id: 3,
        position_title: "Officer",
        position_is_active: 1,
      }] : []];
    }
    return [[]];
  });

  userService.findUserByEmail = async () => ({
    id: 81,
    email: "active@example.test",
    password_hash: "fixture-hash",
    account_status: "active",
  });
  userService.getUserRoles = async () => roles.map((name) => ({ name }));
  userService.getUserMemberships = async () => memberships;
  userService.updateLastLogin = async () => {};
  passwordUtils.verifyPassword = async () => true;
  auditService.logAuditEvent = async () => {};
  delete require.cache[controllerPath];
  const { processLogin } = require("../controllers/auth.controller");

  try {
    const cases = [
      {
        label: "student",
        roles: ["student"],
        memberships: [],
        returnTo: "",
        expected: "/student/dashboard",
      },
      {
        label: "organization member",
        roles: ["student", "organization_member"],
        memberships: [
          {
            organization_id: 12,
            membership_role: "member",
            membership_status: "active",
            organization_status: "active",
          },
        ],
        assignments: [{ organizationId: 12, academicYearId: 2027 }],
        returnTo: "/organizations/12/workspace",
        expected: "/organizations/12/workspace",
      },
      {
        label: "former officer with a stale remembered workspace",
        roles: ["student", "organization_member"],
        memberships: [{
          organization_id: 12,
          membership_role: "officer",
          membership_status: "active",
          organization_status: "active",
        }],
        assignments: [{ organizationId: 12, academicYearId: 2026 }],
        returnTo: "/organizations/12/workspace",
        lastOrganizationWorkspaceId: 12,
        expected: "/student/dashboard",
      },
      {
        label: "multiple organizations use only the active-year assignment",
        roles: ["student", "organization_member"],
        memberships: [
          {
            organization_id: 12,
            membership_role: "officer",
            membership_status: "active",
            organization_status: "active",
          },
          {
            organization_id: 14,
            membership_role: "officer",
            membership_status: "active",
            organization_status: "active",
          },
        ],
        assignments: [
          { organizationId: 12, academicYearId: 2026 },
          { organizationId: 14, academicYearId: 2027 },
        ],
        returnTo: "/organizations/12/workspace",
        expected: "/organizations/14/workspace",
      },
      {
        label: "active membership without any assignment",
        roles: ["student", "organization_member"],
        memberships: [{
          organization_id: 12,
          membership_role: "officer",
          membership_status: "active",
          organization_status: "active",
        }],
        assignments: [],
        returnTo: "",
        expected: "/student/dashboard",
      },
      {
        label: "student with a pending protected destination",
        roles: ["student"],
        memberships: [],
        returnTo: "/student/organizations/12",
        expected: "/student/organizations/12",
      },
      {
        label: "system administrator default destination",
        roles: ["system_admin"],
        memberships: [],
        returnTo: "",
        expected: "/admin",
      },
      {
        label: "system administrator cannot return to student features",
        roles: ["system_admin"],
        memberships: [],
        returnTo: "/student/activities",
        expected: "/admin",
      },
      {
        label:
          "system administrator can return to requested administration page",
        roles: ["system_admin"],
        memberships: [],
        returnTo: "/admin/users",
        expected: "/admin/users",
      },
    ];

    for (const loginCase of cases) {
      roles = loginCase.roles;
      memberships = loginCase.memberships;
      activeAssignments = (loginCase.assignments || []).map((assignment) => ({
        ...assignment,
        userId: 81,
      }));
      activeYears = new Map(Object.entries(loginCase.activeYears || {}).map(
        ([organizationId, yearId]) => [Number(organizationId), yearId],
      ));
      const req = {
        body: {
          email: "active@example.test",
          password: "correct-password",
          returnTo: loginCase.returnTo,
          "cf-turnstile-response": "test-token",
        },
        ip: "127.0.0.1",
        session: {
          lastOrganizationWorkspaceId: loginCase.lastOrganizationWorkspaceId,
          regenerate(callback) {
            callback(null);
          },
          save(callback) {
            callback(null);
          },
        },
      };
      const redirect = new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`${loginCase.label} login did not redirect`)),
          1000,
        );
        timeout.unref();
        const res = {
          redirect(destination) {
            clearTimeout(timeout);
            resolve(destination);
          },
        };
        processLogin(req, res, reject).catch(reject);
      });

      assert.equal(
        await redirect,
        loginCase.expected,
        `${loginCase.label} lands on its dashboard`,
      );
    }
  } finally {
    userService.findUserByEmail = originalFindUserByEmail;
    userService.getUserRoles = originalGetUserRoles;
    userService.getUserMemberships = originalGetUserMemberships;
    userService.updateLastLogin = originalUpdateLastLogin;
    passwordUtils.verifyPassword = originalVerifyPassword;
    auditService.logAuditEvent = originalLogAuditEvent;
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }
});

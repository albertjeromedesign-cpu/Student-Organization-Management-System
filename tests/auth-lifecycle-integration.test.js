const assert = require("node:assert/strict");
const test = require("node:test");
const auditService = require("../services/audit.service");
const passwordUtils = require("../utils/password");
const userService = require("../services/user.service");
const {
  resolvePostLoginRedirect,
  showLogin,
} = require("../controllers/auth.controller");

test("post-login routing returns to safe requested destinations and uses role defaults otherwise", () => {
  assert.equal(
    resolvePostLoginRedirect("/admin/users?search=alex", ["system_admin"]),
    "/admin/users?search=alex",
  );
  assert.equal(resolvePostLoginRedirect("", ["system_admin"]), "/admin");
  assert.equal(
    resolvePostLoginRedirect("/student/activities", ["system_admin"]),
    "/admin",
  );
  assert.equal(resolvePostLoginRedirect("/", ["system_admin"]), "/admin");
  assert.equal(
    resolvePostLoginRedirect("/admin/users", ["student", "system_admin"]),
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
    resolvePostLoginRedirect("", ["student", "organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(
    resolvePostLoginRedirect("", ["organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(resolvePostLoginRedirect("", ["student"]), "/student/dashboard");
  assert.equal(
    resolvePostLoginRedirect(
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
    resolvePostLoginRedirect("/ssc/dashboard", ["organization_member"], sscMembership),
    "/organizations/4/workspace",
  );
  assert.equal(
    resolvePostLoginRedirect("/ssc/dashboard", ["student", "organization_member"], [{
      organization_id: 9,
      organization_name: "Another Organization",
      membership_role: "officer",
      membership_status: "active",
      organization_status: "active",
    }]),
    "/student/dashboard",
  );
  assert.equal(
    resolvePostLoginRedirect(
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
    resolvePostLoginRedirect("//external.example/path", ["system_admin"]),
    "/admin",
  );
  assert.equal(resolvePostLoginRedirect("", ["student"]), "/student/dashboard");
  assert.equal(
    resolvePostLoginRedirect("/student/activities", ["student"]),
    "/student/activities",
  );
  assert.equal(
    resolvePostLoginRedirect(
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

test("authenticated visitors to sign-in are returned to the requested local page", () => {
  let destination;
  showLogin(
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

  showLogin(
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

test("only pending system administrators bypass activation during password login", async () => {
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
    ]) {
      accountStatus = status;
      accountRoles = status === "suspended" ? ["system_admin"] : [];
      let responseStatus;
      let rendered;
      let regenerated = false;
      const req = {
        body: { email: "account@example.test", password: "correct-password" },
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
      body: { email: "account@example.test", password: "correct-password" },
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
        body: { email: "account@example.test", password: "wrong-password" },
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
    assert.equal(auditEvents, 4);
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

test("successful logins honor safe return destinations and use role destinations by default", async () => {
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
        returnTo: "",
        expected: "/organizations/12/workspace",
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
      const req = {
        body: {
          email: "active@example.test",
          password: "correct-password",
          returnTo: loginCase.returnTo,
        },
        ip: "127.0.0.1",
        session: {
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

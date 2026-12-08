const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const ejs = require("ejs");
const { validateRegistrationData } = require("../utils/validation");
const { isAllowedDomain } = require("../services/google-oauth.service");
const requireAuth = require("../middleware/require-auth");
const userService = require("../services/user.service");
const auditService = require("../services/audit.service");
const googleOAuth = require("../services/google-oauth.service");
const passwordUtils = require("../utils/password");
const turnstileService = require("../services/turnstile.service");
const { resolveGoogleOAuthConfig } = require("../config/env");

test("Google OAuth config accepts legacy .env names but requires an allowed domain", () => {
  const missingCredentials = resolveGoogleOAuthConfig({});
  assert.equal(missingCredentials.enabled, false);
  assert.equal(missingCredentials.missingSettings.length, 4);

  const legacyEnvironment = {
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    GOOGLE_CALLBACK_URL: "http://localhost:3000/auth/google/callback",
  };
  const missingDomain = resolveGoogleOAuthConfig(legacyEnvironment);
  assert.equal(missingDomain.enabled, false);
  assert.deepEqual(missingDomain.missingSettings, [
    "GOOGLE_OAUTH_ALLOWED_DOMAINS (or GOOGLE_ALLOWED_DOMAINS)",
  ]);

  const configured = resolveGoogleOAuthConfig({
    ...legacyEnvironment,
    GOOGLE_ALLOWED_DOMAINS: "@cspc.example, example.edu",
  });
  assert.equal(configured.enabled, true);
  assert.deepEqual(configured.missingSettings, []);
  assert.deepEqual(configured.allowedDomains, ["cspc.example", "example.edu"]);
  assert.equal(configured.redirectUri, legacyEnvironment.GOOGLE_CALLBACK_URL);

  const canonicalWins = resolveGoogleOAuthConfig({
    ...legacyEnvironment,
    GOOGLE_OAUTH_CLIENT_ID: "canonical-client-id",
    GOOGLE_OAUTH_CLIENT_SECRET: "canonical-client-secret",
    GOOGLE_OAUTH_REDIRECT_URI: "https://orbit.example/auth/google/callback",
    GOOGLE_OAUTH_ALLOWED_DOMAINS: "cspc.example",
  });
  assert.equal(canonicalWins.clientId, "canonical-client-id");
  assert.equal(
    canonicalWins.redirectUri,
    "https://orbit.example/auth/google/callback",
  );
});

test("Google OAuth callback handles cancellation and redirect URI mismatch without exposing provider details", async () => {
  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  delete require.cache[controllerPath];
  const { processGoogleCallback } = require("../controllers/auth.controller");

  async function callbackFor(providerError) {
    let destination;
    const req = {
      query: { error: providerError },
      session: {
        googleOAuth: { state: "one-time-state" },
        save(callback) {
          callback(null);
        },
      },
    };
    await processGoogleCallback(
      req,
      {
        redirect(url) {
          destination = url;
          return this;
        },
      },
      (error) => {
        throw error;
      },
    );
    return { destination, req };
  }

  try {
    const cancelled = await callbackFor("access_denied");
    assert.equal(cancelled.destination, "/login?google=cancelled");
    assert.equal(cancelled.req.session.googleOAuth, undefined);

    const callbackMismatch = await callbackFor("redirect_uri_mismatch");
    assert.equal(callbackMismatch.destination, "/login?google=callback_config");
    assert.equal(callbackMismatch.req.session.googleOAuth, undefined);
  } finally {
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }
});

async function runGoogleCallback(
  t,
  {
    intent = "login",
    userBySubject = null,
    emailUser = null,
    profile = null,
    roles = [{ name: "student" }],
    returnTo = "/student/activities",
  } = {},
) {
  const identity = {
    subject: "verified-google-subject",
    email: "student@cspc.edu.ph",
    firstName: "Verified",
    lastName: "Student",
    profilePhotoUrl: "https://lh3.googleusercontent.com/verified-photo",
  };
  let photoUpdate;
  let subjectLinkCount = 0;
  t.mock.method(googleOAuth, "exchangeCode", async () => identity);
  t.mock.method(
    userService,
    "findUserByGoogleSubject",
    async () => userBySubject,
  );
  t.mock.method(userService, "findUserByExactEmail", async () => emailUser);
  t.mock.method(userService, "linkGoogleSubjectToUser", async () => {
    subjectLinkCount += 1;
  });
  t.mock.method(userService, "updateGoogleProfilePhoto", async (...args) => {
    photoUpdate = args;
  });
  t.mock.method(userService, "updateLastLogin", async () => {});
  t.mock.method(
    userService,
    "findUserProfileById",
    async () =>
      profile || {
        first_name: "Verified",
        last_name: "Student",
        college_department_id: 4,
      },
  );
  t.mock.method(userService, "getUserRoles", async () => roles);
  t.mock.method(userService, "getUserMemberships", async () => []);
  t.mock.method(auditService, "logAuditEvent", async () => {});

  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  delete require.cache[controllerPath];
  const { processGoogleCallback } = require("../controllers/auth.controller");
  const session = {
    googleOAuth: {
      intent,
      state: "A".repeat(43),
      nonce: "test-nonce",
      codeVerifier: "test-verifier",
      returnTo,
      createdAt: Date.now(),
    },
    save(callback) {
      callback(null);
    },
    regenerate(callback) {
      delete this.userId;
      delete this.googleAuthenticated;
      callback(null);
    },
  };
  let destination;
  const req = {
    query: { state: "A".repeat(43), code: "one-time-code" },
    session,
    ip: "127.0.0.1",
  };
  const res = {
    redirect(url) {
      destination = url;
      return this;
    },
  };

  try {
    await processGoogleCallback(req, res, (error) => {
      throw error;
    });
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }
  return { destination, req, identity, photoUpdate, subjectLinkCount };
}

test("Google domain allowlist requires matching verified email and hosted domain", () => {
  const myCspcDomains = ["my.cspc.edu.ph"];
  assert.equal(
    isAllowedDomain("student@my.cspc.edu.ph", "my.cspc.edu.ph", myCspcDomains),
    true,
  );
  assert.equal(
    isAllowedDomain("student@gmail.com", "my.cspc.edu.ph", myCspcDomains),
    false,
  );
  assert.equal(
    isAllowedDomain("student@cspc.edu.ph", "cspc.edu.ph", myCspcDomains),
    false,
  );

  const allowedDomains = ["cspc.edu.ph"];
  assert.equal(
    isAllowedDomain("student@cspc.edu.ph", "cspc.edu.ph", allowedDomains),
    true,
  );
  assert.equal(
    isAllowedDomain("STUDENT@CSPC.EDU.PH", "CSPC.EDU.PH", allowedDomains),
    true,
  );
  assert.equal(
    isAllowedDomain("student@gmail.com", "cspc.edu.ph", allowedDomains),
    false,
  );
  assert.equal(
    isAllowedDomain("student@cspc.edu.ph", "other.edu.ph", allowedDomains),
    false,
  );
  assert.equal(
    isAllowedDomain("student@cspc.edu.ph", undefined, allowedDomains),
    false,
  );
});

test("Google registration skips password fields but preserves required registration fields", () => {
  const valid = validateRegistrationData(
    {
      firstName: "First",
      lastName: "Last",
      email: "student@cspc.edu.ph",
      collegeDepartmentId: "4",
    },
    { requirePassword: false },
  );
  assert.equal(valid.isValid, true);
  assert.equal(valid.values.studentId, null);

  const missingDepartment = validateRegistrationData(
    {
      firstName: "First",
      lastName: "Last",
      email: "student@cspc.edu.ph",
    },
    { requirePassword: false },
  );
  assert.equal(missingDepartment.isValid, false);
  assert.equal(
    missingDepartment.errors.collegeDepartmentId,
    "College Department is required.",
  );
});

test("Google-authenticated users must complete profile details before protected pages", () => {
  let redirectedTo = null;
  let continued = false;
  const response = {
    redirect(destination) {
      redirectedTo = destination;
      return this;
    },
    status(code) {
      assert.equal(code, 403);
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    accepts() {
      return "html";
    },
  };

  requireAuth(
    {
      currentUser: {
        firstName: "First",
        lastName: "Last",
        collegeDepartmentId: null,
      },
      session: { googleAuthenticated: true },
      baseUrl: "/student",
      path: "/dashboard",
      accepts: () => "html",
    },
    response,
    () => {
      continued = true;
    },
  );
  assert.equal(redirectedTo, "/student/profile?complete=1");
  assert.equal(continued, false);

  redirectedTo = null;
  requireAuth(
    {
      currentUser: {
        firstName: "First",
        lastName: "Last",
        collegeDepartmentId: null,
      },
      session: { googleAuthenticated: true },
      baseUrl: "/student",
      path: "/profile",
      accepts: () => "html",
    },
    response,
    () => {
      continued = true;
    },
  );
  assert.equal(redirectedTo, null);
  assert.equal(continued, true);
});

test("Google registration profile completion writes a department only for eligible incomplete sessions", async (t) => {
  const { pool } = require("../config/database");
  const {
    updateStudentProfile,
  } = require("../services/student-profile.service");
  const statements = [];
  t.mock.method(pool, "execute", async (sql, params) => {
    statements.push({ sql, params });
    if (
      sql.includes("FROM organizations") &&
      sql.includes('is_college_department = 1')
    ) {
      return [[{ id: 4, name: "College Council" }], []];
    }
    return [{ affectedRows: 1 }, []];
  });

  await updateStudentProfile(
    45,
    {
      firstName: "First",
      lastName: "Last",
      studentId: "",
      collegeDepartmentId: "4",
    },
    { allowDepartmentCompletion: true },
  );
  const update = statements.find(({ sql }) => sql.includes("UPDATE users"));
  assert.match(
    update.sql,
    /college_department_id = COALESCE\(college_department_id, \?\)/,
  );
  assert.equal(update.params[4], 4);

  await assert.rejects(
    updateStudentProfile(
      45,
      {
        firstName: "First",
        lastName: "Last",
        studentId: "",
      },
      { allowDepartmentCompletion: true },
    ),
    (error) =>
      error.errors.collegeDepartmentId === "College Department is required.",
  );
});

test("Google registration creates an active student account using verified email without a password", async (t) => {
  t.mock.method(turnstileService, "verifyTurnstileToken", async () => true);
  let created;
  t.mock.method(userService, "findUserByGoogleSubject", async () => null);
  t.mock.method(userService, "findUserByExactEmail", async () => null);
  t.mock.method(userService, "findUserByStudentId", async () => null);
  t.mock.method(userService, "createStudentUser", async (input) => {
    created = input;
  });
  t.mock.method(
    passwordUtils,
    "hashPassword",
    async () => "random-password-hash",
  );

  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  delete require.cache[controllerPath];
  const { processRegister } = require("../controllers/auth.controller");
  let destination;
  const req = {
    body: {
      firstName: "Verified",
      lastName: "Student",
      email: "forged@example.com",
      studentId: "",
      collegeDepartmentId: "4",
      "cf-turnstile-response": "test-token",
    },
    session: {
      googleRegistration: {
        subject: "verified-google-subject",
        email: "student@cspc.edu.ph",
        firstName: "Verified",
        lastName: "Student",
        profilePhotoUrl: "https://lh3.googleusercontent.com/verified-photo",
        expiresAt: Date.now() + 60000,
      },
    },
    ip: "127.0.0.1",
  };

  try {
    await processRegister(
      req,
      {
        redirect(url) {
          destination = url;
        },
      },
      (error) => {
        throw error;
      },
    );
  } finally {
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }

  assert.equal(destination, "/login?registered=1");
  assert.equal(created.email, "student@cspc.edu.ph");
  assert.equal(created.googleSubject, "verified-google-subject");
  assert.equal(
    created.googleProfilePhotoUrl,
    "https://lh3.googleusercontent.com/verified-photo",
  );
  assert.equal(created.passwordHash, "random-password-hash");
  assert.equal(req.session.userId, undefined);
  assert.equal(req.session.googleRegistration, undefined);
});

test("an unregistered Google login is sent to registration without creating an account", async (t) => {
  const { destination, req, identity } = await runGoogleCallback(t);
  assert.equal(destination, "/register?google=unregistered");
  assert.equal(req.session.googleRegistration.subject, identity.subject);
  assert.equal(
    req.session.googleRegistration.profilePhotoUrl,
    identity.profilePhotoUrl,
  );
  assert.equal(req.session.userId, undefined);
});

test("Google login does not link an existing password account by matching email", async (t) => {
  const { destination, req, subjectLinkCount } = await runGoogleCallback(t, {
    emailUser: { id: 64, account_status: "active" },
  });
  assert.equal(
    destination,
    "/login?google=account_exists&returnTo=%2Fstudent%2Factivities",
  );
  assert.equal(req.session.userId, undefined);
  assert.equal(subjectLinkCount, 0);
});

test("an active linked Google account follows the normal safe post-login routing", async (t) => {
  const { destination, req, photoUpdate } = await runGoogleCallback(t, {
    userBySubject: { id: 52, account_status: "active" },
    returnTo: "",
  });
  assert.equal(destination, "/student/dashboard");
  assert.equal(req.session.userId, 52);
  assert.equal(req.session.googleAuthenticated, true);
  assert.deepEqual(photoUpdate, [
    52,
    "verified-google-subject",
    "https://lh3.googleusercontent.com/verified-photo",
  ]);
});

test("an active linked Google account with missing profile fields goes to profile completion", async (t) => {
  const { destination, req } = await runGoogleCallback(t, {
    userBySubject: { id: 55, account_status: "active" },
    profile: {
      first_name: "Verified",
      last_name: "Student",
      college_department_id: null,
    },
  });
  assert.equal(destination, "/student/profile?complete=1");
  assert.equal(req.session.googleAuthenticated, true);
});

test("Google login denies inactive linked accounts without creating a session", async (t) => {
  const { destination, req } = await runGoogleCallback(t, {
    userBySubject: { id: 53, account_status: "suspended" },
  });
  assert.equal(destination, "/login?account=suspended");
  assert.equal(req.session.userId, undefined);
});

test("Google login denies deleted linked accounts without creating a session", async (t) => {
  const { destination, req } = await runGoogleCallback(t, {
    userBySubject: { id: 57, account_status: "deleted" },
  });
  assert.equal(destination, "/login?account=deleted");
  assert.equal(req.session.userId, undefined);
});

test("Google login permits a pending system administrator without changing account status", async (t) => {
  const { destination, req } = await runGoogleCallback(t, {
    userBySubject: { id: 56, account_status: "pending" },
    roles: [{ name: "system_admin" }],
    returnTo: "",
  });
  assert.equal(destination, "/admin");
  assert.equal(req.session.userId, 56);
  assert.equal(req.session.googleAuthenticated, true);
});

test("Google registration redirects an existing account to login instead of creating a duplicate", async (t) => {
  const { destination, req } = await runGoogleCallback(t, {
    intent: "register",
    emailUser: { id: 54, account_status: "active" },
  });
  assert.equal(destination, "/login?google=exists");
  assert.equal(req.session.userId, undefined);
  assert.equal(req.session.googleRegistration, undefined);
});

test("login and Google registration render the appropriate passwordless options", async () => {
  const views = path.join(__dirname, "..", "views", "pages", "auth");
  const loginHtml = await ejs.renderFile(path.join(views, "login.ejs"), {
    errors: {},
    values: {},
    returnTo: "/student/dashboard",
    csrfToken: "token",
  });
  assert.match(loginHtml, /Continue with CSPC Google Account/);
  assert.match(
    loginHtml,
    /\/auth\/google\/login\?returnTo=%2Fstudent%2Fdashboard/,
  );

  const registerHtml = await ejs.renderFile(path.join(views, "register.ejs"), {
    errors: {},
    values: {
      firstName: "First",
      lastName: "Last",
      email: "student@cspc.edu.ph",
      googleRegistration: true,
      googleMessage: "Verified",
    },
    googleRegistration: true,
    collegeDepartments: [],
    csrfToken: "token",
  });
  assert.match(registerHtml, /Complete Google Registration/);
  assert.match(registerHtml, /readonly/);
  assert.doesNotMatch(registerHtml, /name="password"/);
  assert.doesNotMatch(registerHtml, /name="confirmPassword"/);
});

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ejs = require("ejs");
const authController = require("../controllers/auth.controller");
const auditService = require("../services/audit.service");
const turnstileService = require("../services/turnstile.service");
const userService = require("../services/user.service");
const { pool } = require("../config/database");
const passwordUtils = require("../utils/password");

const authViews = path.join(__dirname, "..", "views", "pages", "auth");

function restoreEnvironment(t, names) {
  const originalValues = new Map(
    names.map((name) => [name, process.env[name]]),
  );
  t.after(() => {
    for (const [name, value] of originalValues) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("Siteverify rejects missing, unconfigured, invalid, expired, and duplicate tokens", async (t) => {
  restoreEnvironment(t, ["TURNSTILE_SECRET_KEY"]);
  delete process.env.TURNSTILE_SECRET_KEY;
  await assert.rejects(
    turnstileService.verifyTurnstileToken(""),
    { code: "invalid_token" },
  );

  await assert.rejects(
    turnstileService.verifyTurnstileToken("valid-looking-token"),
    { code: "not_configured" },
  );

  process.env.TURNSTILE_SECRET_KEY = "test-secret";
  t.mock.method(globalThis, "fetch", async () => new Response(
    JSON.stringify({
      success: false,
      "error-codes": ["invalid-input-response"],
    }),
    { status: 200 },
  ));
  await assert.rejects(
    turnstileService.verifyTurnstileToken("invalid-token"),
    { code: "invalid_token" },
  );

  for (const errorCode of ["timeout-or-duplicate"]) {
    t.mock.reset();
    t.mock.method(globalThis, "fetch", async () => new Response(
      JSON.stringify({ success: false, "error-codes": [errorCode] }),
      { status: 200 },
    ));
    await assert.rejects(
      turnstileService.verifyTurnstileToken("used-token"),
      { code: "expired_or_reused" },
    );
  }
});

test("Siteverify sends the token once and accepts only a successful expected-host response", async (t) => {
  restoreEnvironment(t, [
    "TURNSTILE_SECRET_KEY",
    "TURNSTILE_EXPECTED_HOSTNAME",
  ]);
  process.env.TURNSTILE_SECRET_KEY = "test-secret";
  process.env.TURNSTILE_EXPECTED_HOSTNAME = "orbit.example.test";
  let requestCount = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requestCount += 1;
    assert.equal(
      url,
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    assert.equal(options.method, "POST");
    const body = new URLSearchParams(options.body);
    assert.equal(body.get("secret"), "test-secret");
    assert.equal(body.get("response"), "valid-token");
    assert.ok(options.signal);
    return new Response(
      JSON.stringify({ success: true, hostname: "ORBIT.EXAMPLE.TEST." }),
      { status: 200 },
    );
  });

  assert.equal(
    await turnstileService.verifyTurnstileToken("valid-token"),
    true,
  );
  assert.equal(requestCount, 1);
});

test("login forwards the submitted Turnstile token before account lookup", async (t) => {
  const calls = [];
  let responseStatus;
  let rendered;
  t.mock.method(turnstileService, "verifyTurnstileToken", async (token) => {
    calls.push(["siteverify", token]);
    return true;
  });
  t.mock.method(userService, "findUserByEmail", async () => {
    calls.push(["account-lookup"]);
    return null;
  });
  t.mock.method(passwordUtils, "verifyPassword", async () => false);
  t.mock.method(auditService, "logAuditEvent", async () => {});

  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  delete require.cache[controllerPath];
  const controller = require("../controllers/auth.controller");

  try {
    await controller.processLogin({
      body: {
        email: "student@example.test",
        password: "valid-password",
        "cf-turnstile-response": "siteverified-token",
      },
      ip: "127.0.0.1",
    }, {
      status(value) {
        responseStatus = value;
        return this;
      },
      renderPage(view, locals) {
        rendered = { view, locals };
      },
    }, (error) => { throw error; });
  } finally {
    delete require.cache[controllerPath];
    if (cachedController) require.cache[controllerPath] = cachedController;
  }

  assert.deepEqual(calls, [
    ["siteverify", "siteverified-token"],
    ["account-lookup"],
  ]);
  assert.equal(responseStatus, 401);
  assert.equal(rendered.view, "pages/auth/login");
});

test("Siteverify fails closed on API, network, timeout, and hostname failures", async (t) => {
  restoreEnvironment(t, [
    "TURNSTILE_SECRET_KEY",
    "TURNSTILE_EXPECTED_HOSTNAME",
  ]);
  process.env.TURNSTILE_SECRET_KEY = "test-secret";

  t.mock.method(globalThis, "fetch", async () => new Response("", {
    status: 503,
  }));
  await assert.rejects(
    turnstileService.verifyTurnstileToken("token"),
    { code: "service_unavailable" },
  );

  t.mock.reset();
  process.env.TURNSTILE_EXPECTED_HOSTNAME = "expected.example.test";
  t.mock.method(globalThis, "fetch", async () => new Response(
    JSON.stringify({ success: true, hostname: "other.example.test" }),
    { status: 200 },
  ));
  await assert.rejects(
    turnstileService.verifyTurnstileToken("token"),
    { code: "hostname_mismatch" },
  );

  t.mock.reset();
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("network unavailable");
  });
  await assert.rejects(
    turnstileService.verifyTurnstileToken("token"),
    { code: "service_unavailable" },
  );

  t.mock.reset();
  t.mock.method(globalThis, "fetch", (_url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener(
      "abort",
      () => reject(new Error("request aborted")),
      { once: true },
    );
  }));
  await assert.rejects(
    turnstileService.verifyTurnstileToken("token", { timeoutMs: 5 }),
    { code: "service_unavailable" },
  );
});

test("auth pages expose only the site key and render a gated widget", async (t) => {
  restoreEnvironment(t, [
    "TURNSTILE_SITE_KEY",
    "TURNSTILE_SECRET_KEY",
  ]);
  process.env.TURNSTILE_SITE_KEY = "public-test-site-key";
  process.env.TURNSTILE_SECRET_KEY = "private-test-secret";
  let loginLocals;
  await authController.showLogin({ query: {} }, {
    renderPage(_view, locals) {
      loginLocals = locals;
    },
  }, (error) => { throw error; });

  assert.equal(loginLocals.turnstileConfigured, true);
  assert.equal(loginLocals.turnstileSiteKey, "public-test-site-key");
  assert.equal(Object.hasOwn(loginLocals, "turnstileSecretKey"), false);
  assert.ok(loginLocals.extraScripts.includes("/js/auth-form.js?v=20261209-1"));
  assert.ok(loginLocals.extraScripts.includes(
    "https://challenges.cloudflare.com/turnstile/v0/api.js",
  ));
  assert.ok(loginLocals.extraStyles.includes(
    "/css/auth-login-controls.css?v=20261203-1",
  ));

  process.env.TURNSTILE_SECRET_KEY = "";
  let unconfiguredLocals;
  await authController.showLogin({ query: {} }, {
    renderPage(_view, locals) {
      unconfiguredLocals = locals;
    },
  }, (error) => { throw error; });
  assert.equal(unconfiguredLocals.turnstileConfigured, false);
  assert.equal(unconfiguredLocals.turnstileSiteKey, "");
  assert.equal(unconfiguredLocals.extraScripts.includes(
    "https://challenges.cloudflare.com/turnstile/v0/api.js",
  ), false);

  const loginHtml = await ejs.renderFile(path.join(authViews, "login.ejs"), {
    errors: {},
    values: {},
    returnTo: "",
    csrfToken: "test-csrf",
    ...loginLocals,
  });
  const registerHtml = await ejs.renderFile(
    path.join(authViews, "register.ejs"),
    {
      errors: {},
      values: {},
      collegeDepartments: [],
      googleRegistration: false,
      csrfToken: "test-csrf",
      ...loginLocals,
    },
  );

  const loginEmailIndex = loginHtml.indexOf('name="email"');
  const loginPasswordIndex = loginHtml.indexOf('name="password"');
  const loginWidgetIndex = loginHtml.indexOf('class="cf-turnstile"');
  const loginButtonIndex = loginHtml.indexOf('type="submit" disabled>Sign in');
  assert.ok(
    loginEmailIndex >= 0
      && loginEmailIndex < loginPasswordIndex
      && loginPasswordIndex < loginWidgetIndex
      && loginWidgetIndex < loginButtonIndex,
  );
  assert.match(loginHtml, /class="cf-turnstile"[^>]*data-size="flexible"/);
  assert.match(loginHtml, /data-turnstile-hide-success-message/);
  assert.doesNotMatch(registerHtml, /data-turnstile-hide-success-message/);
  assert.match(registerHtml, /class="cf-turnstile"[^>]*data-size="flexible"/);
  const registerConfirmIndex = registerHtml.indexOf('id="confirmPassword"');
  const registerWidgetIndex = registerHtml.indexOf('class="cf-turnstile"');
  const registerButtonIndex = registerHtml.indexOf('type="submit" class="button button--primary button--full" disabled');
  assert.ok(
    registerConfirmIndex >= 0
      && registerConfirmIndex < registerWidgetIndex
      && registerWidgetIndex < registerButtonIndex,
  );

  for (const html of [loginHtml, registerHtml]) {
    assert.match(html, /class="cf-turnstile" data-sitekey="public-test-site-key"/);
    assert.match(html, /data-callback="authTurnstileSuccess"/);
    assert.match(html, /data-expired-callback="authTurnstileExpired"/);
    assert.match(html, /data-timeout-callback="authTurnstileExpired"/);
    assert.match(html, /data-error-callback="authTurnstileError"/);
    assert.match(html, /type="submit"[^>]*disabled/);
    assert.doesNotMatch(html, /private-test-secret/);
  }
});

test("auth form client gate requires a verified token and handles expiration", () => {
  const script = require("node:fs").readFileSync(
    path.join(__dirname, "..", "public", "js", "auth-form.js"),
    "utf8",
  );
  const listeners = new Map();
  const response = { value: "" };
  const status = { textContent: "", hidden: false };
  const button = {
    disabled: true,
    textContent: "Sign in",
    dataset: {},
    setAttribute() {},
  };
  const form = {
    dataset: {},
    hasAttribute(name) {
      return name === "data-turnstile-form"
        || name === "data-turnstile-hide-success-message";
    },
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    querySelector(selector) {
      if (selector === 'button[type="submit"]') return button;
      if (selector === '[data-turnstile-status]') return status;
      if (selector === 'input[name="cf-turnstile-response"]') return response;
      return null;
    },
  };
  const document = {
    querySelectorAll(selector) {
      if (selector === ".auth-form") return [form];
      return [];
    },
    querySelector(selector) {
      return selector === "form[data-turnstile-form]" ? form : null;
    },
    getElementById() {
      return null;
    },
  };
  const window = {};
  vm.runInNewContext(script, { document, window });

  let prevented = false;
  listeners.get("submit")({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(button.disabled, true);

  window.authTurnstileSuccess("verified-token");
  assert.equal(form.dataset.turnstileVerified, "true");
  assert.equal(button.disabled, false);
  assert.equal(response.value, "verified-token");
  assert.equal(status.textContent, "");
  assert.equal(status.hidden, true);

  prevented = false;
  listeners.get("submit")({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
  assert.equal(button.disabled, true);

  window.authTurnstileExpired();
  assert.equal(form.dataset.turnstileVerified, "false");
  assert.equal(button.disabled, true);
  assert.equal(response.value, "");
  assert.match(status.textContent, /expired/i);
  assert.equal(status.hidden, false);

  prevented = false;
  listeners.get("submit")({
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);

  window.authTurnstileSuccess("");
  assert.equal(form.dataset.turnstileVerified, "false");
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /complete the security check/i);

  response.value = "stale-token";
  window.authTurnstileSuccess("verified-token");
  window.authTurnstileError();
  assert.equal(form.dataset.turnstileVerified, "false");
  assert.equal(button.disabled, true);
  assert.equal(response.value, "");
  assert.match(status.textContent, /failed to load/i);
});

test("missing Turnstile tokens block login and both password and Google registration before account actions", async (t) => {
  restoreEnvironment(t, ["TURNSTILE_SECRET_KEY"]);
  process.env.TURNSTILE_SECRET_KEY = "test-secret";
  let userLookups = 0;
  let accountCreations = 0;
  t.mock.method(userService, "findUserByEmail", async () => {
    userLookups += 1;
    return null;
  });
  t.mock.method(userService, "createStudentUser", async () => {
    accountCreations += 1;
  });
  t.mock.method(pool, "execute", async () => [[], []]);
  const controllerPath = require.resolve("../controllers/auth.controller");
  const cachedController = require.cache[controllerPath];
  delete require.cache[controllerPath];
  const controller = require("../controllers/auth.controller");

  async function submitRegistration(session) {
    let responseStatus;
    let rendered;
    await controller.processRegister({
      body: {
        firstName: "Test",
        lastName: "Student",
        email: "student@my.cspc.edu.ph",
        studentId: "2026-001",
        collegeDepartmentId: "2",
        password: "StrongPass123",
        confirmPassword: "StrongPass123",
      },
      session,
      ip: "127.0.0.1",
    }, {
      status(value) {
        responseStatus = value;
        return this;
      },
      renderPage(view, locals) {
        rendered = { view, locals };
      },
    }, (error) => { throw error; });

    assert.equal(responseStatus, 400);
    assert.equal(rendered.view, "pages/auth/register");
    assert.match(rendered.locals.errors.general, /Security verification failed/);
  }

  try {
    let loginStatus;
    let loginRendered;
    await controller.processLogin({
      body: { email: "student@example.test", password: "valid-password" },
      ip: "127.0.0.1",
    }, {
      status(value) {
        loginStatus = value;
        return this;
      },
      renderPage(view, locals) {
        loginRendered = { view, locals };
      },
    }, (error) => { throw error; });
    assert.equal(loginStatus, 400);
    assert.equal(loginRendered.view, "pages/auth/login");
    assert.match(loginRendered.locals.errors.general, /Security verification failed/);
    assert.equal(userLookups, 0);

    await submitRegistration({});
    await submitRegistration({
      googleRegistration: {
        subject: "verified-subject",
        email: "student@cspc.edu.ph",
        firstName: "Test",
        lastName: "Student",
        expiresAt: Date.now() + 60_000,
      },
    });
    assert.equal(accountCreations, 0);
  } finally {
    if (cachedController) require.cache[controllerPath] = cachedController;
    else delete require.cache[controllerPath];
  }
});

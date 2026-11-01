const { loadConfig } = require("../config/env");
const {
  findUserByEmail,
  findUserByExactEmail,
  findUserByStudentId,
  findUserByGoogleSubject,
  linkGoogleSubjectToUser,
  updateGoogleProfilePhoto,
  createStudentUser,
  updateLastLogin,
  findUserProfileById,
  getUserRoles,
  getUserMemberships,
} = require("../services/user.service");
const { logAuditEvent } = require("../services/audit.service");
const { hashPassword, verifyPassword } = require("../utils/password");
const crypto = require("node:crypto");
const googleOAuth = require("../services/google-oauth.service");
const {
  InvalidCollegeDepartmentError,
  listCollegeDepartments,
} = require("../services/college-department.service");
const {
  normalizeEmail,
  validateRegistrationData,
  sanitizeReturnUrl,
} = require("../utils/validation");

const config = loadConfig();

function resolvePostLoginRedirect(rawReturnTo, roles = [], memberships = []) {
  const requestedDestination = sanitizeReturnUrl(rawReturnTo, "");
  const roleNames = roles.map((role) =>
    typeof role === "string" ? role : role.name,
  );

  if (roleNames.includes("system_admin")) {
    return requestedDestination &&
      /^\/admin(?:\/|$|\?)/.test(requestedDestination)
      ? requestedDestination
      : "/admin";
  }

  if (requestedDestination && !/^\/ssc(?:[/?]|$)/.test(requestedDestination)) {
    return requestedDestination;
  }

  const isStudent = roleNames.includes("student");
  const isSscRole = ["ssc_staff", "ssc_admin", "supreme_student_council"].some(
    (role) => roleNames.includes(role),
  );
  const hasOrganizationRole =
    isSscRole ||
    roleNames.some((role) =>
      ["organization_officer", "college_council", "campus_council"].includes(
        role,
      ),
    );
  const activeWorkspace =
    (isStudent || hasOrganizationRole) &&
    memberships.find(
      (membership) =>
        membership.membership_status === "active" &&
        membership.organization_status === "active" &&
        (!isSscRole || membership.organization_code === "SSC") &&
        [
          "member",
          "officer",
          "president",
          "adviser",
          "vice_president",
          "secretary",
          "treasurer",
        ].includes(membership.membership_role),
    );
  if (activeWorkspace) {
    return `/organizations/${activeWorkspace.organization_id}/workspace`;
  }
  if (isStudent) return "/student/dashboard";

  if (requestedDestination && !/^\/ssc(?:[/?]|$)/.test(requestedDestination)) {
    return requestedDestination;
  }

  if (
    ["ssc_staff", "ssc_admin", "supreme_student_council"].some((role) =>
      roleNames.includes(role),
    )
  ) {
    const activeSscWorkspace = memberships.find(
      (membership) =>
        membership.organization_code === "SSC" &&
        membership.membership_status === "active" &&
        membership.organization_status === "active" &&
        ["member", "officer", "president", "adviser"].includes(
          membership.membership_role,
        ),
    );
    if (activeSscWorkspace)
      return `/organizations/${activeSscWorkspace.organization_id}/workspace`;
    return "/";
  }
  if (
    roleNames.some((role) =>
      ["college_council", "campus_council"].includes(role),
    )
  ) {
    const activeMembership = memberships.find(
      (membership) => membership.membership_status === "active",
    );
    if (activeMembership)
      return `/organizations/${activeMembership.organization_id}/workspace`;
  }
  return "/student/profile";
}

function showLogin(req, res) {
  if (req.currentUser) {
    const redirectUrl = resolvePostLoginRedirect(
      req.query.returnTo,
      req.currentUser.roles || [],
      req.currentUser.memberships || [],
    );
    return res.redirect(redirectUrl);
  }

  let flash = null;
  if (req.query.registered === "1") {
    flash = {
      type: "success",
      message:
        "Registration successful. Your account is active, and you can sign in now.",
    };
  } else if (req.query.account === "pending") {
    flash = {
      type: "info",
      message: "This account is pending activation and cannot sign in yet.",
    };
  } else if (req.query.account === "suspended") {
    flash = {
      type: "error",
      message:
        "This account has been suspended. Please contact the administrator.",
    };
  } else if (req.query.logged_out === "1") {
    flash = {
      type: "info",
      message: "You have been safely signed out.",
    };
  } else if (req.query.google === "unregistered") {
    flash = {
      type: "info",
      message: "No CSPC ORBIT account found. Please register first.",
    };
  } else if (req.query.google === "exists") {
    flash = {
      type: "info",
      message:
        "An account already exists for this Google account. Sign in to continue.",
    };
  } else if (req.query.google === "failed") {
    flash = {
      type: "error",
      message: "Google sign-in could not be completed. Please try again.",
    };
  } else if (req.query.google === "cancelled") {
    flash = {
      type: "info",
      message:
        "Google sign-in was cancelled. You can try again or use your ORBIT credentials.",
    };
  } else if (req.query.google === "callback_config") {
    flash = {
      type: "error",
      message:
        "Google sign-in callback configuration does not match. Please contact the administrator.",
    };
  } else if (req.query.google === "domain") {
    flash = {
      type: "error",
      message: "Use a verified CSPC-issued Google Workspace account.",
    };
  } else if (req.query.google === "unavailable") {
    flash = {
      type: "error",
      message:
        "Google sign-in is unavailable because its server configuration is incomplete. Please contact the administrator or use your ORBIT credentials.",
    };
  } else if (req.query.google === "linked") {
    flash = {
      type: "error",
      message:
        "This Google identity is already linked to a different ORBIT account.",
    };
  } else if (req.query.google === "account_exists") {
    flash = {
      type: "info",
      message:
        "A CSPC ORBIT account already uses this email. Sign in with your CSPC ORBIT email and password; Google accounts are not linked automatically.",
    };
  }

  const returnTo = sanitizeReturnUrl(req.query.returnTo, "");

  res.renderPage("pages/auth/login", {
    hideChrome: true,
    pageTitle: "Sign In",
    activeNav: "signin",
    flash,
    errors: {},
    values: { email: "" },
    returnTo,
    extraStyles: ["/css/crt-warp.css"],
    extraScripts: ["/js/auth-form.js"],
  });
}

async function processLogin(req, res, next) {
  const { email, password, returnTo: rawReturnTo } = req.body;
  const returnTo = sanitizeReturnUrl(rawReturnTo, "");
  const normalizedEmail = normalizeEmail(email);

  if (!normalizedEmail || !password) {
    return res.status(400).renderPage("pages/auth/login", {
      hideChrome: true,
      pageTitle: "Sign In",
      activeNav: "signin",
      flash: null,
      errors: {
        general: "Please enter your email address and password.",
      },
      values: { email: normalizedEmail },
      returnTo,
      extraStyles: ["/css/crt-warp.css"],
      extraScripts: ["/js/auth-form.js"],
    });
  }

  try {
    const user = await findUserByEmail(normalizedEmail);

    // Timing-attack mitigation: run bcrypt compare even if user is not found
    const dummyHash =
      "$2a$12$e80MvQkK1n7CjL5K2sTve.vM5h1T9u0P6aJ3OqK8F4Z5X9Y8W7V6U";
    const passwordMatch = user
      ? await verifyPassword(password, user.password_hash)
      : await verifyPassword(password, dummyHash).catch(() => false);

    if (!user || !passwordMatch) {
      await logAuditEvent({
        actorUserId: user ? user.id : null,
        action: "auth.login.failed",
        targetType: "account",
        details: {
          reason: "invalid_credentials",
          attemptedIdentifier: normalizedEmail,
        },
        ipAddress: req.ip,
      });

      return res.status(401).renderPage("pages/auth/login", {
        hideChrome: true,
        pageTitle: "Sign In",
        activeNav: "signin",
        flash: null,
        errors: {
          general: "Invalid email address or password.",
        },
        values: { email: normalizedEmail },
        returnTo,
        extraStyles: ["/css/crt-warp.css"],
        extraScripts: ["/js/auth-form.js"],
      });
    }

    const roles = await getUserRoles(user.id);
    const isSystemAdmin = roles.some((role) => role.name === "system_admin");
    if (
      user.account_status !== "active" &&
      !(user.account_status === "pending" && isSystemAdmin)
    ) {
      await logAuditEvent({
        actorUserId: user.id,
        action: "auth.login.failed",
        targetType: "account",
        details: { reason: "ineligible_status", status: user.account_status },
        ipAddress: req.ip,
      });

      const message =
        user.account_status === "suspended"
          ? "This account has been suspended. Please contact the administrator."
          : "This account is pending review or activation.";

      return res.status(403).renderPage("pages/auth/login", {
        hideChrome: true,
        pageTitle: "Sign In",
        activeNav: "signin",
        flash: null,
        errors: { general: message },
        values: { email: normalizedEmail },
        returnTo,
        extraStyles: ["/css/crt-warp.css"],
        extraScripts: ["/js/auth-form.js"],
      });
    }

    // Regenerate session to prevent session fixation attacks
    req.session.regenerate(async (regenError) => {
      if (regenError) {
        return next(regenError);
      }

      // Store only the minimal authentication token in session
      req.session.userId = user.id;

      await updateLastLogin(user.id);

      await logAuditEvent({
        actorUserId: user.id,
        action: "auth.login.success",
        targetType: "user",
        targetId: user.id,
        ipAddress: req.ip,
      });

      req.session.save(async (saveError) => {
        if (saveError) return next(saveError);
        // Determine post-login dashboard based on role
        const { getUserMemberships } = require("../services/user.service");
        let memberships = [];
        if (
          roles.some((role) =>
            [
              "student",
              "organization_officer",
              "college_council",
              "campus_council",
              "ssc_staff",
              "ssc_admin",
              "supreme_student_council",
            ].includes(role.name),
          )
        ) {
          memberships = await getUserMemberships(user.id);
        }

        const redirectUrl = resolvePostLoginRedirect(
          returnTo,
          roles,
          memberships,
        );
        res.redirect(redirectUrl);
      });
    });
  } catch (error) {
    return next(error);
  }
}

async function renderRegisterPage(
  res,
  { status = 200, errors = {}, values = {} } = {},
) {
  const collegeDepartments = await listCollegeDepartments();
  return res.status(status).renderPage("pages/auth/register", {
    pageTitle: "Create an Account",
    activeNav: "register",
    errors,
    values,
    collegeDepartments,
    googleRegistration: Boolean(values.googleRegistration),
    googleAuthEnabled: googleOAuth.isEnabled(),
    extraStyles: ["/css/crt-warp.css"],
    extraScripts: ["/js/auth-form.js"],
  });
}

async function showRegister(req, res, next) {
  if (req.currentUser) {
    const redirectUrl = resolvePostLoginRedirect(
      "",
      req.currentUser.roles || [],
      req.currentUser.memberships || [],
    );
    return res.redirect(redirectUrl);
  }

  try {
    if (
      req.session?.googleRegistration &&
      req.session.googleRegistration.expiresAt <= Date.now()
    ) {
      delete req.session.googleRegistration;
    }
    return await renderRegisterPage(res, {
      values: {
        firstName: req.session?.googleRegistration?.firstName || "",
        middleName: "",
        lastName: req.session?.googleRegistration?.lastName || "",
        email: req.session?.googleRegistration?.email || "",
        studentId: "",
        googleRegistration: Boolean(req.session?.googleRegistration),
        googleMessage: ["verified", "unregistered"].includes(req.query?.google)
          ? req.query.google === "unregistered"
            ? "No CSPC ORBIT account found. Please register first using your verified Google account."
            : "Google verified. Complete the required student registration details below."
          : "",
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function processRegister(req, res, next) {
  const googleRegistration = req.session.googleRegistration;
  const validGoogleRegistration =
    googleRegistration &&
    googleRegistration.expiresAt > Date.now() &&
    typeof googleRegistration.subject === "string" &&
    typeof googleRegistration.email === "string";
  if (googleRegistration && !validGoogleRegistration)
    delete req.session.googleRegistration;
  const validation = validateRegistrationData(
    validGoogleRegistration
      ? {
          ...req.body,
          email: googleRegistration.email,
          firstName: req.body.firstName || googleRegistration.firstName,
          lastName: req.body.lastName || googleRegistration.lastName,
        }
      : req.body,
    { requirePassword: !validGoogleRegistration },
  );
  if (validGoogleRegistration) {
    validation.values.googleRegistration = true;
    validation.values.googleMessage =
      "Google identity verified. Complete the required student registration details below.";
  }

  if (!validation.isValid) {
    return renderRegisterPage(res, {
      status: 400,
      errors: validation.errors,
      values: validation.values, // Never repopulate password fields
    }).catch(next);
  }

  const {
    firstName,
    middleName,
    lastName,
    email,
    studentId,
    collegeDepartmentId,
  } = validation.values;
  const { password } = req.body;

  try {
    const existingGoogleUser = validGoogleRegistration
      ? await findUserByGoogleSubject(googleRegistration.subject)
      : null;
    const existingUser =
      existingGoogleUser ||
      (await (validGoogleRegistration
        ? findUserByExactEmail(email)
        : findUserByEmail(email)));
    if (existingUser) {
      if (validGoogleRegistration) {
        delete req.session.googleRegistration;
        return res.redirect("/login?google=exists");
      }
      return await renderRegisterPage(res, {
        status: 409,
        errors: { email: "This email address is already registered." },
        values: validation.values,
      });
    }

    if (studentId) {
      const existingStudentId = await findUserByStudentId(studentId);
      if (existingStudentId) {
        return await renderRegisterPage(res, {
          status: 409,
          errors: {
            studentId: "This student ID is already associated with an account.",
          },
          values: validation.values,
        });
      }
    }

    const passwordHash = validGoogleRegistration
      ? await hashPassword(crypto.randomBytes(48).toString("hex"))
      : await hashPassword(password);

    // Self-registration grants only the student role
    await createStudentUser({
      firstName,
      middleName,
      lastName,
      email,
      studentId,
      collegeDepartmentId,
      passwordHash,
      googleSubject: validGoogleRegistration
        ? googleRegistration.subject
        : null,
      googleProfilePhotoUrl: validGoogleRegistration
        ? googleRegistration.profilePhotoUrl
        : null,
      ipAddress: req.ip,
    });

    if (validGoogleRegistration) delete req.session.googleRegistration;
    return res.redirect("/login?registered=1");
  } catch (error) {
    if (error instanceof InvalidCollegeDepartmentError) {
      return await renderRegisterPage(res, {
        status: 400,
        errors: { collegeDepartmentId: error.message },
        values: validation.values,
      });
    }
    // Check for race condition / duplicate key constraint error from MySQL
    if (error.code === "ER_DUP_ENTRY") {
      return await renderRegisterPage(res, {
        status: 409,
        errors: {
          general: "An account with this email or student ID already exists.",
        },
        values: validation.values,
      });
    }
    return next(error);
  }
}

function redirectGoogleFailure(res, code) {
  if (code === "GOOGLE_AUTH_UNAVAILABLE")
    return res.redirect("/login?google=unavailable");
  if (code === "GOOGLE_IDENTITY_ALREADY_LINKED" || code === "ER_DUP_ENTRY") {
    return res.redirect("/login?google=linked");
  }
  if (code === "GOOGLE_DOMAIN_REJECTED")
    return res.redirect("/login?google=domain");
  return res.redirect("/login?google=failed");
}

async function startGoogleAuthentication(req, res, next, intent) {
  try {
    if (!googleOAuth.isEnabled())
      return redirectGoogleFailure(res, "GOOGLE_AUTH_UNAVAILABLE");
    const authorization = await googleOAuth.createAuthorizationRequest();
    req.session.googleOAuth = {
      intent,
      state: authorization.state,
      nonce: authorization.nonce,
      codeVerifier: authorization.codeVerifier,
      returnTo: sanitizeReturnUrl(req.query.returnTo, ""),
      createdAt: Date.now(),
    };
    req.session.save((error) => {
      if (error) return next(error);
      return res.redirect(authorization.url);
    });
  } catch (error) {
    if (error.code === "GOOGLE_AUTH_UNAVAILABLE") {
      return redirectGoogleFailure(res, error.code);
    }
    return next(error);
  }
}

function startGoogleLogin(req, res, next) {
  return startGoogleAuthentication(req, res, next, "login");
}

function startGoogleRegistration(req, res, next) {
  return startGoogleAuthentication(req, res, next, "register");
}

function saveSession(req, res, next, destination) {
  req.session.save((error) => {
    if (error) return next(error);
    return res.redirect(destination);
  });
}

async function processGoogleCallback(req, res, next) {
  const oauth = req.session.googleOAuth;
  delete req.session.googleOAuth;

  if (req.query.error === "access_denied") {
    return saveSession(req, res, next, "/login?google=cancelled");
  }
  if (req.query.error === "redirect_uri_mismatch") {
    return saveSession(req, res, next, "/login?google=callback_config");
  }
  if (
    req.query.error ||
    !oauth ||
    typeof req.query.state !== "string" ||
    typeof oauth.state !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(req.query.state) ||
    req.query.state.length !== oauth.state.length ||
    typeof oauth.createdAt !== "number" ||
    !["login", "register"].includes(oauth.intent) ||
    !crypto.timingSafeEqual(
      Buffer.from(req.query.state),
      Buffer.from(oauth.state),
    ) ||
    Date.now() - oauth.createdAt > 10 * 60 * 1000
  ) {
    return saveSession(req, res, next, "/login?google=failed");
  }

  try {
    const identity = await googleOAuth.exchangeCode({
      code: req.query.code,
      codeVerifier: oauth.codeVerifier,
      nonce: oauth.nonce,
    });

    if (oauth.intent === "register") {
      const existing =
        (await findUserByGoogleSubject(identity.subject)) ||
        (await findUserByExactEmail(identity.email));
      if (existing) {
        return saveSession(req, res, next, "/login?google=exists");
      }
      req.session.googleRegistration = {
        ...identity,
        expiresAt: Date.now() + 15 * 60 * 1000,
      };
      return saveSession(req, res, next, "/register?google=verified");
    }

    const user = await findUserByGoogleSubject(identity.subject);
    if (!user) {
      const emailUser = await findUserByExactEmail(identity.email);
      if (emailUser) {
        const loginQuery = new URLSearchParams({ google: "account_exists" });
        if (oauth.returnTo) loginQuery.set("returnTo", oauth.returnTo);
        return saveSession(req, res, next, `/login?${loginQuery.toString()}`);
      }
      req.session.googleRegistration = {
        ...identity,
        expiresAt: Date.now() + 15 * 60 * 1000,
      };
      return saveSession(req, res, next, "/register?google=unregistered");
    }

    const roles = await getUserRoles(user.id);
    const isSystemAdmin = roles.some((role) => role.name === "system_admin");
    if (
      user.account_status !== "active" &&
      !(user.account_status === "pending" && isSystemAdmin)
    ) {
      const accountStatus =
        user.account_status === "suspended" ? "suspended" : "pending";
      return saveSession(req, res, next, `/login?account=${accountStatus}`);
    }

    if (!user.google_subject) {
      await linkGoogleSubjectToUser(user.id, identity.subject, req.ip);
    }

    await updateGoogleProfilePhoto(
      user.id,
      identity.subject,
      identity.profilePhotoUrl,
    );

    req.session.regenerate((regenerateError) => {
      if (regenerateError) return next(regenerateError);
      req.session.userId = user.id;
      req.session.googleAuthenticated = true;
      req.session.save(async (saveError) => {
        if (saveError) return next(saveError);
        try {
          await updateLastLogin(user.id);
          await logAuditEvent({
            actorUserId: user.id,
            action: "auth.google.login.success",
            targetType: "user",
            targetId: user.id,
            ipAddress: req.ip,
          });
          const profile = await findUserProfileById(user.id);
          if (
            !profile ||
            !profile.first_name?.trim() ||
            !profile.last_name?.trim() ||
            !profile.college_department_id
          ) {
            return res.redirect("/student/profile?complete=1");
          }
          const memberships = roles.some((role) =>
            [
              "student",
              "organization_officer",
              "college_council",
              "campus_council",
              "ssc_staff",
              "ssc_admin",
              "supreme_student_council",
            ].includes(role.name),
          )
            ? await getUserMemberships(user.id)
            : [];
          return res.redirect(
            resolvePostLoginRedirect(oauth.returnTo, roles, memberships),
          );
        } catch (error) {
          return next(error);
        }
      });
    });
  } catch (error) {
    if (
      error.code === "GOOGLE_IDENTITY_ALREADY_LINKED" ||
      error.code === "ER_DUP_ENTRY"
    ) {
      return redirectGoogleFailure(res, error.code);
    }
    if (error.code === "GOOGLE_AUTH_UNAVAILABLE")
      return redirectGoogleFailure(res, error.code);
    if (error.code === "GOOGLE_AUTH_FAILED")
      return redirectGoogleFailure(res, error.code);
    if (error.code === "GOOGLE_DOMAIN_REJECTED")
      return redirectGoogleFailure(res, error.code);
    return next(error);
  }
}

async function processLogout(req, res, next) {
  const userId = req.currentUser ? req.currentUser.id : null;

  req.session.destroy((destroyError) => {
    res.clearCookie(config.session.cookieName, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      path: "/",
    });

    if (destroyError) {
      return next(destroyError);
    }

    const redirectToLogin = () => res.redirect("/login?logged_out=1");
    if (!userId) {
      return redirectToLogin();
    }

    logAuditEvent({
      actorUserId: userId,
      action: "auth.logout",
      targetType: "user",
      targetId: userId,
      ipAddress: req.ip,
    }).then(redirectToLogin, next);
  });
}

module.exports = {
  showLogin,
  processLogin,
  showRegister,
  processRegister,
  startGoogleLogin,
  startGoogleRegistration,
  processGoogleCallback,
  processLogout,
  resolvePostLoginRedirect,
};

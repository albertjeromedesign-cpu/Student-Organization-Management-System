# CSPC ORBIT — Test Suite (Phase 2)

This test suite uses Node.js's built-in test runner (`node --test`) together with `supertest` for HTTP integration tests.

## Running Tests

Run the full automated test suite:

```bash
npm test
```

Or run individual test suites:

```bash
node --test tests/password.test.js
node --test tests/validation.test.js
node --test tests/middleware.test.js
node --test tests/app.test.js
node --test tests/organization-validation.test.js
```

## What Is Tested

1. **Password Security (`tests/password.test.js`)**:
   - Password policy enforcement (minimum 8 characters, letters, and numbers requirement).
   - Denial-of-service prevention on excessively large passwords (128-character limit).
   - Salted `bcryptjs` password hashing and correct verification.
   - Rejection of mismatched or malformed passwords.

2. **Input Validation & Sanitization (`tests/validation.test.js`)**:
   - Email normalization (trimming and lowercase standardization).
   - Email format validation.
   - Open redirect defense (`sanitizeReturnUrl` blocks `//`, `/\`, and external host redirects).
   - Registration input validation and required field verification.

3. **Authentication & Authorization Middleware (`tests/middleware.test.js`)**:
   - `requireAuth`: Redirects unauthenticated browser requests to `/login?returnTo=...` and returns HTTP 401 for JSON requests.
   - `requireRole`: Grants access when the authenticated user possesses the role; returns HTTP 403 Forbidden with audit logging when the role is missing; supports multiple allowed roles.
   - `requireOrganizationMembership`: Validates that the requested organization exists, is active, and the authenticated user holds an active membership with the required role before granting access.

4. **HTTP Endpoints & Regression (`tests/app.test.js`)**:
   - Phase 1 preservation: `GET /` serves the Bento Grid landing page.
   - Degraded mode behavior: `GET /health` and `GET /health/database` report accurate application and database status even when MySQL is offline.
   - Error handling: Custom 404 page returned for nonexistent routes.
   - Authentication pages: `GET /login` and `GET /register` render server-side forms with embedded CSRF tokens.
   - Protected routes: `GET /student/profile` requires authentication and redirects to login; the removed `/account` route returns 404.
   - CSRF enforcement: State-changing requests (`POST /login`, `POST /logout`) lacking valid CSRF tokens are rejected with HTTP 403 Forbidden.
5. **Organization validation (`tests/organization-validation.test.js`)**:
   - Event field/date and registration-window validation, SQL date formatting, organization workspace page rendering, and SSC activities calendar rendering.

Organization database transactions and cross-organization isolation need a configured MySQL test database. The current automated suite uses the local configured database connection and does not create or reset a separate fixture database; apply the migration manually and perform the documented two-organization authorization checks in a dedicated test environment before deployment.

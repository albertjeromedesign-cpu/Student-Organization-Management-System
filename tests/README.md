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

The regular automated suite does not create or reset database fixtures. The President Authority MariaDB service test uses explicit `ORBIT_MARIADB_TEST_*` settings and does not inherit the application's normal database target.

## President Authority MariaDB Integration Test

The live service integration test runs separately from `npm test`. It requires an explicit integration command, ignores the regular `DB_*` settings, requires confirmation, only allows a loopback MariaDB host, and refuses a production `NODE_ENV`. Dedicated test databases must end in `_test`.

```powershell
$env:ORBIT_MARIADB_TEST_HOST = '127.0.0.1'
$env:ORBIT_MARIADB_TEST_PORT = '3306'
$env:ORBIT_MARIADB_TEST_DATABASE = 'orbit_president_authority_test'
$env:ORBIT_MARIADB_TEST_USER = 'orbit_test_user'
$env:ORBIT_MARIADB_TEST_PASSWORD = 'replace-with-test-password'
$env:ORBIT_MARIADB_TEST_CONFIRM = 'YES'
npm run test:president-authority:integration
```

To explicitly run against the existing local development database instead, set the additional opt-in and exact database name:

```powershell
$env:ALLOW_LOCAL_DB_INTEGRATION_TESTS = 'true'
$env:ORBIT_MARIADB_TEST_HOST = '127.0.0.1'
$env:ORBIT_MARIADB_TEST_PORT = '3306'
$env:ORBIT_MARIADB_TEST_DATABASE = 'cspc_orbit_local'
$env:ORBIT_MARIADB_TEST_USER = 'your-local-database-user'
$env:ORBIT_MARIADB_TEST_PASSWORD = 'your-local-database-password'
$env:ORBIT_MARIADB_TEST_CONFIRM = 'YES'
npm run test:president-authority:integration
```

The local mode is rejected unless `ALLOW_LOCAL_DB_INTEGRATION_TESTS=true` and `ORBIT_MARIADB_TEST_DATABASE` exactly equals `cspc_orbit_local`. Do not set these variables unless the local database is the intended target.

Both modes require Migration 062 and its triggers to be installed already. Before writing, the test verifies the active System Admin (user `1`), active SSC (`organizations.id = 1`, “Supreme Student Council”), academic year `1` (`2026-2027`), eligible participant (user `5`, membership `2`, assignment `2`), and a second eligible participant for replacement. It refuses to run if an active President Authority already exists for that SSC year. Existing finalized designation history is allowed and snapshotted for an unchanged-after-test check.

The test never creates or modifies users, memberships, positions, organizations, academic years, or assignments. It designates only through the existing service. Cleanup is restricted to authority IDs returned by the service or recovered from audit rows carrying a run-unique audit IP marker; audit deletion is likewise restricted to that marker, actor, target type, and known actions. Cleanup runs transactionally, and an ownership/scope mismatch aborts cleanup rather than deleting records. If the required fixtures or migration are absent, it stops before writing anything.

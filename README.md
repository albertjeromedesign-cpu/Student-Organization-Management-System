# CSPC ORBIT

**CSPC ORBIT is a Student Organization Management System for Camarines Sur Polytechnic Colleges (CSPC).**

_Centralized coordination. Clear responsibilities. Structured workflows._

CSPC ORBIT is a proposed academic project designed to address fragmented organization information and coordination. It provides a centralized platform intended to help student organizations manage responsibilities, organize information, and support structured workflows. It is not an official CSPC institutional service unless formally authorized by the college administration.

---

## Existing Modules

Phase 2 builds upon the Phase 1 web foundation to introduce persistent identity, authentication, session management, roles, organization memberships, and server-side authorization:

- **MySQL Schema & Persistence**: Tables for `sessions`, `users`, `roles`, `user_roles`, `organizations`, `organization_members`, and `audit_logs` with InnoDB, foreign keys, unique constraints, and indexes.
- **Persistent Sessions**: Backed by `express-mysql-session` using the shared connection pool. The `httpOnly`, `sameSite: 'lax'`, production-secure cookie and MySQL session share the configured idle lifetime; active requests renew both, and idle sessions expire consistently.
- **Password Security**: Salted `bcryptjs` hashing (12 rounds) with strength validation (minimum 8 characters, at least one letter and one number, 128-character maximum).
- **Registration (`/register`)**: Self-registration with server-side validation, duplicate email/student ID detection, and automatic assignment of the ordinary `student` role only.
- **Authentication (`/login`, `/logout`)**: Server-side authentication with generic error messaging, session regeneration on login to prevent fixation, and POST-based logout that destroys the server session and clears the authentication cookie. Protected dynamic responses use `Cache-Control: no-store` and require authentication on every request; open tabs are notified after logout and protected pages restored from browser history are revalidated.
- **CSRF Protection**: Integrated `@dr.pogodin/csurf` validating all state-changing requests with server-rendered error handling.
- **Rate Limiting**: IP-based rate limiting on `/login` and `/register` endpoints via `express-rate-limit` to mitigate brute-force attacks.
- **Role & Organization Authorization**: Server-side middleware (`requireAuth`, `requireRole`, `requireOrganizationMembership`) ensuring permissions and officer management capabilities are strictly verified on the server.
- **Audit Logging**: Structured, sanitized security event logging (`services/audit.service.js`) that never records passwords, hashes, session secrets, or tokens.
- **Profile Page (`/student/profile`)**: Authenticated users can review and update their personal profile details.
- **Persistent Notifications (`/student/notifications`)**: Notifications retain their MySQL `read_at` status as history, show a per-user unread badge in the navigation, and refresh the badge while the user is active. Opening or marking a notification read updates only the authenticated user's record.

The repository currently includes the Phase 1–5 foundation, staged event-proposal approvals, document-backed event publication, and organization workspaces. QR attendance, expenses, officer transitions, and health monitoring remain later milestones.

## Browser Components

Interactive browser components use plain JavaScript and CSS, mounted into elements rendered by EJS. esbuild bundles their JavaScript dependencies (including Matter.js and Three.js) and imported CSS into `public/js/`.

Run `npm run build:client` to bundle every top-level `.js` entry in `client/`. The `prestart` and `predev` hooks run this build automatically. Include the generated JavaScript and CSS files on the EJS page that mounts each component. The application remains server-rendered with Express and EJS.

---

## Required Software

| Software | Version                      | Notes                                          |
| -------- | ---------------------------- | ---------------------------------------------- |
| Node.js  | 18 or newer (v24 LTS tested) | Includes npm. Download from https://nodejs.org |
| MySQL    | 8.x (or MariaDB 10.6+)       | Must be installed and running                  |

Verify your installed versions:

```bash
node -v
npm -v
mysql --version
```

---

## Setup Guide

### 1. Install Dependencies

In PowerShell or Command Prompt, run:

```bash
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to create your local `.env` file:

```bash
# Windows PowerShell
Copy-Item .env.example .env

# Windows Command Prompt
copy .env.example .env
```

Open `.env` and verify your settings:

```dotenv
NODE_ENV=development
PORT=3000

# Database Configuration
DB_HOST=localhost
DB_PORT=3306
DB_USER=root
DB_PASSWORD=
DB_NAME=cspc_orbit
DB_CONNECTION_LIMIT=10

# Session Configuration
SESSION_SECRET=dev_session_secret_cspc_orbit_change_in_production_min32chars
SESSION_MAX_AGE_MS=86400000
SESSION_COOKIE_NAME=cspc_orbit_sid

# Proxy trust (set to 1 or true if behind Nginx/Caddy)
TRUST_PROXY=0

# Development Seed Bootstrap (Optional)
SEED_ADMIN_EMAIL=admin.bootstrap@cspc.edu.ph
SEED_ADMIN_PASSWORD=AdminBootstrap2026!
```

> [!IMPORTANT]
> Never commit `.env` to Git. Real credentials should only exist in your local uncommitted environment.

Optional Google sign-in setup, including CSPC Workspace domain and OAuth callback configuration, is documented in [docs/google-oauth.md](./docs/google-oauth.md).

### 3. Generate a Strong Session Secret

For production or secure local testing, generate a random 64-character hexadecimal session secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy the generated string and paste it as `SESSION_SECRET` in `.env`.

### 4. Create Database and Run Schema

Ensure MySQL is running, then apply the Phase 3 schema:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/schema.sql

# Windows PowerShell, from the project root
Get-Content .\database\schema.sql | mysql -u root -p
```

This creates the `cspc_orbit` database and initializes the following tables:

- `sessions`
- `users`
- `roles`
- `user_roles`
- `organizations`
- `organization_members`
- `audit_logs`
- `events`
- `event_registrations`
- `event_feedback`
- `event_evaluation_forms`
- `event_evaluation_form_versions`
- `event_evaluation_questions`
- `event_evaluation_question_options`
- `event_evaluation_answers`
- `event_evaluation_answer_options`
- `membership_applications`
- `notifications`
- `event_attendance`

For an existing database, apply the event-feedback migration after the earlier migrations:

```powershell
Get-Content .\database\migrations\042_event_feedback.sql | mysql -u root -p
```

It creates the public feedback table with a unique event/user constraint. Feedback submissions are restricted to users with a registered status after the event status becomes `completed`.

For an existing database, apply the dynamic event-evaluation migration after migration 042:

```powershell
Get-Content .\database\migrations\043_event_evaluations.sql | mysql -u root -p
```

The migration extends `event_feedback` as the submission record, preserves its existing ratings, comments, and timestamps, and adds versioned forms and answers. The new form-version references remain nullable during the application compatibility rollout. Fresh installations receive the same tables from `database/schema.sql`.

Apply the form/question details migration after migration 043 so existing installations can store versioned form titles, descriptions, and question descriptions:

```powershell
Get-Content .\database\migrations\044_event_evaluation_details.sql | mysql -u root -p
```

### 5. Seed Initial Data (Roles & Development Accounts)

Seed the three system roles, organization records, and the optional bootstrap administrator:

```bash
npm run db:seed
```

What the seed script does:

1. Creates only `student`, `organization_member`, and `system_admin` as system roles.
2. Uses the existing SSC and six college-council organization records.
3. In non-production environments, provisions 10 designated accounts for each council. It skips these accounts in production.
4. If `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are present, provisions the initial `system_admin`.
5. Requires exactly one active academic year for each council before assigning yearly officer positions; it does not invent or select an academic year.
6. Keeps organization positions separate from system roles and does not grant individual organization permissions.

### Demo Accounts and Login Credentials

For local development, apply the database schema and required migrations, configure one active academic year for each council, then run `npm run db:seed` from the project root. The seeder aborts its account transaction if a council is missing, inactive, or has zero or multiple active academic years.

All 70 accounts use the shared development password `OrbitDemo#2026!`. Passwords are stored as bcrypt hashes through the project's password helper. Rerunning the seed reconciles only recognized designated accounts, preserves unrelated accounts, and fails on identity conflicts. Sign in at [http://localhost:3000/login](http://localhost:3000/login) (the default `PORT`; substitute your configured port if different).

#### SSC Position Demo Accounts

All ten accounts belong to the existing **Supreme Student Council** organization (`SSC`).

| Position                            | Sign-in email                         |
| ----------------------------------- | ------------------------------------- |
| SSC President                       | `ssc.president@my.cspc.edu.ph`        |
| VP for Internal Affairs             | `ssc.vp.internal@my.cspc.edu.ph`      |
| VP for External Affairs             | `ssc.vp.external@my.cspc.edu.ph`      |
| Executive Secretary                 | `ssc.secretary@my.cspc.edu.ph`       |
| Chief Finance Officer               | `ssc.finance@my.cspc.edu.ph`          |
| Deputy Finance Officer              | `ssc.deputy.finance@my.cspc.edu.ph`   |
| Audit Commissioner                  | `ssc.audit@my.cspc.edu.ph`            |
| Business Manager                    | `ssc.business@my.cspc.edu.ph`         |
| Public Relations Officer            | `ssc.pro@my.cspc.edu.ph`              |
| Chief Ethical Standards Officer     | `ssc.ethics@my.cspc.edu.ph`           |

#### College Council Position Demo Accounts

The email prefix identifies the council. Each address is `<prefix>.<position>@my.cspc.edu.ph`.

| Council | Email prefix |
| ------- | ------------ |
| CAS-CSC | `cas.csc` |
| CCS-SC | `ccs.sc` |
| CEA-CSC | `cea.csc` |
| CTDE-CSC | `ctde.csc` |
| CTHBM-CSC | `cthbm.csc` |
| CHS-SC | `chs.sc` |

Each council has these ten positions (the position text is also the email suffix, with spaces changed to periods):

`governor`, `vice.governor`, `executive.secretary`, `deputy.secretary`, `chief.finance.officer`, `deputy.finance.officer`, `auditor`, `business.manager`, `public.relations.officer`, `chief.ethical.standards.officer`.

College council accounts use the matching council organization as their college department. All 70 accounts receive active membership and an approved membership application, plus a position assignment in that organization's active academic-year directory. Their system roles are `student` and `organization_member`; organization offices are not system roles, and this seed adds no individual organization permissions.

### Adviser and SASO Reviewer Demo Credentials

The password values below are plaintext initial demo credentials for sign-in; the database stores their password hashes.

| Role                    | Assigned organization                      | Username            | Initial demo password (plaintext) |
| ----------------------- | ------------------------------------------ | ------------------- | --------------------------------- |
| College Council Adviser | CAS-CSC                                    | `cas_csc_adviser`   | `Orbit!s-UkTIJcc34Is9tMUlD47`     |
| College Council Adviser | CCS-SC                                     | `ccs_sc_adviser`    | `Orbit!da7akh99iiJLzp8o4KPF7`     |
| College Council Adviser | CEA-CSC                                    | `cea_csc_adviser`   | `Orbit!2aSji0tfu3Cty81PYkDX7`     |
| College Council Adviser | CTDE-CSC                                   | `ctde_csc_adviser`  | `Orbit!M35WnOO5wXfMviCQmMbG7`     |
| College Council Adviser | CTHBM-CSC                                  | `cthbm_csc_adviser` | `Orbit!HnTnYldtzDqDgsqmD-NS7`     |
| College Council Adviser | CHS-SC                                     | `chs_sc_adviser`    | `Orbit!rQ0fxmtvsI27iYSGTrdp7`     |
| SASO Reviewer           | Student Affairs and Services Office (SASO) | `saso_reviewer`     | `Orbit!gqB0NIH-L7eR6ovjqpwJ7`     |

#### Local Admin Accounts

The repository can optionally create a bootstrap administrator for local development and testing. When both `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are set in `.env`, the seed script creates that account only if the email is not already in use. The sample `.env.example` credentials are:

- **System Admin:** `admin.bootstrap@cspc.edu.ph` / `AdminBootstrap2026!`
- **Role assigned:** `system_admin`
- **Use case:** local admin bootstrap for the initial CSPC ORBIT setup and test environment

> [!IMPORTANT]
> These credentials are for local development only. Clear `SEED_ADMIN_PASSWORD` after initial setup or replace it with a stronger local secret before any shared/staging environment use.

> [!TIP]
> After provisioning the bootstrap administrator, clear `SEED_ADMIN_PASSWORD` from `.env` to prevent unintended password reuse.

### Event Data

Event records are created through the organization event workflow and read from the database by the student activity feed, dashboards, organization pages, and calendars. Development startup and `npm run db:seed` do not create sample events or proposals. This seeder change does not delete or alter any existing database event records, including user-created events.

### Phase 4: Organization Workspace

The organization workspace uses active `organization_members` records for authorization. The `organization_member` system role is synchronized from active membership; organization positions remain organization-specific and are not system roles.

Apply the Phase 4 forward-only, repeatable migration to an existing database (run from the project root):

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/004_organization_workspace.sql

# Windows PowerShell
Get-Content .\database\migrations\004_organization_workspace.sql | mysql -u root -p
```

The migration adds `event_proposals`, `proposal_review_history`, `organization_tasks`, and `organization_documents`, and records `004_organization_workspace` in `schema_migrations`. It preserves historical Task records and does not alter or delete Phase 1–3 rows. New installations can use `database/schema.sql`, which includes these historical tables.

For databases created before categorized public organization documents were introduced, apply the additive category migration after Phase 4:

```bash
# Windows PowerShell
Get-Content .\database\migrations\027_organization_document_categories.sql | mysql -u root -p
```

The migration adds a nullable category and its index without changing existing document records. Treasurer Files uploads are restricted to the Executive Secretary and Chief Finance Officer; Legislative Files to the VP for Internal Affairs; and Secretary Files to the Secretary. Categorized uploads are available on active organization profiles to authenticated students, including students who are not organization members. Existing uncategorized or leadership-only documents are not made public by the migration or the student-facing document routes. Documents remain organization-scoped and use the existing private storage directory and file-size/type validation.

Apply the stored-filename migration to existing databases so the generated UUID and file extension fit together:

```powershell
Get-Content .\database\migrations\028_organization_document_storage_names.sql | mysql -u root -p
```

The migration widens `organization_documents.stored_filename` without changing existing file rows. File retrieval also checks the original filename extension for legacy rows whose stored name was truncated before this migration.

Copy the Phase 4 document settings from `.env.example` if needed:

```dotenv
ORG_DOCUMENT_STORAGE_PATH=private-storage/organization-documents
ORG_DOCUMENT_MAX_BYTES=10485760
```

The default file limit is 10 MiB (maximum configurable 50 MiB). Organization documents accept PDF, PNG, JPEG, DOC, DOCX, XLS, and XLSX files with matching content signatures. The server generates stored filenames. PDFs and images preview in the browser; office documents and other non-previewable types download as their original bytes. Files, including archived files, live outside `public/` in `private-storage/organization-documents`; protect this directory with operating-system permissions and back it up together with the database. Downloads require an active organization membership. Leadership-only files are visible only to active officers and presidents. Archival hides a file without erasing it.

For local feature checks, seed development data (`npm run db:seed`) after configuring one active academic year for every council. Demo officers receive active memberships and canonical system roles, but no individual organization permissions are granted by this seed. Use the application's authorized organization workflows to change real memberships or leadership assignments; do not manually promote demo accounts in a shared database.

Proposal, member, and document actions are available under `/organizations/:organizationId/`. Membership review, position assignment, and deactivating a member are president-only because this phase does not yet provide a separate delegated-review permission. Proposal submission starts that proposal's configured review stages; proposal review does **not** itself publish an event.

### Phase 5: SSC Governance and Proposal Review

Apply the repeatable Phase 5 migration **after** Phase 4:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/005_ssc_governance.sql

# Windows PowerShell
Get-Content .\database\migrations\005_ssc_governance.sql | mysql -u root -p
```

The migration adds configured academic periods, explicit reviewer-to-organization governance scopes, proposal compliance records, and proposal academic-period references. It does not publish approved proposals or create events. New installations can use `database/schema.sql`.

SSC-stage reviewers require an active SSC membership, the specific stage permission, and an active row in `ssc_governance_scopes`. System administrators are not automatically proposal reviewers. An authorized administrator must apply institutional appointment, permission, and scope decisions. For example, after the reviewer has been appointed and granted the required permission, an authorized DBA can scope the reviewer to a specific organization:

```sql
INSERT INTO ssc_governance_scopes (user_id, organization_id, granted_by)
SELECT reviewer.id, organization.id, grantor.id
FROM users reviewer
JOIN organization_members ssc_membership
  ON ssc_membership.user_id = reviewer.id
 AND ssc_membership.membership_status = 'active'
JOIN organizations ssc
  ON ssc.id = ssc_membership.organization_id
 AND ssc.organization_code = 'SSC'
 AND ssc.organization_status = 'active'
JOIN organizations o ON o.organization_code = 'CAS-CSC'
JOIN users grantor ON grantor.email = 'authorized.admin@cspc.edu.ph'
WHERE reviewer.email = 'appointed.reviewer@cspc.edu.ph'
ON DUPLICATE KEY UPDATE scope_status = 'active', granted_by = VALUES(granted_by);
```

Replace the example organization and addresses with institutionally approved values; do not grant a global role or scope solely for testing against real accounts. Scope rows are organization-specific and can be deactivated by an authorized DBA by setting `scope_status = 'inactive'`.

Configure real academic-period dates only after confirmation from CSPC. Proposals are assigned to a period automatically on submission only when their complete activity dates fall within exactly one configured period; otherwise, they appear as unassigned. Overlapping period configuration is rejected at proposal submission. Replace every placeholder below with verified values before running the statement:

```sql
INSERT INTO academic_periods (name, start_date, end_date, status)
VALUES ('<confirmed period name>', '<confirmed start date>', '<confirmed end date>', 'active');
```

The initial compliance template requires an activity program or schedule. An organization leader must submit an existing, non-archived organization-visible document from the Phase 4 document repository; the currently assigned stage reviewer can then accept it or request changes. Final approval is blocked until each active required pre-event item is accepted. Configure additional institutional requirements only after the Phase 9 administration workflow is implemented.

New submissions use the staged flow documented below. Existing proposal records and their review history remain in the database; staged reviews use `/proposal-review`. All review actions are transactionally retained in `proposal_review_history`, audited, and notified to the submitter and organization leadership. A reviewer cannot decide a proposal they created. Approval does not publish an event; the separate authorized event-publication action remains distinct. Schedule overlaps are advisory and compare actual intervals; they never automatically reject a proposal.

Staged proposal reviews use `/proposal-review`. Access and linked-document downloads are checked on every request. Reviewer access to an organization document is limited to a document explicitly linked as submitted compliance evidence; the SSC workspace does not expose the organization's general document list.

### Configurable proposal routing and role matrix

For an existing database, apply migration 010 after migrations 005–009:

```powershell
Get-Content .\database\migrations\010_configurable_proposal_workflows.sql | mysql -u root -p
```

The migration adds a separate proposal-routing category, category-to-reviewer configuration, finance/secretary workflow stages, and the permission-management grant for existing system administrators. New databases receive the same objects through `database/schema.sql`. Set the routing category separately from the student-facing activity category when creating a proposal. Administrators can configure supported routing categories and final-approver permissions at `/admin/proposal-workflows`; each assigned user must also have the corresponding permission and an active SSC organization scope. The detailed default action matrix, conditions, unsupported areas, and policy caveats are in [docs/role-permission-matrix.md](./docs/role-permission-matrix.md).

### Permissioned Event Management

Apply `database/migrations/008_permissioned_event_workflow.sql` after migrations 004–007 for existing databases. New databases include the same event workflow columns and history table in `database/schema.sql`. The Organization Calendar remains available to authorized organization officers and members. Only an active member whose database-recorded position in the current organization is Public Relations Officer can create, edit, or publish events. Event creation from the calendar opens a modal with the event fields, an optional poster, and a required Approved Document selected from that organization's Organization Documents. The document is stored using the organization document storage conventions and must pass its file-type and content validation. Historical events that are already pending administrator review retain their existing review handling; pending or published events can be cancelled with registrant notifications. Event actions are written to `event_review_history` and `audit_logs`.

System administrators assign capabilities on the user's **Additional permissions** panel (`/admin/users/:userId`). Event permissions include `organization.event_create`, `organization.event_edit`, `organization.event_delete`, and `organization.event_cancel`. Only an active member whose database-recorded position is Public Relations Officer in the event-owning organization can create, edit, publish, or delete draft events; the matching account-level permission is also required and cannot replace this organization-specific position check. Apply `database/migrations/032_public_relations_officer_event_deletion.sql` to existing databases to grant the delete permission to active Public Relations Officers and remove it from accounts without that position. Event publication requires a valid Approved Event Document from the same organization's Organization Documents. Existing event records and review history are retained; no event or proposal tables or records are removed. Proposal review remains a separate workflow. Event permissions do not replace active organization membership. Event deletion is soft-deletion to retain database references safely; existing submitted records must be cancelled instead.

To support deleting a user who has event registrations on an existing database, apply the repeatable migration:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/011_cascade_event_registrations.sql

# Windows PowerShell
Get-Content .\database\migrations\011_cascade_event_registrations.sql | mysql -u root -p
```

New installations using `database/schema.sql` already create this cascading foreign key.

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/008_permissioned_event_workflow.sql

# Windows PowerShell
Get-Content .\database\migrations\008_permissioned_event_workflow.sql | mysql -u root -p
```

Existing installations created before granular permission storage should also apply `database/migrations/009_user_permissions.sql` after migrations 004–008. The migration creates the same `user_permissions` table included in `database/schema.sql`, without changing existing users or permission assignments. Current-user authentication reads this table on every request, so apply it before using permission-gated routes.

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/009_user_permissions.sql

# Windows PowerShell
Get-Content .\database\migrations\009_user_permissions.sql | mysql -u root -p
```

Proposal date/time persistence and display currently follow the existing MySQL `DATETIME` and server-local rendering conventions. A verified institutional timezone/display setting is not yet configurable and must be addressed in the later administration milestone before production use.

### Event Posters

Apply the repeatable poster migration to existing installations after the organization-workspace and governance migrations:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/007_event_posters.sql

# Windows PowerShell
Get-Content .\database\migrations\007_event_posters.sql | mysql -u root -p
```

New installations include the nullable `poster_path` columns in `database/schema.sql`. Event posters are optional JPG, PNG, or WebP landscape 16:9 images (maximum 5 MB), stored under `public/uploads/events` with generated names; event edits retain their existing poster when no replacement is uploaded. Public event listings use the same stored path when an eligible event has one, or show the shared placeholder. The assigned Public Relations Officer can publish an event with a valid Approved Event Document from the same organization's Organization Documents.

### Staged Event Proposal Approvals

Apply the additive staged-approval migration to an existing installation after migration 012:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/013_staged_event_proposal_approvals.sql

# Windows PowerShell
Get-Content .\database\migrations\013_staged_event_proposal_approvals.sql | mysql -u root -p
```

New installations include these columns and tables in `database/schema.sql`. College-council proposals route through the assigned council president and adviser, then SASO; they include an SSC stage only when the applicable proposal scope is configured to require one or an authorized review decision explicitly requests it. SSC review is **not** automatically required for every college-council proposal. Central-council proposals likewise use only their configured SSC and SASO stages; organization type alone does not add SSC review.

Use **Admin → Proposal Workflows** to configure SSC-required proposal scopes, whether central-council proposals require SASO review, and whether a designated policy authority must decide a SASO request for SSC review. Use **Admin → Proposal Reviewer Assignments** to assign each council head/adviser, global SSC and SASO reviewers, and (when configured) the policy authority. Head/adviser primary reviewers must have the matching active council position; alternates need the corresponding explicit alternate permission. SSC reviewers need the SSC role and SSC-stage permission. SASO reviewers and policy authorities need their specific permission. System Administrator status alone does not grant event publication or proposal-review authority. Grant a narrowly scoped permission from the user account page before assigning the account.

Proposals remain pending and notify administrators if no eligible reviewer is available at a required stage. Reviewer decisions, assignment changes, returns, and resubmissions are retained in proposal history. SASO can return a proposal with the required reason **“SSC Approval Required”**; when the category requires an authority decision, that request is held for the designated authority rather than being decided by SASO. A return resumes at its recorded stage without erasing earlier approvals. Proposal approval does not publish an event. Event publication is separate and requires a validated Approved Event Document; supporting-proposal and proposal-stage approvals remain confined to the proposal workflow.

### Preserving records when deleting user accounts

Apply the account-deletion migrations to existing installations in order, after the earlier workspace and governance migrations:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/014_preserve_user_authored_records.sql
mysql -u root -p < database/migrations/021_preserve_deleted_user_history.sql

# Windows PowerShell
Get-Content .\database\migrations\014_preserve_user_authored_records.sql | mysql -u root -p
Get-Content .\database\migrations\021_preserve_deleted_user_history.sql | mysql -u root -p
```

The user management page requires `system.user_manage` and the `system_admin` role for deletion. The current administrator, configured bootstrap administrator, and last required System Administrator are protected. Deletion clears the user's sessions and personal notifications, removes registrations, memberships, permission grants, and role assignments, while preserving audit/review history, membership applications, and verified attendance with the deleted user's identity anonymized. Pending applications are marked withdrawn before anonymization. Author references on proposals, documents, tasks, and other retained records are also cleared. New installations include the nullable historical user references in `database/schema.sql`.

### Organization Branding

Apply the repeatable branding migration to an existing database:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/012_organization_branding.sql

# Windows PowerShell
Get-Content .\database\migrations\012_organization_branding.sql | mysql -u root -p
```

New installations include nullable `logo_path` and `cover_path` columns in `database/schema.sql`. Only an active member whose database-recorded position is Public Relations Officer can replace the organization's logo and cover from the workspace or public organization profile. The same position check is enforced on the server for both image endpoints; the `organization.branding_manage` permission alone does not authorize another position. System Administrators can manage branding for any organization from its administration page. Users first select, position, and zoom each image in a crop-and-preview dialog; only the confirmed crop is submitted. Logos are saved as square profile images and covers use a wide 10:3 crop. Uploads accept JPG, PNG, and WebP images up to 5 MB with validated image signatures and dimensions; the server generates filenames and stores images in `public/uploads/organizations`. Unset branding uses the shared organization placeholders. The public organization profile and directory display branding. Back up these generated images together with the database.

### User Profile Photos

Apply the repeatable account-photo migration to an existing database before starting the updated application:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p cspc_orbit < database/migrations/037_user_profile_photos.sql

# Windows PowerShell
Get-Content .\database\migrations\037_user_profile_photos.sql | mysql -u root -p cspc_orbit
```

New installations include the nullable `users.profile_photo_path` column in `database/schema.sql`. Every authenticated account can upload, crop, replace, or remove its own square profile photo from the Profile page. System Administrators use `/account/profile`; other signed-in accounts can use the shared Profile navigation link. The application validates image signatures, dimensions, and a 5 MB size limit, stores generated filenames outside the public static directory under `ORG_DOCUMENT_STORAGE_PATH/profile-photos`, and exposes images through the profile-photo route for avatar display. Photo references belong to the shared user account, not individual roles. Back up the private profile-photo directory together with the database.

### Organization membership application availability

On an existing database, apply the additive migration before starting the updated application:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p cspc_orbit < database/migrations/020_organization_membership_application_status.sql

# Windows PowerShell
Get-Content .\database\migrations\020_organization_membership_application_status.sql | mysql -u root -p cspc_orbit
```

The migration adds an organization-specific open/closed setting, defaulting existing organizations to open. Only an active organization President or Governor membership with the existing `organization.membership_manage` permission can change it; System Administrators are explicitly excluded. Application submissions are checked against the organization's current setting in the same transaction that inserts the application. Fresh installations receive the column through `database/schema.sql`.

### Notifications for all authenticated roles

On an existing database, apply the additive notifications migration before starting the updated application:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/016_functional_notifications.sql

# Windows PowerShell
Get-Content .\database\migrations\016_functional_notifications.sql | mysql -u root -p
```

It adds optional, unique deduplication keys and validated local destinations, plus an index for each user's unread notifications; existing notification rows are retained. New installations include these fields in `database/schema.sql`. The authenticated notification bell is shared across student, SSC, college-council, SASO/reviewer, and system-administrator accounts. Its dropdown is refreshed from the signed-in user's own notifications, while every open/read operation remains authenticated and recipient-scoped. Membership applications notify only the active, permitted council president; event registration activity is sent only to active organization members with event-view permission; proposal reviewer and organization notifications link to their respective permission-checked destinations. The previous `/student/notifications*` URLs remain available for compatibility.

### Later Milestones

Remaining Phase 6–10 work includes attendance accountability, officer transitions, health monitoring, broader administration/configuration interfaces, and final cross-module security/integration testing. The permissioned event workflow supplements the existing Phase 3 published event feed and registration flow; approved events appear in that feed.

Back up the database and private document directory together:

```bash
mysqldump -u root -p --databases cspc_orbit > cspc_orbit-backup.sql
```

On Windows PowerShell, use `mysqldump -u root -p --databases cspc_orbit --result-file=cspc_orbit-backup.sql` to avoid shell redirection and encoding differences.

Restore the SQL dump with `mysql -u root -p < cspc_orbit-backup.sql` (or `Get-Content cspc_orbit-backup.sql | mysql -u root -p` in PowerShell), and restore the matching private document directory from the same backup point. No email, SMS, or cloud file storage is configured.

---

## Running the Application

### Development Mode (with automatic restart)

```bash
npm run dev
```

### Production Mode

```bash
npm start
```

Visit the application in your browser: **http://localhost:3000**

If MySQL is unavailable, public pages remain accessible and session storage temporarily falls back to memory until the server restarts. Login, registration, and database-backed features still require MySQL to be running and the schema to be applied.

---

## Automated Tests

Run the complete test suite using Node.js's built-in test runner:

```bash
npm test
```

The test suite covers:

- Password policy and salted bcrypt hashing
- Email normalization and validation
- Open redirect prevention
- Server-side registration validation
- Authentication guards (`requireAuth`)
- Global role guards (`requireRole`)
- Organization-scoped authorization (`requireOrganizationMembership`)
- Phase 4 organization workspace validation and page rendering
- Phase 5 proposal state transitions, schedule interval conflicts, governance page rendering, and authenticated route protection
- Staged proposal route rules, event-scope validation, approval-stage views, and assigned-review queue protection
- Multipart upload CSRF deferral, while preserving CSRF rejection on other POST routes
- HTTP regression, custom 404, CSRF rejection, and health checks

---

## Manual Test Checklist

| Scenario                       | Action                                                                              | Expected Result                                                                                                                                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Public Landing Page**        | Visit `http://localhost:3000/`                                                      | Bento Grid landing page renders with hero and navigation.                                                                                                                                                                         |
| **Health Check**               | Visit `http://localhost:3000/health`                                                | JSON response reports `status: "ok"` (or `"degraded"` if DB is down).                                                                                                                                                             |
| **Registration Form**          | Visit `http://localhost:3000/register`                                              | Displays registration form with CSRF token.                                                                                                                                                                                       |
| **Registration Validation**    | Submit mismatched passwords or short password                                       | Re-renders form with clear error message; passwords are not repopulated.                                                                                                                                                          |
| **Successful Registration**    | Fill in valid details and submit                                                    | Account created with `student` role only; redirects to `/login?registered=1` with flash banner.                                                                                                                                   |
| **Sign In**                    | Visit `http://localhost:3000/login`                                                 | Sign-in form displayed with CSRF token.                                                                                                                                                                                           |
| **Failed Sign In**             | Enter wrong password or nonexistent email                                           | Generic message: "Invalid email or password." No email disclosure.                                                                                                                                                                |
| **Suspended Account**          | Attempt login with account where `account_status = 'suspended'`                     | Returns "This account has been suspended. Please contact the administrator."                                                                                                                                                      |
| **Profile Page**               | Log in with valid credentials                                                       | Redirects to the appropriate role dashboard or `/student/profile`.                                                                                                                                                                |
| **Unauthenticated Protection** | Open incognito window and visit `/student/profile`                                  | Redirected to `/login?returnTo=%2Fstudent%2Fprofile`.                                                                                                                                                                             |
| **CSRF Protection**            | Submit POST `/login` or authenticated POST `/logout` with missing `_csrf`           | Returns HTTP 403 Forbidden ("Session Expired or Invalid").                                                                                                                                                                        |
| **Sign Out**                   | Click "Sign Out" on the profile page                                                | Sends POST `/logout`, clears the session-only cookie, and destroys the server session. Open tabs are sent to sign-in; reopening or refreshing protected pages requires authentication, and protected responses are not cacheable. |
| **Demo Officer Membership**   | Run `npm run db:seed` in a non-production environment with one active year per council | The 70 designated accounts have active memberships and yearly positions in their assigned councils; no organization permissions are granted by the demo seed. |

---

## Initial Authorization Matrix

| Capability                       | Student            | Org Officer              | SSC Staff                       | SSC Admin                       | System Admin                    |
| -------------------------------- | ------------------ | ------------------------ | ------------------------------- | ------------------------------- | ------------------------------- |
| Access public landing page       | Yes                | Yes                      | Yes                             | Yes                             | Yes                             |
| Register a normal account        | Yes                | Yes                      | Yes                             | Yes                             | Yes                             |
| Access organization workspace    | Active member only | Active member only       | Active organization member only | Active organization member only | Active organization member only |
| Manage an organization           | No                 | Active assigned org only | No automatic access             | Only where policy grants        | Only where policy grants        |
| Assign global privileged roles   | No                 | No                       | No                              | Delegated policy                | Yes                             |
| Manage core system configuration | No                 | No                       | No                              | Delegated policy                | Yes                             |

---

## Route Overview

### Public Routes

- `GET /` — Public landing page (Bento Grid)
- `GET /health` — Application and database health status
- `GET /health/database` — Real `SELECT 1` connectivity check (200 OK / 503 Service Unavailable)
- `GET /login` — Sign-in form
- `POST /login` — Authenticates credentials, regenerates session
- `GET /register` — Registration form
- `POST /register` — Server-side validated registration
- `GET /access-denied` — 403 Access Denied explanation page

### Protected Routes

- `GET /student/profile` — View and update the authenticated user's profile
- `GET /proposal-review` — Assigned staged-proposal review queue (requires an active matching assignment and stage permission)
- `GET /admin/proposal-reviewers` — Reviewer and alternate assignments plus pending proposals without an eligible reviewer (System Administrator with `system.permission_manage`)
- `POST /logout` — Ends session and clears authentication cookie (requires authentication and CSRF token)
- `/organizations/:organizationId/...` — Phase 4 workspace and organization-leader compliance submission

### Development Demonstration Routes (`NODE_ENV != 'production'`)

- `GET /dev/organizations/:orgId/officer-test` — Demonstrates organization-scoped authorization checks

---

## Common Errors & Troubleshooting

| Error                                                         | Cause                                                | Solution                                                                                                                                |
| ------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `DB_NAME is required but is missing or empty`                 | `.env` is missing or incomplete.                     | Copy `.env.example` to `.env` and configure your settings.                                                                              |
| `MySQL is unavailable (ECONNREFUSED)`                         | MySQL service is stopped or port is incorrect.       | Start MySQL in your XAMPP/WampServer/services panel and check `DB_PORT`. The app will run in degraded mode.                             |
| `MySQL is unavailable (ER_ACCESS_DENIED_ERROR)`               | Incorrect database user or password in `.env`.       | Verify `DB_USER` and `DB_PASSWORD`.                                                                                                     |
| `MySQL is unavailable (ER_BAD_DB_ERROR)`                      | The database `cspc_orbit` does not exist yet.        | Run `mysql -u root -p < database/schema.sql`.                                                                                           |
| `SESSION_SECRET must be at least 32 characters in production` | Weak or missing session secret in production.        | Generate a 64-char hex secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and set `SESSION_SECRET`. |
| `EBADCSRFTOKEN` / Form Session Expired                        | Missing or stale CSRF token on POST form submission. | Refresh the page to obtain a fresh CSRF token.                                                                                          |

---

## Phase 2 Limitations

- **Institutional Email Verification**: Real automated CSPC institutional email verification via college SMTP is pending institutional API access. Newly created accounts are marked `email_verified_at: null` ("Institutional Verification: Pending").
- **Student ID Verification**: Automated registrar student ID verification is deferred until registrar API integration.
- **Later Milestones**: Event publication/accountability, QR attendance, expense and accomplishment-report review, officer transitions, organization health monitoring, and administration/configuration interfaces remain unimplemented Phases 6–10.

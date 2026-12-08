# CSPC ORBIT

**CSPC ORBIT is a platform for CSPC Student Organizations at Camarines Sur Polytechnic Colleges (CSPC).**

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

The repository includes organization workspaces, document-backed direct event publication, and the student activity feed. Proposal approval and review workflows have been discontinued. Migration 049 removes their database structures and records; `event_approved_proposal_documents` remains active for event supporting-document validation.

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
- `membership_applications`
- `notifications`
- `event_attendance`
- `event_attendance_sessions`
- `event_attendance_qr_tokens`
- `event_attendance_records`

Existing databases, whether they have applied some or all of migrations 042–044, should be backed up and then upgraded by manually applying `database/migrations/047_remove_event_feedback_and_evaluation.sql`. It removes only the Event Feedback and Event Evaluation tables; export their records first if they must be retained. Do not edit or rerun the historical migrations. Fresh installs using the schema above do not create these feature tables.

Existing databases upgraded through migration 052 should be backed up and then upgraded by applying `database/migrations/053_remove_organization_type.sql` before deploying the updated application. This migration removes the organization type index and column without deleting organization rows or changing their saved join-eligibility settings. Fresh installs use the schemas above, which omit the retired field.

Existing databases should be backed up before applying `database/migrations/054_remove_organization_code.sql`. It removes the organization-code column and strips a trailing ` (code)` from an organization name only when it exactly matches that row's stored code. Organization records, IDs, memberships, and related data are preserved. Fresh installs already omit the column and mark the migration as applied. Do not rerun the historical code-based migration `035_organization_position_templates.sql`.

Existing databases with organization posts should be backed up and upgraded with `database/migrations/064_organization_post_images.sql` before deploying the multiple-photo feed. The migration creates ordered image records and copies each existing `organization_posts.image_path` into the new relation without deleting or changing existing posts or image files. The legacy `image_path` column remains for compatibility.

Existing databases should be backed up and upgraded with `database/migrations/065_event_attendance_system.sql` before deploying Event Attendance. The migration adds event attendance settings and the session/token/record tables, then copies legacy `event_attendance` records into a closed read-only session without deleting the original rows. Fresh installs use the schema above. Assign `Manage event attendance` (`organization.event_attendance_manage`) to authorized organization members; the permission also requires `View organization events`.

Existing databases must have migrations `009_user_permissions.sql`, `055_organization_permission_grants.sql`, and `057_member_permission_overrides.sql` applied, then apply `database/migrations/066_retire_organization_audit_view_permission.sql` before deploying the removal of organization-level Audit Logs. This repeatable migration deletes only `organization.audit_view` assignments from `user_permissions`, `organization_permission_grants`, and `organization_member_permission_overrides`. It does not modify audit records, the `audit_logs` table, or any other permission. Both fresh-install schemas include the migration marker.

Back up the selected database, then apply the migration explicitly; the project has no automatic migration runner:

```bash
mysql --host=DB_HOST --user=DB_USER -p DB_NAME < database/migrations/066_retire_organization_audit_view_permission.sql
```

In PowerShell, run `Get-Content .\database\migrations\066_retire_organization_audit_view_permission.sql | mysql --host=DB_HOST --user=DB_USER -p DB_NAME`. The `-p` option prompts for the password. If MySQL uses a non-default port, add `--port=DB_PORT`. Verify the migration marker and that no retired assignments remain:

```sql
SELECT migration_key
FROM schema_migrations
WHERE migration_key = '066_retire_organization_audit_view_permission';

SELECT 'user_permissions' AS permission_source, COUNT(*) AS remaining
FROM user_permissions
WHERE permission_key = 'organization.audit_view'
UNION ALL
SELECT 'organization_permission_grants', COUNT(*)
FROM organization_permission_grants
WHERE permission_key = 'organization.audit_view'
UNION ALL
SELECT 'organization_member_permission_overrides', COUNT(*)
FROM organization_member_permission_overrides
WHERE permission_key = 'organization.audit_view';
```

The migration-marker query should return one row and all assignment counts should be zero. Existing audit history is preserved.

Existing databases must apply `database/migrations/057_member_permission_overrides.sql` before using Manage Permissions. This repeatable migration creates the member-level permission override table, its expiry index and foreign keys, and records `057_member_permission_overrides` in `schema_migrations`; it does not delete or rewrite permission assignments. The table and migration marker are already included in both fresh-install schemas. This project has no automatic migration runner: apply the migration explicitly to the selected production database, after `055_organization_permission_grants.sql` has been applied.

On Hostinger, back up the production database first, then run this from the deployed project root over SSH. Replace the placeholders with the existing application database settings; `-p` prompts for the password without putting it in the command:

```bash
mysql --host=DB_HOST --user=DB_USER -p DB_NAME < database/migrations/057_member_permission_overrides.sql
```

If the configured database port is not MySQL's default, add `--port=DB_PORT`.

Verify the result while connected to that same database:

```sql
SELECT COUNT(*) AS table_exists
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name = 'organization_member_permission_overrides';

SELECT migration_key
FROM schema_migrations
WHERE migration_key = '057_member_permission_overrides';

SHOW CREATE TABLE organization_member_permission_overrides;
```

Both `table_exists` and the migration-marker query should return one row. Creating the table does not require restarting Node.js; restart or redeploy only if application code also changed.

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

College Department options are active, self-linked College Council organizations. If the registration dropdown is empty in a deployed database, first inspect the matching organization records, then run `npm run db:seed-college-departments` with that database's environment configured. This targeted command inserts missing canonical departments and repairs only active matching rows in the exact legacy state (`all_students` with a null department link), within one transaction. It leaves correctly configured rows and all unrelated organization fields unchanged, and aborts and rolls back if a name is duplicated or its state is otherwise unexpected.

All 70 accounts use the shared development password `OrbitDemo#2026!`. Passwords are stored as bcrypt hashes through the project's password helper. Rerunning the seed reconciles only recognized designated accounts, preserves unrelated accounts, and fails on identity conflicts. Sign in at [http://localhost:3000/login](http://localhost:3000/login) (the default `PORT`; substitute your configured port if different).

#### SSC Position Demo Accounts

All ten accounts belong to the existing **Supreme Student Council** organization.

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

College council account email aliases are generated from each organization name, followed by the position title.

Each council has these ten positions (the position text is also the email suffix, with spaces changed to periods):

`governor`, `vice.governor`, `executive.secretary`, `deputy.secretary`, `chief.finance.officer`, `deputy.finance.officer`, `auditor`, `business.manager`, `public.relations.officer`, `chief.ethical.standards.officer`.

College council accounts use the matching council organization as their college department. All 70 accounts receive active membership and an approved membership application, plus a position assignment in that organization's active academic-year directory. Their system roles are `student` and `organization_member`; organization offices are not system roles, and this seed adds no individual organization permissions.

### Adviser and SASO Reviewer Demo Credentials

The password values below are plaintext initial demo credentials for sign-in; the database stores their password hashes.

| Role                    | Assigned organization                      | Username            | Initial demo password (plaintext) |
| ----------------------- | ------------------------------------------ | ------------------- | --------------------------------- |
| College Council Adviser | College of Arts and Sciences                                    | `cas_csc_adviser`   | `Orbit!s-UkTIJcc34Is9tMUlD47`     |
| College Council Adviser | College of Computer Studies                                     | `ccs_sc_adviser`    | `Orbit!da7akh99iiJLzp8o4KPF7`     |
| College Council Adviser | College of Engineering and Architecture                                    | `cea_csc_adviser`   | `Orbit!2aSji0tfu3Cty81PYkDX7`     |
| College Council Adviser | College of Technological and Developmental Education                                   | `ctde_csc_adviser`  | `Orbit!M35WnOO5wXfMviCQmMbG7`     |
| College Council Adviser | College of Tourism, Hospitality and Business Management                                  | `cthbm_csc_adviser` | `Orbit!HnTnYldtzDqDgsqmD-NS7`     |
| College Council Adviser | College of Health Sciences                                     | `chs_sc_adviser`    | `Orbit!rQ0fxmtvsI27iYSGTrdp7`     |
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

For an existing database that has not yet applied the initial workspace migration, apply it only as part of the normal ordered upgrade process (run from the project root):

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/004_organization_workspace.sql

# Windows PowerShell
Get-Content .\database\migrations\004_organization_workspace.sql | mysql -u root -p
```

Migration `004_organization_workspace.sql` is historical and added `event_proposals`, `proposal_review_history`, `organization_tasks`, and `organization_documents`. Organization Tasks has since been permanently retired. Migration `051_remove_organization_tasks.sql` removes its attachment, history, and task tables from existing databases in child-first order. New installations use `database/schema.sql`, where those tables are absent while historical migration markers remain.

Do not manually rerun migration `004_organization_workspace.sql` or the historical task migrations `014_preserve_user_authored_records.sql`, `023_organization_task_events.sql`, `024_organization_task_assigner.sql`, `025_organization_task_verification.sql`, `029_organization_task_completion_history.sql`, and `030_organization_task_reviewer_priority.sql`, especially after migration 051 has been applied; doing so may recreate or alter retired task tables.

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

#### Persistent organization logos and event posters

Organization logos and event posters are public image uploads. They keep the URL prefixes `/uploads/organizations/` and `/uploads/events/`, but the filesystem location is configurable:

```dotenv
ORG_DOCUMENT_STORAGE_PATH=/home/u255427762/domains/csporbit.site/persistent/organization-documents
UPLOAD_STORAGE_PATH=/home/u255427762/domains/csporbit.site/persistent/uploads
```

Both values must be absolute directories outside the replaceable application release directory. Production startup rejects missing or unsafe values. Local development defaults to `private-storage/organization-documents` and `public/uploads`, respectively; neither variable is required locally.

Before the first production deployment after enabling the setting, copy existing uploads while preserving subdirectories and filenames:

```bash
mkdir -p /home/u255427762/domains/csporbit.site/persistent/uploads/organizations
mkdir -p /home/u255427762/domains/csporbit.site/persistent/uploads/events
cp -a /home/u255427762/domains/csporbit.site/hbuilds/current/nodejs/public/uploads/organizations/. \
  /home/u255427762/domains/csporbit.site/persistent/uploads/organizations/
cp -a /home/u255427762/domains/csporbit.site/hbuilds/current/nodejs/public/uploads/events/. \
  /home/u255427762/domains/csporbit.site/persistent/uploads/events/
```

Run the copy only if the source files exist. Verify the destination with `ls` and back up both the persistent directory and the database before deployment. Restart the Node.js application after setting `UPLOAD_STORAGE_PATH`; no database migration is required. Confirm the persistent path is writable by the hosting account. Do not use a path inside `hbuilds/current/nodejs`.

#### One-time uploaded-file cleanup

The one-time production cleanup removes files from these filesystem locations without deleting the directories themselves:

- Legacy `<application-release>/public/uploads/`, including matching `hbuilds/<release>/nodejs/public/uploads/` directories from retained Hostinger releases.
- The configured `UPLOAD_STORAGE_PATH`.
- Legacy `private-storage/organization-documents/` files under the current and matching retained release folders.
- The configured `ORG_DOCUMENT_STORAGE_PATH` root files plus its `.uploads/` and `profile-photos/` subdirectories.

It deletes rows from `organization_documents`, `organization_post_images`, `event_approved_proposal_documents`, and any legacy `organization_task_attachments`; it clears `organizations.logo_path`/`cover_path`, `events.poster_path`, `organization_posts.image_path`, `users.profile_photo_path`, `organization_year_members.profile_image_path`, and meeting-minutes document metadata. A legacy `event_proposals.poster_path` is cleared if that retired table still exists. Organizations, events, posts, minutes records, users, memberships, and unrelated application rows remain. Google-hosted profile photo URLs are not changed. The utility refuses R2 storage; this procedure does not delete remote objects. Previous releases are only discovered for the documented `hbuilds/<release>/nodejs` layout; custom historical storage paths must be separately reviewed.

First stop the Node.js application and back up the database and all listed directories. Run a dry run and review the reported paths and counts:

```bash
npm run db:cleanup-uploads -- --dry-run
```

Only after reviewing that report and explicitly approving the impact, run the destructive command using the exact database name from production `.env`:

```bash
npm run db:cleanup-uploads -- --execute --confirm-production <EXACT_DB_NAME>
```

Execution requires `NODE_ENV=production`, the confirmation value to exactly match `DB_NAME`, and filesystem storage. The script reprints record/file counts before changes, commits database changes in a transaction, then unlinks files only within the approved roots. If file deletion fails after the database commit, it reports failure and can be safely rerun after fixing filesystem permissions. No cleanup runs during application startup.

For local feature checks, seed development data (`npm run db:seed`) after configuring one active academic year for every council. Demo officers receive active memberships and canonical system roles, but no individual organization permissions are granted by this seed. Use the application's authorized organization workflows to change real memberships or leadership assignments; do not manually promote demo accounts in a shared database.

Membership review, position assignment, and deactivating a member are president-only. Proposals are documents managed through Organization Documents; there is no separate proposal submission, review, approval, compliance, or decision workflow.

### Permissioned Event Management

Apply `database/migrations/008_permissioned_event_workflow.sql` after migrations 004–007 for existing databases. New databases include the event workflow history table and direct-publishing status values in `database/schema.sql`. The Organization Calendar remains available to authorized organization officers and members. Event creation, editing, and deletion retain their existing Public Relations Officer eligibility and explicit grants. Direct publication requires active organization membership plus the `organization.event_view` and `organization.event_submit` grants; it is not restricted to the Public Relations Officer position. Event creation from the calendar opens a modal with the event fields, an optional poster, and a required Approved Document selected from that organization's Organization Documents. The document is stored using the organization document storage conventions and must pass its file-type and content validation. Published and cancelled events use their direct lifecycle states and can be cancelled with registrant notifications. Event actions are written to `event_review_history` and `audit_logs`.

System administrators assign capabilities on the user's **Additional permissions** panel (`/admin/users/:userId`). Event permissions include `organization.event_create`, `organization.event_edit`, `organization.event_delete`, `organization.event_submit`, and `organization.event_cancel`. Active Public Relations Officer eligibility remains separate for creation, editing, and draft deletion. Direct publication uses the President-managed explicit event-submit grant plus active organization membership and does not require a Public Relations Officer position. Event publication requires a valid Approved Event Document from the same organization's Organization Documents. Existing event records and event review history are retained. `event_approved_proposal_documents` remains the active link used to validate event supporting documents. Event permissions do not replace active organization membership. Event deletion is soft-deletion to retain database references safely; existing submitted records must be cancelled instead.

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

### Event Posters

Apply the repeatable poster migration to existing installations after the organization-workspace and governance migrations:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/007_event_posters.sql

# Windows PowerShell
Get-Content .\database\migrations\007_event_posters.sql | mysql -u root -p
```

New installations include the nullable `poster_path` columns in `database/schema.sql`. Event posters are optional JPG, PNG, or WebP landscape 16:9 images (maximum 5 MB), stored under `UPLOAD_STORAGE_PATH/events` with generated names; event edits retain their existing poster when no replacement is uploaded. Public event listings use the same stored path when an eligible event has one, or show the shared placeholder. Any active organization member with `organization.event_view` and `organization.event_submit` can publish an event directly with a valid Approved Event Document from the same organization's Organization Documents.

Historical migrations 005, 010, and 013 remain unchanged. Existing installations should apply migrations 047 and 048 first, then back up the database and manually apply the Phase 2.2 cleanup migration:

```powershell
Get-Content .\database\migrations\049_remove_proposal_workflow_schema.sql | mysql -u root -p cspc_orbit
```

The migration permanently removes proposal workflow records and their exclusive tables, removes `events.proposal_id`, and retires direct `organization.proposal*` grants. Export proposal history before applying if it must be retained. It preserves events, organization documents, event registrations, and the `event_approved_proposal_documents` event/document relationships. Do not edit or rerun historical migrations.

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

The user management page requires `system.user_manage` and the `system_admin` role for deletion. The current administrator, configured bootstrap administrator, and last required System Administrator are protected. Deletion clears the user's sessions and personal notifications, removes registrations, memberships, permission grants, and role assignments, while preserving audit/review history, membership applications, and verified attendance with the deleted user's identity anonymized. Pending applications are marked withdrawn before anonymization. Author references on retained Organization Documents, Meeting Minutes, events, and event supporting-document records are cleared as applicable. New installations include the nullable historical user references in `database/schema.sql`.

### Organization Branding

Apply the repeatable branding migration to an existing database:

```bash
# macOS, Linux, or Command Prompt
mysql -u root -p < database/migrations/012_organization_branding.sql

# Windows PowerShell
Get-Content .\database\migrations\012_organization_branding.sql | mysql -u root -p
```

New installations include nullable `logo_path` and `cover_path` columns in `database/schema.sql`. Only an active member whose database-recorded position is Public Relations Officer can replace the organization's logo and cover from the workspace or public organization profile. The same position check is enforced on the server for both image endpoints; the `organization.branding_manage` permission alone does not authorize another position. System Administrators can manage branding for any organization from its administration page. Users first select, position, and zoom each image in a crop-and-preview dialog; only the confirmed crop is submitted. Logos are saved as square profile images and covers use a wide 10:3 crop. Uploads accept JPG, PNG, and WebP images up to 5 MB with validated image signatures and dimensions; the server generates filenames and stores images in `UPLOAD_STORAGE_PATH/organizations`. Unset branding uses the shared organization placeholders. The public organization profile and directory display branding. Back up these generated images together with the database.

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

It adds optional, unique deduplication keys and validated local destinations, plus an index for each user's unread notifications; existing notification rows are retained. New installations include these fields in `database/schema.sql`. The authenticated notification bell is shared across student, SSC, college-council, and system-administrator accounts. Its dropdown is refreshed from the signed-in user's own notifications, while every open/read operation remains authenticated and recipient-scoped. Membership applications notify only the active, permitted council president; event registration activity is sent only to active organization members with event-view permission. The previous `/student/notifications*` URLs remain available for compatibility.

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
- Proposal review routes and organization proposal detail are unavailable; migration 049 removes the retired proposal workflow tables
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
- `POST /logout` — Ends session and clears authentication cookie (requires authentication and CSRF token)
- `/organizations/:organizationId/...` — Organization workspace, documents, and event management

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

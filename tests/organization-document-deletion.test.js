const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const test = require("node:test");
const { pool } = require("../config/database");
const { loadConfig } = require("../config/env");
const { csrfProtection } = require("../middleware/csrf");
const requireUserPermission = require("../middleware/require-user-permission");
const {
  requireDocumentView,
  processDocumentDelete,
} = require("../controllers/organization-workspace.controller");
const { deleteDocument } = require("../services/organization-workspace.service");

function makeDocument(academicYearId = 2026) {
  return {
    id: 45,
    academic_year_id: academicYearId,
    original_filename: "annual-budget.pdf",
    stored_filename: `${randomUUID()}.pdf`,
    category: "treasurer_files",
    file_size: 128,
  };
}

function createConnection({
  document,
  permissions = ["organization.document_view", "organization.document_upload"],
  systemAdmin = false,
  eventReference = null,
  failDelete = false,
  failAudit = false,
  currentYearId = 2026,
} = {}) {
  const statements = [];
  const state = { committed: false, rolledBack: false, released: false };
  const permissionSet = new Set(permissions);
  const connection = {
    beginTransaction: async () => {},
    commit: async () => { state.committed = true; },
    rollback: async () => { state.rolledBack = true; },
    release: () => { state.released = true; },
    execute: async (sql, params = []) => {
      statements.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) {
        return [systemAdmin ? [{ 1: 1 }] : []];
      }
      if (sql.includes("FROM organizations") && sql.includes("organization_status = 'active'")) {
        return [[{ id: 7 }]];
      }
      if (sql.includes("FROM organization_members om")) {
        return [[{ id: 12, membership_status: "active" }]];
      }
      if (sql.includes("FROM organization_year_members m")) {
        return [[{
          id: 18,
          academic_year_id: currentYearId,
          position_id: 3,
          position_title: "Treasurer",
          position_is_active: 1,
        }]];
      }
      if (sql.includes("FROM organization_year_catalog oy")) {
        return [[{ id: currentYearId, name: "2026-2027", start_year: 2026, end_year: 2027, is_active: 1 }]];
      }
      if (sql.includes("FROM organization_year_catalog")) {
        return [[{ academic_year_id: currentYearId }]];
      }
      if (sql.includes("FROM organization_permission_grants")) {
        return [permissionSet.has(params[1])
          ? [{ permission_key: params[1], effect: "allow", expires_at: null }]
          : []];
      }
      if (sql.includes("FROM organization_members") && sql.includes("membership_status = 'active'")) {
        return [[{ id: 12 }]];
      }
      if (sql.includes("FROM organization_member_permission_overrides")) return [[]];
      if (sql.includes("FROM organization_documents") && sql.includes("FOR UPDATE")) {
        return [document ? [{ ...document }] : []];
      }
      if (sql.includes("FROM event_approved_proposal_documents")) {
        return [eventReference ? [eventReference] : []];
      }
      if (sql.startsWith("DELETE FROM organization_documents")) {
        if (failDelete) throw Object.assign(new Error("simulated delete failure"), { code: "ER_LOCK_DEADLOCK" });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes("INSERT INTO audit_logs")) {
        if (failAudit) throw new Error("simulated audit failure");
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
  return { connection, statements, state };
}

async function createStoredFile(t, storedFilename) {
  const storagePath = loadConfig().documents.storagePath;
  await fs.mkdir(storagePath, { recursive: true });
  const filePath = path.join(storagePath, storedFilename);
  await fs.writeFile(filePath, Buffer.from("%PDF-1.7 test document"));
  t.after(async () => {
    await fs.rm(filePath, { force: true });
  });
  return filePath;
}

test("authorized delete through the POST flow removes the row and file, audits, then redirects", async (t) => {
  const document = makeDocument();
  const filePath = await createStoredFile(t, document.stored_filename);
  const { connection, statements, state } = createConnection({ document });
  let assignedPermissions = ["organization.document_view", "organization.document_upload"];
  t.mock.method(pool, "getConnection", async () => connection);
  t.mock.method(pool, "execute", async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use(session({
    secret: "organization document deletion test secret",
    resave: false,
    saveUninitialized: true,
  }));
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = { id: 77, accountStatus: "active", roles: ["student"] };
    req.currentOrganizationPermissions = assignedPermissions;
    req.currentOrganization = { id: 7, name: "Test Organization" };
    next();
  });
  app.use(csrfProtection);
  app.get("/token", (req, res) => res.json({ token: req.csrfToken() }));
  app.post(
    "/organizations/:organizationId/documents/:documentId/delete",
    requireDocumentView,
    requireUserPermission("organization.document_upload"),
    processDocumentDelete,
  );
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

  const browser = request.agent(app);
  const { body: { token } } = await browser.get("/token");
  assignedPermissions = ["organization.document_view", "organization.document_manage"];
  const denied = await browser
    .post("/organizations/7/documents/45/delete")
    .type("form")
    .send({ _csrf: token });
  assert.equal(denied.status, 403);
  assert.equal(state.committed, false);
  assert.equal(statements.length, 0);

  assignedPermissions = ["organization.document_view", "organization.document_upload"];
  const response = await browser
    .post("/organizations/7/documents/45/delete")
    .type("form")
    .send({ _csrf: token });
  assert.equal(response.status, 302);
  assert.equal(response.headers.location, "/organizations/7/documents");
  assert.equal(state.committed, true);
  assert.equal(state.rolledBack, false);
  assert.equal(state.released, true);
  assert.ok(statements.some(({ sql, params }) =>
    sql.startsWith("DELETE FROM organization_documents")
    && params[0] === 45
    && params[1] === 7));
  const audit = statements.find(({ sql }) => sql.includes("INSERT INTO audit_logs"));
  assert.ok(audit);
  assert.equal(audit.params[0], 77);
  assert.equal(audit.params[1], "organization.document.deleted");
  assert.deepEqual(JSON.parse(audit.params[4]), {
    organizationId: 7,
    academicYearId: 2026,
    filename: "annual-budget.pdf",
    category: "treasurer_files",
    fileSize: 128,
  });
  await assert.rejects(fs.access(filePath), { code: "ENOENT" });
});

test("the deletion service independently requires the upload permission", async (t) => {
  const { connection, statements, state } = createConnection({
    document: makeDocument(),
    permissions: ["organization.document_view", "organization.document_manage"],
  });
  t.mock.method(pool, "getConnection", async () => connection);

  await assert.rejects(
    deleteDocument({ organizationId: 7, documentId: 45, actorId: 77 }),
    (error) => error.status === 403,
  );

  assert.equal(state.rolledBack, true);
  assert.equal(statements.some(({ sql }) => sql.includes("FROM organization_documents")), false);
  assert.equal(statements.some(({ sql }) => sql.startsWith("DELETE FROM organization_documents")), false);
});

test("System Admin can delete documents without organization grants", async (t) => {
  const document = makeDocument();
  const filePath = await createStoredFile(t, document.stored_filename);
  const { connection, state } = createConnection({
    document,
    permissions: [],
    systemAdmin: true,
  });
  t.mock.method(pool, "getConnection", async () => connection);

  await deleteDocument({ organizationId: 7, documentId: 45, actorId: 90 });

  assert.equal(state.committed, true);
  await assert.rejects(fs.access(filePath), { code: "ENOENT" });
});

test("members cannot delete historical-year documents or event-linked files", async (t) => {
  const historicalDocument = makeDocument(2025);
  const historicalPath = await createStoredFile(t, historicalDocument.stored_filename);
  const historical = createConnection({ document: historicalDocument });
  const linkedDocument = makeDocument();
  const linkedPath = await createStoredFile(t, linkedDocument.stored_filename);
  const linked = createConnection({
    document: linkedDocument,
    eventReference: { event_id: 21 },
  });
  const connections = [historical.connection, linked.connection];
  t.mock.method(pool, "getConnection", async () => connections.shift());
  await assert.rejects(
    deleteDocument({ organizationId: 7, documentId: 45, actorId: 77 }),
    (error) => error.status === 403,
  );
  assert.equal(historical.state.rolledBack, true);
  assert.equal(historical.statements.some(({ sql }) => sql.startsWith("DELETE FROM organization_documents")), false);
  await fs.access(historicalPath);

  await assert.rejects(
    deleteDocument({ organizationId: 7, documentId: 45, actorId: 77 }),
    (error) => error.status === 409,
  );
  assert.equal(linked.state.rolledBack, true);
  assert.equal(linked.statements.some(({ sql }) => sql.startsWith("DELETE FROM organization_documents")), false);
  await fs.access(linkedPath);
});

test("audit failure rolls back the database delete and restores the staged file", async (t) => {
  const document = makeDocument();
  const filePath = await createStoredFile(t, document.stored_filename);
  const { connection, statements, state } = createConnection({
    document,
    failAudit: true,
  });
  t.mock.method(pool, "getConnection", async () => connection);

  await assert.rejects(
    deleteDocument({ organizationId: 7, documentId: 45, actorId: 77 }),
    /simulated audit failure/,
  );

  assert.equal(statements.some(({ sql }) => sql.startsWith("DELETE FROM organization_documents")), true);
  assert.equal(state.committed, false);
  assert.equal(state.rolledBack, true);
  await fs.access(filePath);
});

test("database delete failure rolls back and restores the staged file", async (t) => {
  const document = makeDocument();
  const filePath = await createStoredFile(t, document.stored_filename);
  const { connection, state } = createConnection({
    document,
    failDelete: true,
  });
  t.mock.method(pool, "getConnection", async () => connection);

  await assert.rejects(
    deleteDocument({ organizationId: 7, documentId: 45, actorId: 77 }),
    /simulated delete failure/,
  );

  assert.equal(state.committed, false);
  assert.equal(state.rolledBack, true);
  await fs.access(filePath);
});

test("the workspace router uses upload permission for delete and no longer exposes archive", async () => {
  const routes = await fs.readFile(
    path.join(__dirname, "..", "routes", "organization-workspace.routes.js"),
    "utf8",
  );
  assert.match(
    routes,
    /router\.post\('\/:organizationId\/documents\/:documentId\/delete',[^\n]*requireUserPermission\('organization\.document_upload'\)[^\n]*controller\.processDocumentDelete\)/,
  );
  assert.doesNotMatch(routes, /documents\/:documentId\/archive/);
});

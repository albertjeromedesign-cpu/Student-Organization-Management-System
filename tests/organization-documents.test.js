const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const vm = require("node:vm");
const express = require("express");
const session = require("express-session");
const request = require("supertest");
const ejs = require("ejs");
const test = require("node:test");
const { pool } = require("../config/database");
const { loadConfig } = require("../config/env");
const {
  DOCUMENT_CATEGORIES,
  getDocumentUploadCategories,
  getPublicOrganizationDocument,
  listDocuments,
  listPublicOrganizationDocuments,
  storeDocument,
} = require("../services/organization-workspace.service");
const {
  requireDocumentView,
  showDocuments,
  openDocument,
  downloadDocument,
} = require("../controllers/organization-workspace.controller");
const requireUserPermission = require("../middleware/require-user-permission");
const studentRoutes = require("../routes/student.routes");
const { csrfProtection } = require("../middleware/csrf");
const {
  uploadDocument,
} = require("../controllers/organization-workspace.controller");
const {
  DOCUMENT_TYPES: SUPPORTED_DOCUMENT_TYPES,
  isValidDocumentContent,
  resolveStoredDocumentPath,
} = require("../utils/document-files");

const root = path.join(__dirname, "..");

function activeMembershipRow(params, positionTitle) {
  return {
    id: 8,
    organization_id: Number(params[0]),
    user_id: Number(params[1]),
    membership_status: "active",
    position_title: positionTitle,
  };
}

function uploadConnection(positionTitle, calls, permissionsGranted = true, systemAdmin = false) {
  return {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("r.name = 'system_admin'")) return [systemAdmin ? [{ 1: 1 }] : []];
      if (sql.includes("FROM organization_year_catalog oy")) {
        return [[{ id: 2026, name: "2026-2027", start_year: 2026, end_year: 2027, is_active: 1 }]];
      }
      if (sql.includes("FROM organization_year_members m")) {
        return [[{
          id: 1,
          position_id: positionTitle ? 3 : null,
          position_title: positionTitle,
          membership_role: "officer",
          position_is_active: 1,
        }]];
      }
      if (sql.includes("FROM organization_year_catalog")) {
        return [[{ academic_year_id: params[1] }]];
      }
      if (sql.includes('FROM organizations') && sql.includes("organization_status = 'active'")) {
        return [[{ id: 7 }]];
      }
      if (sql.includes("FROM organization_members om")) {
        return [[activeMembershipRow(params, positionTitle)]];
      }
      if (sql.includes("FROM organization_permission_grants")) {
        const hasPermission = Array.isArray(permissionsGranted)
          ? permissionsGranted.includes(params[1])
          : permissionsGranted;
        return [hasPermission
          ? [{ permission_key: params[1], effect: "allow", expires_at: null }]
          : []];
      }
      if (sql.startsWith("INSERT INTO organization_documents"))
        return [{ insertId: 31 }];
      if (sql.includes("INSERT INTO audit_logs")) return [{ affectedRows: 1 }];
      return [[]];
    },
  };
}

test("document upload permission exposes every existing category", () => {
  assert.deepEqual(
    getDocumentUploadCategories().map(({ value, label }) => ({ value, label })),
    DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label })),
  );
});

test("any active member with both explicit grants can upload to every existing category", async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, ".uploads");
  await fs.mkdir(uploadDirectory, { recursive: true });
  const createdPaths = [];
  const storedPaths = [];
  t.after(async () => {
    await Promise.all(
      createdPaths.map((filePath) => fs.rm(filePath, { force: true })),
    );
    await Promise.all(
      storedPaths.map((filePath) => fs.rm(filePath, { force: true })),
    );
  });

  let currentCalls = [];
  let currentPosition = null;
  let permissionsGranted = true;
  t.mock.method(pool, "getConnection", async () =>
    uploadConnection(currentPosition, currentCalls, permissionsGranted),
  );
  const permittedUploads = [
    { category: "treasurer_files", position: "Member" },
    { category: "legislative_files", position: "Auditor" },
    { category: "secretary_files", position: "President" },
  ];
  for (const [index, { category, position }] of permittedUploads.entries()) {
    currentPosition = position;
    const sourcePath = path.join(uploadDirectory, randomUUID());
    createdPaths.push(sourcePath);
    const pdf = Buffer.from("%PDF-1.7 test");
    await fs.writeFile(sourcePath, pdf);
    currentCalls = [];
    const documentId = await storeDocument({
      organizationId: 7,
      actorId: 40 + index,
      file: {
        path: sourcePath,
        originalname: "official-document.pdf",
        mimetype: "application/pdf",
        size: pdf.length,
      },
      values: {
        category,
        visibility: "leadership",
        description: "Public category file",
      },
    });
    assert.equal(documentId, 31);
    const insert = currentCalls.find(({ sql }) =>
      sql.startsWith("INSERT INTO organization_documents"),
    );
    assert.ok(insert);
    assert.equal(
      currentCalls.filter(({ sql }) =>
        sql.startsWith("INSERT INTO organization_documents"),
      ).length,
      1,
    );
    assert.match(insert.sql, /visibility, category, description/);
    assert.equal(insert.params[0], 7);
    assert.equal(insert.params[1], 2026);
    assert.equal(insert.params[2], 40 + index);
    assert.equal(insert.params[7], category);
    assert.equal(insert.params[8], "Public category file");
    assert.deepEqual(
      currentCalls
        .filter(({ sql }) => sql.includes("FROM organization_permission_grants"))
        .map(({ params }) => params[1]),
      ["organization.document_view", "organization.document_upload"],
    );
    assert.match(
      insert.sql,
      /VALUES \(\?, \?, \?, \?, \?, \?, \?, 'organization', \?, \?\)/,
    );
    storedPaths.push(path.join(config.documents.storagePath, insert.params[4]));
  }

  for (const grants of [
    ["organization.document_view"],
    ["organization.document_upload"],
  ]) {
    const deniedPath = path.join(uploadDirectory, randomUUID());
    createdPaths.push(deniedPath);
    await fs.writeFile(deniedPath, Buffer.from("%PDF-1.7 denied"));
    permissionsGranted = grants;
    currentPosition = "Treasurer";
    currentCalls = [];
    await assert.rejects(
      storeDocument({
        organizationId: 7,
        actorId: 99,
        file: {
          path: deniedPath,
          originalname: "ungranted.pdf",
          mimetype: "application/pdf",
          size: 16,
        },
        values: { category: "secretary_files" },
      }),
      (error) => error.status === 403,
    );
    assert.equal(currentCalls.some(({ sql }) => sql.startsWith("INSERT INTO organization_documents")), false);
  }
});

test("active System Admin can upload organization documents without membership or year assignment", async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, ".uploads");
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sourcePath = path.join(uploadDirectory, randomUUID());
  const pdf = Buffer.from("%PDF-1.7 system admin upload");
  await fs.writeFile(sourcePath, pdf);
  const calls = [];
  t.mock.method(pool, "getConnection", async () => uploadConnection(null, calls, true, true));
  let storedPath;
  t.after(async () => {
    await fs.rm(sourcePath, { force: true });
    if (storedPath) await fs.rm(storedPath, { force: true });
  });

  const documentId = await storeDocument({
    organizationId: 7,
    actorId: 50,
    file: {
      path: sourcePath,
      originalname: "historical-budget.pdf",
      mimetype: "application/pdf",
      size: pdf.length,
    },
    values: { category: "treasurer_files", description: "Historical record", academicYearId: "2025" },
  });

  const insert = calls.find(({ sql }) => sql.startsWith("INSERT INTO organization_documents"));
  assert.equal(documentId, 31);
  assert.equal(insert.params[0], 7);
  assert.equal(insert.params[1], 2025);
  assert.equal(insert.params[2], 50);
  assert.equal(insert.params[3], "historical-budget.pdf");
  assert.equal(calls.some(({ sql }) => sql.includes("FROM organization_members om")), false);
  assert.equal(calls.some(({ sql }) => sql.includes("organization_year_catalog")), true);
  assert.equal(calls.some(({ sql }) => sql.includes("organization_year_members")), false);
  storedPath = path.join(config.documents.storagePath, insert.params[4]);
});

test("multipart uploads allow every category for any active member with both grants", async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, ".uploads");
  await fs.mkdir(uploadDirectory, { recursive: true });
  let currentPosition = "Treasurer";
  let currentMembershipRole = "member";
  let assignedPermissions = ["organization.document_view", "organization.document_upload"];
  let permissionsGranted = true;
  let nextDocumentId = 1;
  const insertedDocuments = new Map();
  const storedPaths = [];
  t.after(async () => {
    await Promise.all(
      storedPaths.map((filePath) => fs.rm(filePath, { force: true })),
    );
  });

  t.mock.method(pool, "getConnection", async () => ({
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      if (sql.includes("FROM organization_year_catalog oy")) {
        return [[{ id: 2026, name: "2026-2027", start_year: 2026, end_year: 2027, is_active: 1 }]];
      }
      if (sql.includes("FROM organization_year_members m")) {
        return [[{
          id: 1,
          position_id: currentPosition ? 3 : null,
          position_title: currentPosition,
          membership_role: currentPosition ? "officer" : "member",
          position_is_active: 1,
        }]];
      }
      if (sql.includes("FROM organization_year_catalog")) {
        return [[{ academic_year_id: params[1] }]];
      }
      if (sql.includes("FROM organization_members om"))
        return [[activeMembershipRow(params, currentPosition)]];
      if (sql.includes("r.name = 'system_admin'")) return [[]];
      if (sql.includes("FROM organization_permission_grants"))
        return [permissionsGranted
          ? [{ permission_key: params[1], effect: "allow", expires_at: null }]
          : []];
      if (sql.startsWith("INSERT INTO organization_documents")) {
        const id = nextDocumentId++;
        insertedDocuments.set(id, {
          id,
          organization_id: params[0],
          academic_year_id: params[1],
          uploaded_by: params[2],
          original_filename: params[3],
          stored_filename: params[4],
          mime_type: params[5],
          file_size: params[6],
          category: params[7],
          description: params[8],
        });
        return [{ insertId: id }];
      }
      if (sql.includes("INSERT INTO audit_logs")) return [{ affectedRows: 1 }];
      return [[]];
    },
  }));
  t.mock.method(pool, "execute", async (sql, params = []) => {
    if (sql.includes("WHERE d.id = ?")) {
      const document = insertedDocuments.get(Number(params[0]));
      if (!document || Number(params[1]) !== document.organization_id)
        return [[]];
      return [
        [
          {
            ...document,
            description: document.description,
            created_at: new Date("2026-10-21T00:00:00Z"),
            uploader_name: "Organization uploader",
          },
        ],
      ];
    }
    if (
      sql.includes("FROM organization_documents d") &&
      sql.includes("d.category IN")
    ) {
      return [
        [...insertedDocuments.values()].map((document) => ({
          ...document,
          created_at: new Date("2026-10-21T00:00:00Z"),
          uploader_name: "Organization uploader",
        })),
      ];
    }
    return [[]];
  });

  const app = express();
  app.use(
    session({
      secret: "organization document upload test secret",
      resave: false,
      saveUninitialized: true,
    }),
  );
  app.use((req, res, next) => {
    req.currentUser = {
      id: 77,
      accountStatus: "active",
      roles: ["student"],
      get permissions() { return assignedPermissions; },
    };
    req.currentOrganizationPermissions = assignedPermissions;
    req.currentOrganization = { id: 7, name: "Test Organization" };
    req.currentMembership = {
      membership_role: req.get("x-membership-role") || currentMembershipRole,
      position_title: req.get("x-position-title") || currentPosition,
    };
    res.renderPage = (view, locals) =>
      res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use(csrfProtection);
  app.get("/token", (req, res) => res.json({ token: req.csrfToken() }));
  app.post(
    "/organizations/:organizationId/documents",
    requireDocumentView,
    requireUserPermission("organization.document_upload"),
    uploadDocument,
  );
  app.use("/student", studentRoutes);
  app.use((error, req, res, next) =>
    res.status(error.status || 500).json({ message: error.message }),
  );

  const browser = request.agent(app);
  const {
    body: { token },
  } = await browser.get("/token");
  const permittedUploads = [
    { category: "treasurer_files", position: "Treasurer", membershipRole: "member" },
    { category: "legislative_files", position: "Auditor", membershipRole: "president" },
    { category: "secretary_files", position: "President", membershipRole: "officer" },
  ];
  for (const { category, position, membershipRole } of permittedUploads) {
    currentPosition = position;
    currentMembershipRole = membershipRole;
    const response = await browser
      .post("/organizations/7/documents")
      .set("x-position-title", position)
      .set("x-membership-role", membershipRole)
      .field("_csrf", token)
      .field("category", category)
      .attach("document", Buffer.from("%PDF-1.7 category upload"), {
        filename: `${category}.pdf`,
        contentType: "application/pdf",
      });
    assert.equal(
      response.status,
      302,
      `${membershipRole} with recorded position "${position}" should upload to ${category}`,
    );
    const document = insertedDocuments.get(nextDocumentId - 1);
    assert.equal(document.organization_id, 7);
    assert.equal(document.uploaded_by, 77);
    assert.equal(document.category, category);
    const storedPath = path.join(
      config.documents.storagePath,
      document.stored_filename,
    );
    storedPaths.push(storedPath);
    assert.deepEqual(
      await fs.readFile(storedPath),
      Buffer.from("%PDF-1.7 category upload"),
    );
  }

  const beforeDeniedUploadCount = insertedDocuments.size;
  for (const permissions of [
    ["organization.document_view"],
    ["organization.document_upload"],
  ]) {
    assignedPermissions = permissions;
    currentPosition = "Treasurer";
    currentMembershipRole = "president";
    const deniedResponse = await browser
      .post("/organizations/7/documents")
      .set("x-position-title", "Treasurer")
      .set("x-membership-role", "president")
      .field("_csrf", token)
      .field("category", "secretary_files")
      .attach("document", Buffer.from("%PDF-1.7 missing permission"), {
        filename: "missing-permission.pdf",
        contentType: "application/pdf",
      });
    assert.equal(deniedResponse.status, 403);
    assert.equal(insertedDocuments.size, beforeDeniedUploadCount);
  }

  assert.equal(
    insertedDocuments.size,
    3,
    "Successful uploads must create exactly one record each",
  );
  const publicDocuments = await listPublicOrganizationDocuments(7);
  assert.deepEqual(publicDocuments.map(({ category }) => category).sort(), [
    "legislative_files",
    "secretary_files",
    "treasurer_files",
  ]);
  for (const document of insertedDocuments.values()) {
    const opened = await browser.get(
      `/student/organizations/${document.organization_id}/documents/${document.id}`,
    );
    assert.equal(opened.status, 200);
    assert.match(opened.headers["content-disposition"], /^inline;/);
    assert.match(opened.body.toString(), /category upload/);

    const downloaded = await browser.get(
      `/student/organizations/${document.organization_id}/documents/${document.id}/download`,
    );
    assert.equal(downloaded.status, 200);
    assert.match(downloaded.headers["content-disposition"], /^attachment;/);
    assert.deepEqual(downloaded.body, Buffer.from("%PDF-1.7 category upload"));
  }
});

test("organization document uploads preserve extensions for supported office and browser formats", async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, ".uploads");
  await fs.mkdir(uploadDirectory, { recursive: true });
  const sources = [];
  const storedPaths = [];
  t.after(async () => {
    await Promise.all(
      sources.map((filePath) => fs.rm(filePath, { force: true })),
    );
    await Promise.all(
      storedPaths.map((filePath) => fs.rm(filePath, { force: true })),
    );
  });

  const zip = (entry) =>
    Buffer.concat([
      Buffer.from("504b0304", "hex"),
      Buffer.from(`[Content_Types].xml ${entry}`),
    ]);
  const uploads = [
    [".pdf", Buffer.from("%PDF-1.7 test")],
    [".png", Buffer.from("89504e470d0a1a0a", "hex")],
    [".jpg", Buffer.from("ffd8ff", "hex")],
    [".jpeg", Buffer.from("ffd8ff", "hex")],
    [".doc", Buffer.from("d0cf11e0a1b11ae1", "hex")],
    [".docx", zip("word/document.xml")],
    [".xls", Buffer.from("d0cf11e0a1b11ae1", "hex")],
    [".xlsx", zip("xl/workbook.xml")],
  ];
  const calls = [];
  t.mock.method(pool, "getConnection", async () =>
    uploadConnection("Chief Finance Officer", calls),
  );

  for (const [index, [extension, content]] of uploads.entries()) {
    const sourcePath = path.join(uploadDirectory, randomUUID());
    sources.push(sourcePath);
    await fs.writeFile(sourcePath, content);
    assert.equal(isValidDocumentContent(extension, content), true);
    await storeDocument({
      organizationId: 7,
      actorId: 40,
      file: {
        path: sourcePath,
        originalname: `uploaded-file${extension}`,
        mimetype: SUPPORTED_DOCUMENT_TYPES[extension],
        size: content.length,
      },
      values: { category: "treasurer_files" },
    });
    const insert = calls
      .filter(({ sql }) => sql.startsWith("INSERT INTO organization_documents"))
      .at(-1);
    assert.ok(insert, `Expected ${extension} upload metadata to be stored`);
    const storedFilename = insert.params[4];
    assert.equal(storedFilename, `${storedFilename.slice(0, 36)}${extension}`);
    assert.ok(storedFilename.length > 36);
    assert.equal(insert.params[5], SUPPORTED_DOCUMENT_TYPES[extension]);
    const storedPath = path.join(config.documents.storagePath, storedFilename);
    storedPaths.push(storedPath);
    assert.deepEqual(
      await fs.readFile(storedPath),
      content,
      `Stored ${extension} bytes changed`,
    );
  }
});

test("legacy truncated document references resolve without changing original files", async (t) => {
  const config = loadConfig();
  const uuid = randomUUID();
  const withExtension = path.join(config.documents.storagePath, `${uuid}.pdf`);
  const withoutExtension = path.join(
    config.documents.storagePath,
    randomUUID(),
  );
  await fs.writeFile(withExtension, "%PDF-legacy");
  await fs.writeFile(withoutExtension, "%PDF-original-name");
  t.after(async () => {
    await fs.rm(withExtension, { force: true });
    await fs.rm(withoutExtension, { force: true });
  });

  assert.equal(
    await resolveStoredDocumentPath(uuid, "legacy.pdf"),
    withExtension,
  );
  assert.equal(
    await resolveStoredDocumentPath(
      path.basename(withoutExtension),
      "sample.pdf",
    ),
    withoutExtension,
  );
  await assert.rejects(
    resolveStoredDocumentPath("..\\outside.pdf", "outside.pdf"),
    TypeError,
  );
});

test("student organization page uses workspace document browsing patterns for public files", async () => {
  const file = path.join(root, "views", "student", "organization-detail.ejs");
  const renderOptions = {
    pageTitle: "Organization",
    csrfToken: "test-csrf",
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({
      value,
      label,
    })),
    documents: [
      {
        id: 31,
        category: "treasurer_files",
        original_filename: "budget.pdf",
        mime_type: "application/pdf",
        file_size: 1024,
        uploader_name: "Finance Officer",
        created_at: new Date("2026-10-20T08:00:00Z"),
        updated_at: new Date("2026-10-21T08:00:00Z"),
        description: "Approved financial file",
      },
      {
        id: 32,
        category: "legislative_files",
        original_filename: "resolution.docx",
        mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        file_size: 2048,
        uploader_name: "Internal Affairs Officer",
        created_at: new Date("2026-10-19T08:00:00Z"),
      },
      {
        id: 33,
        category: "secretary_files",
        original_filename: "minutes.pdf",
        mime_type: "application/pdf",
        file_size: 512,
        uploader_name: "Secretary",
        created_at: new Date("2026-10-18T08:00:00Z"),
      },
    ],
    organization: {
      id: 7,
      name: "Supreme Student Council",
      description: "Student organization",
      membership_applications_open: 1,
      active_members_count: 12,
      user_membership_status: null,
      user_has_pending_app: null,
      upcomingEvents: [],
    },
  };
  const html = await ejs.renderFile(file, renderOptions);

  assert.match(html, /Treasurer Files/);
  assert.match(html, /Legislative Files/);
  assert.match(html, /Secretary Files/);
  assert.match(html, /PUBLIC STUDENT ACCESS/);
  assert.match(html, /<h2 id="public-documents-heading">Organization Documents<\/h2>/);
  assert.match(html, /Browse and download official organization files without joining the organization\./);
  assert.match(html, /data-document-category-filter="all"/);
  assert.match(html, /data-document-category-filter="treasurer_files"/);
  assert.match(html, /data-document-category-filter="legislative_files"/);
  assert.match(html, /data-document-category-filter="secretary_files"/);
  assert.match(html, /Treasurer Files<\/span>[\s\S]*?1 file · 1 KB/);
  assert.match(html, /Legislative Files<\/span>[\s\S]*?1 file · 2 KB/);
  assert.match(html, /Secretary Files<\/span>[\s\S]*?1 file · 512 B/);
  assert.match(html, /data-document-search-input/);
  assert.match(html, /data-document-type-filter/);
  assert.match(html, /data-document-date-filter/);
  assert.match(html, /<th scope="col">Name<\/th>[\s\S]*?<th scope="col">Category<\/th>[\s\S]*?<th scope="col">Uploaded By<\/th>[\s\S]*?<th scope="col">Updated<\/th>[\s\S]*?<th scope="col">Size<\/th>[\s\S]*?<th scope="col">Actions<\/th>/);
  assert.match(html, /budget\.pdf/);
  assert.match(html, /Approved financial file/);
  assert.match(html, /href="\/student\/organizations\/7\/documents\/31"[\s\S]*?budget\.pdf/);
  assert.match(
    html,
    /\/student\/organizations\/7\/documents\/31\/download">Download/,
  );
  assert.match(html, /data-label="Uploaded By">Finance Officer<\/td>/);
  assert.match(html, /data-label="Updated">Oct 21, 2026<\/td>/);
  assert.match(html, /data-label="Size">1 KB<\/td>/);
  assert.match(html, /href="\/student\/organizations\/7\/documents\/31" target="_blank" rel="noopener">View<\/a>/);
  assert.match(html, /data-document-search-empty[^>]*data-empty-message="No public organization documents are available yet\."/);
  assert.doesNotMatch(html, /data-document-folder-root|folder-float|organization-document-list/);
  assert.doesNotMatch(html, /Upload file|Archive/);

  const controller = await fs.readFile(
    path.join(root, "controllers", "organizations.controller.js"),
    "utf8",
  );
  assert.match(
    controller,
    /extraScripts: \[[\s\S]*?'\/js\/organization-document-search\.js'[\s\S]*?'\/js\/organization-members-directory\.js'[\s\S]*?'\/js\/public-organization-profile\.js'[\s\S]*?\]/,
  );
  assert.doesNotMatch(controller, /student-organization-documents|public-organization-documents\.js/);
  const stylesheet = await fs.readFile(
    path.join(root, "public", "css", "organization.css"),
    "utf8",
  );
  assert.match(
    stylesheet,
    /\.organization-documents-public \.workspace-page__heading h2\s*\{[^}]*font-size:\s*var\(--text-h1\);/,
  );
  assert.match(stylesheet, /\.organization-documents \.organization-document-folders\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*210px\),\s*1fr\)\);/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table-wrap\s*\{[^}]*overflow-x:\s*auto;/);

  const emptyHtml = await ejs.renderFile(file, {
    ...renderOptions,
    documents: [],
  });
  assert.match(emptyHtml, /No public organization documents are available yet\./);
  assert.match(emptyHtml, /data-document-category-filter="treasurer_files"/);
});

test("document listing includes organization-specific academic year names for non-admin viewers", async () => {
  const originalExecute = pool.execute;
  let capturedSql = "";
  let capturedParams = [];
  pool.execute = async (sql, params) => {
    capturedSql = sql;
    capturedParams = params;
    return [[{
      id: 1,
      academic_year_id: 2025,
      academic_year_name: "AY 2025-2026",
    }]];
  };
  try {
    const documents = await listDocuments(7, ["organization.document_view"], false);
    assert.equal(documents[0].academic_year_name, "AY 2025-2026");
    assert.match(capturedSql, /LEFT JOIN organization_year_catalog/);
    assert.match(capturedSql, /LEFT JOIN organization_academic_years/);
    assert.match(capturedSql, /COALESCE\(oy\.display_name, y\.name\) AS academic_year_name/);
    assert.deepEqual(capturedParams, [7, 0]);
  } finally {
    pool.execute = originalExecute;
  }
});

test("organization document workspace renders category folders and searchable rows without a Recent section", async () => {
  const file = path.join(root, "views", "organization", "documents.ejs");
  const documents = [
    {
      id: 1,
      category: "treasurer_files",
      original_filename: "budget.xlsx",
      description: "Annual budget",
      mime_type:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      file_size: 1024,
      visibility: "organization",
      uploader_name: "Finance Officer",
      created_at: "2026-10-19T08:00:00Z",
      updated_at: "2026-10-20T09:00:00Z",
    },
    {
      id: 2,
      category: "secretary_files",
      original_filename: "minutes.pdf",
      description: "Council meeting minutes",
      mime_type: "application/pdf",
      file_size: 1024,
      visibility: "organization",
      uploader_name: "Secretary",
      updated_at: "2026-10-19T09:00:00Z",
    },
    {
      id: 3,
      category: "legislative_files",
      original_filename: "resolution.docx",
      description: "Internal affairs resolution",
      mime_type:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      file_size: 1024,
      visibility: "organization",
      uploader_name: "Officer",
      updated_at: "2026-10-18T09:00:00Z",
    },
  ];
  const renderLocals = {
    organization: {
      id: 7,
      name: "Supreme Student Council",
    },
    membership: { membership_role: "officer", position_title: "Secretary" },
    currentUser: { id: 10 },
    csrfToken: "test-csrf",
    documents,
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({
      value,
      label,
    })),
    documentUploadCategories: [],
    canViewEvents: true,
    canViewDocuments: true,
    canUploadDocuments: false,
    activeNav: "workspace-documents",
    maxFileBytes: 10485760,
  };
  const html = await ejs.renderFile(file, renderLocals);

  assert.match(html, /data-document-search-input/);
  assert.match(html, /<h1>Documents<\/h1>/);
  assert.match(html, /data-live-search-input/);
  assert.match(html, /data-system-search-controls/);
  assert.doesNotMatch(html, /organization-document-search__submit[^>]*type="submit"/);
  assert.match(html, /organization-document-section__title" id="organization-document-folders-title">Folders/);
  assert.doesNotMatch(html, /Recent|organization-document-recent|organization-document-section__toggle/);
  assert.match(html, /organization-document-section__title" id="organization-document-files-title" data-document-files-title>All Files/);
  const folderGrid = html.match(/class="organization-document-folders">([\s\S]*?)<\/div>/)?.[1] || "";
  assert.equal((folderGrid.match(/class="organization-document-folder(?: is-selected)?"/g) || []).length, 4);
  assert.equal((html.match(/data-lucide="folder-open"/g) || []).length, DOCUMENT_CATEGORIES.length + 1);
  assert.equal(
    (html.match(/data-lucide="file-text"/g) || []).length,
    documents.length,
  );
  assert.match(folderGrid, /class="organization-document-folder is-selected" type="button" data-document-category-filter="all" aria-pressed="true">[\s\S]*?<span class="organization-document-folder__name" title="All Files">All Files<\/span>[\s\S]*?<span class="organization-document-folder__meta">3 files · 3 KB<\/span>/);
  assert.match(folderGrid, /data-document-category-filter="treasurer_files"[\s\S]*?<span class="organization-document-folder__meta">1 file · 1 KB<\/span>/);
  const dateOptions = { year: "numeric", month: "short", day: "numeric" };
  const expectedUpdatedDate = new Date(documents[0].updated_at).toLocaleDateString("en-US", dateOptions);
  assert.ok(html.includes(`<td data-label="Updated">${expectedUpdatedDate}</td>`));
  assert.match(
    html,
    /data-document-category-filter="treasurer_files" aria-pressed="false">[\s\S]*?Treasurer Files/,
  );
  assert.match(
    html,
    /data-document-category-filter="secretary_files" aria-pressed="false">[\s\S]*?Secretary Files/,
  );
  assert.match(
    html,
    /data-document-category-filter="legislative_files" aria-pressed="false">[\s\S]*?Legislative Files/,
  );
  assert.match(html, /class="system-search-filter__trigger"/);
  assert.match(html, /<span>Filter<\/span>/);
  assert.match(html, /id="organization-document-category-filter"[\s\S]*?<option value="all" selected>All folders<\/option>/);
  assert.match(html, /<option value="treasurer_files">Treasurer Files<\/option>/);
  assert.match(html, /<option value="secretary_files">Secretary Files<\/option>/);
  assert.match(html, /<option value="legislative_files">Legislative Files<\/option>/);
  assert.match(html, /data-document-type-filter/);
  assert.match(html, /<option value="spreadsheet">Spreadsheets<\/option>/);
  assert.match(html, /data-document-date-filter/);
  assert.match(html, /<option value="90">Last 90 days<\/option>/);
  assert.match(html, /data-document-filter-reset[^>]*>Reset all<\/button>/);
  assert.match(html, /data-document-search-text="budget\.xlsx Annual budget"/);
  assert.match(
    html,
    /data-document-search-text="minutes\.pdf Council meeting minutes"/,
  );
  assert.match(
    html,
    /data-document-search-text="resolution\.docx Internal affairs resolution"/,
  );
  assert.match(html, /data-document-category="treasurer_files"/);
  assert.match(html, /data-document-category="secretary_files"/);
  assert.match(html, /data-document-category="legislative_files"/);
  assert.match(html, /organization-document-folder__icon/);
  assert.match(html, /data-adaptive-pagination-card[\s\S]*data-adaptive-pagination-footer/);
  assert.match(html, /<th scope="col">ACTIONS<\/th>/);
  assert.match(html, /<td data-label="Updated">Oct 20, 2026<\/td>/);
  assert.match(html, /<th scope="col">UPLOADED BY<\/th>/);
  assert.match(html, /href="\/organizations\/7\/documents\/1"/);
  assert.match(html, /class="organization-document-table__name" href="\/organizations\/7\/documents\/1" title="budget\.xlsx"/);
  assert.match(html, /href="\/organizations\/7\/documents\/2\/download"[\s\S]*?>Download<\/a>/);
  assert.doesNotMatch(html, /\/documents\/\d+\/delete|>Archive<\/button>|>Delete<\/button>/);
  assert.match(html, /data-document-search-empty[^>]*hidden/);
  assert.match(html, /<p>Browse and manage your organization's files\.<\/p>/);
  assert.ok(html.indexOf("organization-document-folders") < html.indexOf("organization-document-files-title"));
  assert.ok(html.indexOf("organization-document-files-title") < html.indexOf("id=\"organization-document-search\""));
  assert.match(html, /organization-document-table-card[\s\S]*?organization-document-toolbar[\s\S]*?organization-document-table-wrap/);
  assert.equal((html.match(/class="organization-document-table-card"/g) || []).length, 1);
  assert.match(html, /<th scope="col">ACADEMIC YEAR<\/th>/);
  assert.match(html, /class="organization-document-year-badge"[^>]*>Unassigned<\/span>/);
  assert.match(html, /aria-haspopup="menu"[\s\S]*?aria-expanded="false"[\s\S]*?aria-controls="document-actions-1"/);
  assert.doesNotMatch(html, /data-document-search-results|1 document(?:s)?<\/p>/);
  assert.doesNotMatch(html, /name="academicYearId"|\/resources\/document\/\d+\/academic-year/);
  assert.doesNotMatch(html, /<button[^>]*>Delete<\/button>/);

  const authorizedHtml = await ejs.renderFile(file, {
    ...renderLocals,
    canUploadDocuments: true,
  });
  assert.match(authorizedHtml, /action="\/organizations\/7\/documents\/1\/delete"[^>]*data-confirm-title="Delete this file\?"/);
  assert.match(authorizedHtml, /data-confirm-message="Permanently delete “budget\.xlsx”\? This cannot be undone\."/);
  assert.match(authorizedHtml, />Delete<\/button>/);
  assert.doesNotMatch(authorizedHtml, />Archive<\/button>/);
  assert.match(authorizedHtml, /<th scope="col">ACADEMIC YEAR<\/th>/);
  assert.match(authorizedHtml, /<span class="organization-document-year-badge"[\s\S]*?>Unassigned<\/span>/);
  assert.doesNotMatch(authorizedHtml, /name="academicYearId"|\/resources\/document\/\d+\/academic-year|data-document-assign-year/);

  const adminHtml = await ejs.renderFile(file, {
    ...renderLocals,
    isSystemAdmin: true,
    canUploadDocuments: true,
    academicYears: [
      { id: 2026, name: "2026-2027", is_active: 1 },
      { id: 2025, name: "2025-2026", is_active: 0 },
    ],
    documents: [{ ...documents[0], academic_year_id: 2025 }],
  });
  assert.match(adminHtml, /<th scope="col">ACADEMIC YEAR<\/th>/);
  assert.match(adminHtml, /data-document-year-badge="1"[\s\S]*?data-academic-year-id="2025"[\s\S]*?title="2025-2026">2025-2026<\/span>/);
  assert.match(adminHtml, /data-document-assign-year[\s\S]*>Assign Academic Year<\/button>/);
  assert.match(adminHtml, /name="academicYearId"[\s\S]*?<option value="2025" selected>2025-2026<\/option>/);
  assert.match(adminHtml, /method="POST"[\s\S]*action="\/organizations\/7\/resources\/document\/1\/academic-year"/);
  assert.match(adminHtml, /<td data-label="Actions"[\s\S]*?role="menu"[\s\S]*?href="\/organizations\/7\/documents\/1\/download"[\s\S]*?>Download<\/a>/);
  assert.match(adminHtml, /<hr class="organization-document-actions-menu__divider" role="separator">[\s\S]*?data-confirm-title="Delete this file\?"/);
  assert.equal((adminHtml.match(/<select id="document-year-/g) || []).length, 1);
  assert.equal((adminHtml.match(/data-document-year-dialog/g) || []).length, 1);
  const adminTableBody = adminHtml.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || "";
  assert.doesNotMatch(adminTableBody, /name="academicYearId"|Save year|data-document-year-error/);
  assert.ok(adminHtml.indexOf("</table>") < adminHtml.indexOf('class="organization-document-year-dialog"'));
  assert.doesNotMatch(adminHtml, /data-document-search-results/);

  const erroredUploadHtml = await ejs.renderFile(file, {
    ...renderLocals,
    canUploadDocuments: true,
    documentUploadCategories: getDocumentUploadCategories(),
    documentUploadValues: { category: "treasurer_files", description: "Budget draft" },
    documentUploadError: "Upload a valid PDF document.",
    uploadModalOpen: true,
  });
  assert.match(erroredUploadHtml, /data-open-on-load="true"/);
  assert.match(erroredUploadHtml, /role="alert">Upload a valid PDF document\./);
  assert.match(erroredUploadHtml, /<option value="treasurer_files" selected>Treasurer Files<\/option>/);
  assert.match(erroredUploadHtml, /<textarea[^>]*>Budget draft<\/textarea>/);

  const emptyHtml = await ejs.renderFile(file, {
    ...renderLocals,
    documents: [],
  });
  assert.equal((emptyHtml.match(/class="organization-document-table-card"/g) || []).length, 1);
  assert.match(emptyHtml, /organization-document-table-card[\s\S]*?No documents are available to your organization role\./);
  assert.doesNotMatch(emptyHtml, /<table class="workspace-table organization-document-table/);

  const stylesheet = await fs.readFile(
    path.join(root, "public", "css", "organization.css"),
    "utf8",
  );
  assert.match(stylesheet, /\.organization-documents \.organization-document-folders\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*210px\),\s*1fr\)\);/);
  assert.match(stylesheet, /\.organization-document-folder\s*\{[^}]*height:\s*112px;[^}]*background:\s*var\(--color-surface-secondary\);/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-folder\s*\{[^}]*min-height:\s*74px;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table-wrap\s*\{[^}]*max-width:\s*100%;[^}]*min-width:\s*0;[^}]*overflow-x:\s*auto;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table-wrap\s*\{[^}]*border:\s*0;[^}]*border-radius:\s*0;/);
  assert.match(stylesheet, /\.organization-document-table\s*\{[^}]*min-width:\s*1220px;[^}]*table-layout:\s*fixed;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table\s*\{\s*min-width:\s*1280px;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table__column--academic-year\s*\{\s*width:\s*190px;/);
  assert.match(stylesheet, /\.organization-document-table__column--actions\s*\{\s*width:\s*320px;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table__column--actions\s*\{\s*width:\s*72px;/);
  assert.match(stylesheet, /\.organization-document-actions-menu\s*\{[^}]*position:\s*fixed;[^}]*max-width:\s*calc\(100vw - 16px\);/);
  assert.match(stylesheet, /\.organization-document-year-dialog\s*\{[^}]*max-height:\s*min\(85dvh,\s*560px\);[^}]*overflow:\s*auto;/);
  assert.match(stylesheet, /\.organization-document-table__column--name\s*\{\s*width:\s*290px;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table__column--name\s*\{\s*width:\s*auto;/);
  assert.match(stylesheet, /\.organization-documents \.organization-document-table th,[\s\S]*?padding:\s*7px 9px;/);
  assert.match(stylesheet, /\.organization-document-table__name > span:last-child\s*\{[^}]*min-width:\s*0;/);
  assert.match(stylesheet, /\.organization-document-table__icon\s*\{[^}]*flex:\s*0 0 34px;/);
  assert.match(stylesheet, /\.organization-document-table-card\s*\{[^}]*overflow:\s*hidden;[^}]*border:\s*1px solid var\(--color-border\);/);
  assert.match(stylesheet, /\.organization-document-table-footer > \.adaptive-table-pagination\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between;[^}]*flex-wrap:\s*wrap;/);
  assert.match(stylesheet, /\.organization-document-table-footer\s*\{[^}]*border-top:\s*1px solid var\(--color-border\);/);
  assert.match(stylesheet, /\.organization-document-toolbar__controls > input\s*\{[^}]*min-height:\s*36px;/);
});

test("document action menus and academic year dialog retain selection on errors and update the badge on success", async () => {
  const script = await fs.readFile(
    path.join(root, "public", "js", "organization-document-actions.js"),
    "utf8",
  );
  const documentListeners = {};
  const elementsById = new Map();
  const fetchedRequests = [];
  const responses = [
    { ok: false, json: async () => ({ success: false, message: "Year assignment is not allowed." }) },
    { ok: true, json: async () => ({ success: true, academicYearId: "2026" }) },
  ];
  let activeElement = null;
  const makeElement = (id, rect = {}) => ({
    id,
    dataset: {},
    attributes: {},
    style: {},
    listeners: {},
    open: false,
    disabled: false,
    hidden: false,
    textContent: "",
    value: "",
    action: "",
    addEventListener(type, listener) {
      (this.listeners[type] ||= []).push(listener);
    },
    async dispatch(type, event = {}) {
      let result;
      for (const listener of this.listeners[type] || []) result = await listener(event);
      return result;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    getAttribute(name) {
      return this.attributes[name] || null;
    },
    removeAttribute(name) {
      delete this.attributes[name];
    },
    focus() {
      activeElement = this;
    },
    contains(target) {
      return this === target;
    },
    getBoundingClientRect() {
      return { left: 100, right: 134, top: 40, bottom: 74, width: 200, height: 120, ...rect };
    },
  });
  const toggle = makeElement("document-actions-toggle-1", {
    left: 100, right: 134, top: 40, bottom: 74, width: 34, height: 34,
  });
  toggle.setAttribute("aria-controls", "document-actions-1");
  const downloadItem = makeElement("download-action");
  const assignItem = makeElement("assign-year-action");
  const deleteItem = makeElement("delete-action");
  const menu = makeElement("document-actions-1");
  menu.showPopover = () => { menu.open = true; };
  menu.hidePopover = () => { menu.open = false; };
  menu.querySelectorAll = (selector) => {
    if (selector === '[role="menuitem"]:not(:disabled)') {
      return [downloadItem, assignItem, deleteItem];
    }
    if (selector === "[data-document-assign-year]") return [assignItem];
    return [];
  };
  menu.querySelector = () => null;
  assignItem.dataset.documentId = "1";
  assignItem.dataset.dialogId = "document-year-dialog-1";
  const badge = makeElement("document-year-badge-1");
  badge.dataset.academicYearId = "2025";
  badge.textContent = "2025-2026";
  const select = makeElement("document-year-select-1");
  select.value = "2025";
  const yearOptions = [
    { value: "2025", textContent: "2025-2026" },
    { value: "2026", textContent: "2026-2027" },
  ];
  Object.defineProperty(select, "selectedOptions", {
    get() {
      return yearOptions.filter((option) => option.value === select.value);
    },
  });
  const saveButton = makeElement("save-year");
  const errorMessage = makeElement("year-error");
  const cancelButton = makeElement("cancel-year");
  const form = makeElement("year-form");
  form.dataset.documentId = "1";
  form.action = "/organizations/7/resources/document/1/academic-year";
  form.setAttribute("aria-busy", "false");
  form.querySelector = (selector) => {
    if (selector === 'select[name="academicYearId"]') return select;
    if (selector === "[data-document-year-save]") return saveButton;
    return null;
  };
  const dialog = makeElement("document-year-dialog-1");
  dialog.dataset.documentId = "1";
  dialog.querySelector = (selector) => {
    if (selector === "[data-document-year-form]") return form;
    if (selector === "[data-document-year-error]") return errorMessage;
    if (selector === "[data-document-year-cancel]") return cancelButton;
    if (selector === 'select[name="academicYearId"]') return select;
    return null;
  };
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    void dialog.dispatch("close");
  };
  const feedback = makeElement("year-feedback");
  feedback.hidden = true;
  const outside = makeElement("outside");
  const document = {
    activeElement: null,
    addEventListener(type, listener) {
      (documentListeners[type] ||= []).push(listener);
    },
    getElementById(id) {
      return elementsById.get(id) || null;
    },
    querySelector(selector) {
      return selector === "[data-document-year-feedback]" ? feedback : null;
    },
    querySelectorAll(selector) {
      if (selector === "[data-document-menu-toggle]") return [toggle];
      if (selector === "[data-document-year-dialog]") return [dialog];
      return [];
    },
  };
  [toggle, menu, badge, dialog].forEach((element) => elementsById.set(element.id, element));
  const context = {
    document,
    window: {
      innerWidth: 390,
      innerHeight: 844,
      addEventListener() {},
    },
    console,
    fetch: async (url, options) => {
      fetchedRequests.push({ url, options });
      return responses.shift();
    },
    FormData: class FormDataMock {
      constructor() {
        return [
          ["_csrf", "test-token"],
          ["academicYearId", select.value],
        ][Symbol.iterator]();
      }
    },
    URLSearchParams,
  };
  vm.runInNewContext(script, context);
  documentListeners.DOMContentLoaded[0]();

  await toggle.dispatch("click");
  assert.equal(menu.open, true);
  assert.equal(toggle.attributes["aria-expanded"], "true");
  assert.equal(menu.style.left, "8px");
  assert.equal(menu.style.top, "82px");
  assert.equal(activeElement, downloadItem);
  await toggle.dispatch("click");
  assert.equal(menu.open, false);

  await toggle.dispatch("click");
  documentListeners.pointerdown[0]({ target: outside });
  assert.equal(menu.open, false);
  await toggle.dispatch("click");
  await menu.dispatch("keydown", {
    key: "Escape",
    preventDefault() {},
  });
  assert.equal(menu.open, false);
  assert.equal(activeElement, toggle);

  await toggle.dispatch("click");
  select.value = "2026";
  await assignItem.dispatch("click");
  assert.equal(menu.open, false);
  assert.equal(dialog.open, true);
  assert.equal(select.value, "2025");
  select.value = "2026";

  await form.dispatch("submit", { preventDefault() {} });
  assert.equal(errorMessage.hidden, false);
  assert.equal(errorMessage.textContent, "Year assignment is not allowed.");
  assert.equal(select.value, "2026");
  assert.equal(dialog.open, true);
  assert.equal(saveButton.disabled, false);

  await form.dispatch("submit", { preventDefault() {} });
  assert.equal(fetchedRequests.length, 2);
  assert.equal(fetchedRequests[0].url, form.action);
  assert.equal(fetchedRequests[0].options.method, "POST");
  assert.match(fetchedRequests[0].options.body, /academicYearId=2026/);
  assert.equal(badge.textContent, "2026-2027");
  assert.equal(badge.dataset.academicYearId, "2026");
  assert.equal(feedback.hidden, false);
  assert.match(feedback.textContent, /2026-2027/);
  assert.equal(dialog.open, false);
});

test("organization document search combines category, file type, and upload date filters", async () => {
  const script = await fs.readFile(
    path.join(root, "public", "js", "organization-document-search.js"),
    "utf8",
  );
  const recentDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const olderDate = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
  const documents = [
    {
      dataset: {
        documentSearchText: "budget.xlsx annual budget",
        documentCategory: "treasurer_files",
        documentMimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        documentUploadedAt: recentDate,
      },
      hidden: false,
    },
    {
      dataset: {
        documentSearchText: "minutes.pdf council meeting minutes",
        documentCategory: "secretary_files",
        documentMimeType: "application/pdf",
        documentUploadedAt: olderDate,
      },
      hidden: false,
    },
    {
      dataset: {
        documentSearchText: "resolution.docx internal affairs resolution",
        documentCategory: "legislative_files",
        documentMimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        documentUploadedAt: recentDate,
      },
      hidden: false,
    },
  ];
  const listeners = {};
  const formListeners = {};
  const searchTimers = [];
  const searchForm = {
    addEventListener(event, callback) {
      formListeners[event] = callback;
    },
  };
  const search = {
    value: "",
    addEventListener: (event, callback) => {
      listeners[event] = callback;
    },
  };
  const makeSelect = (value) => ({
    value,
    listeners: {},
    addEventListener(event, callback) {
      this.listeners[event] = callback;
    },
    change() {
      this.listeners.change();
    },
    dispatchEvent() {
      this.listeners.change();
      return true;
    },
  });
  const categoryFilter = makeSelect("all");
  const typeFilter = makeSelect("all");
  const dateFilter = makeSelect("all");
  const folderLabels = {
    all: "All Files",
    treasurer_files: "Treasurer Files",
    secretary_files: "Secretary Files",
    legislative_files: "Legislative Files",
  };
  const folders = Object.keys(folderLabels).map((category) => ({
    dataset: { documentCategoryFilter: category },
    pressed: category === "all",
    listeners: {},
    querySelector(selector) {
      return selector === ".organization-document-folder__name"
        ? { textContent: folderLabels[category] }
        : null;
    },
    setAttribute(name, value) {
      if (name === "aria-pressed") this.pressed = value === "true";
    },
    addEventListener(event, callback) {
      this.listeners[event] = callback;
    },
    classList: {
      toggle(name, force) {
        this.owner.isSelected = name === "is-selected" && force;
      },
    },
  }));
  folders.forEach((folder) => {
    folder.classList.owner = folder;
    folder.click = () => folder.listeners.click();
  });
  const resetFilters = { addEventListener: (_event, callback) => { resetFilters.click = callback; } };
  const emptyState = { hidden: true, textContent: "" };
  const filesTitle = { textContent: "All Files" };
  const filesRegion = {
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
  const context = {
    Event: class Event {
      constructor(type) { this.type = type; }
    },
    clearTimeout() {},
    setTimeout(callback, delay) {
      searchTimers.push({ callback, delay });
      return searchTimers.length;
    },
    document: {
      addEventListener: (_event, callback) => callback(),
      querySelector: (selector) =>
        ({
          "[data-document-search-input]": search,
          "[data-document-search-form]": searchForm,
          "[data-local-search-filter=\"category\"]": categoryFilter,
          "[data-local-search-filter=\"type\"]": typeFilter,
          "[data-local-search-filter=\"date\"]": dateFilter,
          "[data-document-filter-reset]": resetFilters,
          "[data-document-search-empty]": emptyState,
          "[data-document-files-title]": filesTitle,
          "[data-document-files-region]": filesRegion,
        })[selector] || null,
      querySelectorAll: (selector) =>
        selector === ".organization-document-folder[data-document-category-filter]"
          ? folders
          : documents,
    },
  };
  vm.runInNewContext(script, context);
  assert.deepEqual(documents.map((item) => item.hidden), [false, false, false]);
  assert.equal(filesTitle.textContent, "All Files");
  assert.equal(filesRegion.attributes["aria-label"], "All Files");

  search.value = "budget";
  categoryFilter.value = "treasurer_files";
  categoryFilter.change();
  typeFilter.value = "spreadsheet";
  typeFilter.change();
  dateFilter.value = "7";
  dateFilter.change();
  assert.equal(filesTitle.textContent, "Treasurer Files");
  assert.equal(filesRegion.attributes["aria-label"], "Treasurer Files");
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, true, true],
  );
  assert.equal(emptyState.hidden, true);

  search.value = "meeting";
  listeners.input();
  assert.equal(searchTimers.at(-1).delay, 300);
  searchTimers.at(-1).callback();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, true],
  );
  assert.equal(
    emptyState.textContent,
    "No documents match the selected search and filters.",
  );
  typeFilter.value = "all";
  typeFilter.change();
  dateFilter.value = "all";
  dateFilter.change();
  folders.find((folder) => folder.dataset.documentCategoryFilter === "secretary_files").click();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, false, true],
  );
  assert.equal(categoryFilter.value, "secretary_files");
  assert.equal(filesTitle.textContent, "Secretary Files");
  assert.equal(filesRegion.attributes["aria-label"], "Secretary Files");
  assert.deepEqual(
    folders.filter((folder) => folder.pressed).map((folder) => folder.dataset.documentCategoryFilter),
    ["secretary_files"],
  );

  resetFilters.click();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, false, false],
  );
  assert.equal(categoryFilter.value, "all");
  assert.equal(typeFilter.value, "all");
  assert.equal(dateFilter.value, "all");
  assert.equal(search.value, "");
  assert.equal(filesTitle.textContent, "All Files");
  assert.equal(filesRegion.attributes["aria-label"], "All Files");
  assert.deepEqual(
    folders.filter((folder) => folder.pressed).map((folder) => folder.dataset.documentCategoryFilter),
    ["all"],
  );
});

test("document upload controls require both grants and expose all categories independent of position", async () => {
  for (const membershipRole of ["officer", "president", "member"]) {
    let nextError;
    requireDocumentView(
      {
        currentMembership: { membership_role: membershipRole },
        currentUser: { permissions: [] },
        currentOrganizationPermissions: [],
      },
      {},
      (error) => { nextError = error; },
    );
    assert.equal(nextError.status, 403);
  }
  let allowed = false;
  requireDocumentView(
    {
      currentMembership: { membership_role: "member" },
      currentUser: { permissions: ["organization.document_view"] },
      currentOrganizationPermissions: ["organization.document_view"],
    },
    {},
    (error) => { allowed = !error; },
  );
  assert.equal(allowed, true);

  const common = {
    organization: { id: 7, name: "College Council", organization_status: "active" },
    membership: { membership_role: "member", position_title: "Treasurer" },
    currentUser: { id: 40, roles: [], permissions: [] },
    activeNav: "workspace-documents",
    canManageBranding: false,
    canUploadDocuments: true,
    documentUploadCategories: getDocumentUploadCategories(),
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({ value, label })),
    maxFileBytes: 10485760,
    csrfToken: "test-token",
    documents: [],
  };
  const uploadHtml = await ejs.renderFile(
    path.join(root, "views", "organization", "documents.ejs"),
    common,
  );
  assert.match(uploadHtml, /data-open-organization-upload[\s\S]*?aria-controls="organization-document-upload"/);
  assert.match(uploadHtml, /<dialog[\s\S]*id="organization-document-upload"[\s\S]*data-organization-upload-dialog/);
  assert.match(uploadHtml, /action="\/organizations\/7\/documents"[\s\S]*enctype="multipart\/form-data"/);
  assert.match(uploadHtml, /data-organization-upload-file/);
  assert.match(uploadHtml, /data-organization-upload-filename/);
  assert.match(uploadHtml, /data-close-organization-upload/);
  assert.doesNotMatch(uploadHtml, /<details class="organization-document-upload"/);
  assert.match(uploadHtml, /name="category" required/);
  const uploadCategorySelect = uploadHtml.match(/<select id="document-category"[\s\S]*?<\/select>/)[0];
  for (const { value, label } of DOCUMENT_CATEGORIES) {
    assert.match(uploadCategorySelect, new RegExp(`<option value="${value}">${label}</option>`));
  }
  assert.match(uploadHtml, /Upload requires both View Documents and Upload Documents permissions/);
  assert.match(uploadHtml, /Choose any existing category/);
  assert.match(uploadHtml, /data-organization-upload-submit>Upload Document/);
  assert.doesNotMatch(uploadCategorySelect, /authorized-positions|positionTitle/i);

  const readOnlyHtml = await ejs.renderFile(
    path.join(root, "views", "organization", "documents.ejs"),
    {
      ...common,
      canUploadDocuments: false,
      documentUploadCategories: [],
      documents: [{
        id: 31,
        category: "secretary_files",
        original_filename: "minutes.pdf",
        mime_type: "application/pdf",
        file_size: 1024,
        visibility: "organization",
        uploader_name: "Secretary",
      }],
    },
  );
  assert.match(readOnlyHtml, /minutes\.pdf/);
  assert.match(readOnlyHtml, /Download/);
  assert.doesNotMatch(readOnlyHtml, /Upload Document|Upload file|Archive/);
});

test("documents page exposes every upload category to active members with both grants regardless of position", async (t) => {
  t.mock.method(pool, "execute", async () => [[]]);

  async function renderDocuments(positionTitle, membershipRole, permissions) {
    let rendered;
    let nextError;
    await showDocuments(
      {
        currentOrganization: { id: 7, name: "Test Organization" },
        currentMembership: { membership_role: membershipRole, position_title: positionTitle },
        currentUser: { id: 40, roles: [], permissions },
        currentOrganizationPermissions: permissions,
        originalUrl: "/organizations/7/documents",
      },
      {
        renderPage: (view, locals) => {
          rendered = { view, locals };
        },
      },
      (error) => {
        nextError = error;
      },
    );
    assert.equal(nextError, undefined);
    return rendered;
  }

  const permissions = ["organization.document_view", "organization.document_upload"];
  const activeMemberships = [
    ["Treasurer", "member"],
    ["Auditor", "officer"],
    ["President", "president"],
    [null, "member"],
  ];
  let financeOfficerPage;
  for (const [positionTitle, membershipRole] of activeMemberships) {
    const page = await renderDocuments(positionTitle, membershipRole, permissions);
    assert.equal(page.locals.canUploadDocuments, true);
    assert.ok(page.locals.extraScripts.includes('/js/organization-upload-modal.js'));
    assert.deepEqual(
      page.locals.documentUploadCategories.map(({ value }) => value),
      DOCUMENT_CATEGORIES.map(({ value }) => value),
    );
    if (positionTitle === "Treasurer") financeOfficerPage = page;
  }

  const uploadHtml = await ejs.renderFile(
    path.join(root, "views", "organization", "documents.ejs"),
    { ...financeOfficerPage.locals, csrfToken: "test-token" },
  );
  const uploadCategorySelect = uploadHtml.match(/<select id="document-category"[\s\S]*?<\/select>/)[0];
  for (const { value } of DOCUMENT_CATEGORIES) {
    assert.match(uploadCategorySelect, new RegExp(`<option value="${value}"`));
  }

  for (const grants of [
    ["organization.document_view"],
    ["organization.document_upload"],
  ]) {
    const page = await renderDocuments("Treasurer", "president", grants);
    assert.equal(page.locals.canUploadDocuments, false);
    assert.deepEqual(page.locals.documentUploadCategories, []);
  }
});

test("document and minutes upload actions open their associated modals and show upload feedback", async () => {
  function makeTarget() {
    const listeners = {};
    return {
      listeners,
      addEventListener(name, callback) {
        listeners[name] = callback;
      },
      dispatch(name, event = {}) {
        if (listeners[name]) listeners[name](event);
      },
    };
  }

  function makeUploadDialog(id, openOnLoad = false) {
    const dialog = Object.assign(makeTarget(), {
      id,
      open: false,
      dataset: { openOnLoad: String(openOnLoad) },
      showCount: 0,
      showModal() {
        this.open = true;
        this.showCount += 1;
      },
      close() {
        this.open = false;
      },
    });
    const triggerButtons = [];
    const filename = { textContent: 'No file selected.' };
    const fileInput = Object.assign(makeTarget(), { files: [] });
    const submitButton = { disabled: false, textContent: 'Upload' };
    const status = { textContent: '' };
    const form = Object.assign(makeTarget(), {
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = value;
      },
      querySelector(selector) {
        if (selector === '[data-organization-upload-submit]') return submitButton;
        if (selector === '[data-organization-upload-status]') return status;
        return null;
      },
    });
    const closeButton = makeTarget();
    dialog.querySelector = function (selector) {
      if (selector === '[data-organization-upload-form]') return form;
      if (selector === '[data-organization-upload-file]') return fileInput;
      if (selector === '[data-organization-upload-filename]') return filename;
      return null;
    };
    dialog.querySelectorAll = function (selector) {
      return selector === '[data-close-organization-upload]' ? [closeButton] : [];
    };
    return { dialog, triggerButtons, filename, fileInput, submitButton, status, form, closeButton };
  }

  function makeTrigger(control) {
    return Object.assign(makeTarget(), { control });
  }

  const documentDialog = makeUploadDialog('organization-document-upload');
  const minutesDialog = makeUploadDialog('organization-minutes-upload', true);
  const triggers = [
    makeTrigger(documentDialog.dialog.id),
    makeTrigger(minutesDialog.dialog.id),
    makeTrigger(minutesDialog.dialog.id),
  ];
  const dialogs = [documentDialog.dialog, minutesDialog.dialog];
  const document = Object.assign(makeTarget(), {
    querySelectorAll(selector) {
      if (selector === '[data-organization-upload-dialog]') return dialogs;
      const control = selector.match(/aria-controls="([^"]+)"/)?.[1];
      return triggers.filter((trigger) => trigger.control === control);
    },
  });
  const script = await fs.readFile(path.join(root, 'public', 'js', 'organization-upload-modal.js'), 'utf8');

  vm.runInNewContext(script, { document });
  document.dispatch('DOMContentLoaded');

  assert.equal(documentDialog.dialog.showCount, 0);
  assert.equal(minutesDialog.dialog.showCount, 1);
  triggers[0].dispatch('click');
  assert.equal(documentDialog.dialog.open, true);
  assert.equal(minutesDialog.dialog.open, true);

  documentDialog.fileInput.files = [{ name: 'budget.pdf' }];
  documentDialog.fileInput.dispatch('change');
  assert.equal(documentDialog.filename.textContent, 'budget.pdf');
  documentDialog.form.dispatch('submit');
  assert.equal(documentDialog.form.attributes['aria-busy'], 'true');
  assert.equal(documentDialog.submitButton.disabled, true);
  assert.equal(documentDialog.status.textContent, 'Uploading...');

  minutesDialog.closeButton.dispatch('click');
  assert.equal(minutesDialog.dialog.open, false);
  triggers[2].dispatch('click');
  assert.equal(minutesDialog.dialog.open, true);
  assert.equal(minutesDialog.dialog.showCount, 2);
});

test("non-member student can open and download a document but cross-organization access is denied", async (t) => {
  const config = loadConfig();
  const filename = `${randomUUID()}.pdf`;
  const filePath = path.join(config.documents.storagePath, filename);
  await fs.writeFile(filePath, "%PDF-1.7 public category file");
  t.after(() => fs.rm(filePath, { force: true }));
  const queries = [];
  t.mock.method(pool, "execute", async (sql, params = []) => {
    queries.push({ sql, params });
    if (
      sql.includes("FROM organization_documents d") &&
      sql.includes("WHERE d.id = ?")
    ) {
      if (Number(params[0]) !== 31 || Number(params[1]) !== 7) return [[]];
      return [
        [
          {
            id: 31,
            category: "treasurer_files",
            original_filename: "budget.pdf",
            stored_filename: filename,
            mime_type: "application/pdf",
            file_size: 30,
            description: "Public file",
            created_at: new Date("2026-10-20T08:00:00Z"),
            uploader_name: "Finance Officer",
          },
        ],
      ];
    }
    return [[]];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 99,
      accountStatus: "active",
      roles: ["student"],
      permissions: [],
    };
    req.session = {};
    res.renderPage = (view, locals) =>
      res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use("/student", studentRoutes);
  app.use((error, req, res, next) =>
    res.status(error.status || 500).json({ message: error.message }),
  );

  const openResponse = await request(app).get(
    "/student/organizations/7/documents/31",
  );
  assert.equal(openResponse.status, 200);
  assert.equal(openResponse.headers["content-type"], "application/pdf");
  assert.match(
    openResponse.headers["content-disposition"],
    /inline; filename="budget\.pdf"/,
  );
  assert.match(openResponse.body.toString(), /public category file/);

  const downloadResponse = await request(app).get(
    "/student/organizations/7/documents/31/download",
  );
  assert.equal(downloadResponse.status, 200);
  assert.match(
    downloadResponse.headers["content-disposition"],
    /attachment; filename="?budget\.pdf"?/,
  );

  const crossOrganizationResponse = await request(app).get(
    "/student/organizations/8/documents/31",
  );
  assert.equal(crossOrganizationResponse.status, 404);
  assert.equal(queries.length, 3);
  assert.deepEqual(queries[2].params, [31, 8]);
});

test("public file routes preview PDFs and images and download office files without changing bytes", async (t) => {
  const config = loadConfig();
  const files = [
    [".pdf", "application/pdf", Buffer.from("%PDF-1.7 preview")],
    [".png", "image/png", Buffer.from("89504e470d0a1a0a", "hex")],
    [".jpg", "image/jpeg", Buffer.from("ffd8ff", "hex")],
    [".doc", "application/msword", Buffer.from("d0cf11e0a1b11ae1", "hex")],
    [
      ".docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      Buffer.from("PK docx bytes"),
    ],
    [
      ".xls",
      "application/vnd.ms-excel",
      Buffer.from("d0cf11e0a1b11ae1", "hex"),
    ],
    [
      ".xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      Buffer.from("PK xlsx bytes"),
    ],
  ];
  const records = new Map();
  const diskPaths = [];
  t.after(async () => {
    await Promise.all(
      diskPaths.map((filePath) => fs.rm(filePath, { force: true })),
    );
  });
  for (const [index, [extension, mimeType, content]] of files.entries()) {
    const storedFilename = `${randomUUID()}${extension}`;
    const filePath = path.join(config.documents.storagePath, storedFilename);
    diskPaths.push(filePath);
    await fs.writeFile(filePath, content);
    records.set(index + 1, {
      id: index + 1,
      category: "treasurer_files",
      original_filename: `original${extension}`,
      stored_filename: storedFilename,
      mime_type: mimeType,
      file_size: content.length,
    });
  }

  t.mock.method(pool, "execute", async (sql, params = []) => {
    if (sql.includes("WHERE d.id = ?")) {
      if (Number(params[1]) !== 7) return [[]];
      const record = records.get(Number(params[0]));
      return [record ? [record] : []];
    }
    return [[]];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 99,
      accountStatus: "active",
      roles: ["student"],
      permissions: [],
    };
    req.session = {};
    res.renderPage = (view, locals) =>
      res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use("/student", studentRoutes);
  app.use((error, req, res, next) =>
    res.status(error.status || 500).json({ message: error.message }),
  );
  const rawBodyParser = (response, callback) => {
    const chunks = [];
    response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    response.on("end", () => callback(null, Buffer.concat(chunks)));
  };

  for (const [index, [, mimeType, content]] of files.entries()) {
    const documentId = index + 1;
    const previewResponse = await request(app)
      .get(`/student/organizations/7/documents/${documentId}`)
      .buffer(true)
      .parse(rawBodyParser);
    assert.equal(previewResponse.status, 200);
    assert.equal(previewResponse.headers["content-type"], mimeType);
    assert.deepEqual(previewResponse.body, content);
    assert.match(
      previewResponse.headers["content-disposition"],
      index < 3 ? /^inline;/ : /^attachment;/,
    );

    const downloadResponse = await request(app)
      .get(`/student/organizations/7/documents/${documentId}/download`)
      .buffer(true)
      .parse(rawBodyParser);
    assert.equal(downloadResponse.status, 200);
    assert.match(
      downloadResponse.headers["content-disposition"],
      /^attachment;/,
    );
    assert.deepEqual(downloadResponse.body, content);
  }
});

test("public document queries include only active-organization public categories", async (t) => {
  let listQuery;
  let getQuery;
  t.mock.method(pool, "execute", async (sql, params = []) => {
    if (sql.includes("WHERE d.id = ?")) {
      getQuery = { sql, params };
      return [[]];
    }
    listQuery = { sql, params };
    return [
      [
        {
          id: 31,
          category: "treasurer_files",
          original_filename: "budget.pdf",
        },
      ],
    ];
  });

  const documents = await listPublicOrganizationDocuments(7);

  assert.equal(documents[0].category, "treasurer_files");
  assert.deepEqual(listQuery.params, [7]);
  assert.match(listQuery.sql, /d\.updated_at/);
  assert.match(listQuery.sql, /o\.organization_status = 'active'/);
  assert.match(listQuery.sql, /d\.archived_at IS NULL/);
  assert.match(listQuery.sql, /d\.visibility = 'organization'/);
  assert.match(
    listQuery.sql,
    /d\.category IN \('treasurer_files', 'legislative_files', 'secretary_files'\)/,
  );

  assert.equal(await getPublicOrganizationDocument(7, 31), null);
  assert.deepEqual(getQuery.params, [31, 7]);
  assert.match(getQuery.sql, /d\.organization_id = \?/);
});

test("organization document open and download routes require explicit leadership visibility and organization scope", async (t) => {
  const config = loadConfig();
  const filename = `${randomUUID()}.pdf`;
  const filePath = path.join(config.documents.storagePath, filename);
  const content = Buffer.from("%PDF-1.7 private organization file");
  await fs.writeFile(filePath, content);
  t.after(() => fs.rm(filePath, { force: true }));

  const queries = [];
  t.mock.method(pool, "execute", async (sql, params = []) => {
    queries.push({ sql, params });
    if (sql.includes("FROM organization_documents")) {
      if (Number(params[0]) !== 45 || Number(params[1]) !== 7 || Number(params[2]) !== 1) return [[]];
      return [
        [
          {
            id: 45,
            original_filename: "financial-record.pdf",
            stored_filename: filename,
            mime_type: "application/pdf",
          },
        ],
      ];
    }
    return [[]];
  });

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 54,
      permissions: req.get("x-disable-document-view")
        ? []
        : req.get("x-disable-leadership-documents")
          ? ["organization.document_view"]
          : ["organization.document_view", "organization.document_leadership_view"],
    };
    req.currentOrganizationPermissions = req.currentUser.permissions;
    req.currentMembership = {
      membership_role: req.headers["x-membership-role"] || "officer",
    };
    res.renderPage = (view, locals) =>
      res.status(res.statusCode).json({ view, locals });
    next();
  });
  const addOrganizationContext = (req, res, next) => {
    req.currentOrganization = { id: Number(req.params.organizationId) };
    next();
  };
  app.get(
    "/organizations/:organizationId/documents/:documentId",
    addOrganizationContext,
    requireDocumentView,
    openDocument,
  );
  app.get(
    "/organizations/:organizationId/documents/:documentId/download",
    addOrganizationContext,
    requireDocumentView,
    downloadDocument,
  );
  app.use((error, req, res, next) =>
    res.status(error.status || 500).json({ message: error.message }),
  );

  const openResponse = await request(app).get("/organizations/7/documents/45");
  assert.equal(openResponse.status, 200);
  assert.equal(openResponse.headers["content-type"], "application/pdf");
  assert.match(openResponse.headers["content-disposition"], /^inline;/);
  assert.deepEqual(openResponse.body, content);

  const downloadResponse = await request(app).get(
    "/organizations/7/documents/45/download",
  );
  assert.equal(downloadResponse.status, 200);
  assert.match(downloadResponse.headers["content-disposition"], /^attachment;/);
  assert.deepEqual(downloadResponse.body, content);

  const queryCount = queries.length;
  const missingPermission = await request(app)
    .get("/organizations/7/documents/45")
    .set("x-disable-document-view", "true");
  assert.equal(missingPermission.status, 403);
  assert.equal(queries.length, queryCount);

  const unauthorized = await request(app)
    .get("/organizations/7/documents/45")
    .set("x-membership-role", "officer")
    .set("x-disable-leadership-documents", "true");
  assert.equal(unauthorized.status, 404);
  assert.equal(queries.length, queryCount + 1);

  const otherOrganization = await request(app).get(
    "/organizations/8/documents/45",
  );
  assert.equal(otherOrganization.status, 404);
  assert.deepEqual(queries.at(-1).params, [45, 8, 1]);
});

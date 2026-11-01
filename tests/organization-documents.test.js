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
  isDocumentUploadPositionAllowed,
  listPublicOrganizationDocuments,
  storeDocument,
} = require("../services/organization-workspace.service");
const {
  requireDocumentView,
  openDocument,
  downloadDocument,
} = require("../controllers/organization-workspace.controller");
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

function uploadConnection(positionTitle, calls) {
  return {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    execute: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.includes("FROM organization_members om")) {
        return [[{ position_title: positionTitle }]];
      }
      if (sql.startsWith("INSERT INTO organization_documents"))
        return [{ insertId: 31 }];
      if (sql.includes("INSERT INTO audit_logs")) return [{ affectedRows: 1 }];
      return [[]];
    },
  };
}

test("document categories expose uploads only to their designated recorded positions", () => {
  const categoryOptions = (positionTitle) =>
    getDocumentUploadCategories(positionTitle).map(
      ({ value, authorizedPositions }) => ({ value, authorizedPositions }),
    );

  assert.deepEqual(categoryOptions("Secretary"), [
    { value: "secretary_files", authorizedPositions: ["Secretary"] },
  ]);
  assert.deepEqual(categoryOptions("Executive Secretary"), [
    {
      value: "treasurer_files",
      authorizedPositions: ["Executive Secretary", "Chief Finance Officer"],
    },
  ]);
  assert.deepEqual(categoryOptions("Chief Finance Officer"), [
    {
      value: "treasurer_files",
      authorizedPositions: ["Executive Secretary", "Chief Finance Officer"],
    },
  ]);
  assert.deepEqual(categoryOptions("Vice President for Internal Affairs"), [
    {
      value: "legislative_files",
      authorizedPositions: ["VP for Internal Affairs"],
    },
  ]);
  assert.deepEqual(categoryOptions("VP for Internal Affairs"), [
    {
      value: "legislative_files",
      authorizedPositions: ["VP for Internal Affairs"],
    },
  ]);
  assert.deepEqual(categoryOptions("Treasurer"), []);
  assert.equal(
    isDocumentUploadPositionAllowed("Secretary", "treasurer_files"),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed("Treasurer", "secretary_files"),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed("Secretary", "legislative_files"),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed("Treasurer", "treasurer_files"),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed("Executive Secretary", "secretary_files"),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed(
      "Chief Finance Officer",
      "legislative_files",
    ),
    false,
  );
  assert.equal(
    isDocumentUploadPositionAllowed(
      "VP for Internal Affairs",
      "secretary_files",
    ),
    false,
  );
});

test("document uploads persist category as organization-visible and reject unauthorized positions", async (t) => {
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

  const allowedAssignments = [
    ["Executive Secretary", "treasurer_files"],
    ["Chief Finance Officer", "treasurer_files"],
    ["VP for Internal Affairs", "legislative_files"],
    ["Secretary", "secretary_files"],
  ];
  let currentPositionTitle = "";
  let currentCalls = [];
  t.mock.method(pool, "getConnection", async () =>
    uploadConnection(currentPositionTitle, currentCalls),
  );
  for (const [
    index,
    [positionTitle, category],
  ] of allowedAssignments.entries()) {
    const sourcePath = path.join(uploadDirectory, randomUUID());
    createdPaths.push(sourcePath);
    const pdf = Buffer.from("%PDF-1.7 test");
    await fs.writeFile(sourcePath, pdf);
    currentPositionTitle = positionTitle;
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
    assert.equal(insert.params[1], 40 + index);
    assert.equal(insert.params[6], category);
    assert.equal(insert.params[7], "Public category file");
    assert.match(
      insert.sql,
      /VALUES \(\?, \?, \?, \?, \?, \?, 'organization', \?, \?\)/,
    );
    storedPaths.push(path.join(config.documents.storagePath, insert.params[3]));
  }

  const deniedAssignments = [
    ["Secretary", "treasurer_files"],
    ["Treasurer", "secretary_files"],
    ["Secretary", "legislative_files"],
    ["Treasurer", "treasurer_files"],
    ["Executive Secretary", "secretary_files"],
    ["Chief Finance Officer", "legislative_files"],
    ["VP for Internal Affairs", "secretary_files"],
  ];
  for (const [positionTitle, category] of deniedAssignments) {
    const deniedPath = path.join(uploadDirectory, randomUUID());
    createdPaths.push(deniedPath);
    await fs.writeFile(deniedPath, "%PDF-1.7 denied");
    currentPositionTitle = positionTitle;
    currentCalls = [];
    await assert.rejects(
      storeDocument({
        organizationId: 7,
        actorId: 99,
        file: {
          path: deniedPath,
          originalname: "wrong-category.pdf",
          mimetype: "application/pdf",
          size: 16,
        },
        values: { category, positionTitle: "Secretary" },
      }),
      (error) => error.status === 403,
      `${positionTitle} should not upload to ${category}`,
    );
    assert.equal(
      currentCalls.some(({ sql }) =>
        sql.startsWith("INSERT INTO organization_documents"),
      ),
      false,
    );
  }
});

test("multipart document uploads enforce recorded positions and persist browseable category files", async (t) => {
  const config = loadConfig();
  const uploadDirectory = path.join(config.documents.storagePath, ".uploads");
  await fs.mkdir(uploadDirectory, { recursive: true });
  let currentPosition = "";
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
      if (sql.includes("FROM organization_members om"))
        return [[{ position_title: currentPosition }]];
      if (sql.startsWith("INSERT INTO organization_documents")) {
        const id = nextDocumentId++;
        insertedDocuments.set(id, {
          id,
          organization_id: params[0],
          uploaded_by: params[1],
          original_filename: params[2],
          stored_filename: params[3],
          mime_type: params[4],
          file_size: params[5],
          category: params[6],
          description: params[7],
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
      permissions: [],
    };
    req.currentOrganization = { id: 7, name: "Test Organization" };
    req.currentMembership = {
      membership_role: "officer",
      position_title: req.get("x-position-title") || currentPosition,
    };
    res.renderPage = (view, locals) =>
      res.status(res.statusCode).json({ view, locals });
    next();
  });
  app.use(csrfProtection);
  app.get("/token", (req, res) => res.json({ token: req.csrfToken() }));
  app.post("/organizations/:organizationId/documents", uploadDocument);
  app.use("/student", studentRoutes);
  app.use((error, req, res, next) =>
    res.status(error.status || 500).json({ message: error.message }),
  );

  const browser = request.agent(app);
  const {
    body: { token },
  } = await browser.get("/token");
  const authorizedUploads = [
    ["Executive Secretary", "treasurer_files"],
    ["VP for Internal Affairs", "legislative_files"],
    ["Secretary", "secretary_files"],
  ];
  for (const [positionTitle, category] of authorizedUploads) {
    currentPosition = positionTitle;
    const response = await browser
      .post("/organizations/7/documents")
      .set("x-position-title", positionTitle)
      .field("_csrf", token)
      .field("category", category)
      .attach("document", Buffer.from("%PDF-1.7 category upload"), {
        filename: `${category}.pdf`,
        contentType: "application/pdf",
      });
    assert.equal(
      response.status,
      302,
      `${positionTitle} should upload to ${category}`,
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

  currentPosition = "Treasurer";
  const beforeDeniedUploadCount = insertedDocuments.size;
  const deniedResponse = await browser
    .post("/organizations/7/documents")
    .set("x-position-title", "Treasurer")
    .field("_csrf", token)
    .field("category", "secretary_files")
    .field("positionTitle", "Secretary")
    .attach("document", Buffer.from("%PDF-1.7 spoofed position"), {
      filename: "spoofed.pdf",
      contentType: "application/pdf",
    });
  assert.equal(deniedResponse.status, 403);
  assert.equal(insertedDocuments.size, beforeDeniedUploadCount);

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
    const storedFilename = insert.params[3];
    assert.equal(storedFilename, `${storedFilename.slice(0, 36)}${extension}`);
    assert.ok(storedFilename.length > 36);
    assert.equal(insert.params[4], SUPPORTED_DOCUMENT_TYPES[extension]);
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

test("student organization page renders all three public categories and document actions", async () => {
  const file = path.join(root, "views", "student", "organization-detail.ejs");
  const category = DOCUMENT_CATEGORIES[0];
  const html = await ejs.renderFile(file, {
    pageTitle: "Organization",
    csrfToken: "test-csrf",
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({
      value,
      label,
    })),
    documents: [
      {
        id: 31,
        category: category.value,
        original_filename: "budget.pdf",
        mime_type: "application/pdf",
        file_size: 1024,
        uploader_name: "Finance Officer",
        created_at: new Date("2026-10-20T08:00:00Z"),
        description: "Approved financial file",
      },
    ],
    organization: {
      id: 7,
      organization_code: "SSC",
      name: "Supreme Student Council",
      description: "Student organization",
      membership_applications_open: 1,
      active_members_count: 12,
      user_membership_status: null,
      user_has_pending_app: null,
      organization_type: "supreme_student_council",
      upcomingEvents: [],
    },
  });

  assert.match(html, /Treasurer Files/);
  assert.match(html, /Legislative Files/);
  assert.match(html, /Secretary Files/);
  assert.match(html, /data-document-folder-root/);
  assert.match(html, /data-document-categories="[^"]*treasurer_files[^"]*"/);
  assert.match(html, /1 document/);
  assert.match(html, /data-folder-contents="treasurer_files"[^>]*hidden/);
  assert.match(html, /budget\.pdf/);
  assert.match(html, /Approved financial file/);
  assert.match(html, /\/student\/organizations\/7\/documents\/31">View/);
  assert.match(
    html,
    /\/student\/organizations\/7\/documents\/31\/download">Download/,
  );
  assert.doesNotMatch(html, /Upload file|Archive/);

  const folderScript = await fs.readFile(
    path.join(root, "public", "js", "student-organization-documents.js"),
    "utf8",
  );
  assert.match(folderScript, /organization-document-category-selected/);
  assert.match(folderScript, /data-back-to-folders/);
  const folderEntry = await fs.readFile(
    path.join(root, "client", "public-organization-documents.js"),
    "utf8",
  );
  assert.match(folderEntry, /trigger:\s*'hover'/);
  assert.match(folderEntry, /label:\s*'Organization Documents'/);
  assert.match(folderEntry, /mountFolderFloat/);
  assert.match(folderEntry, /organization-document-category-selected/);
  assert.match(folderEntry, /ResizeObserver/);
  assert.doesNotMatch(folderEntry, /from ['"]react|createRoot|<FolderFloat/);
  const folderComponent = await fs.readFile(
    path.join(root, "components", "FolderFloat.js"),
    "utf8",
  );
  assert.match(folderComponent, /Engine\.update/);
  const controller = await fs.readFile(
    path.join(root, "controllers", "organizations.controller.js"),
    "utf8",
  );
  assert.match(controller, /'\/js\/public-organization-documents\.css'/);
  assert.match(controller, /'\/js\/public-organization-documents\.js'/);
  const stylesheet = await fs.readFile(
    path.join(root, "public", "css", "organization.css"),
    "utf8",
  );
  assert.match(
    stylesheet,
    /\.organization-document-folder-float-root\s*\{[^}]*width:\s*100%;[^}]*min-height:\s*360px;/,
  );
  assert.match(
    stylesheet,
    /\.organization-document-folders\[hidden\]\s*\{[^}]*display:\s*none;/,
  );
  const floatStylesheet = await fs.readFile(
    path.join(root, "components", "FolderFloat.css"),
    "utf8",
  );
  assert.match(floatStylesheet, /\.folder-float__trigger/);
  assert.match(floatStylesheet, /\.folder-float__item/);
  assert.doesNotMatch(stylesheet, /\.organization-document-folder__trigger/);
});

test("organization document workspace supports cross-category search and category styling", async () => {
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
  const html = await ejs.renderFile(file, {
    organization: {
      id: 7,
      name: "Supreme Student Council",
      organization_code: "SSC",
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
    canManageDocuments: false,
    activeNav: "workspace-documents",
    maxFileBytes: 10485760,
  });

  assert.match(html, /data-document-search-input/);
  assert.match(
    html,
    /data-document-category-filter="all" aria-pressed="true">All Files/,
  );
  assert.match(
    html,
    /data-document-category-filter="treasurer_files" aria-pressed="false">Treasurer Files/,
  );
  assert.match(
    html,
    /data-document-category-filter="secretary_files" aria-pressed="false">Secretary Files/,
  );
  assert.match(
    html,
    /data-document-category-filter="legislative_files" aria-pressed="false">Legislative Files/,
  );
  assert.match(
    html,
    /Search across Treasurer Files, Secretary Files, and Legislative Files/,
  );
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
  assert.match(html, /document-category-card__icon/);
  assert.match(html, /Updated Oct 20, 2026/);
  assert.match(html, /document-category-badge--treasurer_files/);
  assert.match(html, /document-category-badge--secretary_files/);
  assert.match(html, /document-category-badge--legislative_files/);
  assert.match(html, /\/organizations\/7\/documents\/1">Open/);
  assert.match(html, /\/organizations\/7\/documents\/2\/download">Download/);
  assert.match(html, /data-document-search-empty hidden/);

  const stylesheet = await fs.readFile(
    path.join(root, "public", "css", "organization.css"),
    "utf8",
  );
  const cardStyles =
    stylesheet.match(/\.document-category-card\s*\{([^}]+)\}/)?.[1] || "";
  assert.doesNotMatch(cardStyles, /border-(?:inline-start|left|top|bottom):/);
  assert.match(cardStyles, /background: #fff/);
  assert.match(stylesheet, /--document-category-icon-bg: #edf7f0/);
  assert.match(stylesheet, /--document-category-icon-bg: #edf4fd/);
  assert.match(stylesheet, /--document-category-icon-bg: #f2edfa/);
});

test("organization document search and filter chips combine across all categories", async () => {
  const script = await fs.readFile(
    path.join(root, "public", "js", "organization-document-search.js"),
    "utf8",
  );
  const documents = [
    {
      dataset: {
        documentSearchText: "budget.xlsx annual budget",
        documentCategory: "treasurer_files",
      },
      hidden: false,
    },
    {
      dataset: {
        documentSearchText: "minutes.pdf council meeting minutes",
        documentCategory: "secretary_files",
      },
      hidden: false,
    },
    {
      dataset: {
        documentSearchText: "resolution.docx internal affairs resolution",
        documentCategory: "legislative_files",
      },
      hidden: false,
    },
  ];
  const listeners = {};
  const search = {
    value: "",
    addEventListener: (event, callback) => {
      listeners[event] = callback;
    },
  };
  const categoryFilters = [
    "all",
    "treasurer_files",
    "secretary_files",
    "legislative_files",
  ].map((category) => ({
    dataset: { documentCategoryFilter: category },
    pressed: category === "all",
    classes: new Set(category === "all" ? ["is-selected"] : []),
    listeners: {},
    getAttribute(name) {
      return name === "aria-pressed" ? String(this.pressed) : null;
    },
    setAttribute(name, value) {
      if (name === "aria-pressed") this.pressed = value === "true";
    },
    addEventListener(event, callback) {
      this.listeners[event] = callback;
    },
    classList: {
      toggle(name, force) {
        if (force)
          categoryFilters
            .find((filter) => filter === this.filter)
            ?.classes.add(name);
        else
          categoryFilters
            .find((filter) => filter === this.filter)
            ?.classes.delete(name);
      },
    },
  }));
  categoryFilters.forEach((filter) => {
    filter.classList.filter = filter;
    filter.click = () => filter.listeners.click();
  });
  const results = { textContent: "" };
  const emptyState = { hidden: true, textContent: "" };
  const context = {
    document: {
      addEventListener: (_event, callback) => callback(),
      querySelector: (selector) =>
        ({
          "[data-document-search-input]": search,
          "[data-document-search-results]": results,
          "[data-document-search-empty]": emptyState,
        })[selector] || null,
      querySelectorAll: (selector) =>
        selector === "[data-document-category-filter]"
          ? categoryFilters
          : documents,
    },
  };
  vm.runInNewContext(script, context);
  const selectCategory = (category) =>
    categoryFilters
      .find((filter) => filter.dataset.documentCategoryFilter === category)
      .click();

  search.value = "MINUTES";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, false, true],
  );
  assert.equal(results.textContent, "1 matching document");
  assert.equal(emptyState.hidden, true);

  selectCategory("treasurer_files");
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, true],
  );
  assert.equal(
    emptyState.textContent,
    "No documents match the selected category and search.",
  );

  search.value = "budget";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, true, true],
  );
  assert.equal(results.textContent, "1 matching document");

  selectCategory("secretary_files");
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, true],
  );
  assert.equal(results.textContent, "0 matching documents");
  assert.equal(
    emptyState.textContent,
    "No documents match the selected category and search.",
  );

  search.value = "";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, false, true],
  );
  assert.equal(results.textContent, "1 matching document");

  selectCategory("legislative_files");
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, false],
  );
  assert.equal(results.textContent, "1 matching document");

  selectCategory("all");
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, false, false],
  );
  assert.equal(results.textContent, "3 documents");

  search.value = "budget";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, true, true],
  );
  assert.equal(results.textContent, "1 matching document");

  search.value = "internal affairs";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, false],
  );
  assert.equal(results.textContent, "1 matching document");

  search.value = "not found";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [true, true, true],
  );
  assert.equal(results.textContent, "0 matching documents");
  assert.equal(emptyState.textContent, "No documents match your search.");
  assert.equal(emptyState.hidden, false);

  search.value = "";
  listeners.input();
  assert.deepEqual(
    documents.map((item) => item.hidden),
    [false, false, false],
  );
  assert.equal(results.textContent, "3 documents");
});

test("organization document access is officer-scoped and upload controls show only the assigned category", async () => {
  for (const membershipRole of [
    "officer",
    "president",
    "vice_president",
    "secretary",
    "treasurer",
  ]) {
    let nextError;
    requireDocumentView(
      {
        currentMembership: { membership_role: membershipRole },
        currentUser: { permissions: [] },
      },
      {},
      (error) => {
        nextError = error;
      },
    );
    assert.equal(
      nextError,
      undefined,
      `${membershipRole} should be able to view organization documents`,
    );
  }
  let memberError;
  requireDocumentView(
    {
      currentMembership: { membership_role: "member" },
      currentUser: { permissions: [] },
    },
    {},
    (error) => {
      memberError = error;
    },
  );
  assert.equal(memberError.status, 403);

  const common = {
    organization: {
      id: 7,
      name: "College Council",
      organization_code: "CSC",
      organization_status: "active",
    },
    membership: { membership_role: "officer" },
    currentUser: { id: 40, roles: [], permissions: [] },
    activeNav: "workspace-documents",
    canManageBranding: false,
    canManageDocuments: false,
    canUploadDocuments: true,
    documentCategories: DOCUMENT_CATEGORIES.map(({ value, label }) => ({
      value,
      label,
    })),
    maxFileBytes: 10485760,
    csrfToken: "test-token",
  };
  const uploadHtml = await ejs.renderFile(
    path.join(root, "views", "organization", "documents.ejs"),
    {
      ...common,
      documentUploadCategories: getDocumentUploadCategories("Secretary"),
      documents: [],
    },
  );
  assert.match(uploadHtml, /name="category"/);
  assert.match(uploadHtml, /value="secretary_files"[^>]*>Secretary Files/);
  const uploadCategorySelect =
    uploadHtml.match(/<select id="document-category"[\s\S]*?<\/select>/)?.[0] ||
    "";
  assert.doesNotMatch(
    uploadCategorySelect,
    /value="treasurer_files"|value="legislative_files"/,
  );
  assert.match(uploadHtml, /name="category" required/);
  assert.doesNotMatch(
    uploadHtml,
    /name="positionTitle"/,
    "No client-selected position field should be submitted",
  );
  assert.match(
    uploadHtml,
    /checked against your recorded organization position/,
  );
  for (const [positionTitle, allowedCategory] of [
    ["Executive Secretary", "treasurer_files"],
    ["Chief Finance Officer", "treasurer_files"],
    ["VP for Internal Affairs", "legislative_files"],
    ["Secretary", "secretary_files"],
  ]) {
    const positionHtml = await ejs.renderFile(
      path.join(root, "views", "organization", "documents.ejs"),
      {
        ...common,
        documentUploadCategories: getDocumentUploadCategories(positionTitle),
        documents: [],
      },
    );
    assert.match(positionHtml, new RegExp(`value="${allowedCategory}"`));
    const positionCategorySelect =
      positionHtml.match(
        /<select id="document-category"[\s\S]*?<\/select>/,
      )?.[0] || "";
    for (const category of [
      "treasurer_files",
      "legislative_files",
      "secretary_files",
    ]) {
      if (category !== allowedCategory) {
        assert.doesNotMatch(
          positionCategorySelect,
          new RegExp(`value="${category}"`),
        );
      }
    }
  }
  assert.match(uploadHtml, /id="document-authorized-positions"/);
  const uploadScript = await fs.readFile(
    path.join(root, "public", "js", "organization-document-upload.js"),
    "utf8",
  );
  assert.match(uploadScript, /dataset\.authorizedPositions/);
  assert.match(uploadScript, /positionsSelect\.append\(option\)/);
  const listeners = {};
  const positionOptions = [];
  const categorySelect = {
    selectedOptions: [],
    addEventListener: (eventName, listener) => {
      listeners[eventName] = listener;
    },
  };
  const positionsSelect = {
    replaceChildren: () => {
      positionOptions.length = 0;
    },
    append: (option) => positionOptions.push(option),
  };
  vm.runInNewContext(uploadScript, {
    document: {
      querySelector: (selector) =>
        selector === "#document-category" ? categorySelect : positionsSelect,
      createElement: () => ({}),
    },
  });
  for (const [category, authorizedPositions] of [
    ["treasurer_files", ["Executive Secretary", "Chief Finance Officer"]],
    ["legislative_files", ["VP for Internal Affairs"]],
    ["secretary_files", ["Secretary"]],
  ]) {
    categorySelect.selectedOptions = [
      {
        value: category,
        dataset: { authorizedPositions: JSON.stringify(authorizedPositions) },
      },
    ];
    listeners.change();
    assert.deepEqual(
      positionOptions.map(({ textContent }) => textContent),
      authorizedPositions,
    );
  }

  const readOnlyHtml = await ejs.renderFile(
    path.join(root, "views", "organization", "documents.ejs"),
    {
      ...common,
      canUploadDocuments: false,
      documentUploadCategories: [],
      documents: [
        {
          id: 31,
          category: "secretary_files",
          original_filename: "minutes.pdf",
          mime_type: "application/pdf",
          file_size: 1024,
          visibility: "organization",
          uploader_name: "Secretary",
        },
      ],
    },
  );
  assert.match(readOnlyHtml, /minutes\.pdf/);
  assert.match(readOnlyHtml, /Download/);
  assert.doesNotMatch(readOnlyHtml, /Upload file|Archive/);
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

test("organization document open and download routes enforce role and organization scope", async (t) => {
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
      if (Number(params[0]) !== 45 || Number(params[1]) !== 7) return [[]];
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
    req.currentUser = { id: 54, permissions: [] };
    req.currentMembership = {
      membership_role: req.headers["x-membership-role"] || "treasurer",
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
  const unauthorized = await request(app)
    .get("/organizations/7/documents/45")
    .set("x-membership-role", "member");
  assert.equal(unauthorized.status, 403);
  assert.equal(queries.length, queryCount);

  const otherOrganization = await request(app).get(
    "/organizations/8/documents/45",
  );
  assert.equal(otherOrganization.status, 404);
  assert.deepEqual(queries.at(-1).params, [45, 8, 0]);
});

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const ejs = require('ejs');
const vm = require('node:vm');
const express = require('express');
const request = require('supertest');
const { pool } = require('../config/database');
const directoryService = require('../services/organization-academic-year.service');
const organizationsController = require('../controllers/organizations.controller');
const { resolveProfilePhotoPath } = require('../utils/profile-photo');
const renderPage = require('../middleware/render-page');
const root = path.join(__dirname, '..');

test('System Admin can manage historical year positions through Admin routes without officer membership', async (t) => {
  const statements = [];
  const deletedPositionIds = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    statements.push({ sql, params });
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    if (sql.includes('FROM organizations ORDER BY name')) {
      return [[{ id: 7, name: 'Historical Council', logo_path: null, organization_status: 'active' }], []];
    }
    if (sql.includes('SELECT id, name, logo_path FROM organizations WHERE id')) {
      return [[{ id: 7, name: 'Historical Council', logo_path: null }], []];
    }
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
      return [[], []];
    }
    if (sql.includes('FROM organization_year_catalog oy') && sql.includes('AND oy.academic_year_id = ?')) {
      return [[{ id: 2025, name: '2024-2025', start_year: 2024, end_year: 2025, is_active: 0 }], []];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 2025, name: '2024-2025', start_year: 2024, end_year: 2025, is_active: 0 }], []];
    }
    if (sql.includes('FROM organization_year_positions p')) {
      return [[
        {
          id: 19,
          title: 'President',
          sort_order: 1,
          is_active: 0,
          assignment_id: 31,
          assigned_user_id: 42,
          assigned_first_name: 'Former',
          assigned_last_name: 'President',
          assigned_google_subject: null,
        },
        {
          id: 20,
          title: 'Unassigned Historical Position',
          sort_order: 2,
          is_active: 0,
          assignment_id: null,
          assigned_google_subject: null,
        },
      ], []];
    }
    if (sql.startsWith('SELECT u.id, u.first_name')) return [[]];
    if (sql.includes('SELECT id FROM organization_year_catalog')) return [[{ id: 71 }], []];
    if (sql.includes('SELECT id, sort_order FROM organization_year_positions')) {
      return [[{ id: 19, sort_order: 1 }], []];
    }
    if (sql.startsWith('UPDATE organization_year_positions')) return [{ affectedRows: 1 }, []];
    return [[]];
  });

  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 71 }], []];
      if (sql.includes('SELECT id, title FROM organization_year_positions')) {
        return [[{
          id: params[0],
          title: Number(params[0]) === 19 ? 'President Emeritus' : 'Unassigned Historical Position',
        }], []];
      }
      if (sql.includes('FROM organization_year_members') && sql.includes('position_id = ?')) {
        return Number(params[0]) === 19 ? [[{ id: 31 }], []] : [[]];
      }
      if (sql.startsWith('DELETE FROM organization_year_positions')) {
        deletedPositionIds.push(Number(params[0]));
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('SELECT id FROM organization_year_positions')) return [[{ id: 19 }], []];
      if (sql.startsWith('UPDATE organization_year_positions')) return [{ affectedRows: 1 }, []];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => {
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: [],
    };
    req.session = {};
    res.renderPage = (view, data) => res.status(200).json({ view, data });
    next();
  });
  app.use('/admin', require('../routes/admin.routes'));
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  const historicalPage = await request(app)
    .get('/admin/organizations/7/members?academicYearId=2025')
    .expect(200);
  assert.equal(historicalPage.body.view, 'admin/organization-members');
  assert.equal(historicalPage.body.data.academicYear.is_active, 0);
  assert.equal(historicalPage.body.data.positions[0].assignment_id, 31);
  const historicalYearQuery = statements.find(({ sql }) => (
    sql.includes('FROM organization_year_catalog oy')
    && sql.includes('AND oy.academic_year_id = ?')
  ));
  assert.deepEqual(historicalYearQuery.params, [7, 2025]);
  assert.doesNotMatch(historicalYearQuery.sql, /oy\.is_active\s*=\s*1/);

  await request(app)
    .post('/admin/organizations/7/academic-years/2025/positions/19')
    .type('form')
    .send({ title: 'President Emeritus', membershipRole: 'officer' })
    .expect(302)
    .expect('Location', '/admin/organizations/7/academic-years/2025');
  assert.ok(statements.some(({ sql, params }) => (
    sql.startsWith('UPDATE organization_year_positions')
    && params[0] === 'President Emeritus'
    && params[2] === 19
    && params[3] === 7
    && params[4] === 2025
  )));

  await request(app)
    .post('/admin/organizations/7/academic-years/2025/positions/19/delete')
    .expect(409)
    .expect({ success: false, message: 'This position has a member or officer assignment. Remove or reassign that assignment, or archive the position instead.' });
  assert.deepEqual(deletedPositionIds, []);

  await request(app)
    .post('/admin/organizations/7/academic-years/2025/positions/20/delete')
    .expect(200)
    .expect({ success: true, message: "Unassigned Historical Position was removed from this school year's positions." });
  assert.deepEqual(deletedPositionIds, [20]);
});

test('creating a school year copies prior position hierarchy without copying assignments', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id FROM organization_academic_years')) {
        return sql.includes('start_year = ?') ? [[]] : [[{ id: 10 }]];
      }
      if (sql.includes('INSERT INTO organization_academic_years')) {
        return [{ insertId: 22, affectedRows: 1 }];
      }
      if (sql.includes('INSERT INTO organization_year_catalog')) return [{ insertId: 1, affectedRows: 1 }];
      if (sql.includes('SELECT oy.academic_year_id')) return [[{ academic_year_id: 10, end_year: 2026 }]];
      if (sql.includes('INSERT INTO organization_year_positions')) return [{ affectedRows: 6 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  const result = await directoryService.createAcademicYear({
    organizationId: 7,
    startYear: '2026',
    endYear: '2027',
    previousAcademicYearId: 10,
    actorId: 5,
  });

  assert.deepEqual(result, { id: 22, organizationId: 7, name: '2026-2027', copiedPositionCount: 6 });
  const copy = statements.find((entry) => typeof entry === 'object' && entry.sql.includes('INSERT INTO organization_year_positions'));
  assert.match(copy.sql, /SELECT organization_id, \?, title, sort_order, 1/);
  assert.match(copy.sql, /WHERE organization_id = \? AND academic_year_id = \? AND is_active = 1/);
  assert.doesNotMatch(copy.sql, /organization_year_members/);
  assert.deepEqual(copy.params, [22, 7, 10]);
  assert.equal(statements.some((entry) => typeof entry === 'object' && /UPDATE organization_year_positions/.test(entry.sql)), false);
  assert.ok(statements.indexOf('COMMIT') < statements.indexOf('RELEASE'));
});

test('new school years use active organization template positions when no prior year is selected', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_academic_years')) return [[]];
      if (sql.includes('INSERT INTO organization_academic_years')) return [{ insertId: 22 }];
      if (sql.includes('INSERT INTO organization_year_catalog')) return [{ insertId: 31 }];
      if (sql.includes('FROM organization_position_templates')) return [{ affectedRows: 3 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  const result = await directoryService.createAcademicYear({
    organizationId: 7,
    startYear: '2027',
    endYear: '2028',
    actorId: 5,
  });

  const copy = statements.find((entry) => entry.sql.includes('FROM organization_position_templates'));
  assert.deepEqual(result, { id: 22, organizationId: 7, name: '2027-2028', copiedPositionCount: 3 });
  assert.match(copy.sql, /WHERE organization_id = \? AND is_active = 1/);
  assert.match(copy.sql, /ORDER BY sort_order, id/);
  assert.deepEqual(copy.params, [22, 7]);
  assert.equal(statements.some((entry) => entry.sql.includes('organization_year_members')), false);
});

test('duplicate organization academic years are rejected before creating positions or assignments', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id FROM organization_academic_years')) return [[{ id: 22 }]];
      if (sql.includes('SELECT id FROM organization_year_catalog')) return [[{ id: 31 }]];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await assert.rejects(
    directoryService.createAcademicYear({
      organizationId: 7,
      startYear: '2027',
      endYear: '2028',
      actorId: 5,
    }),
    { status: 409, message: 'That academic year already exists for this organization.' }
  );
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_academic_years')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_year_catalog')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('organization_year_positions')), false);
});

test('default template migration covers the configured councils and uses recorded positions for other organizations', async () => {
  const migration = await fs.readFile(
    path.join(__dirname, '..', 'database', 'migrations', '035_organization_position_templates.sql'),
    'utf8'
  );
  for (const organizationCode of ['SSC', 'CAS-CSC', 'CCS-SC', 'CEA-CSC', 'CHS-SC', 'CTDE-CSC', 'CTHBM-CSC']) {
    assert.ok(migration.includes(`'${organizationCode}'`), `template migration includes ${organizationCode}`);
  }
  assert.match(migration, /organization_year_positions/);
  assert.match(migration, /organization_members/);
  assert.match(migration, /organization_id.*title.*sort_order.*is_active/);
  assert.match(migration, /NOT EXISTS/);
  assert.doesNotMatch(migration, /INSERT INTO `organization_year_members`/);
});

test('academic-year display name and archive state are scoped to one organization', async (t) => {
  let statement;
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('SELECT id FROM organization_year_catalog')) return [[{ id: 1 }]];
    if (sql.includes('UPDATE organization_year_catalog')) statement = { sql, params };
    return [{ affectedRows: 1 }];
  });

  await directoryService.updateOrganizationAcademicYear({
    organizationId: 7,
    academicYearId: 12,
    displayName: '2026–2027',
    isActive: false,
    actorId: 5,
  });

  assert.match(statement.sql, /UPDATE organization_year_catalog/);
  assert.match(statement.sql, /WHERE organization_id = \? AND academic_year_id = \?/);
  assert.deepEqual(statement.params, ['2026–2027', 0, 5, 7, 12]);
});

test('organization position templates can be added, renamed, and reordered without touching yearly positions', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organizations')) return [[{ id: 7 }]];
    if (sql.includes('FROM organization_position_templates')) return [[{ id: 19, sort_order: 1 }]];
    if (sql.includes('INSERT INTO organization_position_templates')) return [{ insertId: 23 }];
    return [{ affectedRows: 1 }];
  });

  await directoryService.saveOrganizationPositionTemplate({
    organizationId: 7,
    title: 'President',
    sortOrder: 1,
    actorId: 5,
  });
  await directoryService.saveOrganizationPositionTemplate({
    organizationId: 7,
    templateId: 19,
    title: 'Executive President',
    sortOrder: 2,
    actorId: 5,
  });
  await directoryService.setOrganizationPositionTemplateActive({
    organizationId: 7,
    templateId: 19,
    isActive: false,
    actorId: 5,
  });

  assert.ok(statements.some((entry) => entry.sql.includes('INSERT INTO organization_position_templates')));
  assert.ok(statements.some((entry) => entry.sql.includes('UPDATE organization_position_templates') && entry.params[0] === 'Executive President'));
  assert.ok(statements.some((entry) => entry.sql.includes('UPDATE organization_position_templates SET is_active = ?')));
  assert.equal(statements.some((entry) => entry.sql.includes('organization_year_positions')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('organization_year_members')), false);
});

test('new template positions append automatically and template reorder stays independent of yearly positions', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id FROM organization_position_templates')) {
        return [[{ id: 21 }, { id: 22 }, { id: 23 }]];
      }
      if (sql.includes('COALESCE(MAX(sort_order)')) return [[{ next_order: 4 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organizations')) return [[{ id: 7 }]];
    if (sql.includes('COALESCE(MAX(sort_order)')) return [[{ next_order: 4 }]];
    return [{ affectedRows: 1 }];
  });

  await directoryService.saveOrganizationPositionTemplate({
    organizationId: 7,
    title: 'Secretary',
    actorId: 5,
  });
  await directoryService.reorderOrganizationPositionTemplates({
    organizationId: 7,
    templateIds: [23, 21, 22],
    actorId: 5,
  });

  const insert = statements.find((entry) => entry.sql?.includes('INSERT INTO organization_position_templates'));
  assert.deepEqual(insert.params, [7, 'Secretary', 4]);
  const updates = statements.filter((entry) => entry.sql?.includes('UPDATE organization_position_templates SET sort_order'));
  assert.deepEqual(updates.map((entry) => entry.params), [
    [1, 23, 7],
    [2, 21, 7],
    [3, 22, 7],
  ]);
  assert.ok(updates.every((entry) => /WHERE id = \? AND organization_id = \?/.test(entry.sql)));
  assert.ok(statements.includes('COMMIT'));
  assert.equal(statements.includes('ROLLBACK'), false);
  assert.equal(statements.some((entry) => entry.sql?.includes('organization_year_positions')), false);
  assert.equal(statements.some((entry) => entry.sql?.includes('organization_year_members')), false);
});

test('deleting a template removes only that default and compacts remaining template order', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id, title FROM organization_position_templates')) {
        return [[{ id: 22, title: 'Secretary' }]];
      }
      if (sql.includes('SELECT id FROM organization_position_templates')) return [[{ id: 21 }, { id: 23 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const result = await directoryService.deleteOrganizationPositionTemplate({
    organizationId: 7,
    templateId: 22,
    actorId: 5,
  });
  const deletion = statements.find((entry) => entry.sql?.startsWith('DELETE FROM organization_position_templates'));
  const orderUpdates = statements.filter((entry) => entry.sql?.includes('UPDATE organization_position_templates SET sort_order'));
  assert.deepEqual(result, { title: 'Secretary' });
  assert.deepEqual(deletion.params, [22, 7]);
  assert.deepEqual(orderUpdates.map((entry) => entry.params), [[1, 21, 7], [2, 23, 7]]);
  assert.ok(statements.includes('COMMIT'));
  assert.equal(statements.includes('ROLLBACK'), false);
  assert.equal(statements.some((entry) => entry.sql?.includes('organization_year_positions')), false);
  assert.equal(statements.some((entry) => entry.sql?.includes('organization_year_members')), false);
});

test('position creation, renaming, and reordering are scoped to the selected organization and year', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
    if (sql.includes('SELECT id, sort_order FROM organization_year_positions')) {
      return [[{ id: 19, sort_order: 2 }]];
    }
    if (sql.includes('INSERT INTO organization_year_positions')) return [{ insertId: 19, affectedRows: 1 }];
    if (sql.includes('UPDATE organization_year_positions')) return [{ affectedRows: 1 }];
    return [[]];
  });
  await directoryService.saveOrganizationYearPosition({
    organizationId: 7,
    academicYearId: 12,
    title: 'Vice President',
    sortOrder: '2',
    actorId: 5,
  });
  await directoryService.saveOrganizationYearPosition({
    organizationId: 7,
    academicYearId: 12,
    positionId: 19,
    title: 'Executive Vice President',
    actorId: 5,
  });

  const insert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_positions'));
  assert.deepEqual(insert.params, [7, 12, 'Vice President', 2]);
  const update = statements.find((entry) => entry.sql.includes('UPDATE organization_year_positions'));
  assert.match(update.sql, /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.deepEqual(update.params, ['Executive Vice President', 2, 19, 7, 12]);
});

test('new positions without a manual order are appended without membership-role data', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
    if (sql.includes('COALESCE(MAX(sort_order)')) return [[{ next_order: 4 }]];
    if (sql.includes('INSERT INTO organization_year_positions')) return [{ insertId: 22 }];
    return [{ affectedRows: 1 }];
  });
  await directoryService.saveOrganizationYearPosition({
    organizationId: 7,
    academicYearId: 12,
    title: 'Secretary',
    actorId: 5,
  });
  const insert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_positions'));
  assert.deepEqual(insert.params, [7, 12, 'Secretary', 4]);
});

test('position reordering persists the exact organization-year order atomically', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id FROM organization_year_positions')) {
        return [[{ id: 19 }, { id: 20 }, { id: 21 }]];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  await directoryService.reorderOrganizationYearPositions({
    organizationId: 7,
    academicYearId: 12,
    positionIds: [21, 19, 20],
    actorId: 5,
  });

  const updates = statements.filter((entry) => typeof entry === 'object' && entry.sql.includes('UPDATE organization_year_positions'));
  assert.deepEqual(updates.map((entry) => entry.params), [
    [1, 21, 7, 12],
    [2, 19, 7, 12],
    [3, 20, 7, 12],
  ]);
  assert.ok(updates.every((entry) => /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/.test(entry.sql)));
  assert.ok(statements.indexOf('COMMIT') < statements.indexOf('RELEASE'));
  assert.equal(statements.includes('ROLLBACK'), false);
});

test('position reordering rejects stale or cross-year position sets without persisting partial updates', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql) {
      statements.push(sql);
      if (sql.includes('organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id FROM organization_year_positions')) return [[{ id: 19 }, { id: 20 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  await assert.rejects(
    directoryService.reorderOrganizationYearPositions({
      organizationId: 7,
      academicYearId: 12,
      positionIds: [19, 99],
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError && error.status === 409
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.includes('COMMIT'), false);
  assert.equal(statements.some((sql) => typeof sql === 'string' && sql.includes('UPDATE organization_year_positions')), false);
});

test('yearly position deletion refuses assigned positions and keeps their records intact', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id, title FROM organization_year_positions')) {
        return [[{ id: 19, title: 'President' }]];
      }
      if (sql.includes('FROM organization_year_members')) return [[{ id: 33 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  await assert.rejects(
    directoryService.deleteOrganizationYearPosition({
      organizationId: 7,
      academicYearId: 12,
      positionId: 19,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /assignment/.test(error.message)
      && /archive/.test(error.message)
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.includes('COMMIT'), false);
  assert.equal(statements.some((entry) => entry.sql?.startsWith('DELETE FROM organization_year_positions')), false);
  assert.equal(statements.some((entry) => entry.sql?.includes('UPDATE organization_year_positions')), false);
});

test('deleting an unassigned yearly position compacts only its organization-year order', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id, title FROM organization_year_positions')) {
        return [[{ id: 19, title: 'Secretary' }]];
      }
      if (sql.includes('FROM organization_year_members')) return [[]];
      if (sql.includes('SELECT id FROM organization_year_positions')) return [[{ id: 20 }, { id: 21 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const result = await directoryService.deleteOrganizationYearPosition({
    organizationId: 7,
    academicYearId: 12,
    positionId: 19,
    actorId: 5,
  });
  const deletion = statements.find((entry) => entry.sql?.startsWith('DELETE FROM organization_year_positions'));
  const orderUpdates = statements.filter((entry) => entry.sql?.startsWith('UPDATE organization_year_positions SET sort_order'));
  assert.deepEqual(result, { title: 'Secretary' });
  assert.deepEqual(deletion.params, [19, 7, 12]);
  assert.deepEqual(orderUpdates.map((entry) => entry.params), [[1, 20, 7, 12], [2, 21, 7, 12]]);
  assert.ok(statements.includes('COMMIT'));
  assert.equal(statements.includes('ROLLBACK'), false);
});

test('position names remain unique within an organization and academic year', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
    if (sql.includes('SELECT id FROM organization_year_positions')) return [[{ id: 19 }]];
    throw Object.assign(new Error('duplicate position title'), { code: 'ER_DUP_ENTRY'     });
  });
  await assert.rejects(
    directoryService.saveOrganizationYearPosition({
      organizationId: 7,
      academicYearId: 12,
      title: 'President',
      sortOrder: 1,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /position name already exists/.test(error.message)
  );
});

test('deleting an unused academic year removes only its organization scope and unreferenced year record', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 0 }]];
      }
      if (sql.includes('FROM organization_year_positions') || sql.includes('FROM organization_year_members')) return [[]];
      if (sql.includes('FROM organization_year_catalog') && !sql.includes('INNER JOIN')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const result = await directoryService.deleteOrganizationAcademicYear({
    organizationId: 7,
    academicYearId: 12,
    actorId: 5,
  });

  assert.deepEqual(result, {
    organizationId: 7,
    academicYearId: 12,
    name: '2024-2025',
    deletedSharedYear: true,
  });
  const deletions = statements.filter((entry) => typeof entry === 'object' && entry.sql.startsWith('DELETE FROM'));
  assert.equal(deletions.length, 2);
  assert.deepEqual(deletions.map((entry) => entry.params), [[71, 7, 12], [12]]);
  assert.match(deletions[0].sql, /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.match(deletions[1].sql, /DELETE FROM organization_academic_years WHERE id = \?/);
  assert.equal(statements.some((entry) => /organization_position_templates|event_proposals|DELETE FROM events/.test(entry.sql)), false);
  assert.ok(statements.includes('COMMIT'));
});

test('academic-year deletion refuses to delete an active year', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { statements.push('ROLLBACK'); },
    release() {},
    async execute(sql) {
      statements.push(sql);
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 1 }]];
      }
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await assert.rejects(
    directoryService.deleteOrganizationAcademicYear({
      organizationId: 7,
      academicYearId: 12,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /2024-2025 is active and cannot be deleted/.test(error.message)
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.some((sql) => sql.startsWith('DELETE FROM')), false);
});

test('academic-year deletion refuses years with position definitions or assignments', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { statements.push('ROLLBACK'); },
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 0 }]];
      }
      if (sql.includes('FROM organization_year_positions') && sql.includes('organization_id = ?')) {
        return [[{ id: 9 }]];
      }
      if (sql.includes('FROM organization_year_members')) return [[{ id: 31 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  await assert.rejects(
    directoryService.deleteOrganizationAcademicYear({
      organizationId: 7,
      academicYearId: 12,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /1 position definition and 1 member assignment/.test(error.message)
      && /Archive it/.test(error.message)
  );
  assert.equal(statements.includes('ROLLBACK'), true);
  assert.equal(statements.some((entry) => typeof entry === 'object' && entry.sql.startsWith('DELETE FROM')), false);
});

test('academic-year deletion refuses to discard historical officer assignment snapshots', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { statements.push('ROLLBACK'); },
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 0 }]];
      }
      if (sql.includes('FROM organization_year_positions') || sql.includes('FROM organization_year_members')) return [[]];
      if (sql.includes('FROM organization_year_member_assignment_history')) return [[{ id: 90 }]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await assert.rejects(
    directoryService.deleteOrganizationAcademicYear({
      organizationId: 7,
      academicYearId: 12,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /historical officer assignment records/.test(error.message)
      && /Archive it/.test(error.message)
  );
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.some((entry) => typeof entry === 'object' && entry.sql.startsWith('DELETE FROM')), false);
});

test('deleting one organization scope preserves a shared academic year used by another organization', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 0 }]];
      }
      if (sql.includes('FROM organization_year_catalog') && !sql.includes('INNER JOIN')) return [[{ id: 88 }]];
      if (sql.includes('FROM organization_year_positions') || sql.includes('FROM organization_year_members')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const result = await directoryService.deleteOrganizationAcademicYear({
    organizationId: 7,
    academicYearId: 12,
    actorId: 5,
  });
  const deletions = statements.filter((entry) => typeof entry === 'object' && entry.sql.startsWith('DELETE FROM'));
  assert.equal(result.deletedSharedYear, false);
  assert.equal(deletions.length, 1);
  assert.match(deletions[0].sql, /DELETE FROM organization_year_catalog/);
  assert.deepEqual(deletions[0].params, [71, 7, 12]);
});

test('archiving a position retains its historical member assignments', async (t) => {
  let statement;
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
    if (sql.includes('SELECT id FROM organization_year_positions')) return [[{ id: 19 }]];
    if (sql.includes('UPDATE organization_year_positions')) statement = { sql, params };
    return [{ affectedRows: 1 }];
  });
  await directoryService.setOrganizationYearPositionActive({
    organizationId: 7,
    academicYearId: 12,
    positionId: 19,
    isActive: false,
    actorId: 5,
  });

  assert.match(statement.sql, /UPDATE organization_year_positions SET is_active = \?/);
  assert.match(statement.sql, /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.doesNotMatch(statement.sql, /DELETE|organization_year_members/);
  assert.deepEqual(statement.params, [0, 19, 7, 12]);
});

test('public directory query is scoped to one organization and year and follows saved position order', async (t) => {
  let query;
  t.mock.method(pool, 'execute', async (sql, params) => {
    query = { sql, params };
    return [[
      {
        id: 1,
        first_name: 'Alex',
        last_name: 'Adams',
        position_title: 'President',
        sort_order: 1,
        profile_photo_path: '429f2248-8507-4d14-a19f-cf6e66399a8f.png',
        google_subject: 'linked-google-subject',
        google_profile_photo_url: 'https://lh3.googleusercontent.com/alex',
      },
    ]];
  });

  const members = await directoryService.getPublicOrganizationYearMembers(7, 12);
  assert.deepEqual(members.map((member) => member.position_title), ['President']);
  assert.equal(members[0].profile_photo_path, '429f2248-8507-4d14-a19f-cf6e66399a8f.png');
  assert.equal(members[0].google_profile_photo_url, 'https://lh3.googleusercontent.com/alex');
  assert.deepEqual(query.params, [7, 12]);
  assert.match(query.sql, /u\.profile_photo_path/);
  assert.doesNotMatch(query.sql, /m\.profile_image_path/);
  assert.match(query.sql, /m\.organization_id = \? AND m\.academic_year_id = \? AND m\.is_listed = 1/);
  assert.match(query.sql, /m\.position_id IS NOT NULL/);
  assert.match(query.sql, /p\.is_active = 1/);
  assert.match(query.sql, /p\.title IS NOT NULL/);
  assert.match(query.sql, /LOWER\(u\.last_name\), LOWER\(u\.first_name\), u\.id, m\.id/);
  assert.match(query.sql, /u\.account_status = 'active'/);
  assert.doesNotMatch(query.sql, /u\.email|password_hash|student_id/);
});

test('Engineering ethics officer appears only in its historical 2026-2027 roster', async (t) => {
  const accountEmail = 'council.engineering.and.chief.ethical.standards.officer@my.cspc.edu.ph';
  t.mock.method(pool, 'execute', async (sql, params) => {
    assert.match(sql, /m\.position_id IS NOT NULL/);
    assert.match(sql, /p\.is_active = 1/);
    assert.equal(params[0], 7);
    assert.ok([2026, 2027].includes(Number(params[1])));

    if (Number(params[1]) === 2026) {
      return [[{
        id: 40,
        first_name: 'Demo',
        last_name: 'Chief Ethical Standards Officer',
        position_title: 'Chief Ethical Standards Officer',
        position_id: 40,
        position_is_active: 1,
        google_subject: null,
        google_profile_photo_url: null,
      }]];
    }
    return [[]];
  });

  const historical = await directoryService.getPublicOrganizationYearMembers(7, 2026);
  const current = await directoryService.getPublicOrganizationYearMembers(7, 2027);

  assert.equal(historical.length, 1);
  assert.equal(historical[0].position_title, 'Chief Ethical Standards Officer');
  assert.equal(historical[0].first_name, 'Demo');
  assert.equal(historical[0].id, 40);
  assert.equal(current.length, 0);
  assert.doesNotMatch(accountEmail, /@example\.com/);
});

test('public profile templates contain no separate Members roster or active-member count', async () => {
  const directoryHtml = await ejs.renderFile(
    path.join(root, 'views/student/organization-members.ejs'),
    {
      organization: {
        id: 7,
        name: 'College of Engineering and Architecture – College Student Council',
      },
      academicYears: [
        { id: 2027, name: '2027-2028' },
        { id: 2026, name: '2026-2027' },
      ],
      selectedAcademicYear: { id: 2027, name: '2027-2028' },
      members: [],
      csrfToken: 'test-token',
    }
  );
  assert.match(directoryHtml, /Officers/);
  assert.doesNotMatch(directoryHtml, />Members?</i);
  assert.doesNotMatch(directoryHtml, /regular members/i);
  assert.doesNotMatch(directoryHtml, /active members/i);

  const detailHtml = await ejs.renderFile(
    path.join(root, 'views/student/organization-detail.ejs'),
    {
      organization: {
        id: 7,
        name: 'College of Engineering and Architecture – College Student Council',
        description: 'Engineering council',
        join_eligibility: 'all_students',
        membership_applications_open: 1,
        active_members_count: 12,
        upcomingEvents: [],
      },
      documents: [],
      documentCategories: [],
      isFollowingOrganization: false,
      canManageBranding: false,
      canAccessOrganizationWorkspace: false,
      organizationPermissions: [],
      locals: {},
      csrfToken: 'test-token',
    }
  );
  assert.doesNotMatch(detailHtml, /active members/i);
  assert.doesNotMatch(detailHtml, /directory-members-heading/i);
  assert.doesNotMatch(detailHtml, />Members?</i);
});

test('year directory candidates include active students and active members of the selected organization', async (t) => {
  const statements = [];
  t.mock.method(pool, 'execute', async (sql, params) => {
    statements.push({ sql, params });
    if (sql.includes('FROM organizations WHERE id = ?')) return [[{ id: 7, name: 'CAS Council' }]];
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2026-2027', start_year: 2026, end_year: 2027, is_active: 1 }]];
    }
    if (sql.includes('FROM organization_year_positions p')) return [[]];
    if (sql.startsWith('SELECT u.id, u.first_name')) {
      return [[{ id: 42, first_name: 'Alex', middle_name: null, last_name: 'Adams' }]];
    }
    return [[]];
  });

  const result = await directoryService.getOrganizationYearAdminData(7, 12);
  const candidateQuery = statements.find((entry) => entry.sql.startsWith('SELECT u.id, u.first_name'));

  assert.deepEqual(result.candidates.map((candidate) => candidate.id), [42]);
  assert.deepEqual(candidateQuery.params, [7]);
  assert.match(candidateQuery.sql, /r\.name = 'student'/);
  assert.match(candidateQuery.sql, /om\.organization_id = \?/);
  assert.match(candidateQuery.sql, /om\.membership_status = 'active'/);
});

test('active-year officer assignment creates an active organization membership for an eligible student', async (t) => {
  const statements = [];
  let membershipCreated = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1, is_active: 1 }]];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [membershipCreated ? [{ id: 71, membership_status: 'active' }] : []];
      }
      if (sql.includes('user_roles')) return [[{ id: 42 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9, title: 'President' }]];
      if (sql.includes('INSERT INTO organization_members')) {
        membershipCreated = true;
        return [{ insertId: 71, affectedRows: 1 }];
      }
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }]];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }]];
      if (sql.startsWith('INSERT IGNORE INTO user_roles')) return [{ affectedRows: 1 }];
      if (sql.includes('INSERT INTO organization_year_members')) return [{ insertId: 31, affectedRows: 1 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    userId: 42,
    positionId: 9,
    actorId: 5,
  });

  const insert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_members'));
  assert.deepEqual(insert.params, [7, 12, 42, 9, 5, 5]);
  const membershipInsert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_members'));
  assert.deepEqual(membershipInsert.params, [7, 42]);
  assert.equal(membershipCreated, true);
  const eligibilityCheck = statements.find((entry) => entry.sql.includes('FROM users u'));
  assert.deepEqual(eligibilityCheck.params, [42, 7]);
  assert.match(eligibilityCheck.sql, /r\.name = 'student'/);
  assert.match(eligibilityCheck.sql, /om\.organization_id = \?/);
  assert.match(eligibilityCheck.sql, /om\.membership_status = 'active'/);
  assert.ok(statements.some((entry) => entry.sql.startsWith('INSERT IGNORE INTO user_roles')));
});

test('historical-year officer assignments do not create active organization memberships', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1, is_active: 0 }]];
      if (sql.includes('FROM users u')) return [[{ id: 42 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9, title: 'President' }]];
      if (sql.includes('INSERT INTO organization_year_members')) return [{ insertId: 31, affectedRows: 1 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    userId: 42,
    positionId: 9,
    actorId: 5,
  });

  assert.ok(statements.some((entry) => entry.sql.includes('INSERT INTO organization_year_members')));
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_members')), false);
});

test('active-year officer assignment rejects an existing non-active organization membership', async (t) => {
  const statements = [];
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { rolledBack = true; },
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1, is_active: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 42 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9, title: 'President' }]];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [[{ id: 71, membership_status: 'inactive' }]];
      }
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    directoryService.saveOrganizationYearMember({
      organizationId: 7,
      academicYearId: 12,
      userId: 42,
      positionId: 9,
      actorId: 5,
    }),
    /non-active organization membership/
  );
  assert.equal(rolledBack, true);
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_members')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_year_members')), false);
});

test('yearly assignments accept an active same-organization member without the student role', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1, is_active: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 42 }]];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [[{ id: 71, membership_status: 'active' }]];
      }
      if (sql.includes('SELECT id, user_id, profile_image_path')) return [[]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9, title: 'President' }]];
      if (sql.includes('SELECT id FROM organization_year_members') && sql.includes('position_id')) return [[]];
      if (sql.includes('INSERT INTO organization_year_members')) return [{ insertId: 31, affectedRows: 1 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    userId: 42,
    positionId: 9,
    actorId: 5,
  });

  const eligibilityCheck = statements.find((entry) => entry.sql.includes('FROM users u'));
  assert.deepEqual(eligibilityCheck.params, [42, 7]);
  assert.match(eligibilityCheck.sql, /om\.organization_id = \?/);
  assert.match(eligibilityCheck.sql, /om\.membership_status = 'active'/);
  assert.ok(statements.some((entry) => entry.sql.includes('INSERT INTO organization_year_members')));
});

test('yearly assignments reject arbitrary accounts and members of another organization on the server', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('user_roles')) return [[]];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    directoryService.saveOrganizationYearMember({
      organizationId: 7,
      academicYearId: 12,
      userId: '999',
      positionId: 9,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 403
      && /active student or organization member account/.test(error.message)
  );
  assert.ok(statements.some((entry) => typeof entry === 'object' && entry.sql.includes('user_roles')));
  assert.ok(statements.includes('ROLLBACK'));
  assert.equal(statements.some((entry) => typeof entry === 'object' && /INSERT INTO organization_year_members|UPDATE organization_year_members/.test(entry.sql)), false);
  await assert.rejects(
    directoryService.saveOrganizationYearMember({
      organizationId: 7,
      academicYearId: 12,
      userId: 'Alex Adams',
      positionId: 9,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 400
      && /assignment details are invalid/.test(error.message)
  );
});

test('yearly assignments reject a second student for an occupied single-seat position', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('BEGIN'); },
    async commit() { statements.push('COMMIT'); },
    async rollback() { statements.push('ROLLBACK'); },
    release() { statements.push('RELEASE'); },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('user_roles')) return [[{ id: 43 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9 }]];
      if (sql.includes('FROM organization_year_members') && /position_id = \?/.test(sql)) {
        return [[{ id: 31 }]];
      }
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    directoryService.saveOrganizationYearMember({
      organizationId: 7,
      academicYearId: 12,
      userId: 43,
      positionId: 9,
      actorId: 5,
    }),
    (error) => error instanceof directoryService.DirectoryError
      && error.status === 409
      && /already has an assigned student/.test(error.message)
  );

  const occupiedCheck = statements.find((entry) => (
    typeof entry === 'object'
    && entry.sql.includes('FROM organization_year_members')
    && /position_id = \?/.test(entry.sql)
  ));
  assert.deepEqual(occupiedCheck.params, [7, 12, 9]);
  assert.match(occupiedCheck.sql, /LIMIT 1 FOR UPDATE/);
  assert.equal(statements.some((entry) => typeof entry === 'object' && /INSERT INTO organization_year_members/.test(entry.sql)), false);
  assert.ok(statements.includes('ROLLBACK'));
  assert.ok(statements.includes('RELEASE'));
});

test('reassigning a historical directory entry to a position retains its organization-year scope', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('user_roles')) return [[{ id: 43 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9 }]];
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: 8,
          position_title: 'President',
          member_name: 'Former President',
          profile_image_path: '/uploads/organizations/old-photo.png',
        }]];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  const auditStatements = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    auditStatements.push({ sql, params });
    return [[]];
  });

  const result = await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    assignmentId: 31,
    userId: 43,
    positionId: 9,
    actorId: 5,
  });

  const update = statements.find((entry) => entry.sql.includes('UPDATE organization_year_members'));
  const history = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_member_assignment_history'));
  assert.deepEqual(result, { previousPhoto: '/uploads/organizations/old-photo.png' });
  assert.deepEqual(history.params, [31, 7, 12, 42, 'Former President', 8, 'President', 'reassigned', 5]);
  assert.ok(statements.indexOf(history) < statements.indexOf(update));
  assert.deepEqual(update.params, [43, 9, null, 5, 31, 7, 12]);
  assert.match(update.sql, /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.ok(statements.every((entry) => !entry.sql.includes('organization_members SET')));
  const audit = auditStatements.find((entry) => entry.sql.includes('INSERT INTO audit_logs'));
  assert.match(audit.params[4], /"previousAssignment":\{"userId":42,"memberName":"Former President","positionId":8,"positionTitle":"President"\}/);
});

test('changing an officer to an existing organization member preserves both member rows and the former assignment', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1, is_active: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 43 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9 }]];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [[{ id: 72, membership_status: 'active' }]];
      }
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: 8,
          position_title: 'President',
          member_name: 'Former President',
          profile_image_path: '/uploads/organizations/former.png',
        }]];
      }
      if (sql.includes('SELECT id, position_id FROM organization_year_members')) {
        return [[{ id: 33, position_id: null }]];
      }
      if (sql.includes('FROM organization_year_members') && /position_id = \?/.test(sql)) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  const result = await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    assignmentId: 31,
    userId: 43,
    positionId: 9,
    actorId: 5,
  });

  assert.deepEqual(result, { previousPhoto: null });
  const history = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_member_assignment_history'));
  const releaseOldPosition = statements.find((entry) => (
    entry.sql.startsWith('UPDATE organization_year_members')
    && entry.sql.includes('SET position_id = NULL')
  ));
  const assignNewOfficer = statements.find((entry) => (
    entry.sql.startsWith('UPDATE organization_year_members')
    && entry.sql.includes('SET position_id = ?, is_listed = 1')
  ));
  assert.deepEqual(history.params, [31, 7, 12, 42, 'Former President', 8, 'President', 'reassigned', 5]);
  assert.deepEqual(releaseOldPosition.params, [5, 31, 7, 12]);
  assert.deepEqual(assignNewOfficer.params, [9, 5, 33, 7, 12]);
  assert.equal(statements.some((entry) => entry.sql.includes('DELETE FROM organization_year_members')), false);
});

test('changing an officer creates and links the replacement active member for permissions', async (t) => {
  const statements = [];
  let membershipCreated = false;
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 12, is_active: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 43 }]];
      if (sql.includes('FROM organization_year_positions')) return [[{ id: 9, title: 'President' }]];
      if (sql.includes('FROM organization_year_members') && /position_id = \?/.test(sql)) return [[]];
      if (sql.includes('SELECT id, membership_status FROM organization_members')) {
        return [membershipCreated ? [{ id: 72, membership_status: 'active' }] : []];
      }
      if (sql.includes('INSERT INTO organization_members')) {
        membershipCreated = true;
        return [{ insertId: 72, affectedRows: 1 }];
      }
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: 8,
          position_title: 'Former President',
          member_name: 'Former President',
          profile_image_path: null,
        }]];
      }
      if (sql.includes('SELECT id, position_id FROM organization_year_members')) return [[]];
      if (sql.includes("SELECT id FROM roles WHERE name = 'organization_member'")) return [[{ id: 3 }]];
      if (sql.includes('SELECT 1') && sql.includes('FROM organization_members om')) return [[{ 1: 1 }]];
      if (sql.startsWith('INSERT IGNORE INTO user_roles')) return [{ affectedRows: 1 }];
      if (sql.includes('UPDATE organization_year_members')) return [{ affectedRows: 1 }];
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  let permissionJoin;
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 1 }, []];
    if (sql.includes('FROM organizations WHERE id = ? LIMIT 1')) {
      return [[{ id: 7, name: 'CSPC Council', logo_path: null }], []];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2026-2027', is_active: 1 }], []];
    }
    if (sql.includes('FROM organization_year_positions p')) {
      permissionJoin = { sql, params };
      return [[{
        id: 9,
        title: 'President',
        is_active: 1,
        assignment_id: 31,
        assigned_user_id: 43,
        assigned_first_name: 'New',
        assigned_last_name: 'Officer',
        assigned_membership_id: 72,
      }], []];
    }
    if (sql.startsWith('SELECT u.id, u.first_name')) return [[], []];
    throw new Error(`Unexpected replacement officer query: ${sql}`);
  });

  await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    assignmentId: 31,
    userId: 43,
    positionId: 9,
    actorId: 5,
  });

  const membershipInsert = statements.find((entry) => entry.sql.includes('INSERT INTO organization_members'));
  const assignmentUpdate = statements.find((entry) => entry.sql.includes('UPDATE organization_year_members'));
  assert.deepEqual(membershipInsert.params, [7, 43]);
  assert.equal(assignmentUpdate.params[0], 43);
  assert.equal(membershipCreated, true);

  const yearData = await directoryService.getOrganizationYearAdminData(7, 12);
  assert.equal(yearData.positions[0].assigned_user_id, 43);
  assert.equal(yearData.positions[0].assigned_membership_id, 72);
  assert.deepEqual(permissionJoin.params, [7, 12]);
  assert.match(permissionJoin.sql, /p\.organization_id = \? AND p\.academic_year_id = \?/);
  assert.match(permissionJoin.sql, /assignedMembership\.user_id = m\.user_id/);
  assert.match(permissionJoin.sql, /assignedMembership\.membership_status = 'active'/);
  assert.match(permissionJoin.sql, /u\.account_status = 'active'/);
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'admin', 'organization-members.ejs'), {
    organization: yearData.organization,
    academicYears: [yearData.academicYear],
    academicYear: yearData.academicYear,
    activeAcademicYearCount: 1,
    positions: yearData.positions,
    candidates: [],
    directoryPath: '/admin/organizations/7/academic-years/12',
    csrfToken: 'test-token',
  });
  assert.match(html, /href="\/admin\/organizations\/7\/members\/72\/permissions"[\s\S]*?Manage Permission/);
  assert.doesNotMatch(html, /\/members\/71\/permissions/);
});

test('unassigning an officer preserves the directory entry and disables Manage Permission', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('user_roles')) return [[]];
      if (sql.includes('SELECT id FROM organization_year_members')) return [[{ id: 31 }]];
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: 9,
          position_title: 'President',
          member_name: 'Assigned Member',
          profile_image_path: '/uploads/organizations/member.png',
        }]];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  await directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    assignmentId: 31,
    userId: 42,
    positionId: '',
    actorId: 5,
  });

  const update = statements.find((entry) => entry.sql.includes('UPDATE organization_year_members'));
  const history = statements.find((entry) => entry.sql.includes('INSERT INTO organization_year_member_assignment_history'));
  assert.deepEqual(history.params, [31, 7, 12, 42, 'Assigned Member', 9, 'President', 'unassigned', 5]);
  assert.ok(statements.indexOf(history) < statements.indexOf(update));
  assert.deepEqual(update.params, [42, null, '/uploads/organizations/member.png', 5, 31, 7, 12]);
  assert.match(update.sql, /WHERE id = \? AND organization_id = \? AND academic_year_id = \?/);
  assert.equal(statements.some((entry) => entry.sql.startsWith('DELETE FROM organization_year_members')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('INSERT INTO organization_members')), false);
  assert.equal(statements.some((entry) => entry.sql.includes('UPDATE organization_members')), false);

  const academicYear = { id: 12, name: '2026-2027', is_active: 1 };
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'CSPC Council' },
      academicYears: [academicYear],
      academicYear,
      activeAcademicYearCount: 1,
      positions: [{ id: 9, title: 'President', is_active: 1 }],
      candidates: [],
      members: [{
        membership_id: 81,
        user_id: 42,
        first_name: 'Assigned',
        last_name: 'Member',
        email: 'member@example.test',
        membership_status: 'active',
        position_title: null,
      }],
      membershipAcademicYear: { id: 12, name: '2026-2027', is_active: 1 },
      availableOrganizationPositions: [],
      directoryPath: '/admin/organizations/7/academic-years/12',
      csrfToken: 'test-token',
    }
  );
  assert.match(html, /disabled[\s\S]*?title="Assign an active organization member before managing permissions\."[\s\S]*?Manage Permissions/);
  assert.doesNotMatch(html, /\/members\/31\/permissions/);
  const memberRows = Array.from(html.matchAll(/<tr data-unassigned-member-row[^>]*>([\s\S]*?)<\/tr>/g), (match) => match[1]);
  assert.equal(memberRows.length, 1);
  assert.match(memberRows[0], /Assigned Member[\s\S]*?<td><span class="muted-text">&mdash;<\/span><\/td>/);
});

test('unassignment rolls back if assignment history cannot be recorded', async (t) => {
  const statements = [];
  const historyError = new Error('history write failed');
  let committed = false;
  let rolledBack = false;
  const connection = {
    async beginTransaction() {},
    async commit() { committed = true; },
    async rollback() { rolledBack = true; },
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 42 }]];
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: 9,
          position_title: 'President',
          member_name: 'Assigned Member',
          profile_image_path: null,
        }]];
      }
      if (sql.includes('INSERT INTO organization_year_member_assignment_history')) {
        throw historyError;
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  await assert.rejects(
    directoryService.saveOrganizationYearMember({
      organizationId: 7,
      academicYearId: 12,
      assignmentId: 31,
      userId: 42,
      positionId: '',
      actorId: 5,
    }),
    (error) => error === historyError
  );

  assert.equal(rolledBack, true);
  assert.equal(committed, false);
  assert.equal(statements.some((entry) => entry.sql.includes('UPDATE organization_year_members')), false);
});

test('repeating an unassignment records history only for the actual position removal', async (t) => {
  const statements = [];
  let positionId = 9;
  let historyCount = 0;
  let commitCount = 0;
  const connection = {
    async beginTransaction() {},
    async commit() { commitCount += 1; },
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('FROM users u')) return [[{ id: 42 }]];
      if (sql.includes('WHERE m.id = ?')) {
        return [[{
          user_id: 42,
          position_id: positionId,
          position_title: 'President',
          member_name: 'Assigned Member',
          profile_image_path: null,
        }]];
      }
      if (sql.includes('INSERT INTO organization_year_member_assignment_history')) {
        historyCount += 1;
        return [{ insertId: historyCount, affectedRows: 1 }];
      }
      if (sql.includes('UPDATE organization_year_members')) {
        positionId = params[1];
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [[]]);

  const unassign = () => directoryService.saveOrganizationYearMember({
    organizationId: 7,
    academicYearId: 12,
    assignmentId: 31,
    userId: 42,
    positionId: '',
    actorId: 5,
  });
  await unassign();
  await unassign();

  assert.equal(positionId, null);
  assert.equal(historyCount, 1);
  assert.equal(
    statements.filter((entry) => entry.sql.includes('UPDATE organization_year_members')).length,
    2
  );
  assert.equal(commitCount, 2);
});

test('public directory renders a clear empty state when no real school years exist', async () => {
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'student', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'Supreme Student Council' },
      academicYears: [],
      selectedAcademicYear: null,
      members: [],
    }
  );
  assert.match(html, /<h1>Officers<\/h1>/);
  assert.match(html, /No organization directory school years are available yet/);
  assert.doesNotMatch(html, /2025-2026|2026-2027/);
});

test('public directory renders year tabs and aligned officer cards with image fallback', async () => {
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'student', 'organization-members.ejs'),
    {
      organization: { id: 7, name: 'Supreme Student Council' },
      academicYears: [
        { id: 12, name: '2026-2027' },
        { id: 11, name: '2025-2026' },
      ],
      selectedAcademicYear: { id: 12, name: '2026-2027' },
      members: [
        {
          user_id: 41,
          first_name: 'Avery',
          middle_name: '',
          last_name: 'Officer',
          position_title: 'President',
          account_profile_photo_url: '/student/organizations/7/academic-years/12/officers/41/profile-photo',
        },
        { user_id: 42, first_name: 'Jordan', middle_name: 'Lee', last_name: 'Jones', position_title: 'Vice President' },
      ],
    }
  );
  assert.match(html, /href="\/student\/organizations\/7\/members\/12"[\s\S]*?aria-current="page"/);
  assert.match(html, /href="\/student\/organizations\/7\/members\/11"/);
  assert.match(html, /<h1>Officers<\/h1>/);
  assert.match(html, /Browse the organization's listed officers by school year/);
  assert.doesNotMatch(html, />Members?</);
  assert.doesNotMatch(html, /Executive Officers/);
  assert.match(html, /2 officers/);
  assert.match(html, /<img class="member-directory__photo" data-profile-photo-image src="\/student\/organizations\/7\/academic-years\/12\/officers\/41\/profile-photo" alt="Profile photo of Avery Officer"/);
  assert.match(html, /data-profile-photo-fallback hidden aria-hidden="true">AO<\/span>/);
  assert.match(html, /member-directory__avatar" aria-hidden="true">JJ/);
  assert.match(html, /member-directory__details">[\s\S]*?member-directory__position">President/);
  assert.match(html, /data-search-text="avery officer president"/);
  assert.doesNotMatch(html, /course|year level|address|phone|email|birthday/i);
  assert.match(html, /data-member-directory-search/);
});

test('public member directory styles align cards and adapt across viewport widths', async () => {
  const css = await fs.readFile(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8');
  assert.match(css, /\.organization-year-directory \.member-directory__item,[\s\S]*?align-items: center/);
  assert.match(css, /\.organization-year-directory \.member-directory__avatar\[hidden\],[\s\S]*?display: none/);
  assert.match(css, /\.organization-year-directory \.member-directory__list,[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 1024px\)[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 600px\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.member-directory \.member-directory__item/);
});

test('member directory search filters only the selected organization-year cards by name and position', async () => {
  const cards = [
    { dataset: { searchText: 'avery officer president' }, hidden: false },
    { dataset: { searchText: 'jordan lee jones vice president' }, hidden: false },
    { dataset: { searchText: 'taylor member' }, hidden: false },
  ];
  const emptyMessages = [{ hidden: true }, { hidden: true }];
  const sections = [
    {
      dataset: { directoryRole: 'officer' },
      querySelectorAll() { return cards.slice(0, 2); },
      querySelector() { return emptyMessages[0]; },
    },
    {
      dataset: { directoryRole: 'member' },
      querySelectorAll() { return cards.slice(2); },
      querySelector() { return emptyMessages[1]; },
    },
  ];
  const noResults = { hidden: true, textContent: 'No members found' };
  const search = {
    value: '',
    addEventListener(event, callback) {
      assert.equal(event, 'input');
      this.onInput = callback;
    },
  };
  const document = {
    querySelector(selector) {
      if (selector === '[data-member-directory-search]') return search;
      if (selector === '[data-directory-no-results]') return noResults;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-directory-card]') return cards;
      if (selector === '[data-directory-section]') return sections;
      return [];
    },
  };
  const script = await require('node:fs/promises').readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-members-directory.js'),
    'utf8'
  );
  vm.runInNewContext(script, {
    document,
    Array,
    clearTimeout() {},
    setTimeout(callback, delay) {
      assert.equal(delay, 300);
      callback();
    },
  });

  search.value = 'vice president';
  search.onInput();
  assert.deepEqual(cards.map((card) => card.hidden), [true, false, true]);
  assert.deepEqual(emptyMessages.map((message) => message.hidden), [true, false]);
  assert.equal(noResults.hidden, true);

  search.value = 'not listed';
  search.onInput();
  assert.deepEqual(cards.map((card) => card.hidden), [true, true, true]);
  assert.equal(noResults.hidden, false);

  search.value = '';
  search.onInput();
  assert.deepEqual(cards.map((card) => card.hidden), [false, false, false]);
  assert.equal(noResults.hidden, true);
});

test('public directory year links switch the selected year and its organization-scoped members', async (t) => {
  const organization = {
    id: 7,
    name: 'Supreme Student Council',
    description: 'Student council',
    organization_status: 'active',
    membership_applications_open: 0,
    active_members_count: 0,
    upcomingEvents: [],
  };
  t.mock.method(pool, 'execute', async (sql, params) => {
    if (sql.includes('FROM organizations o') && sql.includes('WHERE o.id = ?')) return [[organization]];
    if (sql.includes('FROM events e')) return [[]];
    if (sql.includes('FROM organization_year_catalog')) {
      return [[
        { id: 12, name: '2026-2027', start_year: 2026, end_year: 2027 },
        { id: 11, name: '2025-2026', start_year: 2025, end_year: 2026 },
      ]];
    }
    if (sql.includes('SELECT id FROM organizations WHERE id')) return [[{ id: 7 }]];
    if (sql.includes('FROM organization_year_members')) {
      assert.deepEqual(params, [7, Number(params[1])]);
      const memberName = Number(params[1]) === 11 ? 'Jordan Historic' : 'Avery Current';
      return [[{
        first_name: memberName.split(' ')[0],
        middle_name: '',
        last_name: memberName.split(' ')[1],
        position_title: 'President',
        profile_image_path: null,
      }]];
    }
    throw new Error(`Unexpected directory route query: ${sql}`);
  });
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => {
    res.locals.csrfToken = 'test-token';
    next();
  });
  app.use(renderPage);
  app.get('/student/organizations/:id/members/:academicYearId', organizationsController.showOrganizationMembers);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  const historical = await request(app).get('/student/organizations/7/members/11').expect(200);
  assert.match(historical.text, /2025-2026/);
  assert.match(historical.text, /Jordan Historic/);
  assert.doesNotMatch(historical.text, /Avery Current/);
  assert.match(historical.text, /href="\/student\/organizations\/7\/members\/11"[\s\S]*?aria-current="page"/);

  const current = await request(app).get('/student/organizations/7/members/12').expect(200);
  assert.match(current.text, /Avery Current/);
  assert.doesNotMatch(current.text, /Jordan Historic/);
  assert.match(current.text, /href="\/student\/organizations\/7\/members\/12"[\s\S]*?aria-current="page"/);
});

test('public organization profile selects only its officers from the requested organization year', async (t) => {
  const organization = {
    id: 7,
    name: 'Supreme Student Council',
    description: 'Student council',
    organization_status: 'active',
    membership_applications_open: 0,
    active_members_count: 0,
    upcomingEvents: [],
  };
  const years = [
    { id: 12, name: '2026-2027', start_year: 2026, end_year: 2027 },
    { id: 11, name: '2025-2026', start_year: 2025, end_year: 2026 },
  ];
  const rosterQueries = [];
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (sql.includes('FROM organizations o') && sql.includes('WHERE o.id = ?')) return [[organization]];
    if (sql.includes('FROM events e')) return [[]];
    if (sql.includes('FROM organization_posts p')) {
      return sql.trim().startsWith('SELECT COUNT(*)') ? [[{ total: 0 }]] : [[]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) return [years];
    if (sql.includes('FROM organization_documents d')) return [[]];
    if (sql.includes('FROM organization_year_members m')) {
      rosterQueries.push(params);
      assert.deepEqual(params, [7, Number(params[1])]);
      if (Number(params[1]) === 11) {
        return [[{
          user_id: 40,
          first_name: 'Jordan',
          middle_name: '',
          last_name: 'Historic',
          position_title: 'Chairperson',
          profile_photo_path: null,
          google_profile_photo_url: null,
        }]];
      }
      return [[
        {
          user_id: 41,
          first_name: 'Avery',
          middle_name: '',
          last_name: 'Current',
          position_title: 'Chairperson',
          profile_photo_path: '429f2248-8507-4d14-a19f-cf6e66399a8f.png',
          google_profile_photo_url: null,
        },
        {
          user_id: 42,
          first_name: 'Riley',
          middle_name: '',
          last_name: 'Officer',
          position_title: 'Treasurer',
          profile_photo_path: '529f2248-8507-4d14-a19f-cf6e66399a8f.jpg',
          google_profile_photo_url: null,
        },
        {
          user_id: 43,
          first_name: 'Sam',
          middle_name: '',
          last_name: 'NoPhoto',
          position_title: 'Secretary',
          profile_photo_path: null,
          profile_image_path: '/legacy/organization-photo.png',
          google_profile_photo_url: null,
        },
      ]];
    }
    throw new Error(`Unexpected public profile query: ${sql}`);
  });
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => {
    res.locals.csrfToken = 'test-token';
    next();
  });
  app.use(renderPage);
  app.get('/student/organizations/:id', organizationsController.showOrganizationDetail);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  const historical = await request(app).get('/student/organizations/7?academicYearId=11').expect(200);
  assert.match(historical.text, /Jordan Historic/);
  assert.doesNotMatch(historical.text, /Avery Current/);
  assert.match(historical.text, /academicYearId=11#officers[\s\S]*?aria-current="page"/);
  assert.deepEqual(rosterQueries, [[7, 11]]);

  const current = await request(app).get('/student/organizations/7').expect(200);
  assert.match(current.text, /Avery Current/);
  assert.match(current.text, /src="\/student\/organizations\/7\/academic-years\/12\/officers\/41\/profile-photo"/);
  assert.match(current.text, /src="\/student\/organizations\/7\/academic-years\/12\/officers\/42\/profile-photo"/);
  assert.match(current.text, /Sam NoPhoto/);
  assert.match(current.text, /member-directory__avatar" aria-hidden="true">SN<\/span>/);
  assert.doesNotMatch(current.text, /legacy\/organization-photo\.png/);
  assert.doesNotMatch(current.text, /Jordan Historic/);
  assert.deepEqual(rosterQueries[1], [7, 12]);
  await request(app).get('/student/organizations/7?academicYearId=99').expect(404);
  assert.equal(rosterQueries.length, 2);
});

test('public officer photo endpoint serves the current account photo only for listed officers', async (t) => {
  let photoFilename = '429f2248-8507-4d14-a19f-cf6e66399a8f.png';
  let officerIsListed = true;
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organizations o') && sql.includes('WHERE o.id = ?')) {
      return [[{ id: 7, name: 'Test Organization', organization_status: 'active' }]];
    }
    if (sql.includes('FROM organization_year_catalog oy')) {
      return [[{ id: 12, name: '2026-2027', start_year: 2026, end_year: 2027 }]];
    }
    if (sql.includes('FROM organization_year_members m')) {
      return [officerIsListed ? [{
        user_id: 41,
        profile_photo_path: photoFilename,
      }] : []];
    }
    throw new Error(`Unexpected public officer photo query: ${sql}`);
  });

  function makeResponse() {
    return {
      statusCode: 200,
      headers: {},
      set(name, value) {
        this.headers[name] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      end() {
        this.ended = true;
        return this;
      },
      sendFile(filePath, callback) {
        this.filePath = filePath;
        callback(null);
        return this;
      },
    };
  }

  const request = {
    params: { id: '7', academicYearId: '12', userId: '41' },
  };
  const firstResponse = makeResponse();
  await organizationsController.servePublicOfficerProfilePhoto(request, firstResponse, (error) => {
    throw error;
  });
  assert.equal(
    firstResponse.filePath,
    resolveProfilePhotoPath('429f2248-8507-4d14-a19f-cf6e66399a8f.png')
  );
  assert.equal(firstResponse.headers['Cache-Control'], 'no-store');

  photoFilename = '529f2248-8507-4d14-a19f-cf6e66399a8f.jpg';
  const updatedResponse = makeResponse();
  await organizationsController.servePublicOfficerProfilePhoto(request, updatedResponse, (error) => {
    throw error;
  });
  assert.equal(
    updatedResponse.filePath,
    resolveProfilePhotoPath('529f2248-8507-4d14-a19f-cf6e66399a8f.jpg')
  );

  officerIsListed = false;
  const hiddenResponse = makeResponse();
  await organizationsController.servePublicOfficerProfilePhoto(request, hiddenResponse, (error) => {
    throw error;
  });
  assert.equal(hiddenResponse.statusCode, 404);
  assert.equal(hiddenResponse.filePath, undefined);
});

test('administrator directory page exposes scoped positions and inline member assignment controls', async () => {
  const html = await ejs.renderFile(
    path.join(__dirname, '..', 'views', 'admin', 'organization-academic-year-detail.ejs'),
    {
      csrfToken: 'csrf-test',
      organization: { id: 7, name: 'Supreme Student Council' },
      academicYear: { id: 12, name: '2025-2026' },
      directoryPath: '/admin/organizations/7/academic-years/12',
      positions: [{
        id: 9,
        title: 'President',
        sort_order: 1,
        is_active: 1,
        assignment_id: 31,
        assigned_user_id: 42,
        assigned_first_name: 'Alex',
        assigned_middle_name: '',
        assigned_last_name: 'Adams',
        is_listed: 1,
      }],
      candidates: [{ id: 42, first_name: 'Alex', middle_name: '', last_name: 'Adams' }],
      members: [{
        id: 31,
        user_id: 42,
        position_id: 9,
        position_title: 'President',
        first_name: 'Alex',
        middle_name: '',
        last_name: 'Adams',
        is_listed: 1,
        profile_image_path: null,
      }],
    }
  );
  assert.match(html, /2025-2026/);
  assert.match(html, /data-position-list/);
  assert.match(html, /data-position-drag-handle/);
  assert.match(html, /aria-keyshortcuts="ArrowUp ArrowDown"/);
  assert.doesNotMatch(html, /name="sortOrder"/);
  assert.match(html, /\/positions">/);
  assert.match(html, /\/positions\/9"/);
  assert.match(html, /\/positions\/9\/status/);
  assert.match(html, /data-position-delete/);
  assert.match(html, /data-delete-url="\/admin\/organizations\/7\/academic-years\/12\/positions\/9\/delete"/);
  assert.match(html, /aria-label="Delete position President"/);
  assert.match(html, /M4 7h16/);
  assert.match(html, /data-position-assignment/);
  assert.match(html, /action="\/admin\/organizations\/7\/academic-years\/12\/members\/31"/);
  assert.match(html, /name="positionId" value="9"/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-controls="position-assignee-options-9"/);
  assert.match(html, /role="listbox"/);
  assert.match(html, /role="option"/);
  assert.match(html, /No members found/);
  assert.match(html, /data-assignee-id/);
  assert.doesNotMatch(html, /data-assignee-select|<select name="userId"/);
  assert.match(html, /Remove from position/);
  assert.match(html, /Alex Adams/);
  assert.match(html, /positionId/);
  assert.doesNotMatch(html, /Member assignments|Add elected officer or member|Hide from public directory|Upload photo/);
});

test('legacy academic-year pages redirect into the Manage Members workflow', async (t) => {
  const adminRoutes = require('../routes/admin.routes');
  const administrator = {
    id: 5,
    accountStatus: 'active',
    roles: ['system_admin'],
    permissions: ['system.organization_manage'],
    memberships: [],
  };
  const organization = {
    id: 7,
    name: 'Supreme Student Council',
    logo_path: null,
    organization_status: 'active',
  };
  t.mock.method(pool, 'execute', async (sql) => {
    if (sql.includes('FROM organizations ORDER BY name')) return [[organization]];
    throw new Error(`Unexpected admin directory route query: ${sql}`);
  });

  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use((req, res, next) => {
    req.currentUser = administrator;
    req.session = {};
    res.locals.currentUser = administrator;
    res.locals.csrfToken = 'test-token';
    next();
  });
  app.use(renderPage);
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  await request(app)
    .get('/admin/organization-academic-years?organizationId=7')
    .expect(302)
    .expect('Location', '/admin/organizations/7/members');
  await request(app)
    .get('/admin/organizations/7/academic-years/12')
    .expect(302)
    .expect('Location', '/admin/organizations/7/members?academicYearId=12');
});

test('position lists share lift, FLIP, settling, mobile, and reduced-motion drag feedback', async () => {
  const [script, styles] = await Promise.all([
    fs.readFile(path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'), 'utf8'),
    fs.readFile(path.join(__dirname, '..', 'public', 'css', 'organization.css'), 'utf8'),
  ]);
  assert.match(script, /animateLayout/);
  assert.match(script, /createDragOverlay/);
  assert.match(script, /position-drag-overlay--active/);
  assert.match(script, /dropDragOverlay/);
  assert.match(styles, /\.organization-year-admin__position-drag-overlay\s*\{[\s\S]*?position:\s*fixed/);
  assert.match(styles, /translateY\(-4px\) scale\(1\.015\)/);
  assert.match(styles, /box-shadow:\s*0 14px 28px/);
  assert.match(styles, /transition:[\s\S]{0,80}200ms ease/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(styles, /@media \(max-width: 600px\)/);
});

test('member suggestions stay in their modal and support keyboard and mouse selection', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const inputHandlers = {};
  const formHandlers = {};
  const popupHandlers = {};
  const documentHandlers = {};
  const attributes = {};
  const makeOption = (id, name) => ({
    id: `option-${id}`,
    dataset: { userId: String(id), userName: name },
    hidden: false,
    attributes: {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
    },
    setAttribute(name, value) { this.attributes[name] = value; },
    scrollIntoView() {},
  });
  const options = [makeOption(42, 'Alex Adams'), makeOption(43, 'Bailey Brown')];
  const noResults = { hidden: true, textContent: 'No members found' };
  const popupHosts = [];
  const ownerDialog = {
    appendChild(element) { popupHosts.push(element); },
  };
  const popup = {
    hidden: true,
    style: {},
    offsetHeight: 80,
    querySelector(selector) {
      return selector === '[data-member-no-results]' ? noResults : null;
    },
    querySelectorAll(selector) {
      return selector === '[data-member-option]' ? options : [];
    },
    addEventListener(name, handler) { popupHandlers[name] = handler; },
    contains() { return false; },
  };
  const input = {
    value: '',
    validityMessage: '',
    setAttribute(name, value) { attributes[name] = value; },
    removeAttribute(name) { delete attributes[name]; },
    setCustomValidity(message) { this.validityMessage = message; },
    reportValidity() {},
    focus() {},
    getBoundingClientRect() {
      return { left: 40, right: 240, top: 80, bottom: 120, width: 200, height: 40 };
    },
    addEventListener(name, handler) { inputHandlers[name] = handler; },
  };
  const selectedId = { value: '' };
  const feedback = { textContent: '' };
  const form = {
    addEventListener(name, handler) { formHandlers[name] = handler; },
  };
  const picker = {
    closest(selector) {
      if (selector === 'form') return form;
      if (selector === 'dialog') return ownerDialog;
      return null;
    },
    querySelector(selector) {
      return {
        '[data-assignee-search]': input,
        '[data-assignee-id]': selectedId,
        '[data-assignee-feedback]': feedback,
        '[role="listbox"]': popup,
      }[selector] || null;
    },
    contains() { return false; },
  };
  const document = {
    body: { appendChild() { throw new Error('Modal suggestions must not be moved to document.body.'); } },
    querySelectorAll(selector) {
      if (selector === '[data-member-picker]') return [picker];
      return [];
    },
    addEventListener(name, handler) { documentHandlers[name] = handler; },
  };
  const window = {
    innerWidth: 1024,
    innerHeight: 768,
    addEventListener() {},
  };
  vm.runInNewContext(script, {
    document,
    window,
    console,
    Array,
    Map,
    Math,
    Promise,
    setTimeout,
    requestAnimationFrame() {},
  });
  assert.deepEqual(popupHosts, [popup]);

  input.value = 'alex';
  inputHandlers.input();
  assert.equal(popup.hidden, false);
  assert.equal(options[0].hidden, false);
  assert.equal(options[1].hidden, true);
  assert.equal(noResults.hidden, true);

  inputHandlers.keydown({ key: 'ArrowDown', preventDefault() {} });
  inputHandlers.keydown({ key: 'Enter', preventDefault() {} });
  assert.equal(input.value, 'Alex Adams');
  assert.equal(selectedId.value, '42');
  assert.equal(popup.hidden, true);

  input.value = 'brown';
  inputHandlers.input();
  popupHandlers.click({ target: { closest() { return options[1]; } } });
  assert.equal(input.value, 'Bailey Brown');
  assert.equal(selectedId.value, '43');

  input.value = 'no matching student';
  inputHandlers.input();
  assert.equal(noResults.hidden, false);
  assert.equal(noResults.textContent, 'No members found');
  assert.equal(options.every((option) => option.hidden), true);

  input.value = 'arbitrary typed name';
  inputHandlers.input();
  let prevented = false;
  formHandlers.submit({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(selectedId.value, '');
  assert.equal(input.validityMessage, 'Select a student from the suggestions.');
});

test('position deletion requires confirmation and removes the row only after a successful response', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const confirmation = script.indexOf('await window.OrbitConfirm.confirm');
  const cancelGuard = script.indexOf('if (!confirmed) return;', confirmation);
  const deleteRequest = script.indexOf('fetch(button.dataset.deleteUrl,', cancelGuard);
  const rowRemoval = script.indexOf('animateLayout(() => row.remove())', deleteRequest);
  assert.ok(confirmation >= 0);
  assert.ok(cancelGuard > confirmation);
  assert.ok(deleteRequest > cancelGuard);
  assert.ok(rowRemoval > deleteRequest);
  assert.match(script, /Positions with an existing member or officer assignment cannot be deleted/);
  assert.match(script, /if \(!getRows\(\)\.length\) showEmptyList\(\)/);
});

test('academic-year deletion confirms its organization and leaves the record untouched when canceled', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  let clickHandler;
  let fetchCalls = 0;
  let rowRemoved = false;
  let confirmationOptions;
  const status = {
    hidden: true,
    textContent: '',
    classList: { toggle() {} },
  };
  const row = {
    remove() { rowRemoved = true; },
  };
  const panel = {
    querySelector(selector) {
      return selector === '[data-academic-year-delete-status]' ? status : null;
    },
    querySelectorAll() { return [button]; },
    setAttribute() {},
    removeAttribute() {},
  };
  const button = {
    dataset: {
      academicYearName: '2024-2025',
      organizationName: 'Supreme Student Council',
      deleteUrl: '/admin/organizations/7/academic-years/12/delete',
      csrfToken: 'test-token',
    },
    disabled: false,
    addEventListener(name, handler) {
      if (name === 'click') clickHandler = handler;
    },
    closest(selector) {
      if (selector === '.panel') return panel;
      if (selector === '[data-academic-year-row]') return row;
      return null;
    },
    setAttribute() {},
    removeAttribute() {},
  };
  const document = {
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll(selector) {
      if (selector === '[data-position-assignment]') return [];
      if (selector === '[data-academic-year-delete]') return [button];
      if (selector === '[data-position-list]') return [];
      return [];
    },
  };
  const window = {
    addEventListener() {},
    OrbitConfirm: {
      async confirm(options) {
        confirmationOptions = options;
        return false;
      },
    },
  };
  vm.runInNewContext(script, {
    document,
    window,
    console,
    Array,
    Map,
    Math,
    Promise,
    setTimeout,
    requestAnimationFrame() {},
    async fetch() { fetchCalls += 1; },
  });

  await clickHandler({ preventDefault() {} });
  assert.equal(confirmationOptions.context, 'Delete academic year');
  assert.match(confirmationOptions.title, /2024-2025/);
  assert.match(confirmationOptions.message, /Supreme Student Council/);
  assert.equal(fetchCalls, 0);
  assert.equal(rowRemoved, false);
});

test('Manage Members academic-year deletion confirms and returns to the year list after success', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  let clickHandler;
  let confirmationOptions;
  let fetchCalls = 0;
  let returnUrl = '';
  const status = {
    hidden: true,
    textContent: '',
    classList: { toggle() {} },
  };
  const toolbar = {};
  const details = {
    removeAttribute(name) {
      if (name === 'open') details.open = false;
    },
    open: true,
  };
  const button = {
    dataset: {
      academicYearName: '2027-2028',
      organizationName: 'Supreme Student Council',
      deleteUrl: '/admin/organizations/7/academic-years/12/delete',
      deleteReturnUrl: '/admin/organizations/7/members',
      csrfToken: 'test-token',
    },
    disabled: false,
    addEventListener(name, handler) {
      if (name === 'click') clickHandler = handler;
    },
    closest(selector) {
      if (selector === '[data-member-year-toolbar]') return toolbar;
      if (selector === 'details') return details;
      return null;
    },
    setAttribute() {},
    removeAttribute() {},
  };
  const document = {
    addEventListener() {},
    querySelector(selector) {
      return selector === '[data-academic-year-delete-status]' ? status : null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-academic-year-delete]') return [button];
      return [];
    },
  };
  const window = {
    addEventListener() {},
    location: {
      assign(url) { returnUrl = url; },
    },
    OrbitConfirm: {
      async confirm(options) {
        confirmationOptions = options;
        return true;
      },
    },
  };

  vm.runInNewContext(script, {
    document,
    window,
    console,
    Array,
    Map,
    Math,
    Promise,
    async fetch() {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: { get() { return 'application/json'; } },
        async json() { return { success: true, message: 'Academic year deleted.' }; },
      };
    },
  });

  await clickHandler({ preventDefault() {} });
  assert.equal(confirmationOptions.title, 'Delete 2027-2028?');
  assert.match(confirmationOptions.message, /position definitions, member assignments, historical records/);
  assert.equal(confirmationOptions.confirmLabel, 'Delete Academic Year');
  assert.equal(fetchCalls, 1);
  assert.equal(returnUrl, '/admin/organizations/7/members');
  assert.equal(status.textContent, 'Academic year deleted.');
  assert.equal(details.open, false);
});

test('academic-year deletion displays server refusal and keeps the row when related records exist', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  let clickHandler;
  let rowRemoved = false;
  let errorState = false;
  const status = {
    hidden: true,
    textContent: '',
    classList: {
      toggle(name, enabled) {
        if (name === 'organization-year-admin__reorder-status--error') errorState = enabled;
      },
    },
  };
  const row = { remove() { rowRemoved = true; } };
  const list = { querySelector() { return row; } };
  const panel = {
    querySelector(selector) {
      if (selector === '[data-academic-year-delete-status]') return status;
      if (selector === '[data-academic-year-list]') return list;
      return null;
    },
    querySelectorAll() { return [button]; },
    setAttribute() {},
    removeAttribute() {},
  };
  const button = {
    dataset: {
      academicYearName: '2024-2025',
      organizationName: 'Supreme Student Council',
      deleteUrl: '/admin/organizations/7/academic-years/12/delete',
      csrfToken: 'test-token',
    },
    disabled: false,
    addEventListener(name, handler) {
      if (name === 'click') clickHandler = handler;
    },
    closest(selector) {
      if (selector === '.panel') return panel;
      if (selector === '[data-academic-year-row]') return row;
      return null;
    },
    setAttribute() {},
    removeAttribute() {},
  };
  const document = {
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll(selector) {
      if (selector === '[data-position-assignment]') return [];
      if (selector === '[data-academic-year-delete]') return [button];
      if (selector === '[data-position-list]') return [];
      return [];
    },
  };
  const window = {
    addEventListener() {},
    OrbitConfirm: { async confirm() { return true; } },
  };
  vm.runInNewContext(script, {
    document,
    window,
    console,
    Array,
    Map,
    Math,
    Promise,
    setTimeout,
    requestAnimationFrame() {},
    async fetch(url, options) {
      assert.equal(url, button.dataset.deleteUrl);
      assert.equal(options.headers['X-CSRF-Token'], 'test-token');
      return {
        ok: false,
        status: 409,
        headers: { get() { return 'application/json'; } },
        async json() {
          return { success: false, message: 'School year 2024-2025 has position definitions. Archive it.' };
        },
      };
    },
  });

  await clickHandler({ preventDefault() {} });
  assert.equal(rowRemoved, false);
  assert.equal(status.hidden, false);
  assert.equal(status.textContent, 'School year 2024-2025 has position definitions. Archive it.');
  assert.equal(errorState, true);
});

test('canceling position deletion confirmation leaves the row and sends no request', async () => {
  const script = await fs.readFile(
    path.join(__dirname, '..', 'public', 'js', 'organization-year-admin.js'),
    'utf8'
  );
  const handlers = {};
  let fetchCalls = 0;
  const row = {
    dataset: { positionId: '31' },
    classList: { add() {}, remove() {} },
  };
  const button = {
    dataset: {
      positionName: 'President',
      deleteKind: 'template',
      deleteUrl: '/admin/organization-academic-years/7/templates/31/delete',
    },
    disabled: false,
    closest(selector) {
      return selector === '[data-position-row]' ? row : null;
    },
  };
  const status = {
    classList: { toggle() {} },
  };
  const panel = {
    querySelector(selector) {
      return selector === '[data-position-reorder-status]' ? status : null;
    },
  };
  const list = {
    dataset: {},
    matches(selector) {
      return selector === 'tbody';
    },
    closest(selector) {
      return selector === '.panel' ? panel : null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-position-row]') return [row];
      return [];
    },
    addEventListener(name, handler) {
      handlers[name] = handler;
    },
  };
  const document = {
    querySelectorAll(selector) {
      if (selector === '[data-position-assignment]') return [];
      if (selector === '[data-position-list]') return [list];
      return [];
    },
  };
  const window = {
    addEventListener() {},
    OrbitConfirm: { async confirm() { return false; } },
  };
  vm.runInNewContext(script, {
    document,
    window,
    console,
    Array,
    Map,
    Math,
    Promise,
    setTimeout,
    requestAnimationFrame() {},
    async fetch() { fetchCalls += 1; },
  });

  await handlers.click({
    target: { closest: () => button },
    preventDefault() {},
  });
  assert.equal(fetchCalls, 0);
  assert.equal(list.querySelectorAll('[data-position-row]')[0], row);
});

test('organization-year management pages and mutations require the system organization permission', async (t) => {
  const express = require('express');
  const request = require('supertest');
  const adminRoutes = require('../routes/admin.routes');
  const app = express();
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);
  app.use((req, res, next) => {
    req.currentUser = { id: 5, roles: ['system_admin'], permissions: [] };
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  await request(app).get('/admin/organization-academic-years').expect(403);
  await request(app)
    .post('/admin/organizations/7/academic-years/12/members/31')
    .type('form')
    .send({ userId: '42', positionId: '19' })
    .expect(403);
  await request(app)
    .post('/admin/organizations/7/academic-years/12/positions/reorder')
    .send({ positionIds: [19] })
    .expect(403);
  await request(app)
    .post('/admin/organization-academic-years/7/templates/reorder')
    .send({ templateIds: [19] })
    .expect(403);
  await request(app)
    .post('/admin/organization-academic-years/7/templates/19/delete')
    .expect(403);
  await request(app)
    .post('/admin/organizations/7/academic-years/12/delete')
    .expect(403);
  await request(app)
    .post('/admin/organizations/7/academic-years/12/positions/19/delete')
    .expect(403);
});

test('authorized administrator can delete an unused academic year through its scoped route', async (t) => {
  const adminRoutes = require('../routes/admin.routes');
  const statements = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('FROM organization_year_catalog oy')) {
        return [[{ organization_year_id: 71, name: '2024-2025', is_active: 0 }]];
      }
      if (sql.includes('FROM organization_year_catalog WHERE academic_year_id')) return [[]];
      if (sql.includes('FROM organization_year_positions') || sql.includes('FROM organization_year_members')) return [[]];
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
    };
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.stack));

  const response = await request(app)
    .post('/admin/organizations/7/academic-years/12/delete')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(response.body.success, true);
  assert.equal(response.body.message, 'School year 2024-2025 was deleted from this organization.');
  assert.deepEqual(
    statements.filter((entry) => entry.sql.startsWith('DELETE FROM')).map((entry) => entry.params),
    [[71, 7, 12], [12]]
  );
  assert.equal(statements.some((entry) => /organization_position_templates|event_proposals|DELETE FROM events/.test(entry.sql)), false);
});

test('authorized administrator can save a position order through the protected reorder route', async (t) => {
  const adminRoutes = require('../routes/admin.routes');
  const updates = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.includes('organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id FROM organization_year_positions')) return [[{ id: 19 }, { id: 20 }]];
      if (sql.includes('UPDATE organization_year_positions')) updates.push({ sql, params });
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
    };
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  const response = await request(app)
    .post('/admin/organizations/7/academic-years/12/positions/reorder')
    .send({ positionIds: [20, 19] })
    .expect(200);
  assert.equal(response.body.message, 'Position order saved.');
  assert.deepEqual(updates.map((entry) => entry.params), [
    [1, 20, 7, 12],
    [2, 19, 7, 12],
  ]);
});

test('authorized administrator can save a template order through its separate protected route', async (t) => {
  const adminRoutes = require('../routes/admin.routes');
  const updates = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id FROM organization_position_templates')) {
        return [[{ id: 31 }, { id: 32 }]];
      }
      if (sql.includes('UPDATE organization_position_templates SET sort_order')) updates.push(params);
      return [{ affectedRows: 1 }];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
    };
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  const response = await request(app)
    .post('/admin/organization-academic-years/7/templates/reorder')
    .send({ templateIds: [32, 31] })
    .expect(200);
  assert.equal(response.body.message, 'Template position order saved.');
  assert.deepEqual(updates, [[1, 32, 7], [2, 31, 7]]);
});

test('authorized administrator can delete templates and unassigned yearly positions through protected routes', async (t) => {
  const adminRoutes = require('../routes/admin.routes');
  const deletions = [];
  const connection = {
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, params) {
      if (sql.includes('FROM organizations WHERE id')) return [[{ id: 7 }]];
      if (sql.includes('SELECT id, title FROM organization_position_templates')) {
        return [[{ id: 31, title: 'Template Chair' }]];
      }
      if (sql.includes('FROM organization_year_catalog')) return [[{ id: 1 }]];
      if (sql.includes('SELECT id, title FROM organization_year_positions')) {
        return [[{ id: 41, title: 'Year Chair' }]];
      }
      if (sql.includes('FROM organization_year_members')) return [[]];
      if (sql.startsWith('DELETE FROM')) deletions.push(sql);
      return [[]];
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);
  t.mock.method(pool, 'execute', async () => [{ affectedRows: 1 }]);

  const app = express();
  app.use((req, res, next) => {
    req.currentUser = {
      id: 5,
      accountStatus: 'active',
      roles: ['system_admin'],
      permissions: ['system.organization_manage'],
    };
    next();
  });
  app.use('/admin', adminRoutes);
  app.use((error, req, res, next) => res.status(error.status || 500).send(error.message));

  const templateResponse = await request(app)
    .post('/admin/organization-academic-years/7/templates/31/delete')
    .set('Accept', 'application/json')
    .expect(200);
  const yearlyResponse = await request(app)
    .post('/admin/organizations/7/academic-years/12/positions/41/delete')
    .set('Accept', 'application/json')
    .expect(200);
  assert.equal(templateResponse.body.success, true);
  assert.equal(templateResponse.body.message, 'Template Chair was removed from the default template.');
  assert.equal(yearlyResponse.body.success, true);
  assert.equal(yearlyResponse.body.message, "Year Chair was removed from this school year's positions.");
  assert.equal(deletions.length, 2);
});

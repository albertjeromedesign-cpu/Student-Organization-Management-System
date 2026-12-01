const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { pool } = require('../config/database');
const directoryService = require('../services/organization-academic-year.service');

const root = path.join(__dirname, '..');

test('ambiguous active-year data fails closed for current-year authorization', async (t) => {
  t.mock.method(pool, 'execute', async (sql) => {
    assert.match(sql, /WHERE oy\.organization_id = \? AND oy\.is_active = 1/);
    assert.match(sql, /LIMIT 2/);
    return [[
      { id: 12, name: '2026-2027', is_active: 1 },
      { id: 13, name: '2027-2028', is_active: 1 },
    ], []];
  });

  assert.equal(await directoryService.getCurrentOrganizationYear(7), null);
});

test('activating a year serializes by organization, replaces all active flags, and audits the transition', async (t) => {
  const statements = [];
  const connection = {
    async beginTransaction() {
      statements.push({ sql: 'BEGIN', params: [] });
    },
    async commit() {
      statements.push({ sql: 'COMMIT', params: [] });
    },
    async rollback() {
      statements.push({ sql: 'ROLLBACK', params: [] });
    },
    release() {},
    async execute(sql, params = []) {
      statements.push({ sql, params: [...params] });
      if (sql.includes('INSERT INTO audit_logs')) return [{ insertId: 99 }, []];
      if (sql.includes('SELECT id FROM organizations')) return [[{ id: 7 }], []];
      if (sql.includes('academic_year_id = ?') && sql.includes('FROM organization_year_catalog oy')) {
        return [[{
          organization_year_id: 31,
          academic_year_id: 12,
          is_active: 1,
          name: '2026-2027',
        }], []];
      }
      if (sql.includes('FROM organization_year_catalog oy') && sql.includes('oy.is_active = 1')) {
        return [[
          { academic_year_id: 13, name: '2027-2028' },
          { academic_year_id: 12, name: '2026-2027' },
        ], []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 0')) {
        return [{ affectedRows: 2 }, []];
      }
      if (sql.startsWith('UPDATE organization_year_catalog') && sql.includes('SET is_active = 1')) {
        return [{ affectedRows: 1 }, []];
      }
      if (sql.includes('SELECT academic_year_id') && sql.includes('FROM organization_year_catalog')) {
        return [[{ academic_year_id: 12 }], []];
      }
      throw new Error(`Unexpected activation query: ${sql}`);
    },
  };
  t.mock.method(pool, 'getConnection', async () => connection);

  const result = await directoryService.activateOrganizationAcademicYear({
    organizationId: 7,
    academicYearId: 12,
    actorId: 5,
    ipAddress: '127.0.0.1',
  });

  assert.equal(result.changed, true);
  assert.equal(result.organizationId, 7);
  assert.equal(result.academicYearId, 12);
  assert.deepEqual(result.previousActiveAcademicYears, [
    { id: 13, name: '2027-2028' },
    { id: 12, name: '2026-2027' },
  ]);
  assert.match(statements[1].sql, /FROM organizations WHERE id = \? LIMIT 1 FOR UPDATE/);
  const deactivateIndex = statements.findIndex(({ sql }) => sql.includes('SET is_active = 0'));
  const activateIndex = statements.findIndex(({ sql }) => sql.includes('SET is_active = 1'));
  const auditIndex = statements.findIndex(({ sql }) => sql.includes('INSERT INTO audit_logs'));
  const commitIndex = statements.findIndex(({ sql }) => sql === 'COMMIT');
  assert.ok(deactivateIndex > 0 && activateIndex > deactivateIndex);
  assert.ok(auditIndex > activateIndex && commitIndex > auditIndex);
  assert.deepEqual(statements[deactivateIndex].params, [5, 7]);
  assert.deepEqual(statements[activateIndex].params, [5, 7, 12]);
  assert.equal(statements[auditIndex].params[0], 5);
  assert.equal(statements[auditIndex].params[1], 'organization.academic_year_activated');
  assert.deepEqual(JSON.parse(statements[auditIndex].params[4]), {
    organizationId: 7,
    previousActiveAcademicYears: [
      { id: 13, name: '2027-2028' },
      { id: 12, name: '2026-2027' },
    ],
    academicYearId: 12,
    academicYearName: '2026-2027',
  });
});

test('active-year schema permits only one active AY per organization and defaults new scopes inactive', async () => {
  const [migration, schema, hostingerSchema] = await Promise.all([
    fs.readFile(path.join(root, 'database/migrations/059_organization_active_academic_year.sql'), 'utf8'),
    fs.readFile(path.join(root, 'database/schema.sql'), 'utf8'),
    fs.readFile(path.join(root, 'database/hostinger-schema.sql'), 'utf8'),
  ]);

  assert.match(migration, /MODIFY `is_active` TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(migration, /active_organization_id` INT GENERATED ALWAYS AS/);
  assert.match(migration, /UNIQUE KEY `uq_organization_year_catalog_one_active`/);
  assert.match(migration, /HAVING COUNT\(\*\) > 1/);
  assert.doesNotMatch(migration, /^\s*UPDATE\s+`?organization_year_catalog/im);
  for (const freshSchema of [schema, hostingerSchema]) {
    assert.match(freshSchema, /`is_active` TINYINT\(1\) NOT NULL DEFAULT 0/);
    assert.match(freshSchema, /`active_organization_id` INT GENERATED ALWAYS AS/);
    assert.match(freshSchema, /UNIQUE KEY `uq_organization_year_catalog_one_active`/);
    assert.match(freshSchema, /VALUES \('059_organization_active_academic_year'\)/);
  }
});

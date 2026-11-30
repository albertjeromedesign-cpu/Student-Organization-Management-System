const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const workflowTables = [
  'event_proposals',
  'proposal_review_history',
  'proposal_category_workflows',
  'proposal_category_ssc_scopes',
  'proposal_stage_assignments',
  'event_proposal_participants',
  'proposal_compliance_items',
  'activity_compliance_requirements',
  'ssc_governance_scopes',
  'academic_periods',
];

test('fresh-install schemas omit proposal workflow structures and retain event documents', () => {
  for (const filename of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, filename), 'utf8');

    for (const tableName of workflowTables) {
      assert.doesNotMatch(
        schema,
        new RegExp(`CREATE TABLE IF NOT EXISTS \`${tableName}\``),
        `${filename} should omit ${tableName}`
      );
    }

    assert.doesNotMatch(schema, /^\s*`proposal_id`|\bidx_events_proposal_id\b|\bfk_events_proposal\b/m);
    assert.doesNotMatch(schema, /organization\.proposal[a-z_]*/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `organization_documents`/);
    assert.match(schema, /CREATE TABLE IF NOT EXISTS `event_approved_proposal_documents`/);
    assert.match(schema, /fk_event_proposal_document_event/);
    assert.match(schema, /fk_event_proposal_document_document/);
    assert.match(schema, /fk_event_proposal_document_actor/);
    assert.match(schema, /fk_events_org/);
    assert.match(schema, /fk_events_creator/);
    assert.match(schema, /049_remove_proposal_workflow_schema/);
  }

  const seed = fs.readFileSync(path.join(root, 'database/seed.js'), 'utf8');
  const permissionCatalog = fs.readFileSync(path.join(root, 'config/permission-keys.js'), 'utf8');
  assert.doesNotMatch(seed, /organization\.proposal[a-z_]*/);
  assert.doesNotMatch(permissionCatalog, /organization\.proposal[a-z_]*/);
});

test('proposal cleanup migration removes dependents first and preserves event-document links', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database/migrations/049_remove_proposal_workflow_schema.sql'),
    'utf8'
  );
  const drops = [...migration.matchAll(/DROP TABLE IF EXISTS `([^`]+)`;/g)]
    .map((match) => match[1]);

  assert.deepEqual(drops, [
    'proposal_compliance_items',
    'event_proposal_participants',
    'proposal_category_ssc_scopes',
    'proposal_review_history',
    'proposal_stage_assignments',
    'proposal_category_workflows',
    'event_proposals',
    'activity_compliance_requirements',
    'ssc_governance_scopes',
    'academic_periods',
  ]);
  assert.ok(migration.indexOf('DROP FOREIGN KEY `fk_events_proposal`') < migration.indexOf('DROP COLUMN `proposal_id`'));
  assert.ok(migration.indexOf('DROP INDEX `idx_events_proposal_id`') < migration.indexOf('DROP COLUMN `proposal_id`'));
  assert.match(migration, /organization\.proposal%/);
  assert.match(migration, /049_remove_proposal_workflow_schema/);
  assert.doesNotMatch(migration, /DROP TABLE IF EXISTS `(?:events|event_registrations|event_attendance|organizations|organization_members|organization_documents|event_approved_proposal_documents)`/);
  assert.doesNotMatch(migration, /DROP FOREIGN KEY `fk_event_proposal_document_(?:event|document|actor)`/);
});

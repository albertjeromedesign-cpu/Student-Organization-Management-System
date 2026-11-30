const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

test('removal migration drops feature tables in foreign-key-safe order', () => {
  const migration = fs.readFileSync(
    path.join(root, 'database/migrations/047_remove_event_feedback_and_evaluation.sql'),
    'utf8'
  );
  const drops = [...migration.matchAll(/DROP TABLE IF EXISTS `([^`]+)`;/g)]
    .map((match) => match[1]);

  assert.deepEqual(drops, [
    'event_evaluation_answer_options',
    'event_evaluation_answers',
    'event_evaluation_question_options',
    'event_evaluation_questions',
    'event_feedback',
    'event_evaluation_form_versions',
    'event_evaluation_forms',
  ]);
  assert.match(migration, /VALUES \('047_remove_event_feedback_and_evaluation'\)/);
  assert.doesNotMatch(migration, /DROP TABLE IF EXISTS `(events|event_registrations|event_attendance|users|organizations)`/);
});

test('organization event views no longer expose evaluation interfaces', () => {
  for (const filename of [
    'views/organization/event-detail.ejs',
    'views/organization/events.ejs',
    'views/organization/partials/nav.ejs',
  ]) {
    const contents = fs.readFileSync(path.join(root, filename), 'utf8');
    assert.doesNotMatch(contents, /evaluation/i, filename);
  }
});

test('fresh-install schemas omit the feature tables and retain removal history', () => {
  for (const filename of ['database/schema.sql', 'database/hostinger-schema.sql']) {
    const schema = fs.readFileSync(path.join(root, filename), 'utf8');
    assert.doesNotMatch(schema, /CREATE TABLE IF NOT EXISTS `(?:event_feedback|event_evaluation_[^`]+)`/i);
    assert.match(schema, /047_remove_event_feedback_and_evaluation/);
  }

  const permissions = fs.readFileSync(path.join(root, 'config/permission-keys.js'), 'utf8');
  assert.doesNotMatch(permissions, /event[_ .-](?:feedback|evaluation)/i);
});

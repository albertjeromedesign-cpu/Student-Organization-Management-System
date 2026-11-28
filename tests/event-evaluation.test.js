const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pool, closePool } = require('../config/database');
const {
  EventEvaluationError,
  assertParticipantEligibleForEvaluation,
  normalizeDraftInput,
  publishEvaluationDraft,
  saveEvaluationDraft,
} = require('../services/event-evaluation.service');

function createEvaluationConnection({
  event = { id: 21, organization_id: 7, title: 'Student Forum', status: 'published' },
  membershipRows = [{ position_title: 'Public Relations Officer' }],
  registrationRows = [{ id: 31 }],
  feedbackRows = [],
} = {}) {
  const state = {
    event,
    membershipRows,
    registrationRows,
    feedbackRows,
    forms: [],
    versions: [],
    questions: [],
    options: [],
    nextFormId: 1,
    nextVersionId: 1,
    nextQuestionId: 1,
    nextOptionId: 1,
    committed: false,
    rolledBack: false,
    released: false,
    statements: [],
  };
  const connection = {
    async beginTransaction() {},
    async commit() { state.committed = true; },
    async rollback() { state.rolledBack = true; },
    release() { state.released = true; },
    async execute(sql, params = []) {
      state.statements.push({ sql, params });
      if (sql.includes('FROM organization_members om')) return [state.membershipRows];
      if (sql.includes('FROM events')) {
        const eventId = Number(params[0]);
        const organizationId = params.length > 1 ? Number(params[1]) : null;
        const found = state.event
          && Number(state.event.id) === eventId
          && (organizationId === null || Number(state.event.organization_id) === organizationId);
        return [found ? [state.event] : []];
      }
      if (sql.includes('FROM event_registrations')) return [state.registrationRows];
      if (sql.includes('FROM event_feedback WHERE event_id')) return [state.feedbackRows];

      if (sql.includes('FROM event_evaluation_forms') && sql.includes('WHERE event_id')) {
        return [state.forms.filter((form) => Number(form.event_id) === Number(params[0]))];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_forms')) {
        const form = {
          id: state.nextFormId++,
          event_id: Number(params[0]),
          created_by: Number(params[1]),
          created_at: new Date(),
          updated_at: new Date(),
        };
        state.forms.push(form);
        return [{ insertId: form.id }];
      }
      if (sql.includes('FROM event_evaluation_form_versions') && sql.includes("status = 'draft'")) {
        return [[...state.versions]
          .filter((version) => Number(version.form_id) === Number(params[0]) && version.status === 'draft')
          .sort((left, right) => right.version_number - left.version_number)];
      }
      if (sql.includes('FROM event_evaluation_form_versions') && sql.includes("status = 'published'")) {
        const rows = [...state.versions]
          .filter((version) => Number(version.form_id) === Number(params[0]) && version.status === 'published')
          .sort((left, right) => right.version_number - left.version_number);
        return [sql.includes('LIMIT 1') ? rows.slice(0, 1) : rows];
      }
      if (sql.includes('MAX(version_number)')) {
        const versions = state.versions.filter((version) => Number(version.form_id) === Number(params[0]));
        return [[{ max_version: versions.reduce((max, row) => Math.max(max, row.version_number), 0) }]];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_form_versions')) {
        const version = {
          id: state.nextVersionId++,
          form_id: Number(params[0]),
          version_number: Number(params[1]),
          title: params[2],
          description: params[3],
          status: 'draft',
          created_by: Number(params[4]),
          published_by: null,
          created_at: new Date(),
          published_at: null,
        };
        state.versions.push(version);
        return [{ insertId: version.id }];
      }
      if (sql.startsWith('UPDATE event_evaluation_form_versions') && sql.includes('SET title =')) {
        const version = state.versions.find((row) => row.id === Number(params[2]) && row.status === 'draft');
        if (version) {
          version.title = params[0];
          version.description = params[1];
        }
        return [{ affectedRows: version ? 1 : 0 }];
      }
      if (sql.startsWith('UPDATE event_evaluation_form_versions') && sql.includes("SET status = 'published'")) {
        const version = state.versions.find((row) => row.id === Number(params[1]) && row.status === 'draft');
        if (version) {
          version.status = 'published';
          version.published_by = Number(params[0]);
          version.published_at = new Date();
        }
        return [{ affectedRows: version ? 1 : 0 }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_questions')
        && sql.includes("'overall_rating'")) {
        const rows = [
          {
            form_version_id: Number(params[0]),
            legacy_field: 'overall_rating',
            question_type: 'star_rating',
            question_text: 'Overall rating',
            question_description: null,
            is_required: 1,
            sort_order: 1,
            scale_min: 1,
            scale_max: 5,
            scale_min_label: null,
            scale_max_label: null,
          },
          {
            form_version_id: Number(params[1]),
            legacy_field: 'written_comment',
            question_type: 'paragraph',
            question_text: 'Written comment',
            question_description: null,
            is_required: 1,
            sort_order: 2,
            scale_min: null,
            scale_max: null,
            scale_min_label: null,
            scale_max_label: null,
          },
        ];
        for (const row of rows) state.questions.push({ id: state.nextQuestionId++, ...row });
        return [{ affectedRows: 2 }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_questions') && sql.includes('legacy_field, question_type')) {
        const row = {
          id: state.nextQuestionId++,
          form_version_id: Number(params[0]),
          legacy_field: params[1],
          question_type: params[2],
          question_text: params[3],
          question_description: params[4],
          is_required: params[5],
          sort_order: params[6],
          scale_min: params[7],
          scale_max: params[8],
          scale_min_label: params[9],
          scale_max_label: params[10],
        };
        state.questions.push(row);
        return [{ insertId: row.id }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_questions')) {
        const row = {
          id: state.nextQuestionId++,
          form_version_id: Number(params[0]),
          legacy_field: null,
          question_type: params[1],
          question_text: params[2],
          question_description: params[3],
          is_required: params[4],
          sort_order: params[5],
          scale_min: params[6],
          scale_max: params[7],
          scale_min_label: params[8],
          scale_max_label: params[9],
        };
        state.questions.push(row);
        return [{ insertId: row.id }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_question_options')) {
        const row = {
          id: state.nextOptionId++,
          question_id: Number(params[0]),
          option_value: params[1],
          option_label: params[2],
          sort_order: Number(params[3]),
        };
        state.options.push(row);
        return [{ insertId: row.id }];
      }
      if (sql.startsWith('SELECT') && sql.includes('FROM event_evaluation_questions') && sql.includes('COUNT(option.id)')) {
        const versionId = Number(params[0]);
        return [[...state.questions]
          .filter((question) => Number(question.form_version_id) === versionId)
          .map((question) => ({
            ...question,
            option_count: state.options.filter((option) => option.question_id === question.id).length,
          }))];
      }
      if (sql.includes('SELECT id, legacy_field, question_type, question_text')) {
        const versionId = Number(params[0]);
        return [[...state.questions]
          .filter((question) => Number(question.form_version_id) === versionId)
          .sort((left, right) => left.sort_order - right.sort_order)
          .map((question) => ({ ...question }))];
      }
      if (sql.startsWith('SELECT') && sql.includes('FROM event_evaluation_questions') && sql.includes('legacy_field IS NULL')) {
        return [[...state.questions]
          .filter((question) => Number(question.form_version_id) === Number(params[0]) && !question.legacy_field)
          .map((question) => ({ id: question.id }))];
      }
      if (sql.startsWith('UPDATE event_evaluation_questions SET sort_order =')) {
        const question = state.questions.find((row) => row.id === Number(params[1]));
        if (question) question.sort_order = Number(params[0]);
        return [{ affectedRows: question ? 1 : 0 }];
      }
      if (sql.startsWith('UPDATE event_evaluation_questions') && sql.includes('SET question_type =')) {
        const question = state.questions.find((row) => row.id === Number(params[9]));
        if (question) {
          [
            question.question_type,
            question.question_text,
            question.question_description,
            question.is_required,
            question.sort_order,
            question.scale_min,
            question.scale_max,
            question.scale_min_label,
            question.scale_max_label,
          ] = params.slice(0, 9);
        }
        return [{ affectedRows: question ? 1 : 0 }];
      }
      if (sql.startsWith('DELETE FROM event_evaluation_question_options')) {
        state.options = state.options.filter((option) => option.question_id !== Number(params[0]));
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('DELETE FROM event_evaluation_questions')) {
        state.questions = state.questions.filter((question) => question.id !== Number(params[0]));
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith('UPDATE event_evaluation_forms SET updated_at')) return [{ affectedRows: 1 }];
      if (sql.includes('SELECT id, form_version_id, legacy_field')) {
        const versionId = Number(params[0]);
        return [[...state.questions]
          .filter((question) => Number(question.form_version_id) === versionId)
          .sort((left, right) => left.sort_order - right.sort_order)
          .map((question) => ({ ...question }))];
      }
      if (sql.includes('SELECT id, question_id, option_value')) {
        const questionIds = new Set(params.map(Number));
        return [[...state.options]
          .filter((option) => questionIds.has(option.question_id))
          .sort((left, right) => left.question_id - right.question_id || left.sort_order - right.sort_order)
          .map((option) => ({ ...option }))];
      }
      if (sql.includes('SELECT option_value, option_label, sort_order')) {
        const questionId = Number(params[0]);
        return [[...state.options]
          .filter((option) => option.question_id === questionId)
          .sort((left, right) => left.sort_order - right.sort_order)];
      }
      if (sql.startsWith('UPDATE event_evaluation_forms')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL in event evaluation test: ${sql}`);
    },
  };
  return { connection, state };
}

function authorizedInput(input = {}) {
  return { organizationId: 7, eventId: 21, actorId: 33, input };
}

test('all supported question types normalize with their appropriate settings', () => {
  const questions = [
    { type: 'star_rating', title: 'Rating' },
    { type: 'linear_scale', title: 'Scale', scaleMin: 0, scaleMax: 10 },
    { type: 'multiple_choice', title: 'Choice', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
    { type: 'checkboxes', title: 'Select all', options: [{ value: 'a' }, { value: 'b' }] },
    { type: 'short_answer', title: 'Short answer' },
    { type: 'paragraph', title: 'Paragraph' },
    { type: 'yes_no', title: 'Yes or no' },
    { type: 'dropdown', title: 'Dropdown', options: [{ value: 'a' }, { value: 'b' }] },
  ];
  const normalized = normalizeDraftInput({ title: 'Evaluation', questions });
  assert.deepEqual(normalized.questions.map((question) => question.type), questions.map((question) => question.type));
  assert.deepEqual(
    normalized.questions.filter((question) => ['multiple_choice', 'checkboxes', 'dropdown'].includes(question.type))
      .map((question) => question.options.length),
    [2, 2, 2]
  );
  assert.equal(normalized.questions[0].scaleMax, 5);
  assert.equal(normalized.questions[1].scaleMax, 10);
});

test('question validation rejects invalid types, choice options, scales, and duplicate ordering', () => {
  for (const questions of [
    [{ type: 'unknown', title: 'Unsupported' }],
    [{ type: 'multiple_choice', title: 'Choice', options: [{ value: 'only' }] }],
    [{ type: 'linear_scale', title: 'Scale', scaleMin: 5, scaleMax: 5 }],
    [{ type: 'short_answer', title: 'One', sortOrder: 1 }, { type: 'yes_no', title: 'Two', sortOrder: 1 }],
    [{ type: 'star_rating', title: 'Rating', scaleMin: 0 }],
    [{ type: 'dropdown', title: 'Menu', options: [{ value: 'x' }, { value: 'x' }] }],
  ]) {
    assert.throws(() => normalizeDraftInput({ questions }), EventEvaluationError);
  }
});

test('saving a draft creates core legacy questions and supports question edits, deletion, and reordering', async (t) => {
  const db = createEvaluationConnection();
  t.mock.method(pool, 'getConnection', async () => db.connection);

  const created = await saveEvaluationDraft(authorizedInput({
    title: 'Forum feedback',
    description: 'Tell us about the event.',
    questions: [
      { type: 'short_answer', title: 'First question', sortOrder: 1 },
      { type: 'yes_no', title: 'Second question', sortOrder: 2 },
    ],
  }));
  const originalCustom = created.version.questions.filter((question) => !question.legacyField);
  assert.equal(created.version.status, 'draft');
  assert.equal(created.version.title, 'Forum feedback');
  assert.deepEqual(created.version.questions.slice(0, 2).map((question) => question.legacyField), [
    'overall_rating',
    'written_comment',
  ]);
  assert.equal(db.state.forms[0].created_by, 33);
  assert.equal(db.state.committed, true);

  const updated = await saveEvaluationDraft(authorizedInput({
    questions: [
      { id: originalCustom[1].id, type: 'yes_no', title: 'Reordered and revised', sortOrder: 1 },
      { type: 'paragraph', title: 'New question', required: true, sortOrder: 2 },
    ],
  }));
  const revisedCustom = updated.version.questions.filter((question) => !question.legacyField);
  assert.deepEqual(revisedCustom.map((question) => question.title), ['Reordered and revised', 'New question']);
  assert.equal(revisedCustom.length, 2);
  assert.equal(revisedCustom[0].id, originalCustom[1].id);
  assert.equal(revisedCustom[0].title, 'Reordered and revised');
  assert.equal(revisedCustom[0].sortOrder, 1);
  assert.equal(revisedCustom[1].title, 'New question');
  assert.equal(db.state.questions.some((question) => question.id === originalCustom[0].id), false);
});

test('publishing freezes a version and subsequent edits start a cloned version', async (t) => {
  const db = createEvaluationConnection();
  t.mock.method(pool, 'getConnection', async () => db.connection);

  const firstDraft = await saveEvaluationDraft(authorizedInput({
    questions: [{ type: 'multiple_choice', title: 'Session', options: [{ value: 'a' }, { value: 'b' }] }],
  }));
  const firstPublished = await publishEvaluationDraft({
    organizationId: 7,
    eventId: 21,
    actorId: 33,
  });
  const firstPublishedQuestion = firstPublished.questions.find((question) => question.title === 'Session');
  assert.equal(firstPublished.status, 'published');

  const secondDraft = await saveEvaluationDraft(authorizedInput({
    title: 'Updated evaluation',
    questions: [{
      id: firstPublishedQuestion.id,
      type: 'multiple_choice',
      title: 'Updated session question',
      options: [{ value: 'morning' }, { value: 'afternoon' }],
    }],
  }));
  const secondQuestion = secondDraft.version.questions.find((question) => !question.legacyField);
  assert.equal(secondDraft.version.versionNumber, 2);
  assert.notEqual(secondQuestion.id, firstPublishedQuestion.id);
  assert.equal(secondQuestion.title, 'Updated session question');
  assert.equal(db.state.versions.find((version) => version.id === firstDraft.version.id).status, 'published');
  assert.equal(db.state.questions.find((question) => question.id === firstPublishedQuestion.id).question_text, 'Session');

  const secondPublished = await publishEvaluationDraft({ organizationId: 7, eventId: 21, actorId: 33 });
  assert.equal(secondPublished.status, 'published');
  assert.deepEqual(db.state.versions.map((version) => version.status), ['published', 'published']);
});

test('evaluation form management requires both an active PRO membership and explicit permission', async (t) => {
  const nonOfficer = createEvaluationConnection({
    membershipRows: [{ position_title: 'Treasurer' }],
  });
  const noPermission = createEvaluationConnection({ membershipRows: [] });
  const connections = [nonOfficer, noPermission];
  t.mock.method(pool, 'getConnection', async () => connections.shift().connection);

  for (const db of [nonOfficer, noPermission]) {
    await assert.rejects(
      saveEvaluationDraft(authorizedInput({ title: 'Not allowed' })),
      (error) => error instanceof EventEvaluationError && error.status === 403
    );
    assert.equal(db.state.forms.length, 0);
    assert.equal(db.state.rolledBack, true);
    const authorizationQuery = db.state.statements.find(({ sql }) => sql.includes('FROM organization_members om'));
    assert.match(authorizationQuery.sql, /up\.permission_key = 'organization\.event_edit'/);
    assert.match(authorizationQuery.sql, /om\.membership_status = 'active'/);
    assert.match(authorizationQuery.sql, /u\.account_status = 'active'/);
  }
});

test('participant eligibility requires registration, completed status, and no existing feedback', async () => {
  const eligible = createEvaluationConnection({ event: { id: 21, status: 'completed' } });
  assert.deepEqual(
    await assertParticipantEligibleForEvaluation(eligible.connection, 21, 33),
    { eventId: 21, userId: 33 }
  );

  for (const input of [
    { registrationRows: [] },
    { event: { id: 21, status: 'ongoing' } },
    { event: { id: 21, status: 'cancelled' } },
    { feedbackRows: [{ id: 42 }] },
  ]) {
    const db = createEvaluationConnection({ event: { id: 21, status: 'completed' }, ...input });
    await assert.rejects(
      assertParticipantEligibleForEvaluation(db.connection, 21, 33),
      EventEvaluationError
    );
  }
});

test('migration and fresh schema retain legacy feedback as the only submission record', () => {
  const root = path.join(__dirname, '..');
  const migration = fs.readFileSync(path.join(root, 'database', 'migrations', '043_event_evaluations.sql'), 'utf8');
  const feedbackMigration = fs.readFileSync(path.join(root, 'database', 'migrations', '042_event_feedback.sql'), 'utf8');
  const followup = fs.readFileSync(path.join(root, 'database', 'migrations', '044_event_evaluation_details.sql'), 'utf8');
  const schema = fs.readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8');
  assert.match(feedbackMigration, /UNIQUE KEY `uq_event_feedback_event_user`/);
  assert.doesNotMatch(migration, /SET feedback\.`rating`/);
  assert.doesNotMatch(migration, /SET feedback\.`review_text`/);
  assert.doesNotMatch(migration, /INSERT INTO `event_evaluation_answers`/i, 'legacy responses must not be copied into answer rows');
  assert.match(followup, /ADD COLUMN `question_description`/);
  assert.match(schema, /`title` VARCHAR\(255\) NOT NULL DEFAULT 'Event Evaluation'/);
  assert.match(schema, /`question_description` TEXT NULL/);
  assert.doesNotMatch(migration, /CREATE TABLE IF NOT EXISTS `event_evaluation_submissions`/);
});

test.after(async () => {
  await closePool();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { pool, closePool } = require('../config/database');
const {
  EventEvaluationError,
} = require('../services/event-evaluation.service');
const {
  getEventEvaluationResponses,
  getParticipantEvaluationAvailability,
  submitEventEvaluation,
} = require('../services/event-evaluation-responses.service');

const questions = [
  { id: 101, form_version_id: 501, legacy_field: 'overall_rating', question_type: 'star_rating', question_text: 'Overall rating', is_required: 1, sort_order: 1, scale_min: 1, scale_max: 5 },
  { id: 102, form_version_id: 501, legacy_field: 'written_comment', question_type: 'paragraph', question_text: 'Written comment', is_required: 1, sort_order: 2, scale_min: null, scale_max: null },
  { id: 103, form_version_id: 501, legacy_field: null, question_type: 'linear_scale', question_text: 'Organization', is_required: 0, sort_order: 3, scale_min: 0, scale_max: 10 },
  { id: 104, form_version_id: 501, legacy_field: null, question_type: 'multiple_choice', question_text: 'Best part', is_required: 1, sort_order: 4, scale_min: null, scale_max: null },
  { id: 105, form_version_id: 501, legacy_field: null, question_type: 'checkboxes', question_text: 'Select topics', is_required: 1, sort_order: 5, scale_min: null, scale_max: null },
  { id: 106, form_version_id: 501, legacy_field: null, question_type: 'short_answer', question_text: 'One word', is_required: 0, sort_order: 6, scale_min: null, scale_max: null },
  { id: 107, form_version_id: 501, legacy_field: null, question_type: 'paragraph', question_text: 'More details', is_required: 0, sort_order: 7, scale_min: null, scale_max: null },
  { id: 108, form_version_id: 501, legacy_field: null, question_type: 'yes_no', question_text: 'Would attend again?', is_required: 1, sort_order: 8, scale_min: null, scale_max: null },
  { id: 109, form_version_id: 501, legacy_field: null, question_type: 'dropdown', question_text: 'Venue', is_required: 0, sort_order: 9, scale_min: null, scale_max: null },
];

const options = [
  { id: 301, question_id: 104, option_value: 'workshop', option_label: 'Workshop', sort_order: 1 },
  { id: 302, question_id: 104, option_value: 'speakers', option_label: 'Speakers', sort_order: 2 },
  { id: 401, question_id: 105, option_value: 'planning', option_label: 'Planning', sort_order: 1 },
  { id: 402, question_id: 105, option_value: 'activities', option_label: 'Activities', sort_order: 2 },
  { id: 501, question_id: 109, option_value: 'auditorium', option_label: 'Auditorium', sort_order: 1 },
  { id: 502, question_id: 109, option_value: 'gym', option_label: 'Gym', sort_order: 2 },
];

function validAnswers() {
  return [
    { questionId: 101, value: 5 },
    { questionId: 102, value: 'A thoughtful event.' },
    { questionId: 103, value: '8' },
    { questionId: 104, optionId: 301 },
    { questionId: 105, optionIds: [401, 402] },
    { questionId: 106, value: 'Excellent' },
    { questionId: 107, value: 'The activity was well organized.' },
    { questionId: 108, value: false },
    { questionId: 109, optionId: 501 },
  ];
}

function createConnection(overrides = {}) {
  const state = {
    eventRows: [{ id: 21, organization_id: 7, title: 'Student Forum', status: 'completed' }],
    registrationRows: [{ id: 31 }],
    existingFeedbackRows: [],
    formRows: [{ id: 41, event_id: 21 }],
    versionRows: [{ id: 501, form_id: 41, version_number: 1, status: 'published', title: 'Forum Evaluation' }],
    questions,
    options,
    membershipRows: [{ position_title: 'Public Relations Officer' }],
    responseFeedbackRows: [],
    responseAnswerRows: [],
    responseAnswerOptionRows: [],
    insertedFeedback: [],
    insertedAnswers: [],
    insertedAnswerOptions: [],
    insertFeedbackError: null,
    failAnswerInsert: false,
    committed: false,
    rolledBack: false,
    released: false,
    statements: [],
    ...overrides,
  };
  let transactionSnapshot;
  const connection = {
    async beginTransaction() {
      transactionSnapshot = {
        insertedFeedback: [...state.insertedFeedback],
        insertedAnswers: [...state.insertedAnswers],
        insertedAnswerOptions: [...state.insertedAnswerOptions],
      };
    },
    async commit() {
      state.committed = true;
    },
    async rollback() {
      state.rolledBack = true;
      if (transactionSnapshot) {
        state.insertedFeedback = transactionSnapshot.insertedFeedback;
        state.insertedAnswers = transactionSnapshot.insertedAnswers;
        state.insertedAnswerOptions = transactionSnapshot.insertedAnswerOptions;
      }
    },
    release() {
      state.released = true;
    },
    async execute(sql, params = []) {
      state.statements.push({ sql, params });
      if (sql.includes('FROM organization_members om')) return [state.membershipRows];
      if (sql.includes('FROM events')) {
        const eventId = Number(params[0]);
        const organizationId = sql.includes('organization_id = ?') ? Number(params[1]) : null;
        return [state.eventRows.filter((row) => (
          Number(row.id) === eventId
          && (organizationId === null || Number(row.organization_id) === organizationId)
        ))];
      }
      if (sql.includes('FROM event_registrations')) return [state.registrationRows];
      if (sql.includes('FROM event_feedback') && sql.includes('WHERE event_id = ? AND user_id = ?')) {
        return [state.existingFeedbackRows];
      }
      if (sql.includes('FROM event_evaluation_forms') && sql.includes('WHERE event_id')) {
        return [state.formRows.filter((row) => Number(row.event_id) === Number(params[0]))];
      }
      if (sql.includes('FROM event_evaluation_form_versions') && sql.includes("status = 'published'")) {
        const versions = state.versionRows
          .filter((row) => Number(row.form_id) === Number(params[0]) && row.status === 'published')
          .sort((left, right) => left.version_number - right.version_number);
        return [sql.includes('LIMIT 1') ? versions.slice(-1) : versions];
      }
      if (sql.includes('FROM event_evaluation_questions')) {
        const ids = sql.includes('form_version_id = ?')
          ? state.questions.filter((row) => Number(row.form_version_id) === Number(params[0]))
          : state.questions.filter((row) => params.map(Number).includes(Number(row.form_version_id)));
        return [ids];
      }
      if (sql.includes('FROM event_evaluation_question_options')) {
        const questionIds = params.map(Number);
        return [state.options.filter((row) => questionIds.includes(Number(row.question_id)))];
      }
      if (sql.startsWith('INSERT INTO event_feedback')) {
        if (state.insertFeedbackError) throw state.insertFeedbackError;
        const row = {
          id: 8001,
          event_id: params[0],
          user_id: params[1],
          evaluation_form_id: params[2],
          evaluation_form_version_id: params[3],
          rating: params[4],
          review_text: params[5],
        };
        state.insertedFeedback.push(row);
        return [{ insertId: row.id }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_answers')) {
        if (state.failAnswerInsert) throw new Error('answer insert failed');
        const row = {
          id: 9000 + state.insertedAnswers.length,
          feedback_id: params[0],
          form_version_id: params[1],
          question_id: params[2],
          answer_text: params[3],
          answer_number: params[4],
          answer_boolean: params[5],
        };
        state.insertedAnswers.push(row);
        return [{ insertId: row.id }];
      }
      if (sql.startsWith('INSERT INTO event_evaluation_answer_options')) {
        state.insertedAnswerOptions.push({
          answer_id: params[0],
          question_id: params[1],
          option_id: params[2],
        });
        return [{ affectedRows: 1 }];
      }
      if (sql.includes('FROM event_feedback feedback')) return [state.responseFeedbackRows];
      if (sql.includes('FROM event_evaluation_answers')) return [state.responseAnswerRows];
      if (sql.includes('FROM event_evaluation_answer_options')) return [state.responseAnswerOptionRows];
      throw new Error(`Unexpected SQL in evaluation response test: ${sql}`);
    },
  };
  return { connection, state };
}

function mockConnection(t, db) {
  t.mock.method(pool, 'getConnection', async () => db.connection);
}

function mockVisibleActivity(t, overrides = {}) {
  const event = {
    id: 21,
    organization_id: 7,
    title: 'Student Forum',
    status: 'completed',
    start_at: new Date('2026-01-01T10:00:00Z'),
    end_at: new Date('2026-01-01T12:00:00Z'),
    registration_opens_at: null,
    registration_closes_at: null,
    capacity: 100,
    waitlist_enabled: 0,
    registered_count: 10,
    user_registration_status: 'registered',
    user_waitlist_pos: null,
    user_registered_at: new Date('2025-12-01T10:00:00Z'),
    ...overrides,
  };
  t.mock.method(pool, 'execute', async (sql) => {
    assert.match(sql, /FROM events e/);
    return [[event]];
  });
}

test('eligible participants submit all supported answer formats using event_feedback as the canonical record', async (t) => {
  const db = createConnection();
  mockConnection(t, db);

  const result = await submitEventEvaluation({ eventId: 21, userId: 33, answers: validAnswers() });

  assert.deepEqual(result, { id: 8001, formId: 41, formVersionId: 501, versionNumber: 1 });
  assert.equal(db.state.committed, true);
  assert.equal(db.state.rolledBack, false);
  assert.deepEqual(db.state.insertedFeedback[0], {
    id: 8001,
    event_id: 21,
    user_id: 33,
    evaluation_form_id: 41,
    evaluation_form_version_id: 501,
    rating: 5,
    review_text: 'A thoughtful event.',
  });
  assert.equal(db.state.insertedAnswers.length, 7);
  assert.equal(db.state.insertedAnswerOptions.length, 4);
  assert.ok(!db.state.insertedAnswers.some((answer) => [101, 102].includes(answer.question_id)));
  assert.deepEqual(db.state.insertedAnswers.find((answer) => answer.question_id === 108).answer_boolean, 0);
  assert.deepEqual(db.state.insertedAnswers.find((answer) => answer.question_id === 103).answer_number, 8);
});

test('student availability returns precise eligibility states and the current published form', async (t) => {
  const cases = [
    { name: 'not registered', event: { user_registration_status: null }, db: {}, expected: 'not_registered' },
    { name: 'event not completed', event: { status: 'published' }, db: {}, expected: 'not_completed' },
    { name: 'event cancelled', event: { status: 'cancelled' }, db: {}, expected: 'cancelled' },
    { name: 'already submitted', event: {}, db: { existingFeedbackRows: [{ id: 500 }] }, expected: 'already_submitted' },
    { name: 'no published form', event: {}, db: { versionRows: [] }, expected: 'no_published_form' },
  ];

  for (const item of cases) {
    await t.test(item.name, async (subtest) => {
      const db = createConnection(item.db);
      mockConnection(subtest, db);
      mockVisibleActivity(subtest, item.event);
      const result = await getParticipantEvaluationAvailability({ eventId: 21, userId: 33 });
      assert.equal(result.state, item.expected);
    });
  }

  await t.test('eligible participant receives ordered published questions and options', async (subtest) => {
    const db = createConnection();
    mockConnection(subtest, db);
    mockVisibleActivity(subtest);

    const result = await getParticipantEvaluationAvailability({ eventId: 21, userId: 33 });

    assert.equal(result.state, 'eligible');
    assert.equal(result.form.versionId, 501);
    assert.deepEqual(result.form.questions.map((question) => question.id), questions.map((question) => question.id));
    assert.deepEqual(result.form.questions.find((question) => question.id === 104).options.map((option) => option.id), [301, 302]);
    assert.equal(result.form.questions.find((question) => question.id === 104).required, true);
  });
});

test('submission rejects ineligible users, incomplete events, unpublished forms, and duplicate feedback', async (t) => {
  const cases = [
    { name: 'unregistered user', overrides: { registrationRows: [] }, status: 403 },
    { name: 'event not completed', overrides: { eventRows: [{ id: 21, status: 'ongoing' }] }, status: 409 },
    { name: 'no published form', overrides: { versionRows: [] }, status: 409 },
    { name: 'existing feedback', overrides: { existingFeedbackRows: [{ id: 50 }] }, status: 409 },
  ];

  for (const item of cases) {
    await t.test(item.name, async (subtest) => {
      const db = createConnection(item.overrides);
      mockConnection(subtest, db);
      await assert.rejects(
        submitEventEvaluation({ eventId: 21, userId: 33, answers: validAnswers() }),
        (error) => error instanceof EventEvaluationError && error.status === item.status
      );
      assert.equal(db.state.committed, false);
      assert.equal(db.state.insertedFeedback.length, 0);
    });
  }
});

test('submission rejects missing required answers and manipulated question or option identifiers', async (t) => {
  const cases = [
    { name: 'missing required comment', answers: validAnswers().filter((answer) => answer.questionId !== 102) },
    { name: 'unknown question', answers: [...validAnswers(), { questionId: 9999, value: 'Injected' }] },
    {
      name: 'option from another question',
      answers: validAnswers().map((answer) => (
        answer.questionId === 104 ? { ...answer, optionId: 401 } : answer
      )),
    },
    {
      name: 'invalid answer type',
      answers: validAnswers().map((answer) => (
        answer.questionId === 108 ? { ...answer, value: 'yes' } : answer
      )),
    },
    {
      name: 'out-of-range scale',
      answers: validAnswers().map((answer) => (
        answer.questionId === 103 ? { ...answer, value: 11 } : answer
      )),
    },
    {
      name: 'duplicate question',
      answers: [...validAnswers(), { questionId: 101, value: 4 }],
    },
  ];

  for (const item of cases) {
    await t.test(item.name, async (subtest) => {
      const db = createConnection();
      mockConnection(subtest, db);
      await assert.rejects(
        submitEventEvaluation({ eventId: 21, userId: 33, answers: item.answers }),
        (error) => error instanceof EventEvaluationError && error.status === 400
      );
      assert.equal(db.state.insertedFeedback.length, 0);
    });
  }
});

test('optional empty answers are omitted and duplicate-key races return a conflict', async (t) => {
  const optionalAnswers = validAnswers().filter((answer) => ![103, 106, 107, 109].includes(answer.questionId));
  optionalAnswers.push(
    { questionId: 103, value: '' },
    { questionId: 106, value: '   ' },
    { questionId: 107, value: null },
    { questionId: 109, optionId: '' }
  );
  const db = createConnection();
  mockConnection(t, db);
  await submitEventEvaluation({ eventId: 21, userId: 33, answers: optionalAnswers });
  assert.equal(db.state.insertedAnswers.length, 3);

  const duplicateDb = createConnection({
    insertFeedbackError: Object.assign(new Error('duplicate key'), { code: 'ER_DUP_ENTRY' }),
  });
  mockConnection(t, duplicateDb);
  await assert.rejects(
    submitEventEvaluation({ eventId: 21, userId: 33, answers: validAnswers() }),
    (error) => error instanceof EventEvaluationError && error.status === 409
  );
  assert.equal(duplicateDb.state.rolledBack, true);
});

test('an answer insert failure rolls back the canonical feedback and all answer rows', async (t) => {
  const db = createConnection({ failAnswerInsert: true });
  mockConnection(t, db);

  await assert.rejects(
    submitEventEvaluation({ eventId: 21, userId: 33, answers: validAnswers() }),
    /answer insert failed/
  );
  assert.equal(db.state.rolledBack, true);
  assert.equal(db.state.insertedFeedback.length, 0);
  assert.equal(db.state.insertedAnswers.length, 0);
});

test('organization response access is scoped and summaries omit sensitive respondent identifiers', async (t) => {
  const db = createConnection({
    responseFeedbackRows: [
      { id: 701, evaluation_form_version_id: 501, rating: 4, review_text: 'Great', created_at: '2026-01-01', first_name: 'Ada', middle_name: null, last_name: 'Lovelace' },
      { id: 702, evaluation_form_version_id: 501, rating: 2, review_text: 'Could improve', created_at: '2026-01-02', first_name: 'Grace', middle_name: null, last_name: 'Hopper' },
      { id: 703, evaluation_form_version_id: null, rating: 5, review_text: 'Legacy review', created_at: '2025-12-01', first_name: 'Legacy', middle_name: null, last_name: 'Participant' },
    ],
    responseAnswerRows: [
      { id: 901, feedback_id: 701, form_version_id: 501, question_id: 103, answer_number: 8, answer_text: null, answer_boolean: null },
      { id: 902, feedback_id: 702, form_version_id: 501, question_id: 103, answer_number: 4, answer_text: null, answer_boolean: null },
      { id: 903, feedback_id: 701, form_version_id: 501, question_id: 104, answer_number: null, answer_text: null, answer_boolean: null },
      { id: 904, feedback_id: 702, form_version_id: 501, question_id: 104, answer_number: null, answer_text: null, answer_boolean: null },
    ],
    responseAnswerOptionRows: [
      { answer_id: 903, question_id: 104, option_id: 301, option_value: 'workshop', option_label: 'Workshop', sort_order: 1 },
      { answer_id: 904, question_id: 104, option_id: 302, option_value: 'speakers', option_label: 'Speakers', sort_order: 2 },
    ],
  });
  mockConnection(t, db);

  const result = await getEventEvaluationResponses({ organizationId: 7, eventId: 21, actorId: 33 });

  assert.equal(result.versions.length, 1);
  assert.equal(result.versions[0].summary.totalSubmissions, 2);
  assert.equal(result.versions[0].summary.averageRating, 3);
  assert.deepEqual(result.versions[0].summary.linearScaleAverages[0], {
    questionId: 103,
    average: 6,
    responseCount: 2,
  });
  assert.deepEqual(result.versions[0].summary.choiceCounts[0].options.map((option) => option.count), [1, 1]);
  assert.equal('respondentName' in result.versions[0].submissions[0], false);
  assert.equal(result.versions[0].submissions[0].answers.find((answer) => answer.questionId === 101).value, 4);
  assert.equal(result.legacySubmissions.length, 1);
  assert.equal(result.legacySubmissions[0].rating, 5);
  assert.equal('respondentName' in result.legacySubmissions[0], false);
  assert.equal(JSON.stringify(result).includes('Ada'), false);
  assert.equal(JSON.stringify(result).includes('Grace'), false);
  assert.equal(JSON.stringify(result).includes('user_id'), false);
  assert.equal(JSON.stringify(result).includes('student_id'), false);
  assert.equal(JSON.stringify(result).includes('email'), false);
});

test('officers cannot retrieve responses for events owned by another organization', async (t) => {
  const db = createConnection({
    eventRows: [{ id: 21, organization_id: 8, title: 'Other event', status: 'completed' }],
  });
  mockConnection(t, db);

  await assert.rejects(
    getEventEvaluationResponses({ organizationId: 7, eventId: 21, actorId: 33 }),
    (error) => error instanceof EventEvaluationError && error.status === 404
  );
  assert.equal(db.state.statements.some((statement) => statement.sql.includes('FROM event_feedback feedback')), false);
});

test.after(async () => {
  await closePool();
});

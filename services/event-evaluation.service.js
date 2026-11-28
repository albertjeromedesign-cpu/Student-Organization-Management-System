const { pool } = require('../config/database');
const { isPublicRelationsOfficer } = require('./organization-branding.service');

const QUESTION_TYPES = new Set([
  'star_rating',
  'linear_scale',
  'multiple_choice',
  'checkboxes',
  'short_answer',
  'paragraph',
  'yes_no',
  'dropdown',
]);
const OPTION_TYPES = new Set(['multiple_choice', 'checkboxes', 'dropdown']);
const SCALE_TYPES = new Set(['star_rating', 'linear_scale']);
const MAX_QUESTIONS = 100;
const MAX_OPTIONS = 100;

class EventEvaluationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'EventEvaluationError';
    this.status = status;
  }
}

function positiveId(value, label) {
  const normalized = String(value);
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new EventEvaluationError(`Invalid ${label}.`, 400);
  }
  const id = Number(normalized);
  if (!Number.isSafeInteger(id)) throw new EventEvaluationError(`Invalid ${label}.`, 400);
  return id;
}

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeOptionalText(value, field, maxLength) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new EventEvaluationError(`${field} must be text.`, 400);
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new EventEvaluationError(`${field} must be ${maxLength} characters or fewer.`, 400);
  }
  return normalized || null;
}

function normalizeRequiredText(value, field, maxLength) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new EventEvaluationError(`${field} is required.`, 400);
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new EventEvaluationError(`${field} must be ${maxLength} characters or fewer.`, 400);
  }
  return normalized;
}

function normalizeInteger(value, field, { min, max } = {}) {
  const normalized = typeof value === 'string' && value.trim() ? Number(value) : value;
  if (!Number.isSafeInteger(normalized)
    || (min !== undefined && normalized < min)
    || (max !== undefined && normalized > max)) {
    throw new EventEvaluationError(`${field} must be a valid integer.`, 400);
  }
  return normalized;
}

function normalizeOptions(options, type) {
  if (!OPTION_TYPES.has(type)) {
    if (options !== undefined && options !== null && (!Array.isArray(options) || options.length > 0)) {
      throw new EventEvaluationError('Answer options are only allowed for choice questions.', 400);
    }
    return [];
  }

  if (!Array.isArray(options) || options.length < 2 || options.length > MAX_OPTIONS) {
    throw new EventEvaluationError(`Choice questions require between 2 and ${MAX_OPTIONS} options.`, 400);
  }

  const seenValues = new Set();
  const seenOrders = new Set();
  return options.map((option, index) => {
    if (!option || typeof option !== 'object' || Array.isArray(option)) {
      throw new EventEvaluationError('Each answer option must include a value and label.', 400);
    }
    const value = normalizeRequiredText(option.value, 'Option value', 255);
    const label = normalizeRequiredText(option.label === undefined ? option.value : option.label, 'Option label', 255);
    const sortOrder = normalizeInteger(option.sortOrder === undefined ? index + 1 : option.sortOrder, 'Option order', {
      min: 1,
      max: MAX_OPTIONS,
    });
    if (seenValues.has(value)) throw new EventEvaluationError('Answer option values must be unique.', 400);
    if (seenOrders.has(sortOrder)) throw new EventEvaluationError('Answer option order values must be unique.', 400);
    seenValues.add(value);
    seenOrders.add(sortOrder);
    return { value, label, sortOrder };
  }).sort((left, right) => left.sortOrder - right.sortOrder);
}

function normalizeQuestion(question, index, seenIds, seenOrders) {
  if (!question || typeof question !== 'object' || Array.isArray(question)) {
    throw new EventEvaluationError('Each question must be an object.', 400);
  }
  if (question.legacyField) {
    throw new EventEvaluationError('The overall rating and written comment questions are system-managed.', 400);
  }

  const id = question.id === undefined || question.id === null
    ? null
    : positiveId(question.id, 'question identifier');
  if (id !== null) {
    if (seenIds.has(id)) throw new EventEvaluationError('Question identifiers must be unique.', 400);
    seenIds.add(id);
  }

  const type = question.type;
  if (typeof type !== 'string' || !QUESTION_TYPES.has(type)) {
    throw new EventEvaluationError('Choose a supported question type.', 400);
  }

  const title = normalizeRequiredText(question.title, 'Question title', 255);
  const description = normalizeOptionalText(question.description, 'Question description', 5000);
  const required = question.required === undefined ? false : question.required;
  if (typeof required !== 'boolean') {
    throw new EventEvaluationError('Question required must be true or false.', 400);
  }
  const sortOrder = normalizeInteger(question.sortOrder === undefined ? index + 1 : question.sortOrder, 'Question order', {
    min: 1,
    max: MAX_QUESTIONS,
  });
  if (seenOrders.has(sortOrder)) throw new EventEvaluationError('Question order values must be unique.', 400);
  seenOrders.add(sortOrder);

  let scaleMin = null;
  let scaleMax = null;
  let scaleMinLabel = null;
  let scaleMaxLabel = null;
  if (type === 'star_rating') {
    scaleMin = 1;
    scaleMax = 5;
    if ((question.scaleMin !== undefined && normalizeInteger(question.scaleMin, 'Star rating minimum') !== 1)
      || (question.scaleMax !== undefined && normalizeInteger(question.scaleMax, 'Star rating maximum') !== 5)) {
      throw new EventEvaluationError('Star ratings must use a scale from 1 to 5.', 400);
    }
    scaleMinLabel = normalizeOptionalText(question.scaleMinLabel, 'Minimum scale label', 100);
    scaleMaxLabel = normalizeOptionalText(question.scaleMaxLabel, 'Maximum scale label', 100);
  } else if (type === 'linear_scale') {
    scaleMin = normalizeInteger(question.scaleMin, 'Scale minimum', { min: -2147483648, max: 2147483647 });
    scaleMax = normalizeInteger(question.scaleMax, 'Scale maximum', { min: -2147483648, max: 2147483647 });
    if (scaleMax <= scaleMin) {
      throw new EventEvaluationError('Scale maximum must be greater than scale minimum.', 400);
    }
    scaleMinLabel = normalizeOptionalText(question.scaleMinLabel, 'Minimum scale label', 100);
    scaleMaxLabel = normalizeOptionalText(question.scaleMaxLabel, 'Maximum scale label', 100);
  } else if (['scaleMin', 'scaleMax', 'scaleMinLabel', 'scaleMaxLabel']
    .some((key) => question[key] !== undefined && question[key] !== null && question[key] !== '')) {
    throw new EventEvaluationError('Scale settings are only allowed for rating and linear-scale questions.', 400);
  }

  return {
    id,
    type,
    title,
    description,
    required,
    sortOrder,
    scaleMin,
    scaleMax,
    scaleMinLabel,
    scaleMaxLabel,
    options: normalizeOptions(question.options, type),
  };
}

function normalizeDraftInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new EventEvaluationError('A draft object is required.', 400);
  }

  const normalized = {};
  if (hasOwn(input, 'title')) {
    normalized.title = normalizeRequiredText(input.title, 'Form title', 255);
  }
  if (hasOwn(input, 'description')) {
    normalized.description = normalizeOptionalText(input.description, 'Form description', 5000);
  }
  if (hasOwn(input, 'questions')) {
    if (!Array.isArray(input.questions) || input.questions.length > MAX_QUESTIONS) {
      throw new EventEvaluationError(`Questions must be an array of up to ${MAX_QUESTIONS} items.`, 400);
    }
    const seenIds = new Set();
    const seenOrders = new Set();
    normalized.questions = input.questions
      .map((question, index) => normalizeQuestion(question, index, seenIds, seenOrders))
      .sort((left, right) => left.sortOrder - right.sortOrder);
  }
  return normalized;
}

async function assertParticipantEligibleForEvaluation(connection, eventId, userId) {
  const safeEventId = positiveId(eventId, 'event');
  const safeUserId = positiveId(userId, 'user');
  const [eventRows] = await connection.execute(
    'SELECT id, status FROM events WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
    [safeEventId]
  );
  if (eventRows.length === 0) throw new EventEvaluationError('Activity not found.', 404);

  const [registrationRows] = await connection.execute(
    `SELECT id
     FROM event_registrations
     WHERE event_id = ? AND user_id = ? AND status = 'registered'
     FOR UPDATE`,
    [safeEventId, safeUserId]
  );
  if (registrationRows.length === 0) {
    throw new EventEvaluationError('Only registered participants can submit an evaluation.', 403);
  }

  if (eventRows[0].status === 'cancelled') {
    throw new EventEvaluationError('Evaluations are unavailable because this event was cancelled.', 409);
  }
  if (eventRows[0].status !== 'completed') {
    throw new EventEvaluationError('Evaluations are available after the event is completed.', 409);
  }

  const [feedbackRows] = await connection.execute(
    'SELECT id FROM event_feedback WHERE event_id = ? AND user_id = ? FOR UPDATE',
    [safeEventId, safeUserId]
  );
  if (feedbackRows.length > 0) {
    throw new EventEvaluationError('You have already submitted feedback for this event.', 409);
  }

  return { eventId: safeEventId, userId: safeUserId };
}

async function assertEvaluationManager(connection, { organizationId, eventId, actorId }, lock = false) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const safeActorId = positiveId(actorId, 'user');
  const eventLock = lock ? ' FOR UPDATE' : '';
  const [eventRows] = await connection.execute(
    `SELECT id, organization_id, title, status
     FROM events
     WHERE id = ? AND organization_id = ? AND deleted_at IS NULL${eventLock}`,
    [safeEventId, safeOrganizationId]
  );
  if (eventRows.length === 0) throw new EventEvaluationError('Event not found in this organization.', 404);

  const membershipLock = lock ? ' FOR UPDATE' : '';
  const [membershipRows] = await connection.execute(
    `SELECT om.position_title
     FROM organization_members om
     INNER JOIN users u ON u.id = om.user_id
     INNER JOIN organizations o ON o.id = om.organization_id
     INNER JOIN user_permissions up
       ON up.user_id = om.user_id AND up.permission_key = 'organization.event_edit'
     WHERE om.organization_id = ? AND om.user_id = ?
       AND om.membership_status = 'active'
       AND u.account_status = 'active'
       AND o.organization_status = 'active'
     LIMIT 1${membershipLock}`,
    [safeOrganizationId, safeActorId]
  );
  if (!membershipRows.length || !isPublicRelationsOfficer(membershipRows[0].position_title)) {
    throw new EventEvaluationError(
      'An active Public Relations Officer with event-edit permission is required to manage evaluation forms.',
      403
    );
  }
  return eventRows[0];
}

async function withManagerTransaction(input, callback) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const event = await assertEvaluationManager(connection, input, true);
    const result = await callback(connection, event);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-evaluation] Failed to roll back an evaluation form update.', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function getFormForEvent(connection, eventId, lock = false) {
  const [rows] = await connection.execute(
    `SELECT id, event_id, created_by, created_at, updated_at
     FROM event_evaluation_forms
     WHERE event_id = ?${lock ? ' FOR UPDATE' : ''}`,
    [eventId]
  );
  return rows[0] || null;
}

async function loadVersionDetails(connection, versionRow) {
  const [questionRows] = await connection.execute(
    `SELECT id, form_version_id, legacy_field, question_type, question_text, question_description,
            is_required, sort_order, scale_min, scale_max, scale_min_label, scale_max_label
     FROM event_evaluation_questions
     WHERE form_version_id = ?
     ORDER BY sort_order, id`,
    [versionRow.id]
  );
  const optionRows = questionRows.length
    ? (await connection.execute(
      `SELECT id, question_id, option_value, option_label, sort_order
       FROM event_evaluation_question_options
       WHERE question_id IN (${questionRows.map(() => '?').join(', ')})
       ORDER BY question_id, sort_order, id`,
      questionRows.map((question) => question.id)
    ))[0]
    : [];
  const optionsByQuestion = new Map();
  for (const option of optionRows) {
    const key = String(option.question_id);
    if (!optionsByQuestion.has(key)) optionsByQuestion.set(key, []);
    optionsByQuestion.get(key).push({
      id: Number(option.id),
      value: option.option_value,
      label: option.option_label,
      sortOrder: Number(option.sort_order),
    });
  }

  return {
    id: Number(versionRow.id),
    formId: Number(versionRow.form_id),
    versionNumber: Number(versionRow.version_number),
    title: versionRow.title,
    description: versionRow.description,
    status: versionRow.status,
    createdAt: versionRow.created_at,
    publishedAt: versionRow.published_at,
    questions: questionRows.map((question) => ({
      id: Number(question.id),
      legacyField: question.legacy_field,
      type: question.question_type,
      title: question.question_text,
      description: question.question_description,
      required: Boolean(Number(question.is_required)),
      sortOrder: question.legacy_field ? Number(question.sort_order) : Number(question.sort_order) - 2,
      scaleMin: question.scale_min === null ? null : Number(question.scale_min),
      scaleMax: question.scale_max === null ? null : Number(question.scale_max),
      scaleMinLabel: question.scale_min_label,
      scaleMaxLabel: question.scale_max_label,
      options: optionsByQuestion.get(String(question.id)) || [],
    })),
  };
}

async function loadFormVersions(connection, formId, status) {
  const [rows] = await connection.execute(
    `SELECT id, form_id, version_number, title, description, status, created_at, published_at
     FROM event_evaluation_form_versions
     WHERE form_id = ? AND status = ?
     ORDER BY version_number DESC`,
    [formId, status]
  );
  return rows;
}

async function getEventEvaluation({ organizationId, eventId, actorId }) {
  const connection = await pool.getConnection();
  try {
    const event = await assertEvaluationManager(connection, { organizationId, eventId, actorId });
    const form = await getFormForEvent(connection, event.id);
    if (!form) {
      return {
        event: { id: Number(event.id), title: event.title, status: event.status },
        form: null,
        currentVersion: null,
        publishedVersions: [],
      };
    }
    const [drafts, publishedVersions] = await Promise.all([
      loadFormVersions(connection, form.id, 'draft'),
      loadFormVersions(connection, form.id, 'published'),
    ]);
    if (drafts.length > 1) {
      throw new EventEvaluationError('Multiple draft versions exist for this event form.', 409);
    }
    const currentRow = drafts[0] || publishedVersions[0] || null;
    return {
      event: { id: Number(event.id), title: event.title, status: event.status },
      form: {
        id: Number(form.id),
        eventId: Number(form.event_id),
        createdBy: form.created_by === null ? null : Number(form.created_by),
        createdAt: form.created_at,
        updatedAt: form.updated_at,
      },
      currentVersion: currentRow ? await loadVersionDetails(connection, currentRow) : null,
      publishedVersions: publishedVersions.map((version) => ({
        id: Number(version.id),
        versionNumber: Number(version.version_number),
        title: version.title,
        publishedAt: version.published_at,
      })),
    };
  } finally {
    connection.release();
  }
}

async function getPublishedEvaluationVersions({ organizationId, eventId, actorId }) {
  const connection = await pool.getConnection();
  try {
    const event = await assertEvaluationManager(connection, { organizationId, eventId, actorId });
    const form = await getFormForEvent(connection, event.id);
    if (!form) return [];
    const versions = await loadFormVersions(connection, form.id, 'published');
    const details = [];
    for (const version of versions) {
      details.push(await loadVersionDetails(connection, version));
    }
    return details;
  } finally {
    connection.release();
  }
}

async function insertCoreQuestions(connection, versionId) {
  await connection.execute(
    `INSERT INTO event_evaluation_questions
       (form_version_id, legacy_field, question_type, question_text, question_description,
        is_required, sort_order, scale_min, scale_max)
     VALUES
       (?, 'overall_rating', 'star_rating', 'Overall rating', NULL, 1, 1, 1, 5),
       (?, 'written_comment', 'paragraph', 'Written comment', NULL, 1, 2, NULL, NULL)`,
    [versionId, versionId]
  );
}

async function cloneQuestions(connection, sourceVersionId, targetVersionId) {
  const [questions] = await connection.execute(
    `SELECT id, legacy_field, question_type, question_text, question_description, is_required,
            sort_order, scale_min, scale_max, scale_min_label, scale_max_label
     FROM event_evaluation_questions
     WHERE form_version_id = ?
     ORDER BY sort_order, id`,
    [sourceVersionId]
  );
  const idMap = new Map();
  for (const question of questions) {
    const [result] = await connection.execute(
      `INSERT INTO event_evaluation_questions
         (form_version_id, legacy_field, question_type, question_text, question_description,
          is_required, sort_order, scale_min, scale_max, scale_min_label, scale_max_label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        targetVersionId,
        question.legacy_field,
        question.question_type,
        question.question_text,
        question.question_description,
        question.is_required,
        question.sort_order,
        question.scale_min,
        question.scale_max,
        question.scale_min_label,
        question.scale_max_label,
      ]
    );
    idMap.set(String(question.id), Number(result.insertId));
    const [options] = await connection.execute(
      `SELECT option_value, option_label, sort_order
       FROM event_evaluation_question_options
       WHERE question_id = ?
       ORDER BY sort_order, id`,
      [question.id]
    );
    for (const option of options) {
      await connection.execute(
        `INSERT INTO event_evaluation_question_options
           (question_id, option_value, option_label, sort_order)
         VALUES (?, ?, ?, ?)`,
        [result.insertId, option.option_value, option.option_label, option.sort_order]
      );
    }
  }
  return idMap;
}

async function syncDraftQuestions(connection, versionId, questions) {
  const [existingRows] = await connection.execute(
    `SELECT id
     FROM event_evaluation_questions
     WHERE form_version_id = ? AND legacy_field IS NULL
     FOR UPDATE`,
    [versionId]
  );
  const existingIds = new Set(existingRows.map((row) => String(row.id)));
  const suppliedIds = new Set(questions.filter((question) => question.id !== null).map((question) => String(question.id)));
  for (const questionId of suppliedIds) {
    if (!existingIds.has(questionId)) {
      throw new EventEvaluationError('A question does not belong to this draft version.', 400);
    }
  }

  for (const row of existingRows) {
    if (!suppliedIds.has(String(row.id))) {
      await connection.execute(
        'DELETE FROM event_evaluation_question_options WHERE question_id = ?',
        [row.id]
      );
      await connection.execute(
        'DELETE FROM event_evaluation_questions WHERE id = ? AND form_version_id = ? AND legacy_field IS NULL',
        [row.id, versionId]
      );
    }
  }

  const retainedRows = existingRows.filter((row) => suppliedIds.has(String(row.id)));
  for (let index = 0; index < retainedRows.length; index += 1) {
    await connection.execute(
      'UPDATE event_evaluation_questions SET sort_order = ? WHERE id = ? AND form_version_id = ? AND legacy_field IS NULL',
      [2000000000 + index, retainedRows[index].id, versionId]
    );
  }

  for (const question of questions) {
    const sortOrder = question.sortOrder + 2;
    let questionId = question.id;
    const values = [
      question.type,
      question.title,
      question.description,
      question.required ? 1 : 0,
      sortOrder,
      question.scaleMin,
      question.scaleMax,
      question.scaleMinLabel,
      question.scaleMaxLabel,
    ];
    if (questionId !== null) {
      await connection.execute(
        `UPDATE event_evaluation_questions
         SET question_type = ?, question_text = ?, question_description = ?, is_required = ?,
             sort_order = ?, scale_min = ?, scale_max = ?, scale_min_label = ?, scale_max_label = ?
         WHERE id = ? AND form_version_id = ? AND legacy_field IS NULL`,
        [...values, questionId, versionId]
      );
      await connection.execute(
        'DELETE FROM event_evaluation_question_options WHERE question_id = ?',
        [questionId]
      );
    } else {
      const [result] = await connection.execute(
        `INSERT INTO event_evaluation_questions
           (form_version_id, question_type, question_text, question_description, is_required,
            sort_order, scale_min, scale_max, scale_min_label, scale_max_label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [versionId, ...values]
      );
      questionId = Number(result.insertId);
    }

    for (const option of question.options) {
      await connection.execute(
        `INSERT INTO event_evaluation_question_options
           (question_id, option_value, option_label, sort_order)
         VALUES (?, ?, ?, ?)`,
        [questionId, option.value, option.label, option.sortOrder]
      );
    }
  }
}

async function saveEvaluationDraft({ organizationId, eventId, actorId, input }) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const safeActorId = positiveId(actorId, 'user');
  const draft = normalizeDraftInput(input);

  return withManagerTransaction(
    { organizationId: safeOrganizationId, eventId: safeEventId, actorId: safeActorId },
    async (connection, event) => {
      let form = await getFormForEvent(connection, event.id, true);
      if (!form) {
        const [result] = await connection.execute(
          'INSERT INTO event_evaluation_forms (event_id, created_by) VALUES (?, ?)',
          [event.id, safeActorId]
        );
        form = {
          id: Number(result.insertId),
          event_id: event.id,
        };
      }

      const [draftRows] = await connection.execute(
        `SELECT id, form_id, version_number, title, description, status, created_at, published_at
         FROM event_evaluation_form_versions
         WHERE form_id = ? AND status = 'draft'
         ORDER BY version_number DESC
         FOR UPDATE`,
        [form.id]
      );
      if (draftRows.length > 1) {
        throw new EventEvaluationError('Multiple draft versions exist for this event form.', 409);
      }

      let version = draftRows[0] || null;
      let sourceVersion = null;
      let clonedQuestionIds = new Map();
      if (!version) {
        const [publishedRows] = await connection.execute(
          `SELECT id, form_id, version_number, title, description, status, created_at, published_at
           FROM event_evaluation_form_versions
           WHERE form_id = ? AND status = 'published'
           ORDER BY version_number DESC
           LIMIT 1
           FOR UPDATE`,
          [form.id]
        );
        sourceVersion = publishedRows[0] || null;
        const [maxRows] = await connection.execute(
          'SELECT COALESCE(MAX(version_number), 0) AS max_version FROM event_evaluation_form_versions WHERE form_id = ?',
          [form.id]
        );
        const versionNumber = Number(maxRows[0].max_version) + 1;
        const title = hasOwn(draft, 'title')
          ? draft.title
          : sourceVersion?.title || `${event.title || 'Event'} Evaluation`.slice(0, 255);
        const description = hasOwn(draft, 'description')
          ? draft.description
          : sourceVersion?.description || null;
        const [insertedVersion] = await connection.execute(
          `INSERT INTO event_evaluation_form_versions
             (form_id, version_number, title, description, status, created_by)
           VALUES (?, ?, ?, ?, 'draft', ?)`,
          [form.id, versionNumber, title, description, safeActorId]
        );
        version = {
          id: Number(insertedVersion.insertId),
          form_id: Number(form.id),
          version_number: versionNumber,
          title,
          description,
          status: 'draft',
          created_at: new Date(),
          published_at: null,
        };
        clonedQuestionIds = sourceVersion
          ? await cloneQuestions(connection, sourceVersion.id, version.id)
          : (await insertCoreQuestions(connection, version.id), new Map());
      } else {
        const title = hasOwn(draft, 'title') ? draft.title : version.title;
        const description = hasOwn(draft, 'description') ? draft.description : version.description;
        await connection.execute(
          `UPDATE event_evaluation_form_versions
           SET title = ?, description = ?
           WHERE id = ? AND form_id = ? AND status = 'draft'`,
          [title, description, version.id, form.id]
        );
        version = { ...version, title, description };
      }

      if (hasOwn(draft, 'questions')) {
        const questions = draft.questions.map((question) => ({
          ...question,
          id: question.id === null
            ? null
            : (clonedQuestionIds.get(String(question.id)) || question.id),
        }));
        await syncDraftQuestions(connection, version.id, questions);
      }
      await connection.execute(
        'UPDATE event_evaluation_forms SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [form.id]
      );

      const result = await loadVersionDetails(connection, version);
      return { formId: Number(form.id), version: result };
    }
  );
}

async function validateDraftForPublishing(connection, version) {
  normalizeRequiredText(version.title, 'Form title', 255);
  const [rows] = await connection.execute(
    `SELECT question.id, question.legacy_field, question.question_type, question.question_text,
            question.is_required, question.scale_min, question.scale_max,
            COUNT(option.id) AS option_count
     FROM event_evaluation_questions question
     LEFT JOIN event_evaluation_question_options option ON option.question_id = question.id
     WHERE question.form_version_id = ?
     GROUP BY question.id, question.legacy_field, question.question_type, question.is_required,
              question.question_text, question.scale_min, question.scale_max
     ORDER BY question.sort_order, question.id`,
    [version.id]
  );
  const coreQuestions = new Map(rows.filter((row) => row.legacy_field).map((row) => [row.legacy_field, row]));
  const rating = coreQuestions.get('overall_rating');
  const comment = coreQuestions.get('written_comment');
  if (!rating || rating.question_type !== 'star_rating' || !Number(rating.is_required)
    || Number(rating.scale_min) !== 1 || Number(rating.scale_max) !== 5
    || !comment || comment.question_type !== 'paragraph' || !Number(comment.is_required)) {
    throw new EventEvaluationError('The required overall rating and written comment questions are missing or invalid.', 409);
  }
  for (const row of rows) {
    normalizeRequiredText(row.question_text, 'Question title', 255);
    const optionCount = Number(row.option_count);
    if (OPTION_TYPES.has(row.question_type) && optionCount < 2) {
      throw new EventEvaluationError('Each choice question must have at least two answer options.', 409);
    }
    if (!OPTION_TYPES.has(row.question_type) && optionCount !== 0) {
      throw new EventEvaluationError('Only choice questions may contain answer options.', 409);
    }
    if (SCALE_TYPES.has(row.question_type)
      && (row.scale_min === null || row.scale_max === null || Number(row.scale_max) <= Number(row.scale_min))) {
      throw new EventEvaluationError('A rating or linear scale question has invalid scale limits.', 409);
    }
    if (row.question_type === 'star_rating'
      && (Number(row.scale_min) !== 1 || Number(row.scale_max) !== 5)) {
      throw new EventEvaluationError('Star ratings must use a scale from 1 to 5.', 409);
    }
  }
}

async function publishEvaluationDraft({ organizationId, eventId, actorId }) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const safeActorId = positiveId(actorId, 'user');
  return withManagerTransaction(
    { organizationId: safeOrganizationId, eventId: safeEventId, actorId: safeActorId },
    async (connection, event) => {
      const form = await getFormForEvent(connection, event.id, true);
      if (!form) throw new EventEvaluationError('Create a draft before publishing an evaluation form.', 404);
      const [rows] = await connection.execute(
        `SELECT id, form_id, version_number, title, description, status, created_at, published_at
         FROM event_evaluation_form_versions
         WHERE form_id = ? AND status = 'draft'
         ORDER BY version_number DESC
         FOR UPDATE`,
        [form.id]
      );
      if (!rows.length) throw new EventEvaluationError('There is no draft evaluation form to publish.', 409);
      if (rows.length > 1) throw new EventEvaluationError('Multiple draft versions exist for this event form.', 409);
      const draft = rows[0];
      await validateDraftForPublishing(connection, draft);
      const [result] = await connection.execute(
        `UPDATE event_evaluation_form_versions
         SET status = 'published', published_by = ?, published_at = CURRENT_TIMESTAMP
         WHERE id = ? AND form_id = ? AND status = 'draft'`,
        [safeActorId, draft.id, form.id]
      );
      if (result.affectedRows !== 1) {
        throw new EventEvaluationError('The evaluation draft changed before it could be published.', 409);
      }
      const published = { ...draft, status: 'published', published_at: new Date() };
      return loadVersionDetails(connection, published);
    }
  );
}

module.exports = {
  EventEvaluationError,
  assertEvaluationManager,
  assertParticipantEligibleForEvaluation,
  getEventEvaluation,
  getPublishedEvaluationVersions,
  normalizeDraftInput,
  publishEvaluationDraft,
  saveEvaluationDraft,
};

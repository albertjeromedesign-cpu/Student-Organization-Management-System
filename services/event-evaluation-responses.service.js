const { pool } = require('../config/database');
const { getActivityById } = require('./activity.service');
const {
  assertEvaluationManager,
  assertParticipantEligibleForEvaluation,
  EventEvaluationError,
} = require('./event-evaluation.service');

const CHOICE_TYPES = new Set(['multiple_choice', 'checkboxes', 'dropdown']);
const TEXT_TYPES = new Set(['short_answer', 'paragraph']);
const MAX_LEGACY_REVIEW_LENGTH = 2000;
const MAX_TEXT_ANSWER_BYTES = 65535;

function positiveId(value, label) {
  const normalized = String(value);
  if (!/^[1-9]\d*$/.test(normalized)) {
    throw new EventEvaluationError(`Invalid ${label}.`, 400);
  }
  const id = Number(normalized);
  if (!Number.isSafeInteger(id)) throw new EventEvaluationError(`Invalid ${label}.`, 400);
  return id;
}

function parseIntegerAnswer(value, label) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'string' && /^-?(0|[1-9]\d*)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  throw new EventEvaluationError(`${label} must be an integer.`, 400);
}

function isEmptyAnswer(value) {
  return value === undefined || value === null || value === '';
}

function assertAnswerKeys(answer, allowedKeys) {
  for (const key of Object.keys(answer)) {
    if (!allowedKeys.includes(key)) {
      throw new EventEvaluationError(`Unexpected answer field: ${key}.`, 400);
    }
  }
}

function normalizeTextAnswer(value, question, required) {
  if (isEmptyAnswer(value) && !required) return null;
  if (typeof value !== 'string') {
    throw new EventEvaluationError('Text answers must be strings.', 400);
  }
  const normalized = value.trim();
  if (!normalized && !required) return null;
  if (!normalized) throw new EventEvaluationError('A required question is unanswered.', 400);
  if (question.legacy_field === 'written_comment' && normalized.length > MAX_LEGACY_REVIEW_LENGTH) {
    throw new EventEvaluationError(
      `The written comment must be ${MAX_LEGACY_REVIEW_LENGTH} characters or fewer.`,
      400
    );
  }
  if (Buffer.byteLength(normalized, 'utf8') > MAX_TEXT_ANSWER_BYTES) {
    throw new EventEvaluationError('Text answers are too long.', 400);
  }
  return normalized;
}

function normalizeBooleanAnswer(value, required) {
  if (isEmptyAnswer(value) && !required) return null;
  if (value === true || value === 'true' || value === '1' || value === 1) return true;
  if (value === false || value === 'false' || value === '0' || value === 0) return false;
  throw new EventEvaluationError('Yes/No answers must be true or false.', 400);
}

function normalizeSubmittedAnswers(questions, optionRows, submittedAnswers) {
  if (!Array.isArray(submittedAnswers) || submittedAnswers.length > questions.length) {
    throw new EventEvaluationError('Answers must be an array with no more than one entry per question.', 400);
  }

  const questionById = new Map(questions.map((question) => [String(question.id), question]));
  const optionsByQuestion = new Map();
  for (const option of optionRows) {
    const key = String(option.question_id);
    if (!optionsByQuestion.has(key)) optionsByQuestion.set(key, []);
    optionsByQuestion.get(key).push(option);
  }

  const answersByQuestion = new Map();
  for (const answer of submittedAnswers) {
    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
      throw new EventEvaluationError('Each answer must be an object.', 400);
    }
    const questionId = positiveId(answer.questionId, 'question identifier');
    const question = questionById.get(String(questionId));
    if (!question) throw new EventEvaluationError('An answer references a question outside the published form.', 400);
    if (answersByQuestion.has(String(questionId))) {
      throw new EventEvaluationError('A question may be answered only once.', 400);
    }

    const required = Number(question.is_required) === 1;
    const type = question.question_type;
    let normalized = {
      questionId,
      legacyField: question.legacy_field,
      type,
      hasValue: true,
      answerText: null,
      answerNumber: null,
      answerBoolean: null,
      optionIds: [],
    };

    if (CHOICE_TYPES.has(type)) {
      const allowedKeys = type === 'checkboxes'
        ? ['questionId', 'optionIds']
        : ['questionId', 'optionId'];
      assertAnswerKeys(answer, allowedKeys);
      const availableOptions = optionsByQuestion.get(String(questionId)) || [];
      const optionById = new Map(availableOptions.map((option) => [String(option.id), option]));
      if (type === 'checkboxes') {
        if (answer.optionIds === undefined || answer.optionIds === null) {
          normalized.optionIds = [];
        } else if (!Array.isArray(answer.optionIds)) {
          throw new EventEvaluationError('Checkbox answers must be an array of option identifiers.', 400);
        } else {
          const seenOptionIds = new Set();
          for (const optionIdValue of answer.optionIds) {
            const optionId = positiveId(optionIdValue, 'option identifier');
            if (seenOptionIds.has(String(optionId))) {
              throw new EventEvaluationError('Checkbox answers cannot repeat an option.', 400);
            }
            if (!optionById.has(String(optionId))) {
              throw new EventEvaluationError('An answer references an option outside its question.', 400);
            }
            seenOptionIds.add(String(optionId));
            normalized.optionIds.push(optionId);
          }
        }
      } else if (isEmptyAnswer(answer.optionId)) {
        normalized.optionIds = [];
      } else {
        const optionId = positiveId(answer.optionId, 'option identifier');
        if (!optionById.has(String(optionId))) {
          throw new EventEvaluationError('An answer references an option outside its question.', 400);
        }
        normalized.optionIds = [optionId];
      }
      if (!normalized.optionIds.length) {
        if (required) throw new EventEvaluationError('A required question is unanswered.', 400);
        normalized.hasValue = false;
      }
    } else {
      assertAnswerKeys(answer, ['questionId', 'value']);
      const value = answer.value;
      if (type === 'star_rating' || type === 'linear_scale') {
        if (isEmptyAnswer(value) && !required) {
          normalized.hasValue = false;
        } else {
          const numericValue = parseIntegerAnswer(value, 'Numeric answer');
          const min = Number(question.scale_min);
          const max = Number(question.scale_max);
          if (numericValue < min || numericValue > max) {
            throw new EventEvaluationError(`Answer must be between ${min} and ${max}.`, 400);
          }
          normalized.answerNumber = numericValue;
        }
      } else if (TEXT_TYPES.has(type)) {
        normalized.answerText = normalizeTextAnswer(value, question, required);
        normalized.hasValue = normalized.answerText !== null;
      } else if (type === 'yes_no') {
        normalized.answerBoolean = normalizeBooleanAnswer(value, required);
        normalized.hasValue = normalized.answerBoolean !== null;
      } else {
        throw new EventEvaluationError('The published form contains an unsupported question type.', 409);
      }
      if (!normalized.hasValue && required) {
        throw new EventEvaluationError('A required question is unanswered.', 400);
      }
    }

    answersByQuestion.set(String(questionId), normalized);
  }

  for (const question of questions) {
    if (Number(question.is_required) === 1 && !answersByQuestion.has(String(question.id))) {
      throw new EventEvaluationError('A required question is unanswered.', 400);
    }
  }

  const ratingQuestion = questions.find((question) => question.legacy_field === 'overall_rating');
  const commentQuestion = questions.find((question) => question.legacy_field === 'written_comment');
  if (!ratingQuestion || ratingQuestion.question_type !== 'star_rating'
    || !commentQuestion || commentQuestion.question_type !== 'paragraph') {
    throw new EventEvaluationError('The published form is missing its legacy rating or comment question.', 409);
  }
  const ratingAnswer = answersByQuestion.get(String(ratingQuestion.id));
  const commentAnswer = answersByQuestion.get(String(commentQuestion.id));
  if (!ratingAnswer?.hasValue || !commentAnswer?.hasValue) {
    throw new EventEvaluationError('The overall rating and written comment are required.', 400);
  }

  return {
    rating: ratingAnswer.answerNumber,
    reviewText: commentAnswer.answerText,
    answers: [...answersByQuestion.values()],
  };
}

async function submitEventEvaluation({ eventId, userId, answers }) {
  const safeEventId = positiveId(eventId, 'event');
  const safeUserId = positiveId(userId, 'user');
  const connection = await pool.getConnection();
  let feedbackInserted = false;
  try {
    await connection.beginTransaction();
    await assertParticipantEligibleForEvaluation(connection, safeEventId, safeUserId);

    const [formRows] = await connection.execute(
      `SELECT id
       FROM event_evaluation_forms
       WHERE event_id = ?
       FOR UPDATE`,
      [safeEventId]
    );
    if (!formRows.length) {
      throw new EventEvaluationError('This event does not have a published evaluation form.', 409);
    }
    const [versionRows] = await connection.execute(
      `SELECT id, form_id, version_number, title, description, published_at
       FROM event_evaluation_form_versions
       WHERE form_id = ? AND status = 'published'
       ORDER BY version_number DESC
       LIMIT 1
       FOR UPDATE`,
      [formRows[0].id]
    );
    if (!versionRows.length) {
      throw new EventEvaluationError('This event does not have a published evaluation form.', 409);
    }
    const version = versionRows[0];
    const [questionRows] = await connection.execute(
      `SELECT id, form_version_id, legacy_field, question_type, question_text, question_description,
              is_required, sort_order, scale_min, scale_max, scale_min_label, scale_max_label
       FROM event_evaluation_questions
       WHERE form_version_id = ?
       ORDER BY sort_order, id
       FOR UPDATE`,
      [version.id]
    );
    if (!questionRows.length) {
      throw new EventEvaluationError('The published evaluation form has no questions.', 409);
    }
    const [optionRows] = await connection.execute(
      `SELECT id, question_id, option_value, option_label, sort_order
       FROM event_evaluation_question_options
       WHERE question_id IN (${questionRows.map(() => '?').join(', ')})
       ORDER BY question_id, sort_order, id
       FOR UPDATE`,
      questionRows.map((question) => question.id)
    );
    const normalized = normalizeSubmittedAnswers(questionRows, optionRows, answers);

    let feedbackResult;
    try {
      [feedbackResult] = await connection.execute(
        `INSERT INTO event_feedback
           (event_id, user_id, evaluation_form_id, evaluation_form_version_id, rating, review_text)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          safeEventId,
          safeUserId,
          formRows[0].id,
          version.id,
          normalized.rating,
          normalized.reviewText,
        ]
      );
      feedbackInserted = true;
    } catch (error) {
      if (error && error.code === 'ER_DUP_ENTRY') {
        throw new EventEvaluationError('You have already submitted feedback for this event.', 409);
      }
      throw error;
    }

    for (const answer of normalized.answers) {
      if (!answer.hasValue || answer.legacyField) continue;
      const [answerResult] = await connection.execute(
        `INSERT INTO event_evaluation_answers
           (feedback_id, form_version_id, question_id, answer_text, answer_number, answer_boolean)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          feedbackResult.insertId,
          version.id,
          answer.questionId,
          answer.answerText,
          answer.answerNumber,
          answer.answerBoolean === null ? null : Number(answer.answerBoolean),
        ]
      );
      for (const optionId of answer.optionIds) {
        await connection.execute(
          `INSERT INTO event_evaluation_answer_options (answer_id, question_id, option_id)
           VALUES (?, ?, ?)`,
          [answerResult.insertId, answer.questionId, optionId]
        );
      }
    }

    await connection.commit();
    return {
      id: Number(feedbackResult.insertId),
      formId: Number(formRows[0].id),
      formVersionId: Number(version.id),
      versionNumber: Number(version.version_number),
    };
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('[event-evaluation] Failed to roll back a participant submission.', rollbackError);
    }
    if (feedbackInserted && error && error.code === 'ER_DUP_ENTRY') {
      throw new EventEvaluationError('An evaluation answer was duplicated.', 409);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function getParticipantEvaluationAvailability({ eventId, userId }) {
  const safeEventId = positiveId(eventId, 'event');
  const safeUserId = positiveId(userId, 'user');
  const event = await getActivityById(safeEventId, { currentUserId: safeUserId });
  if (!event) throw new EventEvaluationError('Activity not found.', 404);

  if (event.status === 'cancelled') {
    return { state: 'cancelled' };
  }
  if (event.user_registration_status !== 'registered') {
    return { state: 'not_registered' };
  }
  if (event.status !== 'completed') {
    return { state: 'not_completed' };
  }

  const connection = await pool.getConnection();
  try {
    const [feedbackRows] = await connection.execute(
      `SELECT id
       FROM event_feedback
       WHERE event_id = ? AND user_id = ?
       LIMIT 1`,
      [safeEventId, safeUserId]
    );
    if (feedbackRows.length) return { state: 'already_submitted' };

    const [formRows] = await connection.execute(
      `SELECT id
       FROM event_evaluation_forms
       WHERE event_id = ?
       LIMIT 1`,
      [safeEventId]
    );
    if (!formRows.length) return { state: 'no_published_form' };
    const [versionRows] = await connection.execute(
      `SELECT id, version_number, title, description, published_at
       FROM event_evaluation_form_versions
       WHERE form_id = ? AND status = 'published'
       ORDER BY version_number DESC
       LIMIT 1`,
      [formRows[0].id]
    );
    if (!versionRows.length) return { state: 'no_published_form' };

    const version = versionRows[0];
    const [questionRows] = await connection.execute(
      `SELECT id, legacy_field, question_type, question_text, question_description,
              is_required, sort_order, scale_min, scale_max, scale_min_label, scale_max_label
       FROM event_evaluation_questions
       WHERE form_version_id = ?
       ORDER BY sort_order, id`,
      [version.id]
    );
    if (!questionRows.length) {
      throw new EventEvaluationError('The published evaluation form has no questions.', 409);
    }
    const [optionRows] = await connection.execute(
      `SELECT id, question_id, option_value, option_label, sort_order
       FROM event_evaluation_question_options
       WHERE question_id IN (${questionRows.map(() => '?').join(', ')})
       ORDER BY question_id, sort_order, id`,
      questionRows.map((question) => question.id)
    );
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
      state: 'eligible',
      form: {
        versionId: Number(version.id),
        versionNumber: Number(version.version_number),
        title: version.title,
        description: version.description,
        publishedAt: version.published_at,
        questions: questionRows.map((question) => ({
          id: Number(question.id),
          legacyField: question.legacy_field,
          type: question.question_type,
          title: question.question_text,
          description: question.question_description,
          required: Boolean(Number(question.is_required)),
          sortOrder: Number(question.sort_order),
          scaleMin: question.scale_min === null ? null : Number(question.scale_min),
          scaleMax: question.scale_max === null ? null : Number(question.scale_max),
          scaleMinLabel: question.scale_min_label,
          scaleMaxLabel: question.scale_max_label,
          options: optionsByQuestion.get(String(question.id)) || [],
        })),
      },
    };
  } finally {
    connection.release();
  }
}

function average(values) {
  if (!values.length) return null;
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2));
}

async function getEventEvaluationResponses({ organizationId, eventId, actorId }) {
  const safeOrganizationId = positiveId(organizationId, 'organization');
  const safeEventId = positiveId(eventId, 'event');
  const safeActorId = positiveId(actorId, 'user');
  const connection = await pool.getConnection();
  try {
    const event = await assertEvaluationManager(connection, {
      organizationId: safeOrganizationId,
      eventId: safeEventId,
      actorId: safeActorId,
    });
    const [formRows] = await connection.execute(
      `SELECT id, event_id
       FROM event_evaluation_forms
       WHERE event_id = ?`,
      [event.id]
    );
    const form = formRows[0] || null;
    const versionRows = form
      ? (await connection.execute(
        `SELECT id, form_id, version_number, title, description, published_at
         FROM event_evaluation_form_versions
         WHERE form_id = ? AND status = 'published'
         ORDER BY version_number`,
        [form.id]
      ))[0]
      : [];
    const versionIds = versionRows.map((version) => Number(version.id));
    const questionRows = versionIds.length
      ? (await connection.execute(
        `SELECT id, form_version_id, legacy_field, question_type, question_text, question_description,
                is_required, sort_order, scale_min, scale_max, scale_min_label, scale_max_label
         FROM event_evaluation_questions
         WHERE form_version_id IN (${versionIds.map(() => '?').join(', ')})
         ORDER BY form_version_id, sort_order, id`,
        versionIds
      ))[0]
      : [];
    const questionIds = questionRows.map((question) => Number(question.id));
    const optionRows = questionIds.length
      ? (await connection.execute(
        `SELECT id, question_id, option_value, option_label, sort_order
         FROM event_evaluation_question_options
         WHERE question_id IN (${questionIds.map(() => '?').join(', ')})
         ORDER BY question_id, sort_order, id`,
        questionIds
      ))[0]
      : [];
    const [feedbackRows] = await connection.execute(
      `SELECT feedback.id, feedback.evaluation_form_version_id, feedback.rating,
              feedback.review_text, feedback.created_at
       FROM event_feedback feedback
       WHERE feedback.event_id = ?
       ORDER BY feedback.created_at, feedback.id`,
      [safeEventId]
    );
    const answerRows = feedbackRows.length
      ? (await connection.execute(
        `SELECT answer.id, answer.feedback_id, answer.form_version_id, answer.question_id,
                answer.answer_text, answer.answer_number, answer.answer_boolean
         FROM event_evaluation_answers answer
         INNER JOIN event_feedback feedback ON feedback.id = answer.feedback_id
         WHERE feedback.event_id = ?
         ORDER BY answer.feedback_id, answer.question_id`,
        [safeEventId]
      ))[0]
      : [];
    const answerOptionRows = answerRows.length
      ? (await connection.execute(
        `SELECT answer_option.answer_id, answer_option.question_id, option.id AS option_id,
                option.option_value, option.option_label, option.sort_order
         FROM event_evaluation_answer_options answer_option
         INNER JOIN event_evaluation_answers answer ON answer.id = answer_option.answer_id
         INNER JOIN event_feedback feedback ON feedback.id = answer.feedback_id
         INNER JOIN event_evaluation_question_options option
           ON option.question_id = answer_option.question_id AND option.id = answer_option.option_id
         WHERE feedback.event_id = ?
         ORDER BY answer_option.answer_id, option.sort_order, option.id`,
        [safeEventId]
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
    const answerOptionsById = new Map();
    for (const option of answerOptionRows) {
      const key = String(option.answer_id);
      if (!answerOptionsById.has(key)) answerOptionsById.set(key, []);
      answerOptionsById.get(key).push({
        id: Number(option.option_id),
        value: option.option_value,
        label: option.option_label,
        sortOrder: Number(option.sort_order),
      });
    }
    const answersBySubmissionQuestion = new Map();
    for (const answer of answerRows) {
      answersBySubmissionQuestion.set(`${answer.feedback_id}:${answer.question_id}`, {
        ...answer,
        selectedOptions: answerOptionsById.get(String(answer.id)) || [],
      });
    }

    const feedbackByVersion = new Map(versionIds.map((id) => [String(id), []]));
    const legacySubmissions = [];
    for (const feedback of feedbackRows) {
      const versionKey = feedback.evaluation_form_version_id === null
        ? null
        : String(feedback.evaluation_form_version_id);
      if (!versionKey || !feedbackByVersion.has(versionKey)) {
        legacySubmissions.push({
          submittedAt: feedback.created_at,
          rating: Number(feedback.rating),
          reviewText: feedback.review_text,
        });
        continue;
      }
      feedbackByVersion.get(versionKey).push(feedback);
    }

    const versions = versionRows.map((version) => {
      const versionQuestions = questionRows
        .filter((question) => String(question.form_version_id) === String(version.id))
        .map((question) => ({
          id: Number(question.id),
          legacyField: question.legacy_field,
          type: question.question_type,
          title: question.question_text,
          description: question.question_description,
          required: Boolean(Number(question.is_required)),
          sortOrder: Number(question.sort_order),
          scaleMin: question.scale_min === null ? null : Number(question.scale_min),
          scaleMax: question.scale_max === null ? null : Number(question.scale_max),
          scaleMinLabel: question.scale_min_label,
          scaleMaxLabel: question.scale_max_label,
          options: optionsByQuestion.get(String(question.id)) || [],
        }));
      const submissions = feedbackByVersion.get(String(version.id)) || [];
      const linearScaleAverages = [];
      const choiceCounts = [];
      for (const question of versionQuestions) {
        if (question.type === 'linear_scale') {
          const values = submissions
            .map((submission) => answersBySubmissionQuestion.get(`${submission.id}:${question.id}`))
            .filter((answer) => answer && answer.answer_number !== null)
            .map((answer) => Number(answer.answer_number));
          linearScaleAverages.push({
            questionId: question.id,
            average: average(values),
            responseCount: values.length,
          });
        }
        if (CHOICE_TYPES.has(question.type)) {
          const counts = new Map(question.options.map((option) => [String(option.id), 0]));
          for (const submission of submissions) {
            const answer = answersBySubmissionQuestion.get(`${submission.id}:${question.id}`);
            if (!answer) continue;
            for (const option of answer.selectedOptions) {
              counts.set(String(option.id), (counts.get(String(option.id)) || 0) + 1);
            }
          }
          choiceCounts.push({
            questionId: question.id,
            options: question.options.map((option) => ({
              optionId: option.id,
              value: option.value,
              label: option.label,
              count: counts.get(String(option.id)) || 0,
            })),
          });
        }
      }
      return {
        id: Number(version.id),
        versionNumber: Number(version.version_number),
        title: version.title,
        description: version.description,
        publishedAt: version.published_at,
        questions: versionQuestions,
        summary: {
          totalSubmissions: submissions.length,
          averageRating: average(submissions.map((submission) => Number(submission.rating))),
          linearScaleAverages,
          choiceCounts,
        },
        submissions: submissions.map((submission) => ({
          submissionId: Number(submission.id),
          submittedAt: submission.created_at,
          rating: Number(submission.rating),
          reviewText: submission.review_text,
          answers: versionQuestions.map((question) => {
            if (question.legacyField === 'overall_rating') {
              return { questionId: question.id, value: Number(submission.rating), selectedOptions: [] };
            }
            if (question.legacyField === 'written_comment') {
              return { questionId: question.id, value: submission.review_text, selectedOptions: [] };
            }
            const answer = answersBySubmissionQuestion.get(`${submission.id}:${question.id}`);
            if (!answer) return { questionId: question.id, value: null, selectedOptions: [] };
            if (CHOICE_TYPES.has(question.type)) {
              const selectedOptions = answer.selectedOptions;
              const value = question.type === 'checkboxes'
                ? selectedOptions.map((option) => option.value)
                : (selectedOptions[0] ? selectedOptions[0].value : null);
              return { questionId: question.id, value, selectedOptions };
            }
            if (TEXT_TYPES.has(question.type)) {
              return { questionId: question.id, value: answer.answer_text, selectedOptions: [] };
            }
            if (question.type === 'yes_no') {
              return {
                questionId: question.id,
                value: answer.answer_boolean === null ? null : Boolean(Number(answer.answer_boolean)),
                selectedOptions: [],
              };
            }
            return {
              questionId: question.id,
              value: answer.answer_number === null ? null : Number(answer.answer_number),
              selectedOptions: [],
            };
          }),
        })),
      };
    });

    return {
      event: { id: Number(event.id), title: event.title, status: event.status },
      form: form ? { id: Number(form.id) } : null,
      totalSubmissions: feedbackRows.length,
      versions,
      legacySubmissions,
    };
  } finally {
    connection.release();
  }
}

module.exports = {
  getEventEvaluationResponses,
  getParticipantEvaluationAvailability,
  normalizeSubmittedAnswers,
  submitEventEvaluation,
};

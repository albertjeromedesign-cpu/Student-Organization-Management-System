function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\u0000-\u0020]*[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

function answerValue(question, answer) {
  if (!answer || answer.value === null || answer.value === undefined || answer.value === '') {
    return '';
  }

  if (question.type === 'checkboxes') {
    const options = Array.isArray(answer.selectedOptions) ? answer.selectedOptions : [];
    return options.map((option) => option.label || option.value || '').filter(Boolean).join('; ');
  }

  if (['multiple_choice', 'dropdown'].includes(question.type)) {
    const option = Array.isArray(answer.selectedOptions) ? answer.selectedOptions[0] : null;
    return option ? option.label || option.value || '' : answer.value;
  }

  if (question.type === 'yes_no') {
    if (answer.value === true || answer.value === 1 || answer.value === '1' || answer.value === 'true') return 'Yes';
    if (answer.value === false || answer.value === 0 || answer.value === '0' || answer.value === 'false') return 'No';
  }

  return Array.isArray(answer.value) ? answer.value.join('; ') : answer.value;
}

function questionColumns(versions) {
  const columns = versions.flatMap((version) => (
    (Array.isArray(version.questions) ? version.questions : []).map((question) => ({
      versionNumber: version.versionNumber,
      question,
    }))
  ));
  const titleCounts = new Map();
  for (const column of columns) {
    const title = column.question.title || 'Untitled question';
    titleCounts.set(title, (titleCounts.get(title) || 0) + 1);
  }

  const usedHeaders = new Set(['Submission Date', 'Form Version']);
  return columns.map((column, index) => {
    const title = column.question.title || 'Untitled question';
    let header = titleCounts.get(title) > 1
      ? `${title} (Version ${column.versionNumber || 'Legacy'})`
      : title;
    if (usedHeaders.has(header)) header = `${header} (Question ${index + 1})`;
    let suffix = 2;
    const baseHeader = header;
    while (usedHeaders.has(header)) {
      header = `${baseHeader} (${suffix})`;
      suffix += 1;
    }
    usedHeaders.add(header);
    return { ...column, header };
  });
}

function legacyColumnValue(submission, question) {
  if (question.legacyField === 'overall_rating') return submission.rating ?? '';
  if (question.legacyField === 'written_comment') return submission.reviewText ?? '';
  return '';
}

function submittedAtValue(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return value ?? '';
}

function createEventEvaluationCsv(result) {
  const versions = Array.isArray(result.versions) ? result.versions : [];
  const legacySubmissions = Array.isArray(result.legacySubmissions) ? result.legacySubmissions : [];
  const columns = questionColumns(versions);
  const hasLegacyRatingQuestion = columns.some(({ question }) => question.legacyField === 'overall_rating');
  const hasLegacyCommentQuestion = columns.some(({ question }) => question.legacyField === 'written_comment');
  const includeLegacyRating = legacySubmissions.length > 0 && !hasLegacyRatingQuestion;
  const includeLegacyComment = legacySubmissions.length > 0 && !hasLegacyCommentQuestion;
  const headers = [
    'Submission Date',
    'Form Version',
    ...columns.map((column) => column.header),
    ...(includeLegacyRating ? ['Overall Rating'] : []),
    ...(includeLegacyComment ? ['Comments'] : []),
  ];
  const records = [headers];

  for (const version of versions) {
    for (const submission of Array.isArray(version.submissions) ? version.submissions : []) {
      const answers = new Map(
        (Array.isArray(submission.answers) ? submission.answers : [])
          .map((answer) => [String(answer.questionId), answer])
      );
      const questionAnswers = columns.map((column) => {
        if (String(column.versionNumber) !== String(version.versionNumber)) return '';
        const answer = answers.get(String(column.question.id));
        return answerValue(column.question, answer);
      });
      records.push([
        submittedAtValue(submission.submittedAt),
        version.versionNumber ?? '',
        ...questionAnswers,
        ...(includeLegacyRating ? [''] : []),
        ...(includeLegacyComment ? [''] : []),
      ]);
    }
  }

  const legacyQuestionColumns = {
    rating: columns.findIndex(({ question }) => question.legacyField === 'overall_rating'),
    comment: columns.findIndex(({ question }) => question.legacyField === 'written_comment'),
  };
  for (const submission of legacySubmissions) {
    const values = columns.map(() => '');
    if (legacyQuestionColumns.rating >= 0) {
      values[legacyQuestionColumns.rating] = legacyColumnValue(submission, columns[legacyQuestionColumns.rating].question);
    }
    if (legacyQuestionColumns.comment >= 0) {
      values[legacyQuestionColumns.comment] = legacyColumnValue(submission, columns[legacyQuestionColumns.comment].question);
    }
    records.push([
      submittedAtValue(submission.submittedAt),
      'Legacy',
      ...values,
      ...(includeLegacyRating ? [submission.rating ?? ''] : []),
      ...(includeLegacyComment ? [submission.reviewText ?? ''] : []),
    ]);
  }

  const eventId = Number(result.event && result.event.id);
  const safeEventId = Number.isSafeInteger(eventId) && eventId > 0 ? eventId : 'event';
  const content = `\uFEFF${records.map((record) => record.map(csvCell).join(',')).join('\r\n')}`;
  return {
    content,
    filename: `event-${safeEventId}-evaluation-responses.csv`,
  };
}

module.exports = { createEventEvaluationCsv };

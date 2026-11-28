document.addEventListener('DOMContentLoaded', () => {
  const dialog = document.querySelector('[data-evaluation-responses-dialog]');
  const content = dialog?.querySelector('[data-evaluation-responses-content]');
  const status = dialog?.querySelector('[data-evaluation-responses-status]');
  const title = dialog?.querySelector('[data-evaluation-event-title]');
  const exportButton = dialog?.querySelector('[data-export-evaluation-responses]');
  const openButtons = [...document.querySelectorAll('[data-open-evaluation-responses]')];
  if (!dialog || !content || !status || !openButtons.length) return;

  const typeLabels = {
    star_rating: 'Star Rating',
    linear_scale: 'Linear Scale',
    multiple_choice: 'Multiple Choice',
    checkboxes: 'Checkboxes',
    short_answer: 'Short Answer',
    paragraph: 'Paragraph',
    yes_no: 'Yes/No',
    dropdown: 'Dropdown',
  };
  let loaded = false;
  let loading = false;
  let exporting = false;
  let hasResponses = false;

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatDate(value) {
    if (!value) return 'Date unavailable';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
  }

  function percentage(count, total) {
    return total > 0 ? Math.round((count / total) * 1000) / 10 : 0;
  }

  function addStatistic(parent, label, value) {
    const item = makeElement('div', 'event-evaluation-stat');
    item.append(makeElement('span', '', label), makeElement('strong', '', value));
    parent.append(item);
  }

  function addBreakdown(parent, entries, total, denominatorLabel) {
    const list = makeElement('ul', 'event-evaluation-breakdown');
    entries.forEach(({ label, count }) => {
      const percent = percentage(count, total);
      const item = makeElement('li', 'event-evaluation-breakdown__item');
      item.append(
        makeElement('span', 'event-evaluation-breakdown__label', label),
        makeElement('span', 'event-evaluation-breakdown__count', `${count} · ${percent}%`)
      );
      const bar = makeElement('div', 'event-evaluation-breakdown__bar');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-label', `${label}: ${count} of ${total} ${denominatorLabel}`);
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', String(percent));
      const fill = document.createElement('span');
      fill.style.width = `${percent}%`;
      bar.append(fill);
      item.append(bar);
      list.append(item);
    });
    parent.append(list);
  }

  function answerFor(submission, questionId) {
    return (Array.isArray(submission.answers) ? submission.answers : [])
      .find((answer) => String(answer.questionId) === String(questionId));
  }

  function hasAnswer(question, answer) {
    if (!answer) return false;
    if (['multiple_choice', 'checkboxes', 'dropdown'].includes(question.type)) {
      return Array.isArray(answer.selectedOptions) && answer.selectedOptions.length > 0;
    }
    return answer.value !== null && answer.value !== undefined && answer.value !== '';
  }

  function getQuestionAnswers(question, submissions) {
    return submissions.map((submission) => ({
      submission,
      answer: answerFor(submission, question.id),
    })).filter(({ answer }) => hasAnswer(question, answer));
  }

  function addQuestionHeading(section, question) {
    const heading = makeElement('div', 'event-evaluation-question__heading');
    const title = makeElement('h4', '', question.title || 'Untitled question');
    heading.append(title);
    heading.append(makeElement(
      'span',
      'event-evaluation-caption',
      `${typeLabels[question.type] || 'Question'}${question.required ? ' · Required' : ''}`
    ));
    if (question.description) {
      heading.append(makeElement('p', 'event-evaluation-question__description', question.description));
    }
    section.append(heading);
  }

  function addTextResponses(section, answered) {
    if (!answered.length) {
      section.append(makeElement('p', 'event-evaluation-empty', 'No answers to this question yet.'));
      return;
    }
    const list = makeElement('ul', 'event-evaluation-text-responses');
    answered.forEach(({ submission, answer }) => {
      const item = document.createElement('li');
      item.append(makeElement('p', '', String(answer.value)));
      item.append(makeElement('time', '', formatDate(submission.submittedAt)));
      list.append(item);
    });
    section.append(list);
  }

  function addNumericResponses(section, question, answered) {
    const values = answered
      .map(({ answer }) => Number(answer.value))
      .filter((value) => Number.isFinite(value));
    if (!values.length) {
      section.append(makeElement('p', 'event-evaluation-empty', 'No answers to this question yet.'));
      return;
    }
    const average = values.reduce((sum, value) => sum + value, 0) / values.length;
    const stats = makeElement('div', 'event-evaluation-stats');
    addStatistic(stats, `Average · ${values.length} ${values.length === 1 ? 'answer' : 'answers'}`, average.toFixed(1));
    section.append(stats);

    let scaleValues;
    if (question.type === 'star_rating') {
      scaleValues = [1, 2, 3, 4, 5];
    } else {
      const min = Number(question.scaleMin);
      const max = Number(question.scaleMax);
      if (Number.isInteger(min) && Number.isInteger(max) && max >= min && max - min <= 20) {
        scaleValues = Array.from({ length: max - min + 1 }, (_, index) => min + index);
      } else {
        scaleValues = [...new Set(values)].sort((a, b) => a - b);
      }
    }
    const counts = new Map(scaleValues.map((value) => [value, 0]));
    values.forEach((value) => counts.set(value, (counts.get(value) || 0) + 1));
    addBreakdown(
      section,
      scaleValues.map((value) => ({
        label: question.type === 'star_rating' ? `${value} ${value === 1 ? 'star' : 'stars'}` : String(value),
        count: counts.get(value) || 0,
      })),
      values.length,
      'answers'
    );
  }

  function addChoiceResponses(section, question, answered) {
    const options = Array.isArray(question.options) ? question.options : [];
    if (!answered.length) {
      section.append(makeElement('p', 'event-evaluation-empty', 'No answers to this question yet.'));
      return;
    }
    const counts = new Map(options.map((option) => [String(option.id), 0]));
    answered.forEach(({ answer }) => {
      (Array.isArray(answer.selectedOptions) ? answer.selectedOptions : []).forEach((option) => {
        const key = String(option.id);
        counts.set(key, (counts.get(key) || 0) + 1);
      });
    });
    if (question.type === 'checkboxes') {
      section.append(makeElement(
        'p',
        'event-evaluation-caption',
        `Percentages are based on ${answered.length} participants who answered; multiple selections were allowed.`
      ));
    }
    addBreakdown(
      section,
      options.map((option) => ({
        label: option.label || option.value || 'Option',
        count: counts.get(String(option.id)) || 0,
      })),
      answered.length,
      'answers'
    );
  }

  function renderQuestion(question, submissions) {
    const section = makeElement('section', 'event-evaluation-question');
    addQuestionHeading(section, question);
    const answered = getQuestionAnswers(question, submissions);
    if (question.type === 'star_rating' || question.type === 'linear_scale') {
      addNumericResponses(section, question, answered);
    } else if (['multiple_choice', 'checkboxes', 'dropdown'].includes(question.type)) {
      addChoiceResponses(section, question, answered);
    } else if (question.type === 'yes_no') {
      const counts = { Yes: 0, No: 0 };
      answered.forEach(({ answer }) => {
        if (answer.value === true || answer.value === 1 || answer.value === '1') counts.Yes += 1;
        if (answer.value === false || answer.value === 0 || answer.value === '0') counts.No += 1;
      });
      if (answered.length) addBreakdown(section, Object.entries(counts).map(([label, count]) => ({ label, count })), answered.length, 'answers');
      else section.append(makeElement('p', 'event-evaluation-empty', 'No answers to this question yet.'));
    } else if (question.type === 'short_answer' || question.type === 'paragraph') {
      addTextResponses(section, answered);
    } else {
      section.append(makeElement('p', 'event-evaluation-empty', 'This question type cannot be displayed.'));
    }
    return section;
  }

  function renderLegacyFeedback(parent, submissions) {
    const section = makeElement('section', 'event-evaluation-legacy');
    section.append(makeElement('h3', '', 'Legacy feedback'));
    section.append(makeElement(
      'p',
      'event-evaluation-caption',
      'These submissions predate the versioned evaluation form.'
    ));
    const comments = submissions.filter((submission) => typeof submission.reviewText === 'string' && submission.reviewText.trim());
    if (comments.length) {
      const list = makeElement('ul', 'event-evaluation-text-responses');
      comments.forEach((submission) => {
        const item = document.createElement('li');
        item.append(makeElement('p', '', submission.reviewText));
        item.append(makeElement('time', '', formatDate(submission.submittedAt)));
        list.append(item);
      });
      section.append(list);
    } else if (!submissions.length) {
      section.append(makeElement('p', 'event-evaluation-empty', 'No legacy feedback is available.'));
    }
    parent.append(section);
  }

  function renderResponses(data) {
    content.replaceChildren();
    const versions = Array.isArray(data.versions) ? data.versions : [];
    const legacy = Array.isArray(data.legacySubmissions) ? data.legacySubmissions : [];
    const submissions = versions.flatMap((version) => Array.isArray(version.submissions) ? version.submissions : []);
    hasResponses = submissions.length + legacy.length > 0;
    if (exportButton) exportButton.disabled = !hasResponses;
    const total = Number.isFinite(Number(data.totalSubmissions)) ? Number(data.totalSubmissions) : submissions.length + legacy.length;
    if (data.event && data.event.title && title) title.textContent = data.event.title;

    const overview = makeElement('section', 'event-evaluation-overview');
    overview.append(makeElement('h3', '', 'Response overview'));
    const stats = makeElement('div', 'event-evaluation-stats');
    addStatistic(stats, 'Total submissions', String(total));
    const ratings = [...submissions, ...legacy]
      .map((submission) => Number(submission.rating))
      .filter((rating) => Number.isInteger(rating) && rating >= 1 && rating <= 5);
    if (ratings.length) {
      const average = ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length;
      addStatistic(stats, `Average star rating · ${ratings.length} ratings`, average.toFixed(1));
    }
    overview.append(stats);
    if (ratings.length) {
      const counts = new Map([1, 2, 3, 4, 5].map((rating) => [rating, 0]));
      ratings.forEach((rating) => counts.set(rating, counts.get(rating) + 1));
      overview.append(makeElement('p', 'event-evaluation-caption', 'Overall star rating distribution'));
      addBreakdown(
        overview,
        [1, 2, 3, 4, 5].map((rating) => ({
          label: `${rating} ${rating === 1 ? 'star' : 'stars'}`,
          count: counts.get(rating),
        })),
        ratings.length,
        'ratings'
      );
    }
    content.append(overview);

    if (!versions.length && !data.form) {
      content.append(makeElement(
        'p',
        'event-evaluation-empty',
        'A published evaluation form is not available for this event.'
      ));
    } else if (!versions.length) {
      content.append(makeElement(
        'p',
        'event-evaluation-empty',
        'There are no published evaluation form versions available for this event.'
      ));
    }
    if (total === 0) {
      content.append(makeElement(
        'p',
        'event-evaluation-empty',
        versions.length
          ? 'No evaluations have been submitted yet.'
          : 'No responses are available yet.'
      ));
    }

    versions.forEach((version) => {
      const versionSubmissions = Array.isArray(version.submissions) ? version.submissions : [];
      const section = makeElement('section', 'event-evaluation-version');
      section.append(makeElement(
        'h3',
        '',
        `Version ${version.versionNumber || ''}${version.title ? ` · ${version.title}` : ''}`
      ));
      section.append(makeElement(
        'p',
        'event-evaluation-caption',
        `${versionSubmissions.length} ${versionSubmissions.length === 1 ? 'submission' : 'submissions'}`
      ));
      if (version.description) {
        section.append(makeElement('p', 'event-evaluation-version__description', version.description));
      }
      if (total > 0) {
        (Array.isArray(version.questions) ? version.questions : []).forEach((question) => {
          section.append(renderQuestion(question, versionSubmissions));
        });
      }
      content.append(section);
    });

    if (legacy.length) renderLegacyFeedback(content, legacy);
  }

  function setStatus(message, isError = false) {
    status.classList.toggle('event-evaluation-dialog__status--error', isError);
    status.textContent = message;
  }

  function showError(message, canRetry, url) {
    status.classList.add('event-evaluation-dialog__status--error');
    status.replaceChildren(document.createTextNode(message));
    if (canRetry) {
      const retry = makeElement('button', 'button button--secondary button--small', 'Try again');
      retry.type = 'button';
      retry.addEventListener('click', () => loadResponses(url));
      status.append(document.createTextNode(' '), retry);
    }
  }

  function exportFailureMessage(error) {
    if (error.status === 401) return 'Please sign in again to export these responses.';
    if (error.status === 403) return 'You do not have permission to export this event’s responses.';
    if (error.status === 404) return 'This event was not found in your organization.';
    return `CSV export failed: ${error.message || 'Please try again.'}`;
  }

  async function exportResponses(url) {
    if (!exportButton || exportButton.disabled || exporting || !hasResponses) return;
    exporting = true;
    exportButton.disabled = true;
    setStatus('Preparing CSV export…');
    try {
      const exportUrl = new URL(url, window.location.href);
      exportUrl.searchParams.set('format', 'csv');
      const response = await fetch(exportUrl.toString(), {
        credentials: 'same-origin',
        headers: { Accept: 'text/csv' },
      });
      if (!response.ok) {
        let message = '';
        if ((response.headers.get('Content-Type') || '').includes('application/json')) {
          const payload = await response.json();
          message = payload.message || '';
        }
        const error = new Error(message || `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      if (!(response.headers.get('Content-Type') || '').toLowerCase().includes('text/csv')) {
        throw new Error('The server did not return a CSV file.');
      }

      const blob = await response.blob();
      const filenameHeader = response.headers.get('Content-Disposition') || '';
      const filenameMatch = filenameHeader.match(/filename="([A-Za-z0-9._-]+)"/i);
      const filename = filenameMatch ? filenameMatch[1] : 'event-evaluation-responses.csv';
      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
      setStatus('CSV export downloaded.');
    } catch (error) {
      setStatus(exportFailureMessage(error), true);
    } finally {
      exporting = false;
      exportButton.disabled = !hasResponses;
    }
  }

  async function loadResponses(url) {
    if (loading || loaded) return;
    loading = true;
    status.classList.remove('event-evaluation-dialog__status--error');
    status.textContent = 'Loading evaluation responses…';
    content.replaceChildren();
    try {
      const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      const payload = await response.json();
      if (!response.ok || payload.status === 'error') {
        const error = new Error(payload.message || 'The responses could not be loaded.');
        error.status = response.status;
        throw error;
      }
      setStatus('');
      renderResponses(payload);
      loaded = true;
    } catch (error) {
      const message = error.status === 401
        ? 'Please sign in again to view these responses.'
        : error.status === 403
          ? 'You do not have permission to view this event’s responses.'
          : error.status === 404
            ? 'This event was not found in your organization.'
            : error.message || 'The responses could not be loaded. Please try again.';
      showError(message, ![401, 403, 404].includes(error.status), url);
    } finally {
      loading = false;
    }
  }

  openButtons.forEach((button) => {
    button.addEventListener('click', () => {
      dialog.showModal();
      loadResponses(button.dataset.responsesUrl);
    });
  });
  if (window.location.hash === '#evaluation-responses') {
    openButtons[0].click();
  }
  if (exportButton) {
    exportButton.addEventListener('click', () => {
      exportResponses(openButtons[0].dataset.responsesUrl);
    });
  }
  dialog.querySelectorAll('[data-close-evaluation-responses]').forEach((button) => {
    button.addEventListener('click', () => dialog.close());
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
});

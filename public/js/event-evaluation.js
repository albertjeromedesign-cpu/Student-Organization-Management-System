(function () {
  const roots = document.querySelectorAll('[data-event-evaluation]');
  const radioScaleLimit = 11;

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function clearRoot(root) {
    root.replaceChildren();
  }

  function showState(root, message, kind) {
    clearRoot(root);
    const status = makeElement('p', `public-event-detail__evaluation-status${kind ? ` public-event-detail__evaluation-status--${kind}` : ''}`, message);
    status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    status.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    root.append(status);
  }

  function requiredIndicator(required) {
    return makeElement(
      'span',
      'public-event-detail__evaluation-requirement',
      required ? 'Required' : 'Optional'
    );
  }

  function appendQuestionHeading(fieldset, question, id) {
    const legend = makeElement('legend', 'public-event-detail__evaluation-label');
    const title = makeElement('span', '', question.title);
    title.id = `${id}-label`;
    legend.append(title, requiredIndicator(question.required));
    fieldset.append(legend);

    if (question.description) {
      const description = makeElement(
        'p',
        'public-event-detail__evaluation-description',
        question.description
      );
      description.id = `${id}-description`;
      fieldset.append(description);
    }
  }

  function addRadioOptions(group, question, id, min, max, starRating) {
    const count = max - min + 1;
    if (!Number.isSafeInteger(count) || count < 1 || count > radioScaleLimit) return false;

    const options = makeElement(
      'div',
      starRating
        ? 'public-event-detail__evaluation-stars'
        : 'public-event-detail__evaluation-scale'
    );
    options.setAttribute('role', 'radiogroup');
    options.setAttribute('aria-labelledby', `${id}-label`);
    if (question.description) options.setAttribute('aria-describedby', `${id}-description`);
    options.setAttribute('aria-required', question.required ? 'true' : 'false');

    for (let value = min; value <= max; value += 1) {
      const inputId = `${id}-value-${value}`;
      const input = makeElement('input');
      input.type = 'radio';
      input.name = `evaluation-question-${question.id}`;
      input.id = inputId;
      input.value = String(value);
      input.required = Boolean(question.required);

      const label = makeElement('label');
      label.htmlFor = inputId;
      if (starRating) {
        label.title = `${value} star${value === 1 ? '' : 's'}`;
        label.append(
          makeElement('span', '', '★'),
          makeElement('span', 'sr-only', `${value} star${value === 1 ? '' : 's'}`)
        );
        label.firstChild.setAttribute('aria-hidden', 'true');
      } else {
        label.textContent = String(value);
      }
      options.append(input, label);
    }

    group.append(options);
    if (!starRating && (question.scaleMinLabel || question.scaleMaxLabel)) {
      const endpoints = makeElement('div', 'public-event-detail__evaluation-scale-labels');
      endpoints.append(
        makeElement('span', '', question.scaleMinLabel || String(min)),
        makeElement('span', '', question.scaleMaxLabel || String(max))
      );
      group.append(endpoints);
    }
    return true;
  }

  function addChoiceOptions(group, question, id) {
    const isCheckbox = question.type === 'checkboxes';
    const options = makeElement(
      'div',
      isCheckbox
        ? 'public-event-detail__evaluation-choices public-event-detail__evaluation-choices--checks'
        : 'public-event-detail__evaluation-choices'
    );
    options.setAttribute('role', 'group');
    options.setAttribute('aria-labelledby', `${id}-label`);
    if (question.description) options.setAttribute('aria-describedby', `${id}-description`);
    options.setAttribute('aria-required', question.required ? 'true' : 'false');

    for (const option of question.options || []) {
      const inputId = `${id}-option-${option.id}`;
      const input = makeElement('input');
      input.type = isCheckbox ? 'checkbox' : 'radio';
      input.name = `evaluation-question-${question.id}`;
      input.id = inputId;
      input.value = String(option.id);
      input.required = Boolean(question.required && !isCheckbox);
      if (isCheckbox) input.dataset.evaluationCheckbox = 'true';

      const label = makeElement('label', 'public-event-detail__evaluation-choice');
      label.htmlFor = inputId;
      label.append(input, makeElement('span', '', option.label));
      options.append(label);
    }

    group.append(options);
    if (isCheckbox && question.required) {
      const error = makeElement('span', 'public-event-detail__evaluation-field-error');
      error.id = `${id}-error`;
      error.hidden = true;
      error.textContent = 'Select at least one option.';
      options.setAttribute(
        'aria-describedby',
        question.description ? `${id}-description ${error.id}` : error.id
      );
      group.append(error);
    }
  }

  function addSelectQuestion(group, question, id, isYesNo) {
    const select = makeElement('select', 'public-event-detail__evaluation-control');
    select.id = `${id}-select`;
    select.name = `evaluation-question-${question.id}`;
    select.setAttribute('aria-labelledby', `${id}-label`);
    if (question.description) select.setAttribute('aria-describedby', `${id}-description`);
    select.required = Boolean(question.required);
    select.append(new Option('Select an answer', ''));
    if (isYesNo) {
      select.append(
        new Option('Yes', 'true'),
        new Option('No', 'false')
      );
    } else {
      for (const option of question.options || []) {
        select.append(new Option(option.label, String(option.id)));
      }
    }
    group.append(select);
  }

  function createQuestion(question) {
    const id = `event-evaluation-question-${question.id}`;
    const fieldset = makeElement('fieldset', 'public-event-detail__evaluation-question');
    fieldset.dataset.questionId = String(question.id);
    fieldset.dataset.questionType = question.type;
    appendQuestionHeading(fieldset, question, id);

    if (question.type === 'star_rating') {
      if (!addRadioOptions(fieldset, question, id, question.scaleMin, question.scaleMax, true)) {
        return null;
      }
      return fieldset;
    }
    if (question.type === 'linear_scale') {
      if (!addRadioOptions(fieldset, question, id, question.scaleMin, question.scaleMax, false)) {
        const input = makeElement('input', 'public-event-detail__evaluation-control');
        input.type = 'number';
        input.id = `${id}-number`;
        input.name = `evaluation-question-${question.id}`;
        input.setAttribute('aria-labelledby', `${id}-label`);
        input.min = String(question.scaleMin);
        input.max = String(question.scaleMax);
        input.step = '1';
        input.required = Boolean(question.required);
        if (question.description) input.setAttribute('aria-describedby', `${id}-description`);
        fieldset.append(input);
      }
      return fieldset;
    }
    if (question.type === 'multiple_choice' || question.type === 'checkboxes') {
      addChoiceOptions(fieldset, question, id);
      return fieldset;
    }
    if (question.type === 'dropdown' || question.type === 'yes_no') {
      addSelectQuestion(fieldset, question, id, question.type === 'yes_no');
      return fieldset;
    }
    if (question.type === 'short_answer' || question.type === 'paragraph') {
      let input;
      if (question.type === 'short_answer') {
        input = makeElement('input', 'public-event-detail__evaluation-control');
        input.type = 'text';
      } else {
        input = makeElement('textarea', 'public-event-detail__evaluation-control');
        input.rows = 4;
        if (question.legacyField === 'written_comment') input.maxLength = 2000;
      }
      input.id = `${id}-text`;
      input.name = `evaluation-question-${question.id}`;
      input.setAttribute('aria-labelledby', `${id}-label`);
      input.required = Boolean(question.required);
      if (question.description) input.setAttribute('aria-describedby', `${id}-description`);
      fieldset.append(input);
      return fieldset;
    }

    return null;
  }

  function collectAnswers(form, questions) {
    const answers = [];
    for (const question of questions) {
      const name = `evaluation-question-${question.id}`;
      if (question.type === 'star_rating' || question.type === 'linear_scale') {
        const checked = form.querySelector(`input[name="${name}"]:checked`);
        const numberInput = form.querySelector(`input[type="number"][name="${name}"]`);
        const value = checked ? checked.value : (numberInput ? numberInput.value : '');
        if (value !== '') answers.push({ questionId: question.id, value });
      } else if (question.type === 'multiple_choice' || question.type === 'dropdown') {
        const selected = question.type === 'multiple_choice'
          ? form.querySelector(`input[name="${name}"]:checked`)
          : form.querySelector(`select[name="${name}"]`);
        if (selected && selected.value !== '') {
          answers.push({ questionId: question.id, optionId: selected.value });
        }
      } else if (question.type === 'checkboxes') {
        const checked = [...form.querySelectorAll(`input[name="${name}"]:checked`)];
        if (checked.length) {
          answers.push({
            questionId: question.id,
            optionIds: checked.map((input) => input.value),
          });
        }
      } else if (question.type === 'yes_no') {
        const selected = form.querySelector(`select[name="${name}"]`);
        if (selected && selected.value !== '') {
          answers.push({ questionId: question.id, value: selected.value === 'true' });
        }
      } else {
        const input = form.querySelector(`[name="${name}"]`);
        const value = input ? input.value : '';
        if (value.trim() !== '') answers.push({ questionId: question.id, value });
      }
    }
    return answers;
  }

  function validateCheckboxGroups(form) {
    let firstInvalid = null;
    for (const question of form.querySelectorAll('[data-question-type="checkboxes"]')) {
      if (question.querySelector('[aria-required="true"]')
        && !question.querySelector('input[type="checkbox"]:checked')) {
        const error = question.querySelector('.public-event-detail__evaluation-field-error');
        if (error) error.hidden = false;
        if (!firstInvalid) firstInvalid = question.querySelector('input[type="checkbox"]');
      } else {
        const error = question.querySelector('.public-event-detail__evaluation-field-error');
        if (error) error.hidden = true;
      }
    }
    if (firstInvalid) firstInvalid.focus();
    return !firstInvalid;
  }

  function renderForm(root, evaluation) {
    const formData = evaluation.form;
    const questions = [...formData.questions].sort((a, b) => a.sortOrder - b.sortOrder);
    clearRoot(root);

    if (formData.title) root.append(makeElement('h3', 'public-event-detail__evaluation-title', formData.title));
    if (formData.description) {
      root.append(makeElement('p', 'public-event-detail__evaluation-form-description', formData.description));
    }

    const status = makeElement('p', 'public-event-detail__evaluation-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.dataset.evaluationStatus = '';
    root.append(status);

    const form = makeElement('form', 'public-event-detail__feedback-form');
    form.noValidate = true;
    const fieldset = makeElement('fieldset', 'public-event-detail__evaluation-fields');
    const legend = makeElement('legend', 'sr-only', 'Event evaluation questions');
    fieldset.append(legend);

    let invalidQuestion = false;
    for (const question of questions) {
      const rendered = createQuestion(question);
      if (rendered) {
        fieldset.append(rendered);
      } else {
        invalidQuestion = true;
      }
    }
    form.append(fieldset);

    const submitButton = makeElement('button', 'button button--primary', 'Submit Evaluation');
    submitButton.type = 'submit';
    submitButton.disabled = invalidQuestion || questions.length === 0;
    form.append(submitButton);
    root.append(form);

    if (invalidQuestion || questions.length === 0) {
      status.textContent = 'This evaluation form contains an unsupported or incomplete question.';
      status.classList.add('public-event-detail__evaluation-status--error');
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.submitting === 'true' || invalidQuestion) return;
      if (!validateCheckboxGroups(form) || !form.reportValidity()) {
        status.textContent = 'Please complete all required questions.';
        status.classList.add('public-event-detail__evaluation-status--error');
        return;
      }
      status.textContent = '';
      status.classList.remove('public-event-detail__evaluation-status--error');
      form.dataset.submitting = 'true';
      for (const control of form.elements) control.disabled = true;
      submitButton.textContent = 'Submitting…';

      try {
        const response = await fetch(root.dataset.submitUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-Token': root.dataset.csrfToken,
          },
          body: JSON.stringify({ answers: collectAnswers(form, questions) }),
        });
        const result = await response.json();
        if (response.ok) {
          showState(root, 'Thank you. Your event evaluation has been submitted.', 'success');
          return;
        }
        if (response.status === 409 && /already submitted/i.test(result.message || '')) {
          showState(root, 'You have already submitted feedback for this event.', 'notice');
          return;
        }
        status.textContent = result.message || 'Your evaluation could not be submitted. Please try again.';
        status.classList.add('public-event-detail__evaluation-status--error');
      } catch (error) {
        status.textContent = 'A connection error prevented your evaluation from being submitted. Please try again.';
        status.classList.add('public-event-detail__evaluation-status--error');
      } finally {
        if (root.contains(form)) {
          form.dataset.submitting = 'false';
          for (const control of form.elements) control.disabled = false;
          submitButton.textContent = 'Submit Evaluation';
        }
      }
    });
  }

  function stateMessage(state) {
    const messages = {
      cancelled: 'Feedback is unavailable because this event was cancelled.',
      not_registered: 'Only registered participants can rate and review this event.',
      not_completed: 'Feedback will be available after the event is completed.',
      no_published_form: 'No evaluation form has been published for this event yet.',
      already_submitted: 'You have already submitted feedback for this event.',
    };
    return messages[state] || null;
  }

  async function loadEvaluation(root) {
    try {
      const response = await fetch(root.dataset.evaluationUrl, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      const result = await response.json();
      if (!response.ok) {
        showState(root, result.message || 'The evaluation could not be loaded. Please try again.', 'error');
        return;
      }
      const evaluation = result.evaluation;
      const message = stateMessage(evaluation.state);
      if (message) {
        showState(root, message, evaluation.state === 'already_submitted' ? 'notice' : '');
        return;
      }
      if (evaluation.state !== 'eligible' || !evaluation.form) {
        showState(root, 'The evaluation is currently unavailable.', 'error');
        return;
      }
      renderForm(root, evaluation);
    } catch (error) {
      showState(root, 'A connection error prevented the evaluation from loading. Please refresh and try again.', 'error');
    }
  }

  for (const root of roots) loadEvaluation(root);
}());

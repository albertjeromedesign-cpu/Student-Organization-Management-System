const assert = require('node:assert/strict');
const test = require('node:test');
const responseService = require('../services/event-evaluation-responses.service');
const { createEventEvaluationCsv } = require('../utils/event-evaluation-csv');

function parseCsv(input) {
  const text = input.charCodeAt(0) === 0xFEFF ? input.slice(1) : input;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
    } else if (character === '"' && field === '') {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\r' && text[index + 1] === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      index += 1;
    } else {
      field += character;
    }
  }

  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function responseFixture() {
  const questions = [
    { id: 101, type: 'star_rating', title: 'Overall rating', legacyField: 'overall_rating' },
    { id: 102, type: 'linear_scale', title: 'Organization' },
    { id: 103, type: 'multiple_choice', title: 'Best part' },
    { id: 104, type: 'checkboxes', title: 'Select topics' },
    { id: 105, type: 'short_answer', title: 'One word' },
    { id: 106, type: 'paragraph', title: 'Written comment', legacyField: 'written_comment' },
    { id: 107, type: 'yes_no', title: 'Attend again?' },
    { id: 108, type: 'dropdown', title: 'Venue' },
  ];
  return {
    event: { id: 42, title: 'Arts Night' },
    form: { id: 9 },
    totalSubmissions: 2,
    versions: [{
      versionNumber: 3,
      questions,
      submissions: [{
        submittedAt: '2026-02-01 10:11:12',
        respondentName: 'Private Participant',
        answers: [
          { questionId: 101, value: 5 },
          { questionId: 102, value: 8 },
          { questionId: 103, value: 'workshop', selectedOptions: [{ id: 1, value: 'workshop', label: 'Workshop, hands-on' }] },
          { questionId: 104, value: ['planning', 'activities'], selectedOptions: [
            { id: 2, value: 'planning', label: 'Planning' },
            { id: 3, value: 'activities', label: 'Activities' },
          ] },
          { questionId: 105, value: null },
          { questionId: 106, value: '=HYPERLINK("bad")\r\nSecond, "quoted" line' },
          { questionId: 107, value: false },
          { questionId: 108, value: 'main_hall', selectedOptions: [{ id: 4, value: 'main_hall', label: 'Main Hall' }] },
        ],
      }],
    }],
    legacySubmissions: [{
      submittedAt: '2026-02-02 12:00:00',
      respondentName: 'Legacy Participant',
      email: 'private@example.test',
      rating: 4,
      reviewText: 'Legacy, "comment"',
    }],
  };
}

test('CSV export includes all question types, legacy feedback, and formula-safe quoted data', () => {
  const result = createEventEvaluationCsv(responseFixture());
  const rows = parseCsv(result.content);
  assert.equal(result.content.charCodeAt(0), 0xFEFF);
  assert.equal(result.filename, 'event-42-evaluation-responses.csv');
  assert.deepEqual(rows[0], [
    'Submission Date',
    'Form Version',
    'Overall rating',
    'Organization',
    'Best part',
    'Select topics',
    'One word',
    'Written comment',
    'Attend again?',
    'Venue',
  ]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1], [
    '2026-02-01 10:11:12',
    '3',
    '5',
    '8',
    'Workshop, hands-on',
    'Planning; Activities',
    '',
    '\'=HYPERLINK("bad")\r\nSecond, "quoted" line',
    'No',
    'Main Hall',
  ]);
  assert.equal(rows[2][1], 'Legacy');
  assert.equal(rows[2][2], '4');
  assert.equal(rows[2][7], 'Legacy, "comment"');
  assert.equal(rows[0].includes('Overall Rating'), false);
  assert.equal(rows[0].includes('Comments'), false);
  assert.doesNotMatch(result.content, /Private Participant|Legacy Participant|private@example\.test/);
});

test('CSV export emits legacy columns only when no question already represents those values', () => {
  const result = createEventEvaluationCsv({
    event: { id: 7 },
    versions: [],
    legacySubmissions: [{
      submittedAt: '2026-01-01',
      rating: 3,
      reviewText: 'Old feedback',
    }],
  });
  const rows = parseCsv(result.content);
  assert.deepEqual(rows[0], ['Submission Date', 'Form Version', 'Overall Rating', 'Comments']);
  assert.deepEqual(rows[1], ['2026-01-01', 'Legacy', '3', 'Old feedback']);
});

test('CSV export prefixes spreadsheet formula starters with a text marker', () => {
  for (const value of ['=SUM(1,1)', '+SUM(1,1)', '-1+1', '@SUM(1,1)', ' \t=SUM(1,1)']) {
    const fixture = responseFixture();
    fixture.versions[0].submissions[0].answers[4].value = value;
    const row = parseCsv(createEventEvaluationCsv(fixture).content)[1];
    assert.equal(row[6], `'${value}`);
  }
});

test('CSV export with no submissions contains headers only', () => {
  const result = createEventEvaluationCsv({
    event: { id: 5 },
    versions: [{ versionNumber: 1, questions: [{ id: 1, type: 'short_answer', title: 'Optional comment' }], submissions: [] }],
    legacySubmissions: [],
  });
  assert.deepEqual(parseCsv(result.content), [['Submission Date', 'Form Version', 'Optional comment']]);
});

test('CSV export keeps all published form versions in one event-scoped table', () => {
  const fixture = responseFixture();
  fixture.versions.push({
    versionNumber: 4,
    questions: [{ id: 201, type: 'short_answer', title: 'New question' }],
    submissions: [{
      submittedAt: new Date('2026-03-01T10:00:00.000Z'),
      answers: [{ questionId: 201, value: 'New version answer' }],
    }],
  });
  const rows = parseCsv(createEventEvaluationCsv(fixture).content);
  assert.equal(rows[0][10], 'New question');
  assert.equal(rows[1][10], '');
  assert.equal(rows[2][1], '4');
  assert.equal(rows[2][0], '2026-03-01T10:00:00.000Z');
  assert.equal(rows[2][10], 'New version answer');
  assert.equal(rows[3][1], 'Legacy');
  assert.ok(rows.every((row) => row.length === rows[0].length));
});

test('CSV format reuses the authorized response service context and sends download headers', async () => {
  const originalGetResponses = responseService.getEventEvaluationResponses;
  const serviceCalls = [];
  responseService.getEventEvaluationResponses = async (input) => {
    serviceCalls.push(input);
    return responseFixture();
  };
  delete require.cache[require.resolve('../controllers/event-evaluation-responses.controller')];
  const { showEvaluationResponses } = require('../controllers/event-evaluation-responses.controller');
  responseService.getEventEvaluationResponses = originalGetResponses;

  const headers = {};
  let body;
  const response = {
    set(values) {
      Object.assign(headers, values);
      return this;
    },
    send(value) {
      body = value;
      return value;
    },
  };
  await showEvaluationResponses({
    currentOrganization: { id: 12 },
    currentUser: { id: 31 },
    params: { eventId: '42' },
    query: { format: 'csv' },
  }, response, (error) => {
    throw error;
  });

  assert.deepEqual(serviceCalls, [{ organizationId: 12, eventId: '42', actorId: 31 }]);
  assert.equal(headers['Content-Type'], 'text/csv; charset=utf-8');
  assert.equal(headers['Content-Disposition'], 'attachment; filename="event-42-evaluation-responses.csv"');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.equal(body.charCodeAt(0), 0xFEFF);
});

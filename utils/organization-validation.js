const PROPOSAL_STATUSES = new Set(['draft', 'submitted', 'under_review', 'revision_requested', 'approved', 'rejected', 'cancelled']);
const TASK_STATUSES = new Set([
  'todo',
  'in_progress',
  'pending_verification',
  'verified_complete',
  'needs_more_work',
  'completed',
  'cancelled',
]);
const TASK_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent']);
const PROPOSAL_WORKFLOW_CATEGORIES = new Set([
  'General',
  'Internal Activity',
  'External Partnership',
  'Inter-Organization Activity',
  'Budget Request',
]);
const PROPOSAL_EVENT_SCOPES = new Set(['organization', 'college_wide', 'campus_wide', 'multi_organization']);
const EVENT_CATEGORIES = Object.freeze([
  'Academic',
  'Sports',
  'Cultural',
  'Social',
  'Leadership',
  'Community Service',
  'Organizational',
  'Others',
]);
const EVENT_CATEGORY_SET = new Set(EVENT_CATEGORIES);

function normalizeEventCategory(value) {
  if (typeof value !== 'string') return '';
  const category = value.trim();
  return EVENT_CATEGORY_SET.has(category) ? category : '';
}

function isValidDateTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const [date, time] = value.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, hour, minute));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day &&
    hour <= 23 &&
    minute <= 59
  );
}

function parseOptionalCount(value) {
  if (value === '' || value === null || value === undefined) return null;
  if (!/^\d+$/.test(String(value))) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= 1000000 ? number : undefined;
}

function validateProposal(input) {
  const rawParticipantIds = input.participantOrganizationIds === undefined
    ? []
    : Array.isArray(input.participantOrganizationIds)
      ? input.participantOrganizationIds
      : [input.participantOrganizationIds];
  const participantOrganizationIds = [...new Set(rawParticipantIds.map((value) => String(value).trim()))];
  const values = {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    summary: typeof input.summary === 'string' ? input.summary.trim() : '',
    description: typeof input.description === 'string' ? input.description.trim() : '',
    proposedLocation: typeof input.proposedLocation === 'string' ? input.proposedLocation.trim() : '',
    category: typeof input.category === 'string' ? input.category.trim() : '',
    workflowCategory: typeof input.workflowCategory === 'string' ? input.workflowCategory.trim() || 'General' : 'General',
    eventScope: typeof input.eventScope === 'string' ? input.eventScope : 'organization',
    proposedStartAt: typeof input.proposedStartAt === 'string' ? input.proposedStartAt : '',
    proposedEndAt: typeof input.proposedEndAt === 'string' ? input.proposedEndAt : '',
    registrationOpensAt: typeof input.registrationOpensAt === 'string' ? input.registrationOpensAt : '',
    registrationClosesAt: typeof input.registrationClosesAt === 'string' ? input.registrationClosesAt : '',
    capacity: parseOptionalCount(input.capacity),
    expectedParticipants: parseOptionalCount(input.expectedParticipants),
    proposedBudget: typeof input.proposedBudget === 'string' ? input.proposedBudget.trim() : '',
    participantOrganizationIds,
    objectives: typeof input.objectives === 'string' ? input.objectives.trim() : '',
    requirements: typeof input.requirements === 'string' ? input.requirements.trim() : '',
    responsibleOfficers: typeof input.responsibleOfficers === 'string' ? input.responsibleOfficers.trim() : '',
  };
  const errors = {};
  if (!PROPOSAL_WORKFLOW_CATEGORIES.has(values.workflowCategory)) {
    errors.workflowCategory = 'Choose a supported proposal review category.';
  }
  if (!PROPOSAL_EVENT_SCOPES.has(values.eventScope)) errors.eventScope = 'Choose a supported event scope.';
  if (participantOrganizationIds.some((id) => !/^[1-9]\d*$/.test(id))) {
    errors.participantOrganizationIds = 'Choose valid participating organizations.';
  }
  if (values.eventScope === 'multi_organization' && !participantOrganizationIds.length) {
    errors.participantOrganizationIds = 'Choose at least one participating organization for a multi-organization event.';
  }
  if (values.eventScope !== 'multi_organization' && participantOrganizationIds.length) {
    values.eventScope = 'multi_organization';
  }
  if (!values.category) {
    errors.category = 'Select an event category.';
  } else if (!normalizeEventCategory(values.category)) {
    errors.category = 'Select a valid predefined event category.';
  }

  for (const [field, max] of [['title', 255], ['summary', 500], ['description', 10000], ['proposedLocation', 255], ['category', 100], ['objectives', 10000], ['requirements', 10000], ['responsibleOfficers', 2000]]) {
    if (['title', 'summary', 'description', 'proposedLocation'].includes(field) && !values[field]) {
      errors[field] = 'This field is required.';
    } else if (values[field].length > max) {
      errors[field] = `Must be ${max} characters or fewer.`;
    }
  }

  if (!isValidDateTime(values.proposedStartAt)) errors.proposedStartAt = 'Enter a valid start date and time.';
  if (!isValidDateTime(values.proposedEndAt)) errors.proposedEndAt = 'Enter a valid end date and time.';
  if (
    isValidDateTime(values.proposedStartAt) &&
    isValidDateTime(values.proposedEndAt) &&
    values.proposedEndAt <= values.proposedStartAt
  ) {
    errors.proposedEndAt = 'The end must be after the start.';
  }
  if (values.registrationOpensAt && !isValidDateTime(values.registrationOpensAt)) {
    errors.registrationOpensAt = 'Enter a valid registration opening date and time.';
  }
  if (values.registrationClosesAt && !isValidDateTime(values.registrationClosesAt)) {
    errors.registrationClosesAt = 'Enter a valid registration closing date and time.';
  }
  if (
    isValidDateTime(values.registrationOpensAt) &&
    isValidDateTime(values.registrationClosesAt) &&
    values.registrationClosesAt < values.registrationOpensAt
  ) {
    errors.registrationClosesAt = 'Registration must close after it opens.';
  }
  if (
    isValidDateTime(values.registrationClosesAt) &&
    isValidDateTime(values.proposedStartAt) &&
    values.registrationClosesAt > values.proposedStartAt
  ) {
    errors.registrationClosesAt = 'Registration must close by the proposed start.';
  }
  if (
    isValidDateTime(values.registrationOpensAt) &&
    isValidDateTime(values.proposedStartAt) &&
    values.registrationOpensAt > values.proposedStartAt
  ) {
    errors.registrationOpensAt = 'Registration cannot open after the proposed start.';
  }
  if (values.capacity === undefined) errors.capacity = 'Enter a whole number from 0 to 1,000,000, or leave it blank.';
  if (values.expectedParticipants === undefined) {
    errors.expectedParticipants = 'Enter a whole number from 0 to 1,000,000, or leave it blank.';
  }
  if (values.proposedBudget && (!/^\d{1,1}(?:\d{0,11})?(?:\.\d{1,2})?$/.test(values.proposedBudget) ||
    !Number.isFinite(Number(values.proposedBudget)) || Number(values.proposedBudget) > 9999999999.99)) {
    errors.proposedBudget = 'Enter a non-negative budget with up to two decimal places.';
  }

  return { values, errors, isValid: Object.keys(errors).length === 0 };
}

function validateTask(input) {
  const values = {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    description: typeof input.description === 'string' ? input.description.trim() : '',
    assignedTo: input.assignedTo ? String(input.assignedTo).trim() : '',
    reviewerId: input.reviewerId ? String(input.reviewerId).trim() : '',
    eventId: input.eventId ? String(input.eventId).trim() : '',
    dueAt: typeof input.dueAt === 'string' ? input.dueAt : '',
    priority: typeof input.priority === 'string' ? (input.priority === 'medium' ? 'normal' : input.priority) : 'normal',
  };
  const errors = {};
  if (!values.title) errors.title = 'Task title is required.';
  else if (values.title.length > 255) errors.title = 'Task title must be 255 characters or fewer.';
  if (values.description.length > 5000) errors.description = 'Description must be 5,000 characters or fewer.';
  if (values.assignedTo && !/^[1-9]\d*$/.test(values.assignedTo)) errors.assignedTo = 'Choose a valid organization member.';
  if (!values.assignedTo) errors.assignedTo = 'Choose an assignee.';
  if (values.reviewerId && !/^[1-9]\d*$/.test(values.reviewerId)) errors.reviewerId = 'Choose a valid reviewer.';
  if (!values.reviewerId) errors.reviewerId = 'Choose a reviewer.';
  if (values.assignedTo && values.reviewerId && values.assignedTo === values.reviewerId) {
    errors.reviewerId = 'The assignee cannot review their own work.';
  }
  if (values.eventId && !/^[1-9]\d*$/.test(values.eventId)) errors.eventId = 'Choose a valid event.';
  if (values.dueAt && !isValidDateTime(values.dueAt)) errors.dueAt = 'Enter a valid due date and time.';
  if (!TASK_PRIORITIES.has(values.priority)) errors.priority = 'Choose a valid priority.';
  return { values, errors, isValid: Object.keys(errors).length === 0 };
}

function toSqlDateTime(value) {
  return value ? `${value.replace('T', ' ')}:00` : null;
}

module.exports = {
  PROPOSAL_STATUSES,
  TASK_STATUSES,
  TASK_PRIORITIES,
  PROPOSAL_WORKFLOW_CATEGORIES,
  PROPOSAL_EVENT_SCOPES,
  EVENT_CATEGORIES,
  EVENT_CATEGORY_SET,
  normalizeEventCategory,
  isValidDateTime,
  validateProposal,
  validateTask,
  toSqlDateTime,
};

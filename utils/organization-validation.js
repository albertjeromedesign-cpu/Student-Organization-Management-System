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

function validateEvent(input) {
  const values = {
    title: typeof input.title === 'string' ? input.title.trim() : '',
    description: typeof input.description === 'string' ? input.description.trim() : '',
    proposedLocation: typeof input.proposedLocation === 'string' ? input.proposedLocation.trim() : '',
    category: typeof input.category === 'string' ? input.category.trim() : '',
    proposedStartAt: typeof input.proposedStartAt === 'string' ? input.proposedStartAt : '',
    proposedEndAt: typeof input.proposedEndAt === 'string' ? input.proposedEndAt : '',
    registrationOpensAt: typeof input.registrationOpensAt === 'string' ? input.registrationOpensAt.trim() : '',
    registrationClosesAt: typeof input.registrationClosesAt === 'string' ? input.registrationClosesAt.trim() : '',
    capacity: parseOptionalCount(input.capacity),
  };
  const errors = {};
  if (!values.category) {
    errors.category = 'Select an event category.';
  } else if (!normalizeEventCategory(values.category)) {
    errors.category = 'Select a valid predefined event category.';
  }

  for (const [field, max] of [['title', 255], ['description', 10000], ['proposedLocation', 255], ['category', 100]]) {
    if (['title', 'description', 'proposedLocation'].includes(field) && !values[field]) {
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
  if (Boolean(values.registrationOpensAt) !== Boolean(values.registrationClosesAt)) {
    const missingField = values.registrationOpensAt ? 'registrationClosesAt' : 'registrationOpensAt';
    errors[missingField] = 'Provide both registration dates and times, or leave both blank.';
  }
  if (
    isValidDateTime(values.registrationOpensAt) &&
    isValidDateTime(values.registrationClosesAt) &&
    values.registrationClosesAt <= values.registrationOpensAt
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
  return { values, errors, isValid: Object.keys(errors).length === 0 };
}

function toSqlDateTime(value) {
  return value ? `${value.replace('T', ' ')}:00` : null;
}

module.exports = {
  EVENT_CATEGORIES,
  EVENT_CATEGORY_SET,
  normalizeEventCategory,
  isValidDateTime,
  validateEvent,
  toSqlDateTime,
};

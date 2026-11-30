const EVENT_TRANSITIONS = Object.freeze({
  draft: Object.freeze({ submit: 'published', delete: 'deleted' }),
  published: Object.freeze({ cancel: 'cancelled' }),
  cancelled: Object.freeze({ delete: 'deleted' }),
});

function getEventTransition(status, action) {
  return EVENT_TRANSITIONS[status]?.[action] || null;
}

function canEditEvent(status) {
  return ['draft', 'published'].includes(status);
}

module.exports = { EVENT_TRANSITIONS, getEventTransition, canEditEvent };

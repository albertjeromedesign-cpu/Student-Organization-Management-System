const EVENT_TRANSITIONS = Object.freeze({
  draft: Object.freeze({ submit: 'published', delete: 'deleted' }),
  rejected: Object.freeze({ submit: 'published' }),
  pending_approval: Object.freeze({ approve: 'published', return: 'rejected', cancel: 'cancelled' }),
  published: Object.freeze({ cancel: 'cancelled' }),
});

function getEventTransition(status, action) {
  return EVENT_TRANSITIONS[status]?.[action] || null;
}

function canEditEvent(status) {
  return ['draft', 'rejected', 'published'].includes(status);
}

module.exports = { EVENT_TRANSITIONS, getEventTransition, canEditEvent };

const PROPOSAL_TRANSITIONS = Object.freeze({
  submitted: Object.freeze({ start_review: 'under_review' }),
  under_review: Object.freeze({
    request_revision: 'revision_requested',
    reject: 'rejected',
    approve: 'approved',
  }),
});

function transitionProposalStatus(currentStatus, action) {
  return PROPOSAL_TRANSITIONS[currentStatus]?.[action] || null;
}

function intervalsOverlap(firstStart, firstEnd, secondStart, secondEnd) {
  const firstStartTime = new Date(firstStart).getTime();
  const firstEndTime = new Date(firstEnd).getTime();
  const secondStartTime = new Date(secondStart).getTime();
  const secondEndTime = new Date(secondEnd).getTime();
  if (![firstStartTime, firstEndTime, secondStartTime, secondEndTime].every(Number.isFinite)) return false;
  return firstStartTime < secondEndTime && firstEndTime > secondStartTime;
}

module.exports = { transitionProposalStatus, intervalsOverlap };

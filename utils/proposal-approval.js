const STAGE_STATUS = Object.freeze({
  council_head: 'pending_head_review',
  council_adviser: 'pending_adviser_review',
  ssc: 'pending_ssc_review',
  saso: 'pending_saso_review',
  ssc_policy: 'pending_policy_review',
});

const COLLEGE_STAGES = Object.freeze(['council_head', 'council_adviser']);

function getProposalApprovalStages({ organizationType, sscRequired, sasoRequired }) {
  const stages = organizationType === 'central_council' ? [] : [...COLLEGE_STAGES];
  if (sscRequired) stages.push('ssc');
  if (sasoRequired) stages.push('saso');
  return stages;
}

function getProposalStageStatus(stage) {
  return STAGE_STATUS[stage] || null;
}

function getNextProposalStage(stages, completedStage) {
  const nextIndex = stages.indexOf(completedStage) + 1;
  return stages[nextIndex] || null;
}

module.exports = {
  STAGE_STATUS,
  COLLEGE_STAGES,
  getProposalApprovalStages,
  getProposalStageStatus,
  getNextProposalStage,
};

const express = require('express');
const requireAuth = require('../middleware/require-auth');
const controller = require('../controllers/proposal-approval.controller');

const router = express.Router();
router.use(requireAuth);
router.get('/', controller.showQueue);
router.get('/:proposalId', controller.showProposal);
router.post('/:proposalId/action', controller.processReview);
router.post('/:proposalId/compliance/:itemId', controller.processComplianceReview);
router.get('/:proposalId/compliance/:itemId/document', controller.openComplianceDocument);
router.get('/:proposalId/compliance/:itemId/document/download', controller.downloadComplianceDocument);

module.exports = router;

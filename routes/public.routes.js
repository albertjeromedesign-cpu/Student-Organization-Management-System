const express = require('express');
const publicController = require('../controllers/public.controller');

const router = express.Router();

router.get('/', publicController.home);
router.get('/access-denied', publicController.accessDenied);
router.get('/health', publicController.health);
router.get('/health/database', publicController.databaseHealth);

module.exports = router;

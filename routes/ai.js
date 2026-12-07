const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const aiController = require("../controllers/ai.controller");

/**
 * GET /recommendations
 * Structured AI Recommendation Form & Results SSR Page
 */
router.get("/", wrapAsync(aiController.renderRecommendPage));

module.exports = router;

const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const aiController = require("../../../controllers/ai.controller");
const { validateAiRecommendation } = require("../../../middleware/validation.middleware");
const { aiLimiter } = require("../../../config/security");

/**
 * GET /api/v1/ai/status
 * Sanitized availability & rate-limit configuration for AI recommendations.
 */
router.get("/status", wrapAsync(aiController.getAiStatus));

/**
 * POST /api/v1/ai/recommendations
 * Generates ranked property recommendations from MongoDB with Gemini NLU + rule fallback.
 */
router.post(
	"/recommendations",
	aiLimiter,
	validateAiRecommendation,
	wrapAsync(aiController.postRecommendations),
);

module.exports = router;

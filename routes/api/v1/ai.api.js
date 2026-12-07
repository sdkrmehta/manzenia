const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const aiController = require("../../../controllers/ai.controller");
const {
	validateAiRecommendation,
	validateAiChatMessage,
	validateAiWishlist,
} = require("../../../middleware/validation.middleware");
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

/**
 * GET /api/v1/ai/assistant
 * Returns current session conversation history & interpreted stay criteria.
 */
router.get("/assistant", wrapAsync(aiController.getAssistantState));

/**
 * POST /api/v1/ai/assistant/message
 * Handles multi-turn conversational accommodation requests & alternative property queries.
 */
router.post(
	"/assistant/message",
	aiLimiter,
	validateAiChatMessage,
	wrapAsync(aiController.postAssistantMessage),
);

/**
 * POST /api/v1/ai/assistant/reset
 * Clears conversational criteria & message history in session.
 */
router.post("/assistant/reset", wrapAsync(aiController.postAssistantReset));

/**
 * Phase 6: Personalization, Similar Stays, Popularity, and Activity Controls
 */
router.get("/personalized", wrapAsync(aiController.getPersonalizedRecommendations));
router.get("/popular", wrapAsync(aiController.getPopularListings));
router.get("/listings/:id/similar", wrapAsync(aiController.getSimilarListings));
router.get("/activity/recently-viewed", wrapAsync(aiController.getRecentlyViewed));
router.post(
	"/activity/wishlist",
	validateAiWishlist,
	wrapAsync(aiController.postWishlistActivity),
);
router.delete("/activity", wrapAsync(aiController.deleteActivityHistory));

module.exports = router;

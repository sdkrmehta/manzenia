const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const supportController = require("../../../controllers/support.controller");
const { supportChatLimiter } = require("../../../config/security");
const { validateSupportChatMessage } = require("../../../middleware/validation.middleware");

/**
 * Customer Support Public API Routes (/api/v1/support/* & /support/api/*)
 * Completely independent from /api/v1/ai/* travel recommendations.
 */
router.get("/status", wrapAsync(supportController.getStatus));
router.get("/knowledge", wrapAsync(supportController.searchPublicKnowledge));
router.get("/chat", wrapAsync(supportController.getChatState));
router.post(
	"/chat",
	supportChatLimiter,
	validateSupportChatMessage,
	wrapAsync(supportController.postChatMessage),
);
router.post("/chat/reset", wrapAsync(supportController.postChatReset));

module.exports = router;

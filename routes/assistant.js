const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const aiController = require("../controllers/ai.controller");

/**
 * GET /assistant
 * Dedicated Conversational AI Travel Assistant SSR Page
 */
router.get("/", wrapAsync(aiController.renderAssistantPage));

module.exports = router;

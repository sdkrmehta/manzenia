const SupportChatService = require("../services/supportChat.service");
const SupportKnowledgeService = require("../services/supportKnowledge.service");
const ApiResponse = require("../utils/apiResponse");
const env = require("../config/env");
const { SUPPORT_LANGUAGES, SUPPORT_KB_CATEGORIES } = require("../utils/supportHelpers");

class SupportController {
	/**
	 * GET /support
	 * Render dedicated Customer Support Center (embedded chatbot, FAQs, categories, ticket options, policies).
	 */
	static async renderSupportPage(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.query.language) && req.query.language === "hi"
			? "hi"
			: "en";
		const q = String(req.query.q || req.query.search || "").trim();
		const category = SUPPORT_KB_CATEGORIES.includes(req.query.category)
			? req.query.category
			: "all";

		const [knowledgeResult, categoriesSummary, initialChatState] = await Promise.all([
			SupportKnowledgeService.searchKnowledge({
				query: q,
				category,
				language,
				publishedOnly: true,
				limit: 12,
				page: 1,
			}),
			SupportKnowledgeService.getPublishedCategoriesSummary(),
			SupportChatService.getConversationState({
				session: req.session || null,
				user: req.user || null,
				sessionKey: SupportChatService.buildSessionKey(req),
			}),
		]);

		return res.render("support/index.ejs", {
			knowledgeResult,
			categoriesSummary,
			initialChatState,
			supportFilters: { q, category, language },
			supportContactEmail: env.SUPPORT_ADMIN_NOTIFICATION_EMAIL || env.SUPPORT_EMAIL || "support@manzenia.com",
		});
	}
	/**
	 * GET /support/api/status & GET /api/v1/support/status
	 * Sanitized public availability, supported languages, and quota status.
	 */
	static async getStatus(req, res) {
		const status = await SupportChatService.getPublicStatus();
		return ApiResponse.success(res, status, "Customer support status retrieved.");
	}

	/**
	 * GET /support/api/knowledge & GET /api/v1/support/knowledge
	 * Public search across published FAQs, articles, and policies.
	 */
	static async searchPublicKnowledge(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.query.language)
			? req.query.language
			: "en";
		const query = String(req.query.q || req.query.search || "").trim();
		const category = String(req.query.category || "all").trim();
		const type = String(req.query.type || "all").trim();
		const limit = Math.min(25, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
		const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);

		const [result, categories] = await Promise.all([
			SupportKnowledgeService.searchKnowledge({
				query,
				type,
				category,
				language,
				publishedOnly: true,
				limit,
				page,
			}),
			SupportKnowledgeService.getPublishedCategoriesSummary(),
		]);

		return ApiResponse.success(
			res,
			{ ...result, categories },
			"Published customer support knowledge retrieved.",
		);
	}

	/**
	 * GET /support/api/chat & GET /api/v1/support/chat
	 * Restore session-scoped customer support conversation state.
	 */
	static async getChatState(req, res) {
		const state = await SupportChatService.getConversationState({
			session: req.session || null,
			user: req.user || null,
			sessionKey: SupportChatService.buildSessionKey(req),
		});
		return ApiResponse.success(res, state, "Customer support conversation retrieved.");
	}

	/**
	 * POST /support/api/chat & POST /api/v1/support/chat
	 * Process a customer support chatbot message (EN/HI/multilingual, PII firewall, KB grounding, Gemini + fallback).
	 */
	static async postChatMessage(req, res) {
		const result = await SupportChatService.processMessage({
			req,
			message: req.body.message || "",
			languageHint: req.body.language || "",
			action: req.body.action || "message",
			ipAddress: req.ip,
		});
		return ApiResponse.success(res, result, "Customer support response generated.");
	}

	/**
	 * POST /support/api/chat/reset & POST /api/v1/support/chat/reset
	 * Reset the active support chatbot conversation cleanly.
	 */
	static async postChatReset(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.body?.language)
			? req.body.language
			: "en";
		const state = await SupportChatService.resetConversation({
			session: req.session || null,
			user: req.user || null,
			sessionKey: SupportChatService.buildSessionKey(req),
			language,
		});
		return ApiResponse.success(res, state, "Customer support conversation restarted.");
	}
}

module.exports = SupportController;

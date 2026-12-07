const GeminiService = require("../services/gemini.service");
const RecommendationService = require("../services/recommendation.service");
const AssistantService = require("../services/assistant.service");
const ApiResponse = require("../utils/apiResponse");
const {
	recommendationRequestSchema,
	preprocessRecommendationInput,
} = require("../validators");

function deriveUserKey(req) {
	if (req.user && req.user._id) {
		return `user:${String(req.user._id)}`;
	}
	if (req.sessionID) {
		return `session:${String(req.sessionID)}`;
	}
	return `ip:${String(req.ip || req.socket?.remoteAddress || "127.0.0.1")}`;
}

function hasRecommendationQueryParams(query) {
	if (!query || typeof query !== "object") return false;
	const triggerKeys = [
		"destination",
		"q",
		"checkIn",
		"checkOut",
		"guests",
		"bedrooms",
		"rooms",
		"minBudget",
		"minPrice",
		"maxBudget",
		"maxPrice",
		"propertyType",
		"category",
		"preferredAmenities",
		"amenities",
		"travelPurpose",
		"additionalPreferences",
		"naturalQuery",
	];
	return triggerKeys.some((key) => {
		const val = query[key];
		if (Array.isArray(val)) return val.some((v) => String(v || "").trim() !== "");
		return val !== undefined && val !== null && String(val).trim() !== "";
	});
}

function formatIsoDate(date) {
	return date.toISOString().slice(0, 10);
}

/**
 * GET /recommendations
 * Renders the Structured AI Recommendation Form page and optionally runs
 * SSR recommendations when search parameters are provided in the query string.
 */
module.exports.renderRecommendPage = async (req, res) => {
	const {
		propertyTypes,
		amenities,
		travelPurposes,
	} = GeminiService.ALLOWED_VALUES;
	const aiStatus = GeminiService.getStatus();

	const preprocessed = preprocessRecommendationInput(req.query || {});
	const formValues = {
		destination: preprocessed.destination || "",
		checkIn: preprocessed.checkIn || "",
		checkOut: preprocessed.checkOut || "",
		guests: preprocessed.guests ?? "",
		bedrooms: preprocessed.bedrooms ?? "",
		minBudget: preprocessed.minBudget ?? "",
		maxBudget: preprocessed.maxBudget ?? "",
		propertyType: preprocessed.propertyType || "",
		preferredAmenities: Array.isArray(preprocessed.preferredAmenities)
			? preprocessed.preferredAmenities
			: Array.isArray(preprocessed.amenities)
				? preprocessed.amenities
				: [],
		strictAmenities: Boolean(preprocessed.strictAmenities),
		travelPurpose: preprocessed.travelPurpose || "",
		additionalPreferences:
			preprocessed.additionalPreferences || preprocessed.naturalQuery || "",
		page: Number.isFinite(preprocessed.page) && preprocessed.page > 0 ? preprocessed.page : 1,
		limit: Number.isFinite(preprocessed.limit) && preprocessed.limit > 0 ? preprocessed.limit : 9,
	};

	let initialResult = null;
	let initialError = null;
	let initialFieldErrors = [];

	if (hasRecommendationQueryParams(req.query)) {
		const { error, value } = recommendationRequestSchema.validate(preprocessed, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			initialError = error.details.map((d) => d.message).join(". ");
			initialFieldErrors = error.details.map((d) => ({
				field: d.path.join(".") || "form",
				message: d.message,
			}));
		} else {
			try {
				initialResult = await RecommendationService.recommend(value, {
					userKey: deriveUserKey(req),
					useGemini: true,
				});
			} catch (err) {
				initialError =
					err && err.statusCode && err.statusCode < 500
						? err.message
						: "Could not generate recommendations right now. Please try again.";
			}
		}
	}

	const todayUtc = new Date();
	const minCheckInDate = formatIsoDate(todayUtc);

	res.render("ai/recommend", {
		pageTitle: "AI Stay Finder | Manzenia",
		currentPath: "/recommendations",
		isFluid: false,
		propertyTypes,
		amenities,
		travelPurposes,
		aiStatus,
		formValues,
		initialResult,
		initialError,
		initialFieldErrors,
		minCheckInDate,
	});
};

/**
 * GET /api/v1/ai/status
 * Returns sanitized AI engine availability metadata (never exposes API keys).
 */
module.exports.getAiStatus = async (req, res) => {
	const status = GeminiService.getStatus();
	return ApiResponse.success(res, status, "AI recommendation service status retrieved");
};

/**
 * POST /api/v1/ai/recommendations
 * Accepts validated structured + natural-language preferences and returns
 * ranked real Manzenia listings with explainable reasons and fallback support.
 */
module.exports.postRecommendations = async (req, res) => {
	const result = await RecommendationService.recommend(req.body, {
		userKey: deriveUserKey(req),
		useGemini: true,
	});
	return ApiResponse.success(
		res,
		result,
		"Recommendations generated successfully",
	);
};

/**
 * GET /assistant
 * Renders the Conversational AI Travel Assistant interface and restores
 * or initializes the visitor's session conversation.
 */
module.exports.renderAssistantPage = async (req, res) => {
	let conversation = AssistantService.ensureConversation(req.session.aiAssistant);

	const refListingId =
		typeof req.query.listingId === "string" && /^[a-fA-F0-9]{24}$/.test(req.query.listingId.trim())
			? req.query.listingId.trim()
			: null;

	if (
		refListingId &&
		(!conversation.referenceListing || conversation.referenceListing._id !== refListingId)
	) {
		const altResult = await AssistantService.handleAlternativesShortcut(
			conversation,
			refListingId,
			4,
		);
		conversation = altResult.sessionState || conversation;
	}

	req.session.aiAssistant = conversation;

	return res.render("ai/assistant", {
		pageTitle: "AI Travel Assistant | Manzenia",
		currentPath: "/assistant",
		isFluid: false,
		aiStatus: GeminiService.getStatus(),
		conversation,
		criteriaChips: AssistantService.formatCriteriaChips(conversation.criteria),
		suggestedPrompts: AssistantService.STARTER_PROMPTS,
	});
};

/**
 * GET /api/v1/ai/assistant
 * Returns current conversation history and structured criteria from session.
 */
module.exports.getAssistantState = async (req, res) => {
	const conversation = AssistantService.ensureConversation(req.session.aiAssistant);
	req.session.aiAssistant = conversation;

	return ApiResponse.success(
		res,
		{
			conversationId: conversation.conversationId,
			messages: conversation.messages,
			criteria: conversation.criteria,
			criteriaChips: AssistantService.formatCriteriaChips(conversation.criteria),
			suggestedPrompts: AssistantService.STARTER_PROMPTS,
			aiStatus: GeminiService.getStatus(),
		},
		"Assistant conversation state retrieved",
	);
};

/**
 * POST /api/v1/ai/assistant/message
 * Processes a conversational turn, maintains session context, extracts criteria via Gemini
 * (or rule-based fallback), and verifies matching recommendations against MongoDB.
 */
module.exports.postAssistantMessage = async (req, res) => {
	const { message, referenceListingId, action, limit } = req.body;

	if (action === "reset") {
		const fresh = AssistantService.resetConversation();
		req.session.aiAssistant = fresh;
		return ApiResponse.success(
			res,
			{
				conversationId: fresh.conversationId,
				messages: fresh.messages,
				criteria: fresh.criteria,
				criteriaChips: [],
				followUpQuestions: fresh.messages[0]?.followUpQuestions || [],
				suggestedPrompts: AssistantService.STARTER_PROMPTS,
				recommendations: [],
				engineMeta: fresh.messages[0]?.engineMeta || null,
			},
			"Conversation restarted successfully",
		);
	}

	const currentConversation = AssistantService.ensureConversation(req.session.aiAssistant);
	const result = await AssistantService.handleMessage(currentConversation, {
		message,
		referenceListingId,
		userKey: deriveUserKey(req),
		useGemini: true,
		limit,
	});

	req.session.aiAssistant = result.sessionState || currentConversation;

	return ApiResponse.success(
		res,
		{
			reply: result.reply,
			message: result.message,
			messages: result.messages,
			criteria: result.criteria,
			criteriaChips: result.criteriaChips,
			followUpQuestions: result.followUpQuestions,
			suggestedPrompts: result.suggestedPrompts,
			recommendations: result.recommendations,
			pagination: result.pagination,
			emptyState: result.emptyState,
			engineMeta: result.engineMeta,
			conversationId: result.conversationId,
		},
		"Assistant response generated successfully",
	);
};

/**
 * POST /api/v1/ai/assistant/reset
 * Resets conversational history and criteria cleanly in session.
 */
module.exports.postAssistantReset = async (req, res) => {
	const fresh = AssistantService.resetConversation();
	req.session.aiAssistant = fresh;

	return ApiResponse.success(
		res,
		{
			conversationId: fresh.conversationId,
			messages: fresh.messages,
			criteria: fresh.criteria,
			criteriaChips: [],
			followUpQuestions: fresh.messages[0]?.followUpQuestions || [],
			suggestedPrompts: AssistantService.STARTER_PROMPTS,
		},
		"Conversation restarted successfully",
	);
};

const GeminiService = require("../services/gemini.service");
const RecommendationService = require("../services/recommendation.service");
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

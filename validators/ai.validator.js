const Joi = require("joi");
const GeminiService = require("../services/gemini.service");

const {
	categories: ALLOWED_CATEGORIES,
	propertyTypes: ALLOWED_PROPERTY_TYPES,
	amenities: ALLOWED_AMENITIES,
	travelPurposes: ALLOWED_TRAVEL_PURPOSES,
} = GeminiService.ALLOWED_VALUES;

const PROPERTY_TYPE_LOOKUP = new Map(ALLOWED_PROPERTY_TYPES.map((p) => [p.toLowerCase(), p]));
const CATEGORY_LOOKUP = new Map(ALLOWED_CATEGORIES.map((c) => [c.toLowerCase(), c]));
const AMENITY_LOOKUP = new Map(ALLOWED_AMENITIES.map((a) => [a.toLowerCase(), a]));

function normalizeOptionalString(val) {
	if (val === undefined || val === null) return "";
	return typeof val === "string" ? val.trim() : String(val).trim();
}

function normalizeOptionalNumber(val) {
	if (val === undefined || val === null || val === "") return null;
	const n = Number(val);
	return Number.isFinite(n) ? n : val;
}

function normalizeStringList(val) {
	if (val === undefined || val === null || val === "") return [];
	if (Array.isArray(val)) {
		return val.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
	}
	if (typeof val === "string") {
		return val
			.split(",")
			.map((item) => item.trim())
			.filter(Boolean);
	}
	return val;
}

function parseUtcDateOnly(dateStr) {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
	const [y, m, d] = dateStr.split("-").map((n) => parseInt(n, 10));
	const dt = new Date(Date.UTC(y, m - 1, d));
	if (
		dt.getUTCFullYear() !== y ||
		dt.getUTCMonth() !== m - 1 ||
		dt.getUTCDate() !== d
	) {
		return null;
	}
	return dt;
}

const recommendationRequestSchema = Joi.object({
	destination: Joi.string().trim().max(120).allow("", null).optional(),
	q: Joi.string().trim().max(120).allow("", null).optional(),
	checkIn: Joi.string()
		.trim()
		.allow("", null)
		.optional()
		.custom((val, helpers) => {
			if (!val) return "";
			const parsed = parseUtcDateOnly(val);
			if (!parsed) {
				return helpers.message("Check-in date must be a valid YYYY-MM-DD date");
			}
			const now = new Date();
			const yesterdayUtc = new Date(
				Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1),
			);
			if (parsed < yesterdayUtc) {
				return helpers.message("Check-in date cannot be in the past");
			}
			return val;
		}),
	checkOut: Joi.string()
		.trim()
		.allow("", null)
		.optional()
		.custom((val, helpers) => {
			if (!val) return "";
			if (!parseUtcDateOnly(val)) {
				return helpers.message("Check-out date must be a valid YYYY-MM-DD date");
			}
			return val;
		}),
	guests: Joi.alternatives()
		.try(Joi.number().integer().min(1).max(50), Joi.valid(null, ""))
		.optional()
		.messages({
			"number.base": "Number of guests must be a valid number",
			"number.integer": "Number of guests must be a whole number",
			"number.min": "At least 1 guest is required",
			"number.max": "Number of guests cannot exceed 50",
		}),
	bedrooms: Joi.alternatives()
		.try(Joi.number().integer().min(1).max(20), Joi.valid(null, ""))
		.optional()
		.messages({
			"number.base": "Number of rooms must be a valid number",
			"number.integer": "Number of rooms must be a whole number",
			"number.min": "Number of rooms must be at least 1",
			"number.max": "Number of rooms cannot exceed 20",
		}),
	rooms: Joi.alternatives()
		.try(Joi.number().integer().min(1).max(20), Joi.valid(null, ""))
		.optional(),
	minBudget: Joi.alternatives()
		.try(Joi.number().min(0).max(10000000), Joi.valid(null, ""))
		.optional()
		.messages({
			"number.base": "Minimum budget must be a valid number",
			"number.min": "Minimum budget cannot be negative",
			"number.max": "Minimum budget is too large",
		}),
	maxBudget: Joi.alternatives()
		.try(Joi.number().min(0).max(10000000), Joi.valid(null, ""))
		.optional()
		.messages({
			"number.base": "Maximum budget must be a valid number",
			"number.min": "Maximum budget cannot be negative",
			"number.max": "Maximum budget is too large",
		}),
	propertyType: Joi.string()
		.trim()
		.allow("", null)
		.optional()
		.custom((val, helpers) => {
			if (!val || val.toLowerCase() === "all") return "";
			const canonical = PROPERTY_TYPE_LOOKUP.get(val.toLowerCase());
			if (!canonical) {
				return helpers.message(
					`Property type must be one of: ${ALLOWED_PROPERTY_TYPES.join(", ")}`,
				);
			}
			return canonical;
		}),
	propertyTypes: Joi.array()
		.items(
			Joi.string()
				.trim()
				.custom((val, helpers) => {
					const canonical = PROPERTY_TYPE_LOOKUP.get(val.toLowerCase());
					if (!canonical) {
						return helpers.message(`Invalid property type '${val}'`);
					}
					return canonical;
				}),
		)
		.max(10)
		.optional(),
	category: Joi.string()
		.trim()
		.allow("", null)
		.optional()
		.custom((val, helpers) => {
			if (!val || val.toLowerCase() === "all") return "";
			const canonical = CATEGORY_LOOKUP.get(val.toLowerCase());
			if (!canonical) {
				return helpers.message(`Invalid category '${val}'`);
			}
			return canonical;
		}),
	preferredAmenities: Joi.array()
		.items(
			Joi.string()
				.trim()
				.custom((val, helpers) => {
					const canonical = AMENITY_LOOKUP.get(val.toLowerCase());
					if (!canonical) {
						return helpers.message(
							`Unsupported amenity '${val}'. Allowed: ${ALLOWED_AMENITIES.join(", ")}`,
						);
					}
					return canonical;
				}),
		)
		.max(10)
		.optional(),
	amenities: Joi.array()
		.items(
			Joi.string()
				.trim()
				.custom((val, helpers) => {
					const canonical = AMENITY_LOOKUP.get(val.toLowerCase());
					if (!canonical) {
						return helpers.message(`Unsupported amenity '${val}'`);
					}
					return canonical;
				}),
		)
		.max(10)
		.optional(),
	strictAmenities: Joi.boolean().optional(),
	minRating: Joi.alternatives()
		.try(Joi.number().min(0).max(5), Joi.valid(null, ""))
		.optional(),
	travelPurpose: Joi.string()
		.trim()
		.lowercase()
		.valid("", ...ALLOWED_TRAVEL_PURPOSES)
		.allow(null)
		.optional()
		.messages({
			"any.only": `Travel purpose must be one of: ${ALLOWED_TRAVEL_PURPOSES.join(", ")}`,
		}),
	additionalPreferences: Joi.string().trim().max(800).allow("", null).optional().messages({
		"string.max": "Additional preferences cannot exceed 800 characters",
	}),
	naturalQuery: Joi.string().trim().max(800).allow("", null).optional().messages({
		"string.max": "Query text cannot exceed 800 characters",
	}),
	page: Joi.number().integer().min(1).max(100).default(1),
	limit: Joi.number().integer().min(1).max(24).default(9),
}).custom((obj, helpers) => {
	if ((obj.checkIn && !obj.checkOut) || (!obj.checkIn && obj.checkOut)) {
		return helpers.message("Please provide both check-in and check-out dates, or leave both blank");
	}
	if (obj.checkIn && obj.checkOut && obj.checkOut <= obj.checkIn) {
		return helpers.message("Check-out date must be after check-in date");
	}
	if (
		typeof obj.minBudget === "number" &&
		typeof obj.maxBudget === "number" &&
		obj.maxBudget < obj.minBudget
	) {
		return helpers.message("Maximum budget must be greater than or equal to minimum budget");
	}
	return obj;
});

function preprocessRecommendationInput(raw = {}) {
	const source = raw && typeof raw === "object" ? raw : {};
	return {
		...source,
		destination: normalizeOptionalString(source.destination ?? source.q),
		checkIn: normalizeOptionalString(source.checkIn),
		checkOut: normalizeOptionalString(source.checkOut),
		guests: normalizeOptionalNumber(source.guests),
		bedrooms: normalizeOptionalNumber(source.bedrooms ?? source.rooms),
		minBudget: normalizeOptionalNumber(source.minBudget ?? source.minPrice),
		maxBudget: normalizeOptionalNumber(source.maxBudget ?? source.maxPrice),
		propertyType: normalizeOptionalString(source.propertyType),
		...(source.propertyTypes !== undefined
			? { propertyTypes: normalizeStringList(source.propertyTypes) }
			: {}),
		category: normalizeOptionalString(source.category),
		...(source.preferredAmenities !== undefined
			? { preferredAmenities: normalizeStringList(source.preferredAmenities) }
			: {}),
		...(source.amenities !== undefined
			? { amenities: normalizeStringList(source.amenities) }
			: {}),
		...(source.strictAmenities !== undefined
			? {
					strictAmenities:
						source.strictAmenities === true ||
						source.strictAmenities === "true" ||
						source.strictAmenities === "on" ||
						source.strictAmenities === "1",
				}
			: {}),
		minRating: normalizeOptionalNumber(source.minRating ?? source.rating),
		travelPurpose: normalizeOptionalString(source.travelPurpose).toLowerCase(),
		additionalPreferences: normalizeOptionalString(source.additionalPreferences),
		naturalQuery: normalizeOptionalString(source.naturalQuery),
		page: source.page !== undefined && source.page !== "" ? Number(source.page) : 1,
		limit: source.limit !== undefined && source.limit !== "" ? Number(source.limit) : 9,
	};
}

const chatMessageSchema = Joi.object({
	message: Joi.string().trim().max(800).allow("", null).optional().messages({
		"string.max": "Message cannot exceed 800 characters",
		"string.base": "Message must be valid text",
	}),
	referenceListingId: Joi.string()
		.trim()
		.pattern(/^[a-fA-F0-9]{24}$/)
		.allow("", null)
		.optional()
		.messages({
			"string.pattern.base": "Invalid reference listing ID",
		}),
	action: Joi.string()
		.trim()
		.lowercase()
		.valid("message", "alternatives", "reset")
		.default("message"),
	limit: Joi.number().integer().min(1).max(6).default(4),
}).custom((obj, helpers) => {
	const msg = typeof obj.message === "string" ? obj.message.trim() : "";
	const hasRef = Boolean(obj.referenceListingId && obj.referenceListingId.trim());
	if (!msg && !hasRef && obj.action !== "reset") {
		return helpers.message("Please enter a message or select a property");
	}
	return {
		...obj,
		message: msg,
		referenceListingId: hasRef ? obj.referenceListingId.trim() : null,
	};
});

const wishlistToggleSchema = Joi.object({
	listingId: Joi.string()
		.trim()
		.pattern(/^[a-fA-F0-9]{24}$/)
		.required()
		.messages({
			"string.pattern.base": "Invalid listing ID format",
			"any.required": "Listing ID is required",
		}),
	action: Joi.string()
		.trim()
		.lowercase()
		.valid("toggle", "add", "remove")
		.default("toggle"),
	userId: Joi.any().optional(),
	targetUserId: Joi.any().optional(),
});

module.exports = {
	recommendationRequestSchema,
	preprocessRecommendationInput,
	chatMessageSchema,
	wishlistToggleSchema,
};

const Joi = require("joi");
const { GoogleGenAI, Type } = require("@google/genai");
const env = require("../config/env");

const ALLOWED_CATEGORIES = [
	"Trending",
	"Rooms",
	"Iconic Cities",
	"Mountains",
	"Castles",
	"Amazing Pools",
	"Camping",
	"Farms",
	"Arctic",
	"Domes",
	"Boats",
	"General",
];

const ALLOWED_PROPERTY_TYPES = [
	"Villa",
	"Apartment",
	"House",
	"Cabin",
	"Cottage",
	"Beachfront",
	"Farmhouse",
	"Hotel",
	"Room",
	"Other",
];

const ALLOWED_AMENITIES = [
	"Wifi",
	"Pool",
	"Air Conditioning",
	"Free Parking",
	"Kitchen",
	"TV",
	"Hot Tub",
	"Dedicated Workspace",
];

const ALLOWED_TRAVEL_PURPOSES = [
	"family",
	"romantic",
	"business",
	"workation",
	"adventure",
	"luxury",
	"budget",
	"solo",
	"group",
	"leisure",
];

const CATEGORY_LOOKUP = new Map(ALLOWED_CATEGORIES.map((c) => [c.toLowerCase(), c]));
const PROPERTY_TYPE_LOOKUP = new Map(ALLOWED_PROPERTY_TYPES.map((p) => [p.toLowerCase(), p]));
const AMENITY_LOOKUP = new Map(ALLOWED_AMENITIES.map((a) => [a.toLowerCase(), a]));

const PREFERENCE_RESPONSE_SCHEMA = {
	type: Type.OBJECT,
	properties: {
		destination: {
			type: Type.STRING,
			nullable: true,
			description: "Target city, region, or country extracted from user request, or null.",
		},
		keywords: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: "Relevant descriptive search keywords (e.g. mountain view, heritage, lakefront).",
		},
		checkIn: {
			type: Type.STRING,
			nullable: true,
			description: "Optional check-in date in YYYY-MM-DD format.",
		},
		checkOut: {
			type: Type.STRING,
			nullable: true,
			description: "Optional check-out date in YYYY-MM-DD format.",
		},
		guests: {
			type: Type.INTEGER,
			nullable: true,
			description: "Number of guests if mentioned.",
		},
		bedrooms: {
			type: Type.INTEGER,
			nullable: true,
			description: "Minimum number of bedrooms/rooms if mentioned.",
		},
		minBudget: {
			type: Type.NUMBER,
			nullable: true,
			description: "Minimum nightly budget in INR if mentioned.",
		},
		maxBudget: {
			type: Type.NUMBER,
			nullable: true,
			description: "Maximum nightly budget in INR if mentioned.",
		},
		propertyTypes: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Preferred property types from: ${ALLOWED_PROPERTY_TYPES.join(", ")}.`,
		},
		categories: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Matching categories from: ${ALLOWED_CATEGORIES.join(", ")}.`,
		},
		amenities: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Desired amenities from: ${ALLOWED_AMENITIES.join(", ")}.`,
		},
		minRating: {
			type: Type.NUMBER,
			nullable: true,
			description: "Minimum guest rating (1.0 to 5.0) if quality/good reviews requested.",
		},
		travelPurpose: {
			type: Type.STRING,
			nullable: true,
			description: `Travel purpose from: ${ALLOWED_TRAVEL_PURPOSES.join(", ")}.`,
		},
		missingInfoQuestions: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: "Up to 2 concise follow-up questions if key booking details are missing.",
		},
		summary: {
			type: Type.STRING,
			description: "Concise 1-sentence summary of the traveler's stay criteria.",
		},
	},
	required: ["keywords", "propertyTypes", "categories", "amenities", "summary"],
};

function normalizeAllowedList(items, lookupMap) {
	if (!Array.isArray(items)) return [];
	const seen = new Set();
	for (const raw of items) {
		if (typeof raw !== "string") continue;
		const canonical = lookupMap.get(raw.trim().toLowerCase());
		if (canonical) seen.add(canonical);
	}
	return Array.from(seen);
}

const PREFERENCE_JOI_SCHEMA = Joi.object({
	destination: Joi.string().trim().max(120).allow(null, "").default(null),
	keywords: Joi.array().items(Joi.string().trim().max(60)).max(12).default([]),
	checkIn: Joi.string()
		.trim()
		.pattern(/^\d{4}-\d{2}-\d{2}$/)
		.allow(null, "")
		.default(null),
	checkOut: Joi.string()
		.trim()
		.pattern(/^\d{4}-\d{2}-\d{2}$/)
		.allow(null, "")
		.default(null),
	guests: Joi.number().integer().min(1).max(50).allow(null).default(null),
	bedrooms: Joi.number().integer().min(1).max(20).allow(null).default(null),
	minBudget: Joi.number().min(0).max(10000000).allow(null).default(null),
	maxBudget: Joi.number().min(0).max(10000000).allow(null).default(null),
	propertyTypes: Joi.array().items(Joi.string().trim().max(40)).max(10).default([]),
	categories: Joi.array().items(Joi.string().trim().max(40)).max(12).default([]),
	amenities: Joi.array().items(Joi.string().trim().max(60)).max(10).default([]),
	minRating: Joi.number().min(0).max(5).allow(null).default(null),
	travelPurpose: Joi.string()
		.trim()
		.lowercase()
		.valid(...ALLOWED_TRAVEL_PURPOSES)
		.allow(null, "")
		.default(null),
	missingInfoQuestions: Joi.array().items(Joi.string().trim().max(200)).max(3).default([]),
	summary: Joi.string().trim().max(300).allow("").default(""),
});

const ALLOWED_CHAT_INTENTS = [
	"search",
	"modify",
	"remove_filter",
	"alternatives",
	"reset",
	"greeting",
	"clarify",
];

const ALLOWED_CLEAR_FIELDS = [
	"destination",
	"dates",
	"checkIn",
	"checkOut",
	"stayNights",
	"guests",
	"bedrooms",
	"minBudget",
	"maxBudget",
	"budget",
	"propertyTypes",
	"propertyType",
	"categories",
	"amenities",
	"minRating",
	"travelPurpose",
	"keywords",
];

const CONVERSATION_TURN_RESPONSE_SCHEMA = {
	type: Type.OBJECT,
	properties: {
		intent: {
			type: Type.STRING,
			description: `Conversation intent from: ${ALLOWED_CHAT_INTENTS.join(", ")}.`,
		},
		resetCriteria: {
			type: Type.BOOLEAN,
			description: "True only if user explicitly asks to start over or clear all previous criteria.",
		},
		clearFields: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Fields the user explicitly asked to remove, from: ${ALLOWED_CLEAR_FIELDS.join(", ")}.`,
		},
		destination: {
			type: Type.STRING,
			nullable: true,
			description: "New or updated city, region, or country mentioned in this message, or null if unchanged.",
		},
		keywords: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: "Descriptive preferences (e.g. mountain view, quiet, lakefront, near beach).",
		},
		checkIn: {
			type: Type.STRING,
			nullable: true,
			description: "Optional check-in date YYYY-MM-DD if explicitly provided or updated.",
		},
		checkOut: {
			type: Type.STRING,
			nullable: true,
			description: "Optional check-out date YYYY-MM-DD if explicitly provided or updated.",
		},
		stayNights: {
			type: Type.INTEGER,
			nullable: true,
			description: "Trip duration in days/nights (e.g. 'for three days' -> 3), or null.",
		},
		guests: {
			type: Type.INTEGER,
			nullable: true,
			description: "Updated guest count if mentioned, or null.",
		},
		bedrooms: {
			type: Type.INTEGER,
			nullable: true,
			description: "Updated bedroom count if mentioned, or null.",
		},
		minBudget: {
			type: Type.NUMBER,
			nullable: true,
			description: "Updated minimum nightly budget in INR if mentioned, or null.",
		},
		maxBudget: {
			type: Type.NUMBER,
			nullable: true,
			description: "Updated maximum nightly budget in INR if mentioned, or null.",
		},
		propertyTypes: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Property types requested in this turn from: ${ALLOWED_PROPERTY_TYPES.join(", ")}.`,
		},
		categories: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Categories requested in this turn from: ${ALLOWED_CATEGORIES.join(", ")}.`,
		},
		amenities: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Amenities newly requested in this turn from: ${ALLOWED_AMENITIES.join(", ")}.`,
		},
		removedAmenities: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: `Amenities user asked to remove from prior criteria from: ${ALLOWED_AMENITIES.join(", ")}.`,
		},
		minRating: {
			type: Type.NUMBER,
			nullable: true,
			description: "Minimum guest rating (1.0 to 5.0) if mentioned.",
		},
		preferHighRating: {
			type: Type.BOOLEAN,
			description: "True if user mentions good/great/high reviews or top-rated stays.",
		},
		travelPurpose: {
			type: Type.STRING,
			nullable: true,
			description: `Travel purpose from: ${ALLOWED_TRAVEL_PURPOSES.join(", ")}.`,
		},
		referencePropertyName: {
			type: Type.STRING,
			nullable: true,
			description: "Specific listing title mentioned if asking for alternatives to a named property, or null.",
		},
		missingInfoQuestions: {
			type: Type.ARRAY,
			items: { type: Type.STRING },
			description: "Up to 2 helpful, concise follow-up questions for missing trip details.",
		},
		assistantMessage: {
			type: Type.STRING,
			description:
				"Friendly 1-2 sentence conversational acknowledgement focusing purely on preferences/questions. NEVER invent property names, prices, availability, or reviews.",
		},
	},
	required: [
		"intent",
		"resetCriteria",
		"clearFields",
		"keywords",
		"propertyTypes",
		"categories",
		"amenities",
		"removedAmenities",
		"preferHighRating",
		"missingInfoQuestions",
		"assistantMessage",
	],
};

const CONVERSATION_TURN_JOI_SCHEMA = Joi.object({
	intent: Joi.string()
		.trim()
		.lowercase()
		.valid(...ALLOWED_CHAT_INTENTS)
		.default("search"),
	resetCriteria: Joi.boolean().default(false),
	clearFields: Joi.array()
		.items(
			Joi.string()
				.trim()
				.valid(...ALLOWED_CLEAR_FIELDS),
		)
		.max(12)
		.default([]),
	destination: Joi.string().trim().max(120).allow(null, "").default(null),
	keywords: Joi.array().items(Joi.string().trim().max(60)).max(12).default([]),
	checkIn: Joi.string()
		.trim()
		.pattern(/^\d{4}-\d{2}-\d{2}$/)
		.allow(null, "")
		.default(null),
	checkOut: Joi.string()
		.trim()
		.pattern(/^\d{4}-\d{2}-\d{2}$/)
		.allow(null, "")
		.default(null),
	stayNights: Joi.number().integer().min(1).max(90).allow(null).default(null),
	guests: Joi.number().integer().min(1).max(50).allow(null).default(null),
	bedrooms: Joi.number().integer().min(1).max(20).allow(null).default(null),
	minBudget: Joi.number().min(0).max(10000000).allow(null).default(null),
	maxBudget: Joi.number().min(0).max(10000000).allow(null).default(null),
	propertyTypes: Joi.array().items(Joi.string().trim().max(40)).max(10).default([]),
	categories: Joi.array().items(Joi.string().trim().max(40)).max(12).default([]),
	amenities: Joi.array().items(Joi.string().trim().max(60)).max(10).default([]),
	removedAmenities: Joi.array().items(Joi.string().trim().max(60)).max(10).default([]),
	minRating: Joi.number().min(0).max(5).allow(null).default(null),
	preferHighRating: Joi.boolean().default(false),
	travelPurpose: Joi.string()
		.trim()
		.lowercase()
		.valid(...ALLOWED_TRAVEL_PURPOSES)
		.allow(null, "")
		.default(null),
	referencePropertyName: Joi.string().trim().max(160).allow(null, "").default(null),
	missingInfoQuestions: Joi.array().items(Joi.string().trim().max(220)).max(3).default([]),
	assistantMessage: Joi.string().trim().max(500).allow("").default(""),
});

const MAX_QUOTA_ENTRIES = 5000;
const MODEL_OVERLOAD_COOLDOWN_MS = 45 * 1000;
const clientCache = new Map();
const userQuotaStore = new Map();
const modelOverloadCooldownUntil = new Map();
let quotaCooldownUntil = 0;

function selectOrderedModels(primaryModel, fallbackModels = []) {
	const unique = Array.from(
		new Set(
			[primaryModel, ...(Array.isArray(fallbackModels) ? fallbackModels : [])]
				.map((m) => String(m || "").trim())
				.filter(Boolean),
		),
	);
	const now = Date.now();
	const healthy = unique.filter((m) => !(modelOverloadCooldownUntil.get(m) > now));
	const overloaded = unique
		.filter((m) => modelOverloadCooldownUntil.get(m) > now)
		.sort((a, b) => (modelOverloadCooldownUntil.get(a) || 0) - (modelOverloadCooldownUntil.get(b) || 0));
	return [...healthy, ...overloaded];
}

function redactSensitive(value) {
	const text = String(value ?? "");
	return text
		.replace(/AIza[0-9A-Za-z_-]{8,}/g, "[REDACTED_KEY]")
		.replace(/(x-goog-api-key|authorization|api[-_]?key)\s*[:=]\s*[^\s,;]+/gi, "$1=[REDACTED]")
		.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [REDACTED]")
		.replace(/([?&](?:key|api_key|token)=)[^&\s]+/gi, "$1[REDACTED]")
		.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[REDACTED_EMAIL]");
}

/**
 * Scrub accidental PII (emails, phone numbers) and credentials from natural-language text
 * before sending it to the Gemini API while preserving dates (YYYY-MM-DD) and budgets.
 */
function sanitizePromptText(value) {
	return redactSensitive(value).replace(
		/(?:\+\d{1,3}[-.\s]+)?(?:\(\d{3}\)[-.\s]?\d{3}[-.\s]?\d{4}\b|\b\d{3}[-.\s]\d{3,4}[-.\s]\d{4}\b|\b\d{5}[-.\s]\d{5}\b|\b\d{10,13}\b)/g,
		"[REDACTED_PHONE]",
	);
}

function safeLog(level, event, meta = {}) {
	if (env.isTest && level === "info") return;
	const fields = Object.entries(meta)
		.filter(([, val]) => val !== undefined && val !== null && val !== "")
		.map(([k, val]) => `${k}=${redactSensitive(val)}`)
		.join(" ");
	const line = fields ? `[GEMINI] event=${event} ${fields}` : `[GEMINI] event=${event}`;
	if (level === "error") {
		console.error(line);
	} else if (level === "warn") {
		console.warn(line);
	} else {
		console.info(line);
	}
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonSafely(rawText) {
	if (typeof rawText !== "string" || !rawText.trim()) {
		return { ok: false, error: "Gemini returned an empty response" };
	}

	let cleaned = rawText.trim();
	const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
	if (fenceMatch) {
		cleaned = fenceMatch[1].trim();
	}

	try {
		const parsed = JSON.parse(cleaned);
		if (parsed === null || typeof parsed !== "object") {
			return { ok: false, error: "Structured response must be a JSON object or array" };
		}
		return { ok: true, data: parsed };
	} catch (err) {
		return { ok: false, error: `Invalid JSON payload: ${err.message}` };
	}
}

function validateStructuredPayload(payload, validator) {
	if (!validator) {
		return { ok: true, data: payload };
	}

	if (typeof validator.validate === "function") {
		const { error, value } = validator.validate(payload, {
			abortEarly: false,
			stripUnknown: true,
			convert: true,
		});
		if (error) {
			return {
				ok: false,
				error: error.details.map((d) => d.message).join("; "),
			};
		}
		return { ok: true, data: value };
	}

	if (typeof validator === "function") {
		try {
			const res = validator(payload);
			if (res && typeof res === "object" && "valid" in res) {
				if (!res.valid) {
					return { ok: false, error: res.error || "Structured payload failed validation" };
				}
				return { ok: true, data: "value" in res ? res.value : payload };
			}
			return { ok: true, data: res === undefined ? payload : res };
		} catch (err) {
			return { ok: false, error: err.message || "Structured payload validation failed" };
		}
	}

	return { ok: true, data: payload };
}

function extractHttpStatus(err) {
	if (!err || typeof err !== "object") return 0;
	const candidates = [err.status, err.statusCode, err.code, err?.error?.code];
	for (const val of candidates) {
		const num = Number(val);
		if (Number.isInteger(num) && num >= 100 && num <= 599) {
			return num;
		}
	}
	return 0;
}

function classifyGeminiError(err) {
	if (!err) {
		return { code: "API_ERROR", statusCode: 502, retryable: false, message: "Unknown Gemini error" };
	}

	const rawMessage = redactSensitive(err.message || String(err));
	const lower = rawMessage.toLowerCase();
	const status = extractHttpStatus(err);

	if (err.name === "AbortError" || err.name === "TimeoutError" || lower.includes("timed out") || lower.includes("aborted")) {
		return { code: "TIMEOUT", statusCode: 504, retryable: true, message: "Gemini request timed out" };
	}

	if (
		status === 429 ||
		lower.includes("resource_exhausted") ||
		lower.includes("quota") ||
		lower.includes("rate limit") ||
		lower.includes("too many requests")
	) {
		return { code: "QUOTA_EXHAUSTED", statusCode: 429, retryable: false, message: "Gemini API quota or rate limit reached" };
	}

	if (status === 401 || status === 403 || lower.includes("api key not valid") || lower.includes("permission denied")) {
		return { code: "AUTH_ERROR", statusCode: 502, retryable: false, message: "Gemini API authentication failed" };
	}

	if (status === 404 && (lower.includes("model") || lower.includes("not found"))) {
		return { code: "MODEL_UNAVAILABLE", statusCode: 404, retryable: true, message: rawMessage || "Gemini model unavailable" };
	}

	if (status === 400 || status === 404) {
		return { code: "BAD_REQUEST", statusCode: 400, retryable: false, message: rawMessage || "Invalid Gemini request" };
	}

	if (
		status === 408 ||
		status >= 500 ||
		lower.includes("fetch failed") ||
		lower.includes("econnreset") ||
		lower.includes("etimedout") ||
		lower.includes("econnrefused") ||
		lower.includes("unavailable")
	) {
		return { code: "TRANSIENT_ERROR", statusCode: status || 503, retryable: true, message: rawMessage || "Temporary Gemini service error" };
	}

	return { code: "API_ERROR", statusCode: status || 502, retryable: false, message: rawMessage || "Gemini request failed" };
}

function pruneQuotaStore(now) {
	if (userQuotaStore.size <= MAX_QUOTA_ENTRIES) return;
	for (const [k, entry] of userQuotaStore.entries()) {
		if (!entry || entry.resetAt <= now) {
			userQuotaStore.delete(k);
		}
	}
	// Evict oldest keys if still above cap under heavy traffic
	if (userQuotaStore.size > MAX_QUOTA_ENTRIES) {
		const excess = userQuotaStore.size - MAX_QUOTA_ENTRIES;
		let deleted = 0;
		for (const k of userQuotaStore.keys()) {
			userQuotaStore.delete(k);
			deleted += 1;
			if (deleted >= excess) break;
		}
	}
}

class GeminiService {
	static get TYPES() {
		return Type;
	}

	static get ALLOWED_VALUES() {
		return {
			categories: [...ALLOWED_CATEGORIES],
			propertyTypes: [...ALLOWED_PROPERTY_TYPES],
			amenities: [...ALLOWED_AMENITIES],
			travelPurposes: [...ALLOWED_TRAVEL_PURPOSES],
		};
	}

	static getConfig(overrides = {}) {
		const enabled =
			overrides.enabled !== undefined
				? Boolean(overrides.enabled)
				: env.AI_RECOMMENDATIONS_ENABLED;
		const apiKey =
			overrides.apiKey !== undefined
				? String(overrides.apiKey || "").trim()
				: env.GEMINI_API_KEY;
		const model =
			overrides.model !== undefined && String(overrides.model).trim()
				? String(overrides.model).trim()
				: env.GEMINI_MODEL;
		const fallbackModels = Array.isArray(overrides.fallbackModels)
			? overrides.fallbackModels.map((m) => String(m || "").trim()).filter((m) => m && m !== model)
			: (env.GEMINI_FALLBACK_MODELS || ["gemini-3.6-flash", "gemini-3.5-flash-lite"]).filter(
					(m) => m !== model,
				);
		const baseUrl =
			overrides.baseUrl !== undefined
				? String(overrides.baseUrl || "").trim()
				: env.GEMINI_API_BASE;
		const timeoutMs = Math.max(
			50,
			Number(overrides.timeoutMs || env.AI_REQUEST_TIMEOUT_MS) || 10000,
		);
		const attemptTimeoutMs = Math.max(
			50,
			Number(overrides.attemptTimeoutMs || timeoutMs) || timeoutMs,
		);
		const maxAttempts = Math.min(
			4,
			Math.max(1, parseInt(overrides.maxAttempts ?? env.AI_RETRY_ATTEMPTS, 10) || 2),
		);
		const retryBaseDelayMs = Math.max(
			10,
			Number(overrides.retryBaseDelayMs ?? env.AI_RETRY_BASE_DELAY_MS) || 300,
		);
		const maxRequestsPerUser = Math.max(
			1,
			parseInt(overrides.maxRequestsPerUser ?? env.AI_MAX_REQUESTS_PER_USER, 10) || 20,
		);
		const rateLimitWindowMs = Math.max(
			1000,
			Number(overrides.rateLimitWindowMs ?? env.AI_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
		);
		const quotaCooldownMs = Math.max(
			1000,
			Number(overrides.quotaCooldownMs ?? env.AI_QUOTA_COOLDOWN_MS) || 60000,
		);

		return {
			enabled,
			apiKey,
			model,
			fallbackModels,
			baseUrl,
			timeoutMs,
			attemptTimeoutMs,
			maxAttempts,
			retryBaseDelayMs,
			maxRequestsPerUser,
			rateLimitWindowMs,
			quotaCooldownMs,
		};
	}

	static isEnabled(overrides = {}) {
		return this.getConfig(overrides).enabled;
	}

	static isConfigured(overrides = {}) {
		return Boolean(this.getConfig(overrides).apiKey);
	}

	static isInQuotaCooldown() {
		return quotaCooldownUntil > Date.now();
	}

	static getQuotaCooldownRemainingMs() {
		return Math.max(0, quotaCooldownUntil - Date.now());
	}

	static isAvailable(overrides = {}) {
		const cfg = this.getConfig(overrides);
		return Boolean(cfg.enabled && cfg.apiKey && !this.isInQuotaCooldown());
	}

	/**
	 * Public-safe status snapshot (never exposes API key or internal endpoint secrets).
	 */
	static getStatus(overrides = {}) {
		const cfg = this.getConfig(overrides);
		const cooldownRemainingMs = this.getQuotaCooldownRemainingMs();
		return {
			enabled: cfg.enabled,
			configured: Boolean(cfg.apiKey),
			available: Boolean(cfg.enabled && cfg.apiKey && cooldownRemainingMs === 0),
			model: cfg.model,
			inQuotaCooldown: cooldownRemainingMs > 0,
			quotaCooldownRemainingMs: cooldownRemainingMs,
			timeoutMs: cfg.timeoutMs,
			maxRequestsPerUser: cfg.maxRequestsPerUser,
			rateLimitWindowMs: cfg.rateLimitWindowMs,
		};
	}

	static _getClient({ apiKey, baseUrl, attemptTimeoutMs }) {
		const cacheKey = `${apiKey.slice(0, 8)}:${apiKey.length}:${baseUrl || "default"}:${attemptTimeoutMs}`;
		if (clientCache.has(cacheKey)) {
			return clientCache.get(cacheKey);
		}
		// Keep SDK internal retries at 1 so GeminiService manages bounded retries and time budgets directly
		const client = new GoogleGenAI({
			apiKey,
			httpOptions: {
				timeout: attemptTimeoutMs,
				retryOptions: { attempts: 1 },
				...(baseUrl ? { baseUrl } : {}),
			},
		});
		if (clientCache.size > 20) {
			clientCache.clear();
		}
		clientCache.set(cacheKey, client);
		return client;
	}

	/**
	 * Enforce per-user / per-session request quotas before dispatching a Gemini API call.
	 */
	static checkAndConsumeUserQuota(userKey, overrides = {}) {
		const cfg = this.getConfig(overrides);
		if (!userKey) {
			return {
				allowed: true,
				remaining: cfg.maxRequestsPerUser,
				limit: cfg.maxRequestsPerUser,
				resetAt: Date.now() + cfg.rateLimitWindowMs,
			};
		}

		const normalizedKey = String(userKey).trim().slice(0, 128);
		const now = Date.now();
		pruneQuotaStore(now);

		const existing = userQuotaStore.get(normalizedKey);
		if (!existing || existing.resetAt <= now) {
			const resetAt = now + cfg.rateLimitWindowMs;
			userQuotaStore.set(normalizedKey, { count: 1, resetAt });
			return {
				allowed: true,
				remaining: Math.max(0, cfg.maxRequestsPerUser - 1),
				limit: cfg.maxRequestsPerUser,
				resetAt,
			};
		}

		if (existing.count >= cfg.maxRequestsPerUser) {
			return {
				allowed: false,
				remaining: 0,
				limit: cfg.maxRequestsPerUser,
				resetAt: existing.resetAt,
				retryAfterMs: Math.max(0, existing.resetAt - now),
			};
		}

		existing.count += 1;
		return {
			allowed: true,
			remaining: Math.max(0, cfg.maxRequestsPerUser - existing.count),
			limit: cfg.maxRequestsPerUser,
			resetAt: existing.resetAt,
		};
	}

	static resetStateForTests() {
		quotaCooldownUntil = 0;
		userQuotaStore.clear();
		clientCache.clear();
		modelOverloadCooldownUntil.clear();
	}

	static async _invokeWithAbortTimeout(fn, timeoutMs) {
		const controller = new AbortController();
		let timerId;
		const timeoutPromise = new Promise((_, reject) => {
			timerId = setTimeout(() => {
				const err = new Error(`Gemini API request timed out after ${timeoutMs}ms`);
				err.name = "TimeoutError";
				controller.abort(err);
				reject(err);
			}, timeoutMs);
			if (typeof timerId.unref === "function") {
				timerId.unref();
			}
		});

		try {
			return await Promise.race([fn(controller.signal), timeoutPromise]);
		} finally {
			clearTimeout(timerId);
		}
	}

	/**
	 * Execute a structured JSON generation request against Gemini with validation,
	 * timeout enforcement, bounded retries, rate-limiting, and safe error handling.
	 */
	static async generateStructuredJson({
		prompt,
		systemInstruction = "",
		responseSchema = null,
		validator = null,
		userKey = null,
		temperature = 0.2,
		maxOutputTokens = 1024,
		...overrides
	} = {}) {
		const startMs = Date.now();
		const cfg = this.getConfig(overrides);

		if (!cfg.enabled) {
			safeLog("info", "skipped_disabled", { model: cfg.model });
			return {
				ok: false,
				fallbackRequired: true,
				code: "AI_DISABLED",
				message: "AI recommendations are currently disabled.",
				model: cfg.model,
				latencyMs: Date.now() - startMs,
				attempts: 0,
			};
		}

		if (!cfg.apiKey) {
			safeLog("warn", "skipped_unconfigured", { model: cfg.model });
			return {
				ok: false,
				fallbackRequired: true,
				code: "AI_NOT_CONFIGURED",
				message: "Gemini API key is not configured.",
				model: cfg.model,
				latencyMs: Date.now() - startMs,
				attempts: 0,
			};
		}

		if (this.isInQuotaCooldown()) {
			const retryAfterMs = this.getQuotaCooldownRemainingMs();
			safeLog("warn", "skipped_cooldown", { model: cfg.model, retryAfterMs });
			return {
				ok: false,
				fallbackRequired: true,
				code: "QUOTA_EXHAUSTED",
				statusCode: 429,
				retryAfterMs,
				message: "Gemini API is temporarily in cooldown after rate-limit exhaustion.",
				model: cfg.model,
				latencyMs: Date.now() - startMs,
				attempts: 0,
			};
		}

		if (typeof prompt !== "string" || !prompt.trim()) {
			return {
				ok: false,
				fallbackRequired: true,
				code: "BAD_REQUEST",
				statusCode: 400,
				message: "Prompt must be a non-empty string.",
				model: cfg.model,
				latencyMs: Date.now() - startMs,
				attempts: 0,
			};
		}

		const quotaCheck = this.checkAndConsumeUserQuota(userKey, overrides);
		if (!quotaCheck.allowed) {
			safeLog("warn", "user_rate_limit", {
				model: cfg.model,
				limit: quotaCheck.limit,
				retryAfterMs: quotaCheck.retryAfterMs,
			});
			return {
				ok: false,
				fallbackRequired: true,
				code: "USER_RATE_LIMIT",
				statusCode: 429,
				retryAfterMs: quotaCheck.retryAfterMs,
				quota: quotaCheck,
				message: "AI request limit reached for this user. Please wait before trying again.",
				model: cfg.model,
				latencyMs: Date.now() - startMs,
				attempts: 0,
			};
		}

		const overallBudgetMs = Math.max(cfg.timeoutMs, cfg.attemptTimeoutMs);
		const deadline = startMs + overallBudgetMs;
		const client = this._getClient(cfg);

		const orderedModels = selectOrderedModels(cfg.model, cfg.fallbackModels);
		let lastFailure = null;
		let lastAttemptModel = orderedModels[0] || cfg.model;
		let attemptsUsed = 0;

		for (let attempt = 1; attempt <= cfg.maxAttempts; attempt++) {
			const remainingMs = deadline - Date.now();
			if (remainingMs <= 20) {
				lastFailure = lastFailure || {
					code: "TIMEOUT",
					statusCode: 504,
					message: "Gemini overall request timeout budget exhausted",
				};
				break;
			}

			const attemptModel =
				orderedModels[Math.min(attempt - 1, orderedModels.length - 1)] || cfg.model;
			lastAttemptModel = attemptModel;
			const thisAttemptTimeoutMs = Math.min(cfg.attemptTimeoutMs, remainingMs);
			attemptsUsed = attempt;

			try {
				const genConfig = {
					temperature,
					maxOutputTokens,
					responseMimeType: "application/json",
					...(responseSchema ? { responseSchema } : {}),
					...(systemInstruction ? { systemInstruction } : {}),
				};

				const response = await this._invokeWithAbortTimeout(
					(abortSignal) =>
						client.models.generateContent({
							model: attemptModel,
							contents: prompt.trim(),
							config: {
								...genConfig,
								abortSignal,
							},
						}),
					thisAttemptTimeoutMs,
				);

				const rawText = response && typeof response.text === "string" ? response.text : "";
				const parsedResult = parseJsonSafely(rawText);
				if (!parsedResult.ok) {
					safeLog("warn", "invalid_json", {
						model: attemptModel,
						attempt,
						error: parsedResult.error,
					});
					return {
						ok: false,
						fallbackRequired: true,
						code: "INVALID_RESPONSE",
						message: parsedResult.error,
						model: attemptModel,
						latencyMs: Date.now() - startMs,
						attempts: attemptsUsed,
					};
				}

				const validation = validateStructuredPayload(parsedResult.data, validator);
				if (!validation.ok) {
					safeLog("warn", "schema_validation_failed", {
						model: attemptModel,
						attempt,
						error: validation.error,
					});
					return {
						ok: false,
						fallbackRequired: true,
						code: "INVALID_RESPONSE",
						message: `AI response failed validation: ${validation.error}`,
						model: attemptModel,
						latencyMs: Date.now() - startMs,
						attempts: attemptsUsed,
					};
				}

				const latencyMs = Date.now() - startMs;
				safeLog("info", "structured_success", {
					model: attemptModel,
					attempts: attemptsUsed,
					latencyMs,
				});

				return {
					ok: true,
					fallbackRequired: false,
					data: validation.data,
					model: attemptModel,
					latencyMs,
					attempts: attemptsUsed,
					usage: response.usageMetadata || null,
					quota: quotaCheck,
				};
			} catch (err) {
				const classified = classifyGeminiError(err);
				lastFailure = classified;

				if (classified.code === "QUOTA_EXHAUSTED") {
					quotaCooldownUntil = Math.max(quotaCooldownUntil, Date.now() + cfg.quotaCooldownMs);
					safeLog("warn", "quota_exhausted", {
						model: attemptModel,
						attempt,
						cooldownMs: cfg.quotaCooldownMs,
					});
					return {
						ok: false,
						fallbackRequired: true,
						code: classified.code,
						statusCode: 429,
						retryAfterMs: cfg.quotaCooldownMs,
						message: classified.message,
						model: attemptModel,
						latencyMs: Date.now() - startMs,
						attempts: attemptsUsed,
					};
				}

				if (
					(classified.code === "TRANSIENT_ERROR" || classified.code === "MODEL_UNAVAILABLE") &&
					orderedModels.length > 1
				) {
					modelOverloadCooldownUntil.set(attemptModel, Date.now() + MODEL_OVERLOAD_COOLDOWN_MS);
				}

				const nextModel =
					classified.retryable && attempt < cfg.maxAttempts
						? orderedModels[Math.min(attempt, orderedModels.length - 1)] || cfg.model
						: "";

				safeLog("warn", "attempt_failed", {
					model: attemptModel,
					...(nextModel && nextModel !== attemptModel ? { nextModel } : {}),
					attempt,
					code: classified.code,
					status: classified.statusCode,
					retryable: classified.retryable,
					error: classified.message,
				});

				if (!classified.retryable || attempt >= cfg.maxAttempts) {
					break;
				}

				const backoffMs =
					nextModel && nextModel !== attemptModel
						? Math.min(50, cfg.retryBaseDelayMs)
						: cfg.retryBaseDelayMs * Math.pow(2, attempt - 1);
				const timeLeftAfterNow = deadline - Date.now();
				if (timeLeftAfterNow <= backoffMs + 30) {
					break;
				}
				await sleep(backoffMs);
			}
		}

		return {
			ok: false,
			fallbackRequired: true,
			code: (lastFailure && lastFailure.code) || "API_ERROR",
			statusCode: (lastFailure && lastFailure.statusCode) || 502,
			message: (lastFailure && lastFailure.message) || "Gemini request failed",
			model: lastAttemptModel,
			latencyMs: Date.now() - startMs,
			attempts: attemptsUsed,
		};
	}

	/**
	 * Parse natural-language accommodation requests into validated Manzenia search criteria.
	 */
	static async extractTravelPreferences(userText, context = {}, options = {}) {
		if (typeof userText !== "string" || !userText.trim()) {
			return {
				ok: false,
				fallbackRequired: true,
				code: "BAD_REQUEST",
				message: "Travel preference query cannot be empty.",
			};
		}

		const safeHistory = Array.isArray(context.history)
			? context.history
					.slice(-6)
					.map((turn) => ({
						role: turn && turn.role === "assistant" ? "assistant" : "user",
						text: sanitizePromptText(String(turn && turn.text ? turn.text : "")).slice(0, 400),
					}))
					.filter((t) => t.text)
			: [];

		const systemInstruction = [
			"You are Manzenia's travel intent parser.",
			"Extract structured accommodation search criteria from the user's message strictly as JSON matching the schema.",
			"Never invent property names, prices, reviews, availability, or listing IDs.",
			"All budgets must be numeric INR per night. Use null when a field is unspecified.",
			`Valid propertyTypes: ${ALLOWED_PROPERTY_TYPES.join(", ")}.`,
			`Valid categories: ${ALLOWED_CATEGORIES.join(", ")}.`,
			`Valid amenities: ${ALLOWED_AMENITIES.join(", ")}.`,
			`Valid travelPurpose: ${ALLOWED_TRAVEL_PURPOSES.join(", ")}.`,
		].join(" ");

		const promptParts = [];
		if (context.currentCriteria && typeof context.currentCriteria === "object") {
			promptParts.push(`Prior criteria context: ${JSON.stringify(context.currentCriteria).slice(0, 600)}`);
		}
		if (safeHistory.length > 0) {
			promptParts.push(`Recent conversation: ${JSON.stringify(safeHistory)}`);
		}
		promptParts.push(`Latest user request: ${sanitizePromptText(userText.trim()).slice(0, 1200)}`);

		const result = await this.generateStructuredJson({
			prompt: promptParts.join("\n\n"),
			systemInstruction,
			responseSchema: PREFERENCE_RESPONSE_SCHEMA,
			validator: (raw) => {
				const { error, value } = PREFERENCE_JOI_SCHEMA.validate(raw, {
					abortEarly: false,
					stripUnknown: true,
					convert: true,
				});
				if (error) {
					return {
						valid: false,
						error: error.details.map((d) => d.message).join("; "),
					};
				}

				const normalized = {
					destination: value.destination ? value.destination.trim() : null,
					keywords: Array.from(
						new Set(
							(value.keywords || [])
								.map((k) => k.trim())
								.filter(Boolean),
						),
					),
					checkIn: value.checkIn || null,
					checkOut: value.checkOut || null,
					guests: value.guests ?? null,
					bedrooms: value.bedrooms ?? null,
					minBudget: value.minBudget ?? null,
					maxBudget: value.maxBudget ?? null,
					propertyTypes: normalizeAllowedList(value.propertyTypes, PROPERTY_TYPE_LOOKUP),
					categories: normalizeAllowedList(value.categories, CATEGORY_LOOKUP),
					amenities: normalizeAllowedList(value.amenities, AMENITY_LOOKUP),
					minRating: value.minRating ?? null,
					travelPurpose: value.travelPurpose || null,
					missingInfoQuestions: (value.missingInfoQuestions || []).filter(Boolean),
					summary: value.summary || "",
				};

				if (
					normalized.minBudget !== null &&
					normalized.maxBudget !== null &&
					normalized.minBudget > normalized.maxBudget
				) {
					const swapped = normalized.minBudget;
					normalized.minBudget = normalized.maxBudget;
					normalized.maxBudget = swapped;
				}

				if (normalized.checkIn && normalized.checkOut && normalized.checkOut <= normalized.checkIn) {
					normalized.checkOut = null;
				}

				return { valid: true, value: normalized };
			},
			...options,
		});

		return result;
	}

	/**
	 * Conversational travel assistant turn parser: extracts structured criterion deltas,
	 * filter removals/resets, follow-up questions, and an unhallucinated response acknowledgement
	 * using conversation context.
	 */
	static async extractConversationTurn(userMessage, context = {}, options = {}) {
		if (typeof userMessage !== "string" || !userMessage.trim()) {
			return {
				ok: false,
				fallbackRequired: true,
				code: "BAD_REQUEST",
				message: "Conversation message cannot be empty.",
			};
		}

		const safeHistory = Array.isArray(context.history)
			? context.history
					.slice(-6)
					.map((turn) => ({
						role: turn && turn.role === "assistant" ? "assistant" : "user",
						text: sanitizePromptText(String(turn && turn.text ? turn.text : "")).slice(0, 350),
					}))
					.filter((t) => t.text)
			: [];

		const safeCriteria =
			context.currentCriteria && typeof context.currentCriteria === "object"
				? JSON.stringify(context.currentCriteria).slice(0, 700)
				: "{}";

		const activeListingsSummary = Array.isArray(context.shownListings)
			? context.shownListings
					.slice(0, 5)
					.map((l) => ({
						title: String(l.title || "").slice(0, 80),
						location: String(l.location || "").slice(0, 60),
						price: Number(l.price || 0),
						propertyType: String(l.propertyType || "").slice(0, 40),
					}))
			: [];

		const systemInstruction = [
			"You are Manzenia's conversational travel assistant planner.",
			"Understand multi-turn accommodation requests and return ONLY valid JSON matching the schema.",
			"Support incremental updates (intent='modify'), filter removals (intent='remove_filter' using clearFields/removedAmenities), restarts (intent='reset', resetCriteria=true), alternatives requests (intent='alternatives'), greetings (intent='greeting'), and new searches (intent='search').",
			"Only populate fields explicitly mentioned or changed in the latest user turn; keep unchanged fields null or empty.",
			"Never fabricate property listings, IDs, prices, availability, or reviews.",
			`Valid propertyTypes: ${ALLOWED_PROPERTY_TYPES.join(", ")}.`,
			`Valid categories: ${ALLOWED_CATEGORIES.join(", ")}.`,
			`Valid amenities: ${ALLOWED_AMENITIES.join(", ")}.`,
			`Valid travelPurpose: ${ALLOWED_TRAVEL_PURPOSES.join(", ")}.`,
		].join(" ");

		const promptParts = [
			`Active stay criteria: ${safeCriteria}`,
		];
		if (activeListingsSummary.length > 0) {
			promptParts.push(
				`Currently discussed properties: ${JSON.stringify(activeListingsSummary)}`,
			);
		}
		if (safeHistory.length > 0) {
			promptParts.push(`Recent messages: ${JSON.stringify(safeHistory)}`);
		}
		promptParts.push(`User message: ${sanitizePromptText(userMessage.trim()).slice(0, 1200)}`);

		return this.generateStructuredJson({
			prompt: promptParts.join("\n\n"),
			systemInstruction,
			responseSchema: CONVERSATION_TURN_RESPONSE_SCHEMA,
			validator: (raw) => {
				const { error, value } = CONVERSATION_TURN_JOI_SCHEMA.validate(raw, {
					abortEarly: false,
					stripUnknown: true,
					convert: true,
				});
				if (error) {
					return {
						valid: false,
						error: error.details.map((d) => d.message).join("; "),
					};
				}

				const normalized = {
					intent: value.intent,
					resetCriteria: Boolean(value.resetCriteria),
					clearFields: Array.from(new Set(value.clearFields || [])),
					destination: value.destination ? value.destination.trim() : null,
					keywords: Array.from(
						new Set((value.keywords || []).map((k) => k.trim()).filter(Boolean)),
					),
					checkIn: value.checkIn || null,
					checkOut: value.checkOut || null,
					stayNights: value.stayNights ?? null,
					guests: value.guests ?? null,
					bedrooms: value.bedrooms ?? null,
					minBudget: value.minBudget ?? null,
					maxBudget: value.maxBudget ?? null,
					propertyTypes: normalizeAllowedList(value.propertyTypes, PROPERTY_TYPE_LOOKUP),
					categories: normalizeAllowedList(value.categories, CATEGORY_LOOKUP),
					amenities: normalizeAllowedList(value.amenities, AMENITY_LOOKUP),
					removedAmenities: normalizeAllowedList(value.removedAmenities, AMENITY_LOOKUP),
					minRating: value.minRating ?? null,
					preferHighRating: Boolean(value.preferHighRating),
					travelPurpose: value.travelPurpose || null,
					referencePropertyName: value.referencePropertyName
						? value.referencePropertyName.trim()
						: null,
					missingInfoQuestions: (value.missingInfoQuestions || [])
						.map((q) => q.trim())
						.filter(Boolean),
					assistantMessage: (value.assistantMessage || "").trim(),
				};

				if (
					normalized.minBudget !== null &&
					normalized.maxBudget !== null &&
					normalized.minBudget > normalized.maxBudget
				) {
					const tmp = normalized.minBudget;
					normalized.minBudget = normalized.maxBudget;
					normalized.maxBudget = tmp;
				}
				if (normalized.checkIn && normalized.checkOut && normalized.checkOut <= normalized.checkIn) {
					normalized.checkOut = null;
				}

				return { valid: true, value: normalized };
			},
			...options,
		});
	}
}

module.exports = GeminiService;
module.exports.PREFERENCE_RESPONSE_SCHEMA = PREFERENCE_RESPONSE_SCHEMA;
module.exports.PREFERENCE_JOI_SCHEMA = PREFERENCE_JOI_SCHEMA;
module.exports.CONVERSATION_TURN_RESPONSE_SCHEMA = CONVERSATION_TURN_RESPONSE_SCHEMA;
module.exports.CONVERSATION_TURN_JOI_SCHEMA = CONVERSATION_TURN_JOI_SCHEMA;
module.exports.redactSensitive = redactSensitive;
module.exports.parseJsonSafely = parseJsonSafely;

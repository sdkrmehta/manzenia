const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const GeminiService = require("./gemini.service");
const { KNOWN_COORDINATES } = require("../utils/geocoder");
const AppError = require("../utils/AppError");

const {
	categories: ALLOWED_CATEGORIES,
	propertyTypes: ALLOWED_PROPERTY_TYPES,
	amenities: ALLOWED_AMENITIES,
	travelPurposes: ALLOWED_TRAVEL_PURPOSES,
} = GeminiService.ALLOWED_VALUES;

const DEFAULT_SCORE_WEIGHTS = Object.freeze({
	locationRelevance: 0.28,
	budgetFit: 0.18,
	amenityMatch: 0.18,
	ratingQuality: 0.18,
	capacityAndTypeFit: 0.10,
	purposeAndEngagement: 0.08,
});

const DESTINATION_STOPWORDS = new Set([
	"in",
	"at",
	"to",
	"for",
	"near",
	"around",
	"stay",
	"stays",
	"hotel",
	"hotels",
	"villa",
	"villas",
	"trip",
	"visit",
	"with",
	"and",
	"or",
	"the",
	"a",
	"an",
]);

const NUMBER_WORDS = {
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
	ten: "10",
	eleven: "11",
	twelve: "12",
};

const COUNTRY_SYNONYMS = new Map([
	["usa", ["usa", "united states", "us"]],
	["united states", ["united states", "usa", "us"]],
	["uk", ["uk", "united kingdom", "britain", "england"]],
	["united kingdom", ["united kingdom", "uk", "britain", "england"]],
	["uae", ["uae", "united arab emirates"]],
	["united arab emirates", ["united arab emirates", "uae"]],
]);

function replaceNumberWords(text) {
	return String(text || "").replace(
		/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi,
		(match) => NUMBER_WORDS[match.toLowerCase()] || match,
	);
}

const KNOWN_PLACE_NAMES = Object.freeze(
	Array.from(
		new Set([
			...Object.keys(KNOWN_COORDINATES),
			"new york",
			"new delhi",
			"lake tahoe",
			"los angeles",
			"costa rica",
			"scottish highlands",
			"new hampshire",
			"abu dhabi",
			"kuala lumpur",
			"cape town",
			"united states",
			"united kingdom",
			"sri lanka",
			"new zealand",
			"south africa",
			"seattle",
			"goa",
			"manali",
			"jaipur",
			"udaipur",
			"kerala",
			"shimla",
			"kashmir",
			"darjeeling",
			"mumbai",
			"bengaluru",
			"bangalore",
			"delhi",
			"bali",
			"dubai",
			"london",
			"paris",
			"switzerland",
			"singapore",
			"maldives",
			"bangkok",
			"tokyo",
			"florence",
			"aspen",
			"malibu",
			"cancun",
		]),
	).sort((a, b) => b.length - a.length),
);

const AMENITY_SYNONYMS = [
	{ canonical: "Wifi", patterns: [/\bwi-?fi\b/i, /\binternet\b/i, /\bbroadband\b/i] },
	{ canonical: "Pool", patterns: [/\bswimming\s+pool\b/i, /\bpool\b/i, /\binfinity\s+pool\b/i] },
	{ canonical: "Air Conditioning", patterns: [/\bair\s+condition(?:ing|ed)?\b/i, /\bac\b/i, /\ba\/c\b/i] },
	{ canonical: "Free Parking", patterns: [/\bfree\s+parking\b/i, /\bparking\b/i, /\bcar\s+park\b/i, /\bgarage\b/i] },
	{ canonical: "Kitchen", patterns: [/\bkitchen\b/i, /\bkitchenette\b/i, /\bcooking\b/i] },
	{ canonical: "TV", patterns: [/\btv\b/i, /\btelevision\b/i, /\bsmart\s*tv\b/i] },
	{ canonical: "Hot Tub", patterns: [/\bhot\s+tub\b/i, /\bjacuzzi\b/i] },
	{ canonical: "Dedicated Workspace", patterns: [/\bdedicated\s+workspace\b/i, /\bworkspace\b/i, /\bwork\s+desk\b/i, /\bremote\s+work\b/i, /\bworkation\b/i] },
];

const PROPERTY_TYPE_SYNONYMS = [
	{ canonical: "Villa", patterns: [/\bvillas?\b/i] },
	{ canonical: "Apartment", patterns: [/\bapartments?\b/i, /\bflats?\b/i, /\blofts?\b/i, /\bpenthouses?\b/i, /\bcondos?\b/i] },
	{ canonical: "House", patterns: [/\bhouses?\b/i, /\bhaveli\b/i, /\bbungalows?\b/i, /\btownhouses?\b/i] },
	{ canonical: "Cabin", patterns: [/\bcabins?\b/i, /\bchalets?\b/i, /\blog\s+cabin\b/i] },
	{ canonical: "Cottage", patterns: [/\bcottages?\b/i] },
	{ canonical: "Beachfront", patterns: [/\bbeachfront\b/i, /\bbeach\s+house\b/i, /\boceanfront\b/i] },
	{ canonical: "Farmhouse", patterns: [/\bfarmhouses?\b/i, /\bfarm\s+stay\b/i] },
	{ canonical: "Hotel", patterns: [/\bhotels?\b/i, /\bresorts?\b/i, /\bboutique\s+hotel\b/i] },
	{ canonical: "Room", patterns: [/\bprivate\s+rooms?\b/i, /\brooms?\b/i, /\bstudios?\b/i, /\bsuites?\b/i] },
];

const CATEGORY_SYNONYMS = [
	{ canonical: "Mountains", patterns: [/\bmountain(?:s|-view|\s+view)?\b/i, /\bhimalaya(?:n|s)?\b/i, /\balpine\b/i, /\bhill\s*station\b/i, /\bvalley\b/i] },
	{ canonical: "Amazing Pools", patterns: [/\bswimming\s+pool\b/i, /\bpoolside\b/i, /\bprivate\s+pool\b/i] },
	{ canonical: "Castles", patterns: [/\bcastle\b/i, /\bpalace\b/i, /\bheritage\b/i, /\broyal\b/i, /\bfort\b/i] },
	{ canonical: "Camping", patterns: [/\bcamping\b/i, /\btent\b/i, /\btreehouse\b/i, /\bsafari\b/i, /\bglamping\b/i] },
	{ canonical: "Farms", patterns: [/\bfarms?\b/i, /\brural\b/i, /\bcountryside\b/i] },
	{ canonical: "Arctic", patterns: [/\barctic\b/i, /\bsnow\b/i, /\bski\b/i] },
	{ canonical: "Domes", patterns: [/\bdomes?\b/i, /\bigloo\b/i] },
	{ canonical: "Boats", patterns: [/\bboats?\b/i, /\bhouseboats?\b/i, /\byacht\b/i] },
	{ canonical: "Iconic Cities", patterns: [/\bcity\s+center\b/i, /\bdowntown\b/i, /\burban\b/i, /\bmetropolis\b/i] },
	{ canonical: "Trending", patterns: [/\btrending\b/i, /\bpopular\b/i] },
];

const PURPOSE_KEYWORDS = [
	{ purpose: "family", patterns: [/\bfamily\b/i, /\bkids\b/i, /\bchildren\b/i, /\bparents\b/i] },
	{ purpose: "romantic", patterns: [/\bromantic\b/i, /\bhoneymoon\b/i, /\banniversary\b/i, /\bcouple\b/i] },
	{ purpose: "workation", patterns: [/\bworkation\b/i, /\bremote\s+work\b/i, /\bwfh\b/i, /\bworkspace\b/i] },
	{ purpose: "business", patterns: [/\bbusiness\b/i, /\bcorporate\b/i, /\bconference\b/i] },
	{ purpose: "adventure", patterns: [/\badventure\b/i, /\btrek(?:king)?\b/i, /\bhiking\b/i, /\bski(?:ing)?\b/i] },
	{ purpose: "luxury", patterns: [/\bluxury\b/i, /\bopulent\b/i, /\bpremium\b/i, /\bfive[- ]star\b/i] },
	{ purpose: "budget", patterns: [/\bbudget\b/i, /\baffordable\b/i, /\bcheap\b/i, /\beconomical\b/i, /\bvalue\b/i] },
	{ purpose: "solo", patterns: [/\bsolo\b/i, /\bmyself\b/i, /\balone\b/i] },
	{ purpose: "group", patterns: [/\bgroup\b/i, /\bfriends\b/i, /\breunion\b/i] },
];

const DESCRIPTIVE_KEYWORD_PATTERNS = [
	{ keyword: "mountain view", regex: /\bmountain[- ]view\b/i },
	{ keyword: "ocean view", regex: /\b(?:ocean|sea)[- ]view\b/i },
	{ keyword: "lake view", regex: /\blake(?:front|side|\s+view)\b/i },
	{ keyword: "beachfront", regex: /\bbeachfront\b|\bbeach\b/i },
	{ keyword: "heritage", regex: /\bheritage\b|\bpalace\b|\bhaveli\b/i },
	{ keyword: "quiet", regex: /\bquiet\b|\bpeaceful\b|\bserene\b|\bsecluded\b/i },
	{ keyword: "luxury", regex: /\bluxury\b|\bluxurious\b/i },
	{ keyword: "family", regex: /\bfamily[- ]friendly\b|\bfamily\b/i },
	{ keyword: "nature", regex: /\bnature\b|\bforest\b|\bgreenery\b/i },
];

const CATEGORY_MAP = new Map(ALLOWED_CATEGORIES.map((c) => [c.toLowerCase(), c]));
const PROPERTY_TYPE_MAP = new Map(ALLOWED_PROPERTY_TYPES.map((p) => [p.toLowerCase(), p]));
const AMENITY_MAP = new Map(ALLOWED_AMENITIES.map((a) => [a.toLowerCase(), a]));

function escapeRegex(value) {
	return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toFiniteNumber(val) {
	if (val === null || val === undefined || val === "") return null;
	const n = Number(val);
	return Number.isFinite(n) ? n : null;
}

function toPositiveInt(val) {
	const n = toFiniteNumber(val);
	if (n === null || n < 1) return null;
	return Math.floor(n);
}

function normalizeStringArray(input, canonicalMap = null) {
	const arr = Array.isArray(input)
		? input
		: typeof input === "string"
			? input.split(",")
			: [];
	const seen = new Set();
	for (const raw of arr) {
		if (typeof raw !== "string") continue;
		const trimmed = raw.trim();
		if (!trimmed || trimmed.toLowerCase() === "all") continue;
		if (canonicalMap) {
			const canonical = canonicalMap.get(trimmed.toLowerCase());
			if (canonical) seen.add(canonical);
		} else {
			seen.add(trimmed);
		}
	}
	return Array.from(seen);
}

function toUtcDateStart(dateInput) {
	if (!dateInput) return null;
	const parsed = new Date(dateInput);
	if (Number.isNaN(parsed.getTime())) return null;
	return new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
}

function normalizeWeights(customWeights = {}) {
	const merged = { ...DEFAULT_SCORE_WEIGHTS };
	if (customWeights && typeof customWeights === "object") {
		for (const key of Object.keys(DEFAULT_SCORE_WEIGHTS)) {
			const w = Number(customWeights[key]);
			if (Number.isFinite(w) && w >= 0) {
				merged[key] = w;
			}
		}
	}
	const sum = Object.values(merged).reduce((acc, v) => acc + v, 0);
	if (sum <= 0) return { ...DEFAULT_SCORE_WEIGHTS };
	const normalized = {};
	for (const key of Object.keys(merged)) {
		normalized[key] = merged[key] / sum;
	}
	return normalized;
}

function parseNumericMoneyToken(rawNum, suffixK) {
	const cleaned = Number(String(rawNum).replace(/,/g, ""));
	if (!Number.isFinite(cleaned) || cleaned < 0) return null;
	return suffixK ? cleaned * 1000 : cleaned;
}

function titleCase(str) {
	return String(str || "")
		.trim()
		.split(/\s+/)
		.filter(Boolean)
		.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
		.join(" ");
}

class RecommendationService {
	static get DEFAULT_WEIGHTS() {
		return { ...DEFAULT_SCORE_WEIGHTS };
	}

	/**
	 * Deterministic rule-based natural-language parser used when Gemini is unavailable
	 * or disabled, extracting destination, budget, capacity, dates, types, and amenities.
	 */
	static parseNaturalLanguageRuleBased(rawText = "") {
		const text = typeof rawText === "string" ? rawText.trim() : "";
		if (!text) {
			return {
				destination: null,
				keywords: [],
				checkIn: null,
				checkOut: null,
				guests: null,
				bedrooms: null,
				minBudget: null,
				maxBudget: null,
				propertyTypes: [],
				categories: [],
				amenities: [],
				minRating: null,
				preferHighRating: false,
				travelPurpose: null,
				summary: "",
			};
		}

		const lower = text.toLowerCase();

		// 1. Destination extraction: known destination hubs first, then explicit preposition patterns
		let destination = null;
		for (const place of KNOWN_PLACE_NAMES) {
			const regex = new RegExp(`\\b${escapeRegex(place)}\\b`, "i");
			if (regex.test(lower)) {
				destination = titleCase(place);
				break;
			}
		}
		if (!destination) {
			const destMatch = text.match(
				/\b(?:visit|in|to|near|around|at)\s+([A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){0,2})/,
			);
			if (destMatch && destMatch[1]) {
				const candidate = destMatch[1].trim();
				if (!DESTINATION_STOPWORDS.has(candidate.toLowerCase())) {
					destination = candidate;
				}
			}
		}

		// 2. Budget extraction (INR)
		let minBudget = null;
		let maxBudget = null;
		const rangeMatch = text.match(
			/\b(?:between|from)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(k)?\s*(?:and|to|-)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(k)?\b/i,
		);
		const dashRangeMatch = text.match(
			/(?:₹|rs\.?|inr)\s*(\d[\d,]*)(k)?\s*[-–]\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(k)?/i,
		);
		if (rangeMatch || dashRangeMatch) {
			const m = rangeMatch || dashRangeMatch;
			minBudget = parseNumericMoneyToken(m[1], Boolean(m[2]));
			maxBudget = parseNumericMoneyToken(m[3], Boolean(m[4]));
		} else {
			const maxMatch = text.match(
				/\b(?:under|below|max(?:imum)?|within|up\s*to|less\s*than|budget(?:\s+of)?)\s*(?:is|of|:)?\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(k)?\b/i,
			);
			if (maxMatch) {
				maxBudget = parseNumericMoneyToken(maxMatch[1], Boolean(maxMatch[2]));
			} else {
				const currencyBudgetMatch = text.match(
					/(?:₹|rs\.?|inr)\s*(\d[\d,]*)(k)?(?:\s*(?:per\s*night|\/night|budget))?/i,
				);
				if (currencyBudgetMatch) {
					maxBudget = parseNumericMoneyToken(
						currencyBudgetMatch[1],
						Boolean(currencyBudgetMatch[2]),
					);
				}
			}
			const minMatch = text.match(
				/\b(?:above|over|min(?:imum)?|at\s*least|more\s*than)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)(k)?\b/i,
			);
			if (minMatch) {
				minBudget = parseNumericMoneyToken(minMatch[1], Boolean(minMatch[2]));
			}
		}
		if (minBudget !== null && maxBudget !== null && minBudget > maxBudget) {
			const tmp = minBudget;
			minBudget = maxBudget;
			maxBudget = tmp;
		}

		// 3. Guest capacity & bedrooms (normalize number words such as "four people")
		const numericText = replaceNumberWords(text);
		let guests = null;
		const guestsMatch = numericText.match(
			/\b(\d{1,2})\s*(?:guests?|people|persons?|adults?|travelers?|travellers?|members?)\b/i,
		);
		const forGuestsMatch = numericText.match(/\bfor\s+(\d{1,2})\b(?!\s*(?:days?|nights?|weeks?|months?|rs|inr))/i);
		if (guestsMatch) {
			guests = Math.min(50, Math.max(1, parseInt(guestsMatch[1], 10)));
		} else if (forGuestsMatch) {
			guests = Math.min(50, Math.max(1, parseInt(forGuestsMatch[1], 10)));
		} else if (/\bcouple\b|\bhoneymoon\b|\b2\s*of\s*us\b/i.test(numericText)) {
			guests = 2;
		} else if (/\bsolo\b|\bjust\s+me\b|\balone\b/i.test(numericText)) {
			guests = 1;
		}

		let bedrooms = null;
		const bedroomsMatch = numericText.match(/\b(\d{1,2})\s*(?:bedrooms?|rooms?|bhk)\b/i);
		if (bedroomsMatch) {
			bedrooms = Math.min(20, Math.max(1, parseInt(bedroomsMatch[1], 10)));
		}

		// 4. Explicit ISO dates (YYYY-MM-DD) if present
		const isoDates = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
		const checkIn = isoDates[0] || null;
		const checkOut = isoDates[1] && isoDates[1] > isoDates[0] ? isoDates[1] : null;

		// 5. Property types, categories, amenities
		const propertyTypes = [];
		for (const item of PROPERTY_TYPE_SYNONYMS) {
			if (item.patterns.some((p) => p.test(text))) {
				propertyTypes.push(item.canonical);
			}
		}

		const categories = [];
		for (const item of CATEGORY_SYNONYMS) {
			if (item.patterns.some((p) => p.test(text))) {
				categories.push(item.canonical);
			}
		}

		const amenities = [];
		for (const item of AMENITY_SYNONYMS) {
			if (item.patterns.some((p) => p.test(text))) {
				amenities.push(item.canonical);
			}
		}

		// 6. Rating expectations
		let minRating = null;
		let preferHighRating = false;
		const explicitRating = text.match(/\b([34](?:\.\d)?|5(?:\.0)?)\s*\+?\s*(?:stars?|rating)\b/i);
		if (explicitRating) {
			minRating = Math.min(5, Math.max(1, parseFloat(explicitRating[1])));
			preferHighRating = true;
		} else if (
			/\b(good\s+reviews?|great\s+reviews?|high(?:ly)?\s+rated|top\s+rated|best\s+reviews?|guest\s+favorite)\b/i.test(
				text,
			)
		) {
			preferHighRating = true;
		}

		// 7. Travel purpose
		let travelPurpose = null;
		for (const item of PURPOSE_KEYWORDS) {
			if (item.patterns.some((p) => p.test(text))) {
				travelPurpose = item.purpose;
				break;
			}
		}

		// 8. Descriptive keywords
		const keywords = [];
		for (const item of DESCRIPTIVE_KEYWORD_PATTERNS) {
			if (item.regex.test(text)) {
				keywords.push(item.keyword);
			}
		}

		return {
			destination,
			keywords,
			checkIn,
			checkOut,
			guests,
			bedrooms,
			minBudget,
			maxBudget,
			propertyTypes,
			categories,
			amenities,
			minRating,
			preferHighRating,
			travelPurpose,
			summary: destination
				? `Stays in ${destination}${maxBudget ? ` within ₹${maxBudget.toLocaleString("en-IN")}/night` : ""}`
				: text.slice(0, 140),
		};
	}

	/**
	 * Resolve user criteria, optionally interpreting natural-language inputs via Gemini
	 * with automatic deterministic fallback when Gemini is unavailable.
	 */
	static async resolveCriteria(rawInput = {}, options = {}) {
		const input = rawInput && typeof rawInput === "object" ? rawInput : {};
		const naturalText =
			typeof input.naturalQuery === "string" && input.naturalQuery.trim()
				? input.naturalQuery.trim()
				: typeof input.additionalPreferences === "string" && input.additionalPreferences.trim()
					? input.additionalPreferences.trim()
					: typeof input.queryText === "string" && input.queryText.trim()
						? input.queryText.trim()
						: "";

		let parsedNlp = null;
		let aiSource = "structured";
		let aiStatus = { usedGemini: false, fallbackUsed: false, reason: null, model: null };

		if (naturalText) {
			const allowGemini = options.useGemini !== false;
			if (allowGemini && GeminiService.isAvailable(options.geminiOptions)) {
				const aiRes = await GeminiService.extractTravelPreferences(
					naturalText,
					{ currentCriteria: options.contextCriteria || null },
					{
						userKey: options.userKey || null,
						...(options.geminiOptions || {}),
					},
				);
				if (aiRes && aiRes.ok && aiRes.data) {
					parsedNlp = aiRes.data;
					aiSource = "gemini";
					aiStatus = {
						usedGemini: true,
						fallbackUsed: false,
						reason: null,
						model: aiRes.model,
						latencyMs: aiRes.latencyMs,
					};
				} else {
					parsedNlp = this.parseNaturalLanguageRuleBased(naturalText);
					aiSource = "rule_based_fallback";
					aiStatus = {
						usedGemini: false,
						fallbackUsed: true,
						reason: (aiRes && aiRes.code) || "GEMINI_ERROR",
						model: (aiRes && aiRes.model) || null,
					};
				}
			} else {
				parsedNlp = this.parseNaturalLanguageRuleBased(naturalText);
				aiSource = "rule_based_fallback";
				aiStatus = {
					usedGemini: false,
					fallbackUsed: true,
					reason: !allowGemini
						? "GEMINI_BYPASSED"
						: !GeminiService.isEnabled(options.geminiOptions)
							? "AI_DISABLED"
							: !GeminiService.isConfigured(options.geminiOptions)
								? "AI_NOT_CONFIGURED"
								: "QUOTA_COOLDOWN",
					model: null,
				};
			}
		}

		const explicitDestination =
			typeof input.destination === "string" && input.destination.trim()
				? input.destination.trim()
				: typeof input.q === "string" && input.q.trim()
					? input.q.trim()
					: null;

		const explicitCheckIn = typeof input.checkIn === "string" && input.checkIn.trim() ? input.checkIn.trim() : null;
		const explicitCheckOut = typeof input.checkOut === "string" && input.checkOut.trim() ? input.checkOut.trim() : null;

		const checkIn = explicitCheckIn || (parsedNlp && parsedNlp.checkIn) || null;
		const checkOut = explicitCheckOut || (parsedNlp && parsedNlp.checkOut) || null;

		if ((checkIn && !checkOut) || (!checkIn && checkOut)) {
			// Single date without range cannot verify stay interval; validate only if both given
			if (checkIn && !toUtcDateStart(checkIn)) {
				throw AppError.badRequest("Invalid check-in date format");
			}
			if (checkOut && !toUtcDateStart(checkOut)) {
				throw AppError.badRequest("Invalid check-out date format");
			}
		} else if (checkIn && checkOut) {
			const ci = toUtcDateStart(checkIn);
			const co = toUtcDateStart(checkOut);
			if (!ci || !co) {
				throw AppError.badRequest("Valid check-in and check-out dates are required");
			}
			if (co <= ci) {
				throw AppError.badRequest("Check-out date must be after check-in date");
			}
		}

		const explicitMinBudget = toFiniteNumber(input.minBudget ?? input.minPrice);
		const explicitMaxBudget = toFiniteNumber(input.maxBudget ?? input.maxPrice);
		let minBudget = explicitMinBudget !== null ? Math.max(0, explicitMinBudget) : parsedNlp?.minBudget ?? null;
		let maxBudget = explicitMaxBudget !== null ? Math.max(0, explicitMaxBudget) : parsedNlp?.maxBudget ?? null;
		if (minBudget !== null && maxBudget !== null && minBudget > maxBudget) {
			const tmp = minBudget;
			minBudget = maxBudget;
			maxBudget = tmp;
		}

		const explicitGuests = toPositiveInt(input.guests);
		const explicitBedrooms = toPositiveInt(input.bedrooms ?? input.rooms);
		const guests = explicitGuests ?? parsedNlp?.guests ?? null;
		const bedrooms = explicitBedrooms ?? parsedNlp?.bedrooms ?? null;

		const explicitPropertyTypes = normalizeStringArray(
			input.propertyTypes !== undefined ? input.propertyTypes : input.propertyType,
			PROPERTY_TYPE_MAP,
		);
		const propertyTypes =
			explicitPropertyTypes.length > 0
				? explicitPropertyTypes
				: normalizeStringArray(parsedNlp?.propertyTypes, PROPERTY_TYPE_MAP);

		const explicitCategories = normalizeStringArray(
			input.categories !== undefined ? input.categories : input.category,
			CATEGORY_MAP,
		);
		const categories =
			explicitCategories.length > 0
				? explicitCategories
				: normalizeStringArray(parsedNlp?.categories, CATEGORY_MAP);

		const explicitPreferredAmenities = normalizeStringArray(
			input.preferredAmenities !== undefined ? input.preferredAmenities : input.amenities,
			AMENITY_MAP,
		);
		const requiredAmenities = normalizeStringArray(input.requiredAmenities, AMENITY_MAP);
		const nlpAmenities = normalizeStringArray(parsedNlp?.amenities, AMENITY_MAP);
		const preferredAmenities = Array.from(
			new Set([...explicitPreferredAmenities, ...requiredAmenities, ...nlpAmenities]),
		);

		const explicitMinRating = toFiniteNumber(input.minRating ?? input.rating);
		const minRating =
			explicitMinRating !== null
				? Math.min(5, Math.max(0, explicitMinRating))
				: parsedNlp?.minRating ?? null;
		const preferHighRating = Boolean(
			input.preferHighRating ||
				parsedNlp?.preferHighRating ||
				(minRating !== null && minRating >= 4),
		);

		const rawPurpose =
			typeof input.travelPurpose === "string" && input.travelPurpose.trim()
				? input.travelPurpose.trim().toLowerCase()
				: parsedNlp?.travelPurpose || null;
		const travelPurpose = ALLOWED_TRAVEL_PURPOSES.includes(rawPurpose) ? rawPurpose : null;

		const explicitKeywords = normalizeStringArray(input.keywords);
		const keywords = Array.from(
			new Set([...explicitKeywords, ...((parsedNlp && parsedNlp.keywords) || [])]),
		);

		const strictAmenities = Boolean(input.strictAmenities);
		const page = Math.max(1, parseInt(input.page, 10) || 1);
		const limit = Math.min(24, Math.max(1, parseInt(input.limit, 10) || 9));

		return {
			criteria: {
				destination: explicitDestination || (parsedNlp && parsedNlp.destination) || null,
				checkIn,
				checkOut,
				guests,
				bedrooms,
				minBudget,
				maxBudget,
				propertyTypes,
				categories,
				preferredAmenities,
				requiredAmenities: strictAmenities
					? Array.from(new Set([...requiredAmenities, ...explicitPreferredAmenities]))
					: requiredAmenities,
				minRating,
				preferHighRating,
				travelPurpose,
				keywords,
				naturalQuery: naturalText || null,
				summary: (parsedNlp && parsedNlp.summary) || "",
				missingInfoQuestions: (parsedNlp && parsedNlp.missingInfoQuestions) || [],
			},
			pagination: { page, limit },
			aiMeta: {
				source: aiSource,
				...aiStatus,
			},
		};
	}

	/**
	 * Build strict MongoDB query enforcing mandatory requirements (never relaxed to inflate scores).
	 */
	static buildMandatoryMongoFilter(criteria = {}, options = {}) {
		const andConditions = [{ status: { $nin: ["draft", "archived"] } }];

		if (Array.isArray(options.excludeListingIds) && options.excludeListingIds.length > 0) {
			const validObjectIds = options.excludeListingIds
				.filter((id) => mongoose.Types.ObjectId.isValid(id))
				.map((id) => new mongoose.Types.ObjectId(id));
			if (validObjectIds.length > 0) {
				andConditions.push({ _id: { $nin: validObjectIds } });
			}
		}

		// Mandatory Destination / Location match
		if (criteria.destination) {
			const destLower = criteria.destination.trim().toLowerCase();
			const countryAliases = COUNTRY_SYNONYMS.get(destLower);
			if (countryAliases) {
				const aliasRegexes = countryAliases.map((a) => new RegExp(`^${escapeRegex(a)}$`, "i"));
				andConditions.push({
					$or: [
						{ country: { $in: aliasRegexes } },
						{ location: new RegExp(escapeRegex(criteria.destination.trim()), "i") },
					],
				});
			} else {
				const rawTokens = criteria.destination
					.split(/[\s,]+/)
					.map((t) => t.trim())
					.filter((t) => t.length >= 2 && !DESTINATION_STOPWORDS.has(t.toLowerCase()));
				const tokens =
					rawTokens.length > 0
						? rawTokens
						: [criteria.destination.trim()].filter(Boolean);

				for (const token of tokens) {
					const rx = new RegExp(escapeRegex(token), "i");
					andConditions.push({
						$or: [{ location: rx }, { country: rx }, { title: rx }],
					});
				}
			}
		}

		// Mandatory Budget constraints
		if (criteria.minBudget !== null && criteria.minBudget !== undefined) {
			andConditions.push({ price: { $gte: Number(criteria.minBudget) } });
		}
		if (criteria.maxBudget !== null && criteria.maxBudget !== undefined) {
			andConditions.push({ price: { $lte: Number(criteria.maxBudget) } });
		}

		// Mandatory Guest capacity (treat legacy docs missing guests field as default capacity 2)
		if (criteria.guests !== null && criteria.guests !== undefined && criteria.guests >= 1) {
			const reqGuests = Number(criteria.guests);
			if (reqGuests <= 2) {
				andConditions.push({
					$or: [
						{ guests: { $gte: reqGuests } },
						{ guests: { $exists: false } },
						{ guests: null },
					],
				});
			} else {
				andConditions.push({ guests: { $gte: reqGuests } });
			}
		}

		// Mandatory Bedroom / room count (treat legacy docs missing bedrooms field as default 1)
		if (criteria.bedrooms !== null && criteria.bedrooms !== undefined && criteria.bedrooms >= 1) {
			const reqRooms = Number(criteria.bedrooms);
			if (reqRooms <= 1) {
				andConditions.push({
					$or: [
						{ bedrooms: { $gte: reqRooms } },
						{ bedrooms: { $exists: false } },
						{ bedrooms: null },
					],
				});
			} else {
				andConditions.push({ bedrooms: { $gte: reqRooms } });
			}
		}

		// Mandatory Property type match
		if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.length > 0) {
			andConditions.push({ propertyType: { $in: criteria.propertyTypes } });
		}

		// Mandatory Required amenities (when explicitly required)
		if (Array.isArray(criteria.requiredAmenities) && criteria.requiredAmenities.length > 0) {
			const amenityRegexes = criteria.requiredAmenities.map(
				(am) => new RegExp(`^${escapeRegex(am)}$`, "i"),
			);
			andConditions.push({ amenities: { $all: amenityRegexes } });
		}

		// Mandatory Minimum Rating
		if (criteria.minRating !== null && criteria.minRating !== undefined && criteria.minRating > 0) {
			andConditions.push({ avgRating: { $gte: Number(criteria.minRating) } });
		}

		return andConditions.length === 1 ? andConditions[0] : { $and: andConditions };
	}

	/**
	 * Find listing IDs that have overlapping confirmed or active pending reservations.
	 */
	static async getUnavailableListingIds(listingIds, checkIn, checkOut) {
		if (!Array.isArray(listingIds) || listingIds.length === 0) return new Set();
		const start = toUtcDateStart(checkIn);
		const end = toUtcDateStart(checkOut);
		if (!start || !end || end <= start) return new Set();

		const now = new Date();
		const conflictingBookings = await Booking.find({
			listing: { $in: listingIds },
			checkIn: { $lt: end },
			checkOut: { $gt: start },
			$or: [
				{ status: "confirmed" },
				{ status: "completed" },
				{
					status: "pending",
					$or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
				},
			],
		})
			.select("listing -_id")
			.lean()
			.exec();

		return new Set(conflictingBookings.map((b) => String(b.listing)));
	}

	/**
	 * Safely normalize a MongoDB Listing document without fabricating missing database values.
	 */
	static normalizeListingRecord(doc) {
		if (!doc || typeof doc !== "object") return null;

		const primaryImageUrl =
			(doc.image && typeof doc.image.url === "string" && doc.image.url.trim()) ||
			(Array.isArray(doc.images) && doc.images[0] && doc.images[0].url) ||
			"/images/listing-placeholder.jpg";

		const images =
			Array.isArray(doc.images) && doc.images.length > 0
				? doc.images
				: [{ url: primaryImageUrl, filename: doc.image?.filename || "default", isPrimary: true }];

		const amenities = Array.isArray(doc.amenities)
			? doc.amenities.filter((a) => typeof a === "string" && a.trim()).map((a) => a.trim())
			: [];

		const reviewsCount = Array.isArray(doc.reviews) ? doc.reviews.length : 0;
		const avgRating =
			Number.isFinite(Number(doc.avgRating)) && Number(doc.avgRating) >= 0
				? Math.min(5, Number(doc.avgRating))
				: 0;

		const price =
			Number.isFinite(Number(doc.price)) && Number(doc.price) >= 0
				? Number(doc.price)
				: 0;

		const owner =
			doc.owner && typeof doc.owner === "object"
				? {
						_id: doc.owner._id,
						username: doc.owner.username || "",
						fullName: doc.owner.fullName || "",
						isSuperhost: Boolean(doc.owner.isSuperhost),
					}
				: null;

		return {
			_id: doc._id,
			title: doc.title || "Untitled Property",
			description: typeof doc.description === "string" ? doc.description : "",
			image: {
				url: primaryImageUrl,
				filename: doc.image?.filename || "default",
			},
			images,
			price,
			location: typeof doc.location === "string" ? doc.location.trim() : "",
			country: typeof doc.country === "string" ? doc.country.trim() : "",
			geometry: doc.geometry || null,
			category: doc.category || "General",
			propertyType: doc.propertyType || "Other",
			status: doc.status || "published",
			views: Number.isFinite(Number(doc.views)) ? Math.max(0, Number(doc.views)) : 0,
			bedrooms:
				Number.isFinite(Number(doc.bedrooms)) && Number(doc.bedrooms) >= 0
					? Number(doc.bedrooms)
					: 1,
			bathrooms:
				Number.isFinite(Number(doc.bathrooms)) && Number(doc.bathrooms) >= 0
					? Number(doc.bathrooms)
					: 1,
			guests:
				Number.isFinite(Number(doc.guests)) && Number(doc.guests) >= 1
					? Number(doc.guests)
					: 2,
			amenities,
			avgRating,
			ratingBreakdown: doc.ratingBreakdown || {},
			reviewsCount,
			owner,
			createdAt: doc.createdAt || null,
		};
	}

	/**
	 * Score a verified MongoDB listing against resolved criteria using configurable weights.
	 */
	static scoreListing(rawDoc, criteria = {}, weightsInput = DEFAULT_SCORE_WEIGHTS) {
		const listing = this.normalizeListingRecord(rawDoc);
		const weights = normalizeWeights(weightsInput);

		const lowerTitle = listing.title.toLowerCase();
		const lowerLocation = listing.location.toLowerCase();
		const lowerCountry = listing.country.toLowerCase();
		const lowerDesc = listing.description.toLowerCase();
		const searchableText = `${lowerTitle} ${lowerLocation} ${lowerCountry} ${lowerDesc}`;
		const listingAmenitiesLower = new Set(listing.amenities.map((a) => a.toLowerCase()));

		// 1. Location & Keyword Relevance
		let locationRelevance = 0.5;
		if (criteria.destination) {
			const destLower = criteria.destination.toLowerCase();
			if (lowerLocation === destLower || lowerCountry === destLower) {
				locationRelevance = 1.0;
			} else if (lowerLocation.includes(destLower) || lowerCountry.includes(destLower)) {
				locationRelevance = 0.92;
			} else if (lowerTitle.includes(destLower)) {
				locationRelevance = 0.78;
			} else {
				locationRelevance = 0.65;
			}
		}
		if (Array.isArray(criteria.keywords) && criteria.keywords.length > 0) {
			let kwHits = 0;
			for (const kw of criteria.keywords) {
				const kwLower = kw.toLowerCase();
				if (searchableText.includes(kwLower) || listing.category.toLowerCase().includes(kwLower)) {
					kwHits += 1;
				}
			}
			const kwRatio = kwHits / criteria.keywords.length;
			locationRelevance = criteria.destination
				? 0.7 * locationRelevance + 0.3 * kwRatio
				: 0.35 + 0.65 * kwRatio;
		}

		// 2. Budget Fit
		let budgetFit = 0.55;
		const hasMin = criteria.minBudget !== null && criteria.minBudget !== undefined;
		const hasMax = criteria.maxBudget !== null && criteria.maxBudget !== undefined;
		if (hasMin && hasMax) {
			const span = Math.max(1, criteria.maxBudget - criteria.minBudget);
			const midpoint = (criteria.minBudget + criteria.maxBudget) / 2;
			const dist = Math.abs(listing.price - midpoint) / (span / 2);
			budgetFit = Math.max(0.5, 1.0 - 0.35 * Math.min(1, dist));
		} else if (hasMax) {
			if (criteria.maxBudget === 0) {
				budgetFit = listing.price === 0 ? 1 : 0;
			} else {
				const ratio = Math.min(1, listing.price / criteria.maxBudget);
				// Value-friendly sweet spot: properties under budget with reasonable value score highest
				budgetFit = 0.65 + 0.35 * (1 - Math.abs(ratio - 0.72));
			}
		} else if (hasMin) {
			budgetFit = listing.price >= criteria.minBudget ? 0.85 : 0;
		} else if (criteria.travelPurpose === "budget") {
			budgetFit = listing.price <= 2500 ? 0.95 : listing.price <= 5000 ? 0.75 : 0.45;
		}

		// 3. Amenity Match
		let amenityMatch = 0.5;
		const matchedAmenities = [];
		const targetAmenities = Array.isArray(criteria.preferredAmenities) ? criteria.preferredAmenities : [];
		if (targetAmenities.length > 0) {
			for (const am of targetAmenities) {
				if (listingAmenitiesLower.has(am.toLowerCase())) {
					matchedAmenities.push(am);
				}
			}
			amenityMatch = matchedAmenities.length / targetAmenities.length;
		} else {
			amenityMatch = Math.min(1, 0.35 + (listing.amenities.length / 8) * 0.65);
		}

		// 4. Review Rating & Reputation (Bayesian smoothing handles missing/0 reviews gracefully)
		const hasReviews = listing.reviewsCount > 0 || listing.avgRating > 0;
		const priorMean = 0.68; // ~3.4/5 prior for unreviewed stays
		const smoothingM = 3;
		const effectiveCount = listing.reviewsCount > 0 ? listing.reviewsCount : listing.avgRating > 0 ? 2 : 0;
		const normalizedRating = listing.avgRating / 5;
		const smoothedRating =
			(effectiveCount * normalizedRating + smoothingM * priorMean) /
			(effectiveCount + smoothingM);
		const ratingQuality = criteria.preferHighRating
			? hasReviews
				? smoothedRating
				: 0.35
			: smoothedRating;

		// 5. Capacity & Property-Type / Category Fit
		let capacityAndTypeFit = 0.6;
		if (criteria.guests) {
			const extraGuests = Math.max(0, listing.guests - criteria.guests);
			capacityAndTypeFit = extraGuests <= 2 ? 1.0 : extraGuests <= 5 ? 0.88 : 0.75;
		}
		if (Array.isArray(criteria.categories) && criteria.categories.length > 0) {
			const catHit = criteria.categories.includes(listing.category);
			capacityAndTypeFit = catHit
				? Math.min(1, capacityAndTypeFit + 0.25)
				: Math.max(0.25, capacityAndTypeFit - 0.2);
		}
		if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.length > 0) {
			if (criteria.propertyTypes.includes(listing.propertyType)) {
				capacityAndTypeFit = Math.min(1, capacityAndTypeFit + 0.15);
			}
		}

		// 6. Travel Purpose & Verified Engagement
		let purposeFit = 0.5;
		if (criteria.travelPurpose === "family") {
			let pts = 0;
			if (listing.guests >= 4) pts += 0.35;
			if (listing.bedrooms >= 2) pts += 0.25;
			if (listingAmenitiesLower.has("kitchen") || listingAmenitiesLower.has("free parking")) pts += 0.25;
			if (listing.avgRating >= 4.2) pts += 0.15;
			purposeFit = Math.min(1, 0.2 + pts);
		} else if (criteria.travelPurpose === "workation" || criteria.travelPurpose === "business") {
			let pts = 0;
			if (listingAmenitiesLower.has("wifi")) pts += 0.4;
			if (listingAmenitiesLower.has("dedicated workspace")) pts += 0.4;
			if (listingAmenitiesLower.has("air conditioning")) pts += 0.2;
			purposeFit = Math.min(1, 0.15 + pts);
		} else if (criteria.travelPurpose === "romantic") {
			let pts = 0;
			if (["Villa", "Cabin", "Cottage", "Beachfront"].includes(listing.propertyType)) pts += 0.4;
			if (listingAmenitiesLower.has("hot tub") || listingAmenitiesLower.has("pool")) pts += 0.35;
			if (listing.avgRating >= 4.5) pts += 0.25;
			purposeFit = Math.min(1, 0.2 + pts);
		} else if (criteria.travelPurpose === "luxury") {
			let pts = 0;
			if (["Villa", "Beachfront", "Hotel"].includes(listing.propertyType)) pts += 0.3;
			if (listingAmenitiesLower.has("pool") || listingAmenitiesLower.has("hot tub")) pts += 0.35;
			if (listing.avgRating >= 4.5) pts += 0.35;
			purposeFit = Math.min(1, 0.15 + pts);
		} else if (criteria.travelPurpose === "adventure") {
			let pts = 0;
			if (["Mountains", "Camping", "Arctic"].includes(listing.category)) pts += 0.55;
			if (listingAmenitiesLower.has("free parking")) pts += 0.2;
			if (listing.avgRating >= 4.0) pts += 0.25;
			purposeFit = Math.min(1, 0.2 + pts);
		}

		const engagementBonus = Math.min(1, listing.views / 120) * 0.6 + (listing.owner?.isSuperhost ? 0.4 : 0);
		const purposeAndEngagement = 0.7 * purposeFit + 0.3 * engagementBonus;

		// Optional caller personalization boost (Phase 6 hook)
		const personalizationBoost =
			typeof criteria._personalizationScore === "function"
				? Math.min(0.15, Math.max(-0.05, Number(criteria._personalizationScore(listing)) || 0))
				: 0;

		const rawWeighted =
			locationRelevance * weights.locationRelevance +
			budgetFit * weights.budgetFit +
			amenityMatch * weights.amenityMatch +
			ratingQuality * weights.ratingQuality +
			capacityAndTypeFit * weights.capacityAndTypeFit +
			purposeAndEngagement * weights.purposeAndEngagement +
			personalizationBoost;

		const matchScore = Math.max(1, Math.min(100, Math.round(rawWeighted * 100)));

		const { matchedCriteria, explanation } = this.buildVerifiedExplanation(listing, criteria, matchedAmenities);

		return {
			listing,
			matchScore,
			scoreBreakdown: {
				locationRelevance: Math.round(locationRelevance * 100),
				budgetFit: Math.round(budgetFit * 100),
				amenityMatch: Math.round(amenityMatch * 100),
				ratingQuality: Math.round(ratingQuality * 100),
				capacityAndTypeFit: Math.round(capacityAndTypeFit * 100),
				purposeAndEngagement: Math.round(purposeAndEngagement * 100),
			},
			matchedCriteria,
			explanation,
		};
	}

	/**
	 * Build transparent explanation statements grounded strictly in verified MongoDB attributes.
	 */
	static buildVerifiedExplanation(listing, criteria = {}, matchedAmenities = []) {
		const reasons = [];

		if (criteria.destination && listing.location) {
			reasons.push(
				`Located in ${[listing.location, listing.country].filter(Boolean).join(", ")}`,
			);
		} else if (listing.location) {
			reasons.push(`Located in ${[listing.location, listing.country].filter(Boolean).join(", ")}`);
		}

		if (criteria.maxBudget !== null && criteria.maxBudget !== undefined) {
			reasons.push(
				`Priced at ₹${listing.price.toLocaleString("en-IN")}/night within your ₹${Number(criteria.maxBudget).toLocaleString("en-IN")} limit`,
			);
		} else if (criteria.minBudget !== null && criteria.minBudget !== undefined) {
			reasons.push(`Priced at ₹${listing.price.toLocaleString("en-IN")}/night`);
		}

		if (criteria.guests) {
			reasons.push(`Accommodates up to ${listing.guests} guest${listing.guests > 1 ? "s" : ""}`);
		}

		if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.includes(listing.propertyType)) {
			reasons.push(`${listing.propertyType} stay`);
		}

		if (matchedAmenities.length > 0) {
			reasons.push(`Includes ${matchedAmenities.join(", ")}`);
		} else if (listing.amenities.length > 0) {
			reasons.push(`Offers ${listing.amenities.slice(0, 3).join(", ")}`);
		}

		if (listing.avgRating > 0) {
			const revSuffix =
				listing.reviewsCount > 0
					? ` across ${listing.reviewsCount} review${listing.reviewsCount > 1 ? "s" : ""}`
					: "";
			reasons.push(`Rated ${listing.avgRating.toFixed(1)}★${revSuffix}`);
		}

		if (criteria.checkIn && criteria.checkOut) {
			reasons.push(`Available for ${criteria.checkIn} to ${criteria.checkOut}`);
		}

		const topReasons = reasons.slice(0, 4);
		const explanation =
			topReasons.length > 0
				? `${listing.title} matches your stay criteria: ${topReasons.join("; ")}.`
				: `${listing.title} is a verified ${listing.propertyType} stay in ${[listing.location, listing.country].filter(Boolean).join(", ")}.`;

		return {
			matchedCriteria: reasons,
			explanation,
		};
	}

	/**
	 * Build factual empty-result guidance strictly from MongoDB catalog state.
	 */
	static async buildEmptyState(criteria = {}) {
		const suggestions = [];
		try {
			const availableFilter = { status: { $nin: ["draft", "archived"] } };
			if (criteria.destination) {
				const destFilter = this.buildMandatoryMongoFilter({
					destination: criteria.destination,
				});
				const destCount = await Listing.countDocuments(destFilter);
				if (destCount === 0) {
					const topLocations = await Listing.aggregate([
						{ $match: availableFilter },
						{ $group: { _id: { location: "$location", country: "$country" }, count: { $sum: 1 } } },
						{ $sort: { count: -1 } },
						{ $limit: 5 },
					]);
					if (topLocations.length > 0) {
						const names = topLocations
							.map((l) => [l._id.location, l._id.country].filter(Boolean).join(", "))
							.filter(Boolean);
						suggestions.push(`Try available destinations such as: ${names.join("; ")}.`);
					}
				} else if (criteria.maxBudget !== null && criteria.maxBudget !== undefined) {
					const cheapest = await Listing.findOne(destFilter)
						.sort({ price: 1 })
						.select("price")
						.lean();
					if (cheapest && cheapest.price > criteria.maxBudget) {
						suggestions.push(
							`Properties in ${criteria.destination} start from ₹${Number(cheapest.price).toLocaleString("en-IN")}/night.`,
						);
					}
				}
			}

			if (criteria.checkIn && criteria.checkOut) {
				suggestions.push("Try adjusting your check-in and check-out dates for more availability.");
			}
			if (Array.isArray(criteria.requiredAmenities) && criteria.requiredAmenities.length > 0) {
				suggestions.push("Consider moving some must-have amenities to optional preferences.");
			}
			if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.length > 0) {
				suggestions.push("Try allowing additional property types.");
			}
		} catch {
			// Non-critical suggestion query failure falls back to generic guidance
		}

		if (suggestions.length === 0) {
			suggestions.push("Try broadening your destination, budget range, or guest requirements.");
		}

		return {
			title: "No matching accommodations found",
			message:
				"No verified Manzenia properties satisfied all of your mandatory stay criteria.",
			suggestions,
		};
	}

	/**
	 * Main recommendation entrypoint: resolves criteria (Gemini or rule-based fallback),
	 * retrieves genuine MongoDB listings, excludes conflicting bookings, scores, ranks,
	 * and paginates verified results.
	 */
	static async recommend(rawInput = {}, options = {}) {
		const { criteria, pagination, aiMeta } = await this.resolveCriteria(rawInput, options);
		const filter = this.buildMandatoryMongoFilter(criteria, {
			excludeListingIds: options.excludeListingIds,
		});

		const candidateLimit = Math.min(500, Math.max(50, parseInt(options.candidateLimit, 10) || 250));
		const rawCandidates = await Listing.find(filter)
			.populate("owner", "username fullName isSuperhost")
			.sort({ avgRating: -1, views: -1, _id: -1 })
			.limit(candidateLimit)
			.lean()
			.exec();

		let availableCandidates = rawCandidates;
		if (criteria.checkIn && criteria.checkOut && rawCandidates.length > 0) {
			const candidateIds = rawCandidates.map((l) => l._id);
			const unavailableIds = await this.getUnavailableListingIds(
				candidateIds,
				criteria.checkIn,
				criteria.checkOut,
			);
			availableCandidates = rawCandidates.filter(
				(l) => !unavailableIds.has(String(l._id)),
			);
		}

		const scoringCriteria = {
			...criteria,
			...(typeof options.personalizationScorer === "function"
				? { _personalizationScore: options.personalizationScorer }
				: {}),
		};

		const scored = availableCandidates.map((doc) =>
			this.scoreListing(doc, scoringCriteria, options.weights),
		);

		scored.sort((a, b) => {
			if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
			if (b.listing.avgRating !== a.listing.avgRating) return b.listing.avgRating - a.listing.avgRating;
			if (b.listing.reviewsCount !== a.listing.reviewsCount) return b.listing.reviewsCount - a.listing.reviewsCount;
			return a.listing.price - b.listing.price;
		});

		const totalItems = scored.length;
		const totalPages = Math.max(1, Math.ceil(totalItems / pagination.limit));
		const currentPage = Math.min(pagination.page, totalPages);
		const startIdx = (currentPage - 1) * pagination.limit;
		const paginatedResults = scored.slice(startIdx, startIdx + pagination.limit);

		const emptyState = totalItems === 0 ? await this.buildEmptyState(criteria) : null;

		return {
			recommendations: paginatedResults,
			criteria,
			pagination: {
				currentPage,
				limit: pagination.limit,
				totalItems,
				totalPages,
				hasNextPage: currentPage < totalPages,
				hasPrevPage: currentPage > 1,
				nextPage: currentPage < totalPages ? currentPage + 1 : null,
				prevPage: currentPage > 1 ? currentPage - 1 : null,
			},
			emptyState,
			engineMeta: {
				...aiMeta,
				candidatePoolSize: rawCandidates.length,
				availablePoolSize: availableCandidates.length,
				sourceOfTruth: "mongodb",
			},
		};
	}
}

module.exports = RecommendationService;
module.exports.DEFAULT_SCORE_WEIGHTS = DEFAULT_SCORE_WEIGHTS;

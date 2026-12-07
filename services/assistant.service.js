const crypto = require("crypto");
const mongoose = require("mongoose");
const Listing = require("../models/listing");
const GeminiService = require("./gemini.service");
const RecommendationService = require("./recommendation.service");

const STARTER_SUGGESTED_PROMPTS = [
	"Find affordable hotels in Manali.",
	"Recommend family-friendly properties.",
	"Find properties with swimming pools.",
	"Show stays within my budget.",
	"Find alternatives to this property.",
];

const PURPOSE_LABELS = {
	family: "Family trip",
	romantic: "Romantic getaway",
	business: "Business travel",
	workation: "Remote workation",
	adventure: "Adventure & nature",
	luxury: "Luxury stay",
	budget: "Affordable budget stay",
	solo: "Solo travel",
	group: "Group getaway",
	leisure: "Leisure break",
};

const MAX_STORED_MESSAGES = 20;
const MAX_CARDS_PER_TURN = 4;

function createEmptyCriteria() {
	return {
		destination: null,
		checkIn: null,
		checkOut: null,
		stayNights: null,
		guests: null,
		bedrooms: null,
		minBudget: null,
		maxBudget: null,
		propertyTypes: [],
		categories: [],
		preferredAmenities: [],
		strictAmenities: false,
		minRating: null,
		preferHighRating: false,
		travelPurpose: null,
		keywords: [],
		excludedListingIds: [],
	};
}

function createWelcomeMessage() {
	return {
		id: `msg_${crypto.randomBytes(6).toString("hex")}`,
		role: "assistant",
		text: "Hi! I'm your Manzenia AI Travel Assistant. Tell me where you want to travel, your group size, nightly budget, dates, or must-have amenities — and I'll match you with verified Manzenia stays.",
		timestamp: new Date().toISOString(),
		followUpQuestions: [
			"Which destination are you planning to visit?",
			"How many guests and what nightly budget (in ₹) work best for you?",
		],
		criteriaChips: [],
		recommendations: [],
		emptyState: null,
		engineMeta: {
			source: "welcome",
			usedGemini: false,
			fallbackUsed: false,
			model: null,
		},
	};
}

function createConversation(referenceListing = null) {
	return {
		conversationId: crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(12).toString("hex"),
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		criteria: createEmptyCriteria(),
		referenceListing: referenceListing || null,
		lastRecommendedListings: [],
		messages: [createWelcomeMessage()],
	};
}

function ensureConversation(sessionState) {
	if (
		!sessionState ||
		typeof sessionState !== "object" ||
		!sessionState.criteria ||
		!Array.isArray(sessionState.messages)
	) {
		return createConversation();
	}

	const normalizedCriteria = {
		...createEmptyCriteria(),
		...sessionState.criteria,
		propertyTypes: Array.isArray(sessionState.criteria.propertyTypes)
			? sessionState.criteria.propertyTypes
			: [],
		categories: Array.isArray(sessionState.criteria.categories)
			? sessionState.criteria.categories
			: [],
		preferredAmenities: Array.isArray(sessionState.criteria.preferredAmenities)
			? sessionState.criteria.preferredAmenities
			: [],
		keywords: Array.isArray(sessionState.criteria.keywords)
			? sessionState.criteria.keywords
			: [],
		excludedListingIds: Array.isArray(sessionState.criteria.excludedListingIds)
			? sessionState.criteria.excludedListingIds
			: [],
	};

	return {
		conversationId: sessionState.conversationId || createConversation().conversationId,
		createdAt: sessionState.createdAt || new Date().toISOString(),
		updatedAt: sessionState.updatedAt || new Date().toISOString(),
		criteria: normalizedCriteria,
		referenceListing: sessionState.referenceListing || null,
		lastRecommendedListings: Array.isArray(sessionState.lastRecommendedListings)
			? sessionState.lastRecommendedListings
			: [],
		messages:
			sessionState.messages.length > 0
				? sessionState.messages.slice(-MAX_STORED_MESSAGES)
				: [createWelcomeMessage()],
	};
}

function extractStayNights(text) {
	if (!text || typeof text !== "string") return null;
	const wordToNum = {
		one: 1,
		two: 2,
		three: 3,
		four: 4,
		five: 5,
		six: 6,
		seven: 7,
		eight: 8,
		nine: 9,
		ten: 10,
		fourteen: 14,
	};
	let normalized = text.toLowerCase();
	for (const [w, n] of Object.entries(wordToNum)) {
		normalized = normalized.replace(new RegExp(`\\b${w}\\b`, "g"), String(n));
	}
	const match = normalized.match(/\b(\d{1,2})\s*(?:days?|nights?)\b/i);
	if (match) {
		const num = parseInt(match[1], 10);
		if (num >= 1 && num <= 90) return num;
	}
	return null;
}

function serializeCompactRecommendations(recs = []) {
	return recs.slice(0, MAX_CARDS_PER_TURN).map((rec) => {
		const l = rec.listing || {};
		return {
			_id: String(l._id),
			title: l.title || "Manzenia Stay",
			location: l.location || "",
			country: l.country || "",
			price: Number(l.price || 0),
			propertyType: l.propertyType || "Villa",
			category: l.category || "General",
			guests: Number(l.guests || 2),
			bedrooms: Number(l.bedrooms || 1),
			amenities: Array.isArray(l.amenities) ? l.amenities.slice(0, 6) : [],
			avgRating: Number(l.avgRating || 0),
			reviewsCount: Number(l.reviewsCount || 0),
			image: {
				url: l.image && l.image.url ? l.image.url : "/images/listing-placeholder.jpg",
			},
			matchScore: rec.matchScore,
			matchedCriteria: Array.isArray(rec.matchedCriteria) ? rec.matchedCriteria.slice(0, 4) : [],
			explanation: rec.explanation || "",
		};
	});
}

function formatCriteriaChips(criteria = {}) {
	const chips = [];
	if (criteria.destination) {
		chips.push({ key: "destination", label: "Destination", value: criteria.destination });
	}
	if (criteria.checkIn && criteria.checkOut) {
		chips.push({
			key: "dates",
			label: "Dates",
			value: `${criteria.checkIn} to ${criteria.checkOut}`,
		});
	} else if (criteria.stayNights) {
		chips.push({
			key: "stayNights",
			label: "Duration",
			value: `${criteria.stayNights} day${criteria.stayNights > 1 ? "s" : ""}`,
		});
	}
	if (criteria.guests) {
		chips.push({
			key: "guests",
			label: "Guests",
			value: `${criteria.guests} guest${criteria.guests > 1 ? "s" : ""}`,
		});
	}
	if (criteria.bedrooms) {
		chips.push({
			key: "bedrooms",
			label: "Rooms",
			value: `${criteria.bedrooms}+ room${criteria.bedrooms > 1 ? "s" : ""}`,
		});
	}
	if (criteria.minBudget !== null || criteria.maxBudget !== null) {
		const minStr =
			criteria.minBudget !== null ? `₹${Number(criteria.minBudget).toLocaleString("en-IN")}` : "₹0";
		const maxStr =
			criteria.maxBudget !== null ? `₹${Number(criteria.maxBudget).toLocaleString("en-IN")}` : "Any";
		chips.push({ key: "budget", label: "Budget", value: `${minStr} - ${maxStr}/night` });
	}
	if (Array.isArray(criteria.propertyTypes) && criteria.propertyTypes.length > 0) {
		chips.push({
			key: "propertyTypes",
			label: "Type",
			value: criteria.propertyTypes.join(", "),
		});
	}
	if (Array.isArray(criteria.preferredAmenities) && criteria.preferredAmenities.length > 0) {
		for (const am of criteria.preferredAmenities) {
			chips.push({ key: `amenity:${am}`, label: "Amenity", value: am });
		}
	}
	if (criteria.preferHighRating || criteria.minRating) {
		chips.push({
			key: "minRating",
			label: "Rating",
			value: criteria.minRating ? `${criteria.minRating}+ stars` : "Top reviewed",
		});
	}
	if (criteria.travelPurpose) {
		chips.push({
			key: "travelPurpose",
			label: "Trip",
			value: PURPOSE_LABELS[criteria.travelPurpose] || criteria.travelPurpose,
		});
	}
	return chips;
}

class AssistantService {
	static get STARTER_PROMPTS() {
		return [...STARTER_SUGGESTED_PROMPTS];
	}

	/**
	 * Deterministic rule-based delta parser for conversational turns.
	 * Works reliably offline or whenever Gemini is unavailable.
	 */
	static parseConversationTurnRuleBased(message = "", prevCriteria = {}, context = {}) {
		const text = typeof message === "string" ? message.trim() : "";
		const lower = text.toLowerCase();

		// 1. Reset / Start over detection
		if (
			/\b(start\s+over|restart(?:\s+(?:chat|conversation))?|reset\s+(?:all|chat|filters|search|preferences)|clear\s+(?:all|everything|filters)|new\s+search)\b/i.test(
				lower,
			)
		) {
			return {
				intent: "reset",
				resetCriteria: true,
				clearFields: [],
				destination: null,
				keywords: [],
				checkIn: null,
				checkOut: null,
				stayNights: null,
				guests: null,
				bedrooms: null,
				minBudget: null,
				maxBudget: null,
				propertyTypes: [],
				categories: [],
				amenities: [],
				removedAmenities: [],
				minRating: null,
				preferHighRating: false,
				travelPurpose: null,
				referencePropertyName: null,
				missingInfoQuestions: [],
				assistantMessage: "I've cleared your previous preferences so we can start fresh.",
			};
		}

		// 2. Pure greeting / gratitude without constraints
		if (
			/^(?:hi+|hello+|hey+|good\s+(?:morning|afternoon|evening)|thanks?(?:\s+you)?|help|who\s+are\s+you)[!.,?\s]*$/i.test(
				lower,
			)
		) {
			return {
				intent: "greeting",
				resetCriteria: false,
				clearFields: [],
				destination: null,
				keywords: [],
				checkIn: null,
				checkOut: null,
				stayNights: null,
				guests: null,
				bedrooms: null,
				minBudget: null,
				maxBudget: null,
				propertyTypes: [],
				categories: [],
				amenities: [],
				removedAmenities: [],
				minRating: null,
				preferHighRating: false,
				travelPurpose: null,
				referencePropertyName: null,
				missingInfoQuestions: [
					"Where would you like to travel?",
					"What is your ideal nightly budget (in ₹)?",
				],
				assistantMessage:
					"Hello! Tell me your destination, budget, group size, or preferred amenities and I'll find verified Manzenia properties for you.",
			};
		}

		// 3. Explicit field removals & amenity exclusions
		const clearFields = [];
		const removedAmenities = [];
		if (/\b(?:any|remove|clear|drop|no|forget|skip)\s+(?:destination|city|place|location)\b/i.test(lower)) {
			clearFields.push("destination");
		}
		if (/\b(?:any|remove|clear|drop|no|without)\s+(?:budget|price(?:\s+limit)?)\b/i.test(lower)) {
			clearFields.push("budget");
		}
		if (/\b(?:remove|clear|drop|no|flexible)\s+dates?\b/i.test(lower)) {
			clearFields.push("dates");
		}
		if (/\b(?:any|remove|clear|drop)\s+(?:property\s*)?types?\b/i.test(lower)) {
			clearFields.push("propertyTypes");
		}
		if (/\b(?:any|remove|clear|drop|no)\s+(?:guests?|group\s*size)\b/i.test(lower)) {
			clearFields.push("guests");
		}
		if (/\b(?:any|remove|clear|drop|no)\s+(?:rooms?|bedrooms?)\b/i.test(lower)) {
			clearFields.push("bedrooms");
		}
		if (/\b(?:any|remove|clear|drop|no)\s+(?:rating|stars|reviews?)\b/i.test(lower)) {
			clearFields.push("minRating");
		}
		if (/\b(?:any|remove|clear|drop|no)\s+(?:trip|travel\s*purpose|purpose)\b/i.test(lower)) {
			clearFields.push("travelPurpose");
		}
		if (/\b(?:remove|clear|no)\s+all\s+amenities\b/i.test(lower)) {
			clearFields.push("amenities");
		}

		const amenityRemovalPatterns = [
			{ canonical: "Wifi", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?(?:wi-?fi|internet)\b/i },
			{ canonical: "Pool", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?(?:swimming\s+)?pool\b/i },
			{ canonical: "Air Conditioning", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?(?:a\/?c|air\s+conditioning)\b/i },
			{ canonical: "Free Parking", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?(?:free\s+)?parking\b/i },
			{ canonical: "Kitchen", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?kitchen\b/i },
			{ canonical: "TV", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?tv\b/i },
			{ canonical: "Hot Tub", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?(?:hot\s*tub|jacuzzi)\b/i },
			{ canonical: "Dedicated Workspace", rx: /\b(?:remove|without|no|exclude|drop)\s+(?:the\s+)?workspace\b/i },
		];
		for (const item of amenityRemovalPatterns) {
			if (item.rx.test(text)) {
				removedAmenities.push(item.canonical);
			}
		}

		// Strip removal clauses before running positive NLP parser so "without pool" doesn't add "Pool"
		let cleanedForPositiveParse = text;
		for (const item of amenityRemovalPatterns) {
			cleanedForPositiveParse = cleanedForPositiveParse.replace(item.rx, " ");
		}

		const parsed = RecommendationService.parseNaturalLanguageRuleBased(cleanedForPositiveParse);
		const stayNights = extractStayNights(text);

		// Handle relative budget modifications when numeric budget wasn't explicitly specified
		if (parsed.maxBudget === null && parsed.minBudget === null) {
			if (/\b(cheaper|lower\s+(?:the\s+)?(?:budget|price)|less\s+expensive|more\s+affordable)\b/i.test(lower)) {
				if (prevCriteria && prevCriteria.maxBudget) {
					parsed.maxBudget = Math.max(1000, Math.round(prevCriteria.maxBudget * 0.8));
				} else if (
					Array.isArray(context.shownListings) &&
					context.shownListings.length > 0 &&
					context.shownListings[0].price > 0
				) {
					parsed.maxBudget = Math.max(1000, Math.round(context.shownListings[0].price * 0.85));
				} else {
					parsed.travelPurpose = parsed.travelPurpose || "budget";
				}
			} else if (/\b(higher\s+(?:the\s+)?budget|increase\s+(?:the\s+)?budget)\b/i.test(lower)) {
				if (prevCriteria && prevCriteria.maxBudget) {
					parsed.maxBudget = Math.round(prevCriteria.maxBudget * 1.4);
				}
			}
		}

		// Filter out amenities that were just explicitly removed
		const filteredAmenities = parsed.amenities.filter((am) => !removedAmenities.includes(am));

		// 4. Alternatives intent detection
		let intent = "search";
		let referencePropertyName = null;
		const isAlternativesRequest =
			Boolean(context.referenceListingId) ||
			/\b(alternative(?:s)?|similar|instead\s+of|like\s+this\s+(?:property|stay|place|listing)|other\s+options)\b/i.test(
				lower,
			);

		if (isAlternativesRequest) {
			intent = "alternatives";
			if (Array.isArray(context.shownListings) && context.shownListings.length > 0) {
				if (/\b(second|2nd|#2)\b/i.test(lower) && context.shownListings[1]) {
					referencePropertyName = context.shownListings[1].title;
				} else if (/\b(third|3rd|#3)\b/i.test(lower) && context.shownListings[2]) {
					referencePropertyName = context.shownListings[2].title;
				} else {
					for (const shown of context.shownListings) {
						if (shown.title && lower.includes(shown.title.toLowerCase())) {
							referencePropertyName = shown.title;
							break;
						}
					}
				}
			}
		} else if (clearFields.length > 0 || removedAmenities.length > 0) {
			intent = "remove_filter";
		} else if (
			prevCriteria &&
			(prevCriteria.destination || prevCriteria.maxBudget || prevCriteria.guests || prevCriteria.preferredAmenities?.length) &&
			/\b(actually|change|update|modify|make\s+it|instead|switch|increase|decrease|lower|add|also|with|only)\b/i.test(
				lower,
			)
		) {
			intent = "modify";
		}

		return {
			intent,
			resetCriteria: false,
			clearFields,
			destination: parsed.destination,
			keywords: parsed.keywords || [],
			checkIn: parsed.checkIn,
			checkOut: parsed.checkOut,
			stayNights,
			guests: parsed.guests,
			bedrooms: parsed.bedrooms,
			minBudget: parsed.minBudget,
			maxBudget: parsed.maxBudget,
			propertyTypes: parsed.propertyTypes || [],
			categories: parsed.categories || [],
			amenities: filteredAmenities,
			removedAmenities,
			minRating: parsed.minRating,
			preferHighRating: Boolean(parsed.preferHighRating),
			travelPurpose: parsed.travelPurpose,
			referencePropertyName,
			missingInfoQuestions: [],
			assistantMessage: "",
		};
	}

	/**
	 * Merge a parsed conversation delta cleanly onto accumulated conversation criteria.
	 */
	static mergeCriteria(prevCriteria = {}, delta = {}) {
		if (delta.resetCriteria || delta.intent === "reset") {
			return createEmptyCriteria();
		}

		const next = {
			...createEmptyCriteria(),
			...prevCriteria,
			propertyTypes: Array.isArray(prevCriteria.propertyTypes)
				? [...prevCriteria.propertyTypes]
				: [],
			categories: Array.isArray(prevCriteria.categories)
				? [...prevCriteria.categories]
				: [],
			preferredAmenities: Array.isArray(prevCriteria.preferredAmenities)
				? [...prevCriteria.preferredAmenities]
				: [],
			keywords: Array.isArray(prevCriteria.keywords) ? [...prevCriteria.keywords] : [],
			excludedListingIds: Array.isArray(prevCriteria.excludedListingIds)
				? [...prevCriteria.excludedListingIds]
				: [],
		};

		const clears = new Set(Array.isArray(delta.clearFields) ? delta.clearFields : []);
		if (clears.has("destination")) next.destination = null;
		if (clears.has("dates") || clears.has("checkIn")) {
			next.checkIn = null;
			next.checkOut = null;
		}
		if (clears.has("checkOut")) next.checkOut = null;
		if (clears.has("stayNights")) next.stayNights = null;
		if (clears.has("guests")) next.guests = null;
		if (clears.has("bedrooms")) next.bedrooms = null;
		if (clears.has("budget") || clears.has("minBudget")) next.minBudget = null;
		if (clears.has("budget") || clears.has("maxBudget")) next.maxBudget = null;
		if (clears.has("propertyTypes") || clears.has("propertyType")) next.propertyTypes = [];
		if (clears.has("categories")) next.categories = [];
		if (clears.has("amenities")) next.preferredAmenities = [];
		if (clears.has("minRating")) {
			next.minRating = null;
			next.preferHighRating = false;
		}
		if (clears.has("travelPurpose")) next.travelPurpose = null;
		if (clears.has("keywords")) next.keywords = [];

		if (delta.destination) next.destination = delta.destination;
		if (delta.checkIn && delta.checkOut && delta.checkOut > delta.checkIn) {
			next.checkIn = delta.checkIn;
			next.checkOut = delta.checkOut;
		}
		if (delta.stayNights !== null && delta.stayNights !== undefined) {
			next.stayNights = delta.stayNights;
		}
		if (delta.guests !== null && delta.guests !== undefined) {
			next.guests = delta.guests;
		}
		if (delta.bedrooms !== null && delta.bedrooms !== undefined) {
			next.bedrooms = delta.bedrooms;
		}

		if (delta.minBudget !== null && delta.minBudget !== undefined) {
			next.minBudget = delta.minBudget;
			if (next.maxBudget !== null && next.minBudget > next.maxBudget) {
				next.maxBudget = null;
			}
		}
		if (delta.maxBudget !== null && delta.maxBudget !== undefined) {
			next.maxBudget = delta.maxBudget;
			if (next.minBudget !== null && next.maxBudget < next.minBudget) {
				next.minBudget = null;
			}
		}

		if (Array.isArray(delta.propertyTypes) && delta.propertyTypes.length > 0) {
			next.propertyTypes = Array.from(new Set(delta.propertyTypes));
		}
		if (Array.isArray(delta.categories) && delta.categories.length > 0) {
			next.categories = Array.from(new Set(delta.categories));
		}

		const removedAmenitySet = new Set(
			Array.isArray(delta.removedAmenities)
				? delta.removedAmenities.map((a) => a.toLowerCase())
				: [],
		);
		const combinedAmenities = new Set(
			[...next.preferredAmenities, ...(Array.isArray(delta.amenities) ? delta.amenities : [])].filter(
				(am) => !removedAmenitySet.has(am.toLowerCase()),
			),
		);
		next.preferredAmenities = Array.from(combinedAmenities);

		if (delta.minRating !== null && delta.minRating !== undefined) {
			next.minRating = delta.minRating;
			if (delta.minRating >= 4) next.preferHighRating = true;
		}
		if (delta.preferHighRating) {
			next.preferHighRating = true;
		}
		if (delta.travelPurpose) {
			next.travelPurpose = delta.travelPurpose;
		}

		if (Array.isArray(delta.keywords) && delta.keywords.length > 0) {
			next.keywords = Array.from(new Set([...next.keywords, ...delta.keywords])).slice(0, 10);
		}

		return next;
	}

	/**
	 * Identify helpful missing criteria questions without re-asking already answered fields.
	 */
	static buildFollowUpQuestions(criteria = {}, delta = {}, options = {}) {
		const aiQuestions = Array.isArray(delta.missingInfoQuestions) ? delta.missingInfoQuestions : [];
		const filteredAi = aiQuestions.filter((q) => {
			const ql = q.toLowerCase();
			if (criteria.destination && /\b(where|destination|city|location|place)\b/.test(ql)) return false;
			if (criteria.guests && /\b(how many guests|people|travelers|group size)\b/.test(ql)) return false;
			if ((criteria.maxBudget !== null || criteria.minBudget !== null) && /\b(budget|price range|spend)\b/.test(ql)) {
				return false;
			}
			if (criteria.checkIn && criteria.checkOut && /\b(dates|check-?in|check-?out|when)\b/.test(ql)) {
				return false;
			}
			return true;
		});

		const questions = [...filteredAi];

		if (options.needsBudgetClarification) {
			questions.unshift("What nightly budget range (in ₹) would you like me to filter by?");
		}

		if (!criteria.destination && questions.length < 2) {
			questions.push("Which destination city or region would you like to stay in?");
		}

		if ((!criteria.checkIn || !criteria.checkOut) && questions.length < 2) {
			if (criteria.stayNights) {
				questions.push(
					`Do you have exact check-in and check-out dates for your ${criteria.stayNights}-day trip so I can verify availability?`,
				);
			} else {
				questions.push("Do you have travel dates in mind so I can check live availability?");
			}
		}

		if (criteria.maxBudget === null && criteria.minBudget === null && questions.length < 2) {
			questions.push("What maximum nightly budget (in ₹) works best for your stay?");
		}

		if (!criteria.guests && questions.length < 2) {
			questions.push("How many guests will be staying?");
		}

		return Array.from(new Set(questions)).slice(0, 2);
	}

	/**
	 * Resolve a genuine reference Listing from MongoDB for "alternatives to this property" requests.
	 */
	static async resolveReferenceListing({ referenceListingId, delta, conversation }) {
		if (referenceListingId && mongoose.Types.ObjectId.isValid(referenceListingId)) {
			const doc = await Listing.findOne({ _id: referenceListingId, status: "published" }).lean();
			if (doc) return doc;
		}

		if (delta.referencePropertyName) {
			const match = (conversation.lastRecommendedListings || []).find(
				(l) => l.title && l.title.toLowerCase() === delta.referencePropertyName.toLowerCase(),
			);
			if (match && mongoose.Types.ObjectId.isValid(match._id)) {
				const doc = await Listing.findOne({ _id: match._id, status: "published" }).lean();
				if (doc) return doc;
			}
		}

		if (conversation.referenceListing && mongoose.Types.ObjectId.isValid(conversation.referenceListing._id)) {
			const doc = await Listing.findOne({
				_id: conversation.referenceListing._id,
				status: "published",
			}).lean();
			if (doc) return doc;
		}

		const firstShown = (conversation.lastRecommendedListings || [])[0];
		if (firstShown && mongoose.Types.ObjectId.isValid(firstShown._id)) {
			const doc = await Listing.findOne({ _id: firstShown._id, status: "published" }).lean();
			if (doc) return doc;
		}

		return null;
	}

	static hasAnySearchSignal(criteria = {}) {
		return Boolean(
			criteria.destination ||
				criteria.checkIn ||
				criteria.checkOut ||
				criteria.guests ||
				criteria.bedrooms ||
				criteria.minBudget !== null ||
				criteria.maxBudget !== null ||
				(criteria.propertyTypes && criteria.propertyTypes.length > 0) ||
				(criteria.categories && criteria.categories.length > 0) ||
				(criteria.preferredAmenities && criteria.preferredAmenities.length > 0) ||
				criteria.minRating !== null ||
				criteria.preferHighRating ||
				criteria.travelPurpose ||
				(criteria.keywords && criteria.keywords.length > 0),
		);
	}

	/**
	 * Compose grounded conversational response using only verified MongoDB counts, attributes, and preferences.
	 */
	static composeGroundedReply({
		criteria,
		delta,
		recommendations,
		emptyState,
		referenceListing,
		followUpQuestions,
		needsBudgetClarification,
		needsReferenceClarification,
	}) {
		if (delta.intent === "reset") {
			return "I've restarted our conversation and cleared your previous preferences. Where would you like to stay next?";
		}

		if (delta.intent === "greeting") {
			return (
				delta.assistantMessage ||
				"Hello! Tell me your destination, nightly budget, group size, or preferred amenities and I'll recommend verified Manzenia stays."
			);
		}

		if (needsReferenceClarification) {
			return "Please pick any property card's 'Find Alternatives' button or tell me which destination, style, or budget you'd like alternatives for.";
		}

		if (needsBudgetClarification) {
			return "I'd love to filter stays strictly within your budget! I don't have your nightly budget yet — tell me a target amount (for example, 'under ₹5,000 per night') and optionally a city.";
		}

		if (delta.intent === "alternatives" && referenceListing) {
			if (recommendations.length > 0) {
				const prices = recommendations.map((r) => r.listing.price).filter((p) => p > 0);
				const minP = Math.min(...prices);
				const maxP = Math.max(...prices);
				return `Here ${recommendations.length === 1 ? "is" : "are"} ${recommendations.length} verified alternative${recommendations.length === 1 ? "" : "s"} to "${referenceListing.title}"${referenceListing.location ? ` near ${referenceListing.location}` : ""}, ranging from ₹${minP.toLocaleString("en-IN")} to ₹${maxP.toLocaleString("en-IN")}/night.`;
			}
			return `I searched for verified alternatives to "${referenceListing.title}", but no other listings matched all current constraints. Try widening your budget or clearing a filter.`;
		}

		if (recommendations.length === 0) {
			const tip =
				emptyState && Array.isArray(emptyState.suggestions) && emptyState.suggestions[0]
					? ` ${emptyState.suggestions[0]}`
					: " Try broadening your destination, budget, or dates.";
			return `I couldn't find any verified Manzenia stays matching every active preference right now.${tip}`;
		}

		const summaryBits = [];
		if (criteria.destination) summaryBits.push(`in ${criteria.destination}`);
		if (criteria.guests) summaryBits.push(`for ${criteria.guests}+ guests`);
		if (criteria.maxBudget !== null) {
			summaryBits.push(`within ₹${Number(criteria.maxBudget).toLocaleString("en-IN")}/night`);
		}
		if (criteria.propertyTypes && criteria.propertyTypes.length > 0) {
			summaryBits.push(criteria.propertyTypes.join("/"));
		}
		if (criteria.preferredAmenities && criteria.preferredAmenities.length > 0) {
			summaryBits.push(`with ${criteria.preferredAmenities.join(", ")}`);
		}

		const prices = recommendations.map((r) => r.listing.price).filter((p) => p > 0);
		const priceSpan =
			prices.length > 0
				? ` Priced from ₹${Math.min(...prices).toLocaleString("en-IN")} to ₹${Math.max(...prices).toLocaleString("en-IN")}/night.`
				: "";

		const prefix =
			summaryBits.length > 0
				? `I found ${recommendations.length} verified Manzenia stay${recommendations.length === 1 ? "" : "s"} ${summaryBits.join(" ")}.`
				: `Here ${recommendations.length === 1 ? "is" : "are"} the top ${recommendations.length} verified Manzenia stay${recommendations.length === 1 ? "" : "s"} right now.`;

		const followUpSuffix =
			followUpQuestions && followUpQuestions[0] ? ` ${followUpQuestions[0]}` : "";

		return `${prefix}${priceSpan}${followUpSuffix}`.trim();
	}

	/**
	 * Process a conversational user message end-to-end, updating session context
	 * and grounding recommendations strictly against MongoDB.
	 */
	static async handleMessage(
		sessionState,
		{
			message = "",
			referenceListingId = null,
			userKey = null,
			useGemini = true,
			limit = 4,
			personalizationScorer = null,
		} = {},
	) {
		const conversation = ensureConversation(sessionState);
		const trimmedMsg = typeof message === "string" ? message.trim() : "";

		if (!trimmedMsg && referenceListingId) {
			// Direct click from "Find Alternatives" UI action
			return this.handleAlternativesShortcut(conversation, referenceListingId, limit);
		}

		// Append user turn
		const userTurn = {
			id: `msg_${crypto.randomBytes(6).toString("hex")}`,
			role: "user",
			text: trimmedMsg,
			timestamp: new Date().toISOString(),
		};

		let delta = null;
		let aiStatus = {
			usedGemini: false,
			fallbackUsed: false,
			reason: null,
			model: null,
		};

		// Deterministic fast-check for explicit reset so user can reset even if quota exhausted
		const ruleCheck = this.parseConversationTurnRuleBased(trimmedMsg, conversation.criteria, {
			shownListings: conversation.lastRecommendedListings,
			referenceListingId,
		});

		if (ruleCheck.intent === "reset") {
			delta = ruleCheck;
			aiStatus.source = "rule_based_control";
		} else if (useGemini && GeminiService.isAvailable()) {
			const geminiRes = await GeminiService.extractConversationTurn(
				trimmedMsg,
				{
					currentCriteria: conversation.criteria,
					history: conversation.messages.slice(-6),
					shownListings: conversation.lastRecommendedListings,
				},
				{ userKey },
			);

			if (geminiRes && geminiRes.ok && geminiRes.data) {
				delta = {
					...geminiRes.data,
					// Preserve deterministic removal/stayNights/alternatives detection if Gemini missed subtle phrasing
					clearFields: Array.from(
						new Set([...(geminiRes.data.clearFields || []), ...(ruleCheck.clearFields || [])]),
					),
					removedAmenities: Array.from(
						new Set([
							...(geminiRes.data.removedAmenities || []),
							...(ruleCheck.removedAmenities || []),
						]),
					),
					stayNights: geminiRes.data.stayNights ?? ruleCheck.stayNights,
					referencePropertyName:
						geminiRes.data.referencePropertyName || ruleCheck.referencePropertyName,
					intent:
						geminiRes.data.intent === "search" && ruleCheck.intent === "alternatives"
							? "alternatives"
							: geminiRes.data.intent,
				};
				aiStatus = {
					source: "gemini",
					usedGemini: true,
					fallbackUsed: false,
					reason: null,
					model: geminiRes.model,
					latencyMs: geminiRes.latencyMs,
				};
			} else {
				delta = ruleCheck;
				aiStatus = {
					source: "rule_based_fallback",
					usedGemini: false,
					fallbackUsed: true,
					reason: (geminiRes && geminiRes.code) || "GEMINI_ERROR",
					model: (geminiRes && geminiRes.model) || null,
				};
			}
		} else {
			delta = ruleCheck;
			aiStatus = {
				source: "rule_based_fallback",
				usedGemini: false,
				fallbackUsed: true,
				reason: !useGemini
					? "GEMINI_BYPASSED"
					: !GeminiService.isEnabled()
						? "AI_DISABLED"
						: !GeminiService.isConfigured()
							? "AI_NOT_CONFIGURED"
							: "QUOTA_COOLDOWN",
				model: null,
			};
		}

		// Check special conversational flows
		let nextCriteria = this.mergeCriteria(conversation.criteria, delta);
		let resolvedReference = conversation.referenceListing || null;
		let excludeListingIds = [...(nextCriteria.excludedListingIds || [])];
		let needsBudgetClarification = false;
		let needsReferenceClarification = false;

		if (delta.intent === "reset") {
			conversation.criteria = createEmptyCriteria();
			conversation.referenceListing = null;
			conversation.lastRecommendedListings = [];
			conversation.messages = [userTurn];

			const resetReply = this.composeGroundedReply({
				criteria: conversation.criteria,
				delta,
				recommendations: [],
				emptyState: null,
			});
			const assistantTurn = {
				id: `msg_${crypto.randomBytes(6).toString("hex")}`,
				role: "assistant",
				text: resetReply,
				timestamp: new Date().toISOString(),
				followUpQuestions: [
					"Which destination would you like to explore?",
					"What nightly budget and group size do you have in mind?",
				],
				criteriaChips: [],
				recommendations: [],
				emptyState: null,
				engineMeta: { ...aiStatus, sourceOfTruth: "mongodb" },
			};
			conversation.messages.push(assistantTurn);
			conversation.updatedAt = assistantTurn.timestamp;

			return {
				reply: assistantTurn.text,
				message: assistantTurn,
				messages: conversation.messages,
				criteria: conversation.criteria,
				criteriaChips: [],
				followUpQuestions: assistantTurn.followUpQuestions,
				suggestedPrompts: this.STARTER_PROMPTS,
				recommendations: [],
				pagination: { currentPage: 1, limit, totalItems: 0, totalPages: 1 },
				emptyState: null,
				engineMeta: assistantTurn.engineMeta,
				conversationId: conversation.conversationId,
				sessionState: conversation,
			};
		}

		if (delta.intent === "alternatives") {
			const refDoc = await this.resolveReferenceListing({
				referenceListingId,
				delta,
				conversation,
			});
			if (!refDoc) {
				needsReferenceClarification = true;
			} else {
				resolvedReference = {
					_id: String(refDoc._id),
					title: refDoc.title,
					location: refDoc.location,
					price: refDoc.price,
					propertyType: refDoc.propertyType,
				};
				excludeListingIds = Array.from(new Set([...excludeListingIds, String(refDoc._id)]));
				nextCriteria = {
					...nextCriteria,
					destination: nextCriteria.destination || refDoc.location || refDoc.country || null,
					maxBudget:
						nextCriteria.maxBudget !== null
							? nextCriteria.maxBudget
							: Math.max(1500, Math.round((refDoc.price || 5000) * 1.3)),
					propertyTypes:
						nextCriteria.propertyTypes && nextCriteria.propertyTypes.length > 0
							? nextCriteria.propertyTypes
							: [],
				};
			}
		}

		// Special case: "Show stays within my budget" asked before user has supplied ANY budget or search filter
		if (
			/\bwithin\s+(?:my|the)\s+budget\b/i.test(trimmedMsg) &&
			nextCriteria.maxBudget === null &&
			nextCriteria.minBudget === null
		) {
			needsBudgetClarification = true;
		}

		let recResult = {
			recommendations: [],
			criteria: nextCriteria,
			pagination: {
				currentPage: 1,
				limit,
				totalItems: 0,
				totalPages: 1,
				hasNextPage: false,
				hasPrevPage: false,
			},
			emptyState: null,
			engineMeta: { ...aiStatus, sourceOfTruth: "mongodb" },
		};

		const shouldQueryListings =
			delta.intent !== "greeting" &&
			!needsBudgetClarification &&
			!needsReferenceClarification;

		if (shouldQueryListings) {
			recResult = await RecommendationService.recommend(
				{
					destination: nextCriteria.destination,
					checkIn: nextCriteria.checkIn,
					checkOut: nextCriteria.checkOut,
					guests: nextCriteria.guests,
					bedrooms: nextCriteria.bedrooms,
					minBudget: nextCriteria.minBudget,
					maxBudget: nextCriteria.maxBudget,
					propertyTypes: nextCriteria.propertyTypes,
					categories: nextCriteria.categories,
					preferredAmenities: nextCriteria.preferredAmenities,
					strictAmenities: nextCriteria.strictAmenities,
					minRating: nextCriteria.minRating,
					preferHighRating: nextCriteria.preferHighRating,
					travelPurpose: nextCriteria.travelPurpose,
					keywords: nextCriteria.keywords,
					page: 1,
					limit,
				},
				{
					useGemini: false,
					excludeListingIds,
					...(typeof personalizationScorer === "function" ? { personalizationScorer } : {}),
				},
			);
			recResult.engineMeta = {
				...recResult.engineMeta,
				...aiStatus,
				sourceOfTruth: "mongodb",
			};
		}

		const compactCards = serializeCompactRecommendations(recResult.recommendations);
		const criteriaChips = formatCriteriaChips(nextCriteria);
		const followUpQuestions = this.buildFollowUpQuestions(
			nextCriteria,
			delta,
			{ needsBudgetClarification },
		);

		const replyText = this.composeGroundedReply({
			criteria: nextCriteria,
			delta,
			recommendations: recResult.recommendations,
			emptyState: recResult.emptyState,
			referenceListing: resolvedReference,
			followUpQuestions,
			needsBudgetClarification,
			needsReferenceClarification,
		});

		const assistantTurn = {
			id: `msg_${crypto.randomBytes(6).toString("hex")}`,
			role: "assistant",
			text: replyText,
			timestamp: new Date().toISOString(),
			followUpQuestions,
			criteriaChips,
			recommendations: compactCards,
			emptyState: recResult.emptyState,
			engineMeta: recResult.engineMeta,
		};

		conversation.criteria = nextCriteria;
		conversation.referenceListing = resolvedReference;
		if (compactCards.length > 0) {
			conversation.lastRecommendedListings = compactCards;
		}
		conversation.messages = [...conversation.messages, userTurn, assistantTurn].slice(
			-MAX_STORED_MESSAGES,
		);
		conversation.updatedAt = assistantTurn.timestamp;

		return {
			reply: assistantTurn.text,
			message: assistantTurn,
			messages: conversation.messages,
			criteria: conversation.criteria,
			criteriaChips,
			followUpQuestions,
			suggestedPrompts: this.STARTER_PROMPTS,
			recommendations: recResult.recommendations,
			pagination: recResult.pagination,
			emptyState: recResult.emptyState,
			engineMeta: recResult.engineMeta,
			conversationId: conversation.conversationId,
			sessionState: conversation,
		};
	}

	/**
	 * Direct helper when visitor opens /assistant?listingId=... or clicks "Find Alternatives" on a card.
	 */
	static async handleAlternativesShortcut(conversation, referenceListingId, limit = 4) {
		const refDoc = mongoose.Types.ObjectId.isValid(referenceListingId)
			? await Listing.findOne({ _id: referenceListingId, status: "published" }).lean()
			: null;

		if (!refDoc) {
			return this.handleMessage(conversation, {
				message: "Find alternatives to this property.",
				limit,
			});
		}

		const userTurn = {
			id: `msg_${crypto.randomBytes(6).toString("hex")}`,
			role: "user",
			text: `Find alternatives to ${refDoc.title}`,
			timestamp: new Date().toISOString(),
		};

		const prevGuests =
			conversation.criteria && conversation.criteria.guests ? conversation.criteria.guests : null;

		const nextCriteria = {
			...createEmptyCriteria(),
			destination: refDoc.location || refDoc.country || null,
			maxBudget: Math.max(2000, Math.round((refDoc.price || 5000) * 1.6)),
			guests: prevGuests,
			categories: refDoc.category && refDoc.category !== "General" ? [refDoc.category] : [],
			preferredAmenities: Array.isArray(refDoc.amenities) ? refDoc.amenities.slice(0, 3) : [],
			excludedListingIds: [String(refDoc._id)],
		};

		let recResult = await RecommendationService.recommend(
			{
				destination: nextCriteria.destination,
				maxBudget: nextCriteria.maxBudget,
				guests: nextCriteria.guests,
				categories: nextCriteria.categories,
				preferredAmenities: nextCriteria.preferredAmenities,
				page: 1,
				limit,
			},
			{
				useGemini: false,
				excludeListingIds: [refDoc._id],
			},
		);

		// If no alternative exists at that destination/budget, broaden destination to find comparable stays
		if (recResult.recommendations.length === 0 && nextCriteria.destination) {
			nextCriteria.destination = null;
			recResult = await RecommendationService.recommend(
				{
					maxBudget: nextCriteria.maxBudget,
					guests: nextCriteria.guests,
					categories: nextCriteria.categories,
					preferredAmenities: nextCriteria.preferredAmenities,
					page: 1,
					limit,
				},
				{
					useGemini: false,
					excludeListingIds: [refDoc._id],
				},
			);
		}

		const compactCards = serializeCompactRecommendations(recResult.recommendations);
		const criteriaChips = formatCriteriaChips(nextCriteria);
		const followUpQuestions = this.buildFollowUpQuestions(nextCriteria, {});
		const replyText = this.composeGroundedReply({
			criteria: nextCriteria,
			delta: { intent: "alternatives" },
			recommendations: recResult.recommendations,
			emptyState: recResult.emptyState,
			referenceListing: refDoc,
			followUpQuestions,
		});

		const assistantTurn = {
			id: `msg_${crypto.randomBytes(6).toString("hex")}`,
			role: "assistant",
			text: replyText,
			timestamp: new Date().toISOString(),
			followUpQuestions,
			criteriaChips,
			recommendations: compactCards,
			emptyState: recResult.emptyState,
			engineMeta: {
				...recResult.engineMeta,
				source: "alternatives_lookup",
				sourceOfTruth: "mongodb",
			},
		};

		conversation.criteria = nextCriteria;
		conversation.referenceListing = {
			_id: String(refDoc._id),
			title: refDoc.title,
			location: refDoc.location,
			price: refDoc.price,
			propertyType: refDoc.propertyType,
		};
		if (compactCards.length > 0) {
			conversation.lastRecommendedListings = compactCards;
		}
		conversation.messages = [...conversation.messages, userTurn, assistantTurn].slice(
			-MAX_STORED_MESSAGES,
		);
		conversation.updatedAt = assistantTurn.timestamp;

		return {
			reply: assistantTurn.text,
			message: assistantTurn,
			messages: conversation.messages,
			criteria: conversation.criteria,
			criteriaChips,
			followUpQuestions,
			suggestedPrompts: this.STARTER_PROMPTS,
			recommendations: recResult.recommendations,
			pagination: recResult.pagination,
			emptyState: recResult.emptyState,
			engineMeta: assistantTurn.engineMeta,
			conversationId: conversation.conversationId,
			sessionState: conversation,
		};
	}

	static resetConversation(referenceListing = null) {
		return createConversation(referenceListing);
	}
}

module.exports = AssistantService;
module.exports.createEmptyCriteria = createEmptyCriteria;
module.exports.createConversation = createConversation;
module.exports.ensureConversation = ensureConversation;
module.exports.formatCriteriaChips = formatCriteriaChips;

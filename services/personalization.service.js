const mongoose = require("mongoose");
const Listing = require("../models/listing");
const Booking = require("../models/booking");
const User = require("../models/user");
const RecommendationService = require("./recommendation.service");
const AppError = require("../utils/AppError");

const MAX_RECENT_VIEWS = 12;
const MAX_SAVED_WISHLIST = 24;
const MAX_SEARCH_HISTORY = 10;
const POPULAR_CACHE_TTL_MS = 5000;
const popularCache = new Map();

function toValidObjectIdStr(id) {
	if (!id) return null;
	const str = typeof id === "object" && id._id ? String(id._id) : String(id);
	return mongoose.Types.ObjectId.isValid(str) ? str : null;
}

function ensureSessionActivity(req) {
	if (!req || !req.session) {
		return {
			recentlyViewed: [],
			savedListings: [],
			searchHistory: [],
			savedPreferences: null,
		};
	}
	if (!req.session.aiActivity || typeof req.session.aiActivity !== "object") {
		req.session.aiActivity = {
			recentlyViewed: [],
			savedListings: [],
			searchHistory: [],
			savedPreferences: null,
		};
	}
	const act = req.session.aiActivity;
	if (!Array.isArray(act.recentlyViewed)) act.recentlyViewed = [];
	if (!Array.isArray(act.savedListings)) act.savedListings = [];
	if (!Array.isArray(act.searchHistory)) act.searchHistory = [];
	return act;
}

function addScoreWeight(map, key, weight) {
	if (!key || typeof key !== "string") return;
	const normalized = key.trim();
	if (!normalized || normalized.toLowerCase() === "all") return;
	map.set(normalized, (map.get(normalized) || 0) + weight);
}

function getTopWeightedKeys(map, limit = 4) {
	return Array.from(map.entries())
		.sort((a, b) => b[1] - a[1])
		.slice(0, limit)
		.map(([k]) => k);
}

function normalizePriceSimilarity(priceA, priceB) {
	const a = Number(priceA || 0);
	const b = Number(priceB || 0);
	if (a <= 0 || b <= 0) return 0.5;
	const maxVal = Math.max(a, b);
	const diffRatio = Math.abs(a - b) / maxVal;
	return Math.max(0, 1 - diffRatio);
}

class PersonalizationService {
	/**
	 * Enforce strict per-user authorization guard so callers can never read or override
	 * another user's activity via query/body userId spoofing.
	 */
	static assertCallerAuthorization(req) {
		const requestedId =
			(req.query && (req.query.userId || req.query.targetUserId)) ||
			(req.body && (req.body.userId || req.body.targetUserId)) ||
			null;

		if (requestedId !== null && requestedId !== undefined && String(requestedId).trim() !== "") {
			const viewerId = req.user && req.user._id ? String(req.user._id) : null;
			if (!viewerId || String(requestedId).trim() !== viewerId) {
				throw new AppError(
					403,
					"Access denied: cannot access or modify another user's personalization activity",
				);
			}
		}
	}

	/**
	 * Record a property view for the current visitor (authenticated User + Session).
	 * Keeps only bounded non-sensitive listing references.
	 */
	static async recordListingView(req, listing) {
		const listingId = toValidObjectIdStr(listing && (listing._id || listing));
		if (!listingId || !req) return;

		// 1. Update current visitor session
		const sessionAct = ensureSessionActivity(req);
		const nowIso = new Date().toISOString();
		sessionAct.recentlyViewed = [
			{ listing: listingId, viewedAt: nowIso },
			...sessionAct.recentlyViewed.filter((item) => String(item.listing) !== listingId),
		].slice(0, MAX_RECENT_VIEWS);

		// 2. Persist onto authenticated user profile safely
		if (req.user && req.user._id && mongoose.connection.readyState === 1) {
			const userDoc = await User.findById(req.user._id)
				.select("+aiActivity")
				.lean();
			if (!userDoc) return;

			const existing =
				userDoc.aiActivity && Array.isArray(userDoc.aiActivity.recentlyViewed)
					? userDoc.aiActivity.recentlyViewed
					: [];

			const updated = [
				{ listing: new mongoose.Types.ObjectId(listingId), viewedAt: new Date() },
				...existing.filter((item) => String(item.listing) !== listingId),
			].slice(0, MAX_RECENT_VIEWS);

			await User.findByIdAndUpdate(req.user._id, {
				$set: { "aiActivity.recentlyViewed": updated },
			});
		}
		this.invalidatePopularCache();
	}

	/**
	 * Record sanitized non-PII search criteria for recommendation affinity.
	 */
	static async recordSearchEvent(req, rawCriteria = {}) {
		if (!req || !rawCriteria || typeof rawCriteria !== "object") return;

		const destination =
			typeof rawCriteria.destination === "string"
				? rawCriteria.destination.trim().slice(0, 100)
				: typeof rawCriteria.q === "string"
					? rawCriteria.q.trim().slice(0, 100)
					: "";
		const category =
			typeof rawCriteria.category === "string" && rawCriteria.category !== "All"
				? rawCriteria.category.trim().slice(0, 60)
				: Array.isArray(rawCriteria.categories) && rawCriteria.categories[0]
					? String(rawCriteria.categories[0]).trim().slice(0, 60)
					: "";
		const propertyType =
			typeof rawCriteria.propertyType === "string" && rawCriteria.propertyType !== "All"
				? rawCriteria.propertyType.trim().slice(0, 40)
				: Array.isArray(rawCriteria.propertyTypes) && rawCriteria.propertyTypes[0]
					? String(rawCriteria.propertyTypes[0]).trim().slice(0, 40)
					: "";
		const toOptionalBudgetNum = (val) => {
			if (val === undefined || val === null || val === "") return null;
			const trimmed = typeof val === "string" ? val.trim() : val;
			if (trimmed === "") return null;
			const num = Number(trimmed);
			return Number.isFinite(num) && num >= 0 ? num : null;
		};
		const minBudget = toOptionalBudgetNum(rawCriteria.minBudget ?? rawCriteria.minPrice);
		const maxBudget = toOptionalBudgetNum(rawCriteria.maxBudget ?? rawCriteria.maxPrice);
		const amenitiesRaw = rawCriteria.preferredAmenities ?? rawCriteria.amenities;
		const amenities = Array.isArray(amenitiesRaw)
			? amenitiesRaw.map((a) => String(a).trim()).filter(Boolean).slice(0, 8)
			: typeof amenitiesRaw === "string" && amenitiesRaw.trim()
				? amenitiesRaw
						.split(",")
						.map((a) => a.trim())
						.filter(Boolean)
						.slice(0, 8)
				: [];
		const travelPurpose =
			typeof rawCriteria.travelPurpose === "string"
				? rawCriteria.travelPurpose.trim().slice(0, 40)
				: "";

		const hasSignal = Boolean(
			destination ||
				category ||
				propertyType ||
				minBudget !== null ||
				maxBudget !== null ||
				amenities.length > 0 ||
				travelPurpose,
		);
		if (!hasSignal) return;

		const entry = {
			destination,
			category,
			propertyType,
			minBudget,
			maxBudget,
			amenities,
			travelPurpose,
			searchedAt: new Date(),
		};

		const sessionAct = ensureSessionActivity(req);
		sessionAct.searchHistory = [
			{ ...entry, searchedAt: entry.searchedAt.toISOString() },
			...sessionAct.searchHistory,
		].slice(0, MAX_SEARCH_HISTORY);

		if (req.user && req.user._id && mongoose.connection.readyState === 1) {
			await User.findByIdAndUpdate(req.user._id, {
				$push: {
					"aiActivity.searchHistory": {
						$each: [entry],
						$position: 0,
						$slice: MAX_SEARCH_HISTORY,
					},
				},
			});
		}
	}

	/**
	 * Record previously selected structured/conversational preferences for the visitor.
	 */
	static async recordSelectedPreferences(req, criteria = {}) {
		if (!req || !criteria || typeof criteria !== "object") return;

		const prefs = {
			destination:
				typeof criteria.destination === "string" ? criteria.destination.trim().slice(0, 100) : "",
			propertyTypes: Array.isArray(criteria.propertyTypes)
				? criteria.propertyTypes.map((p) => String(p).trim()).filter(Boolean).slice(0, 6)
				: [],
			amenities: Array.isArray(criteria.preferredAmenities)
				? criteria.preferredAmenities.map((a) => String(a).trim()).filter(Boolean).slice(0, 8)
				: [],
			travelPurpose:
				typeof criteria.travelPurpose === "string" ? criteria.travelPurpose.trim().slice(0, 40) : "",
			minBudget:
				criteria.minBudget !== null && criteria.minBudget !== undefined
					? Number(criteria.minBudget)
					: null,
			maxBudget:
				criteria.maxBudget !== null && criteria.maxBudget !== undefined
					? Number(criteria.maxBudget)
					: null,
			updatedAt: new Date(),
		};

		const hasAny = Boolean(
			prefs.destination ||
				prefs.propertyTypes.length > 0 ||
				prefs.amenities.length > 0 ||
				prefs.travelPurpose ||
				prefs.minBudget !== null ||
				prefs.maxBudget !== null,
		);
		if (!hasAny) return;

		const sessionAct = ensureSessionActivity(req);
		sessionAct.savedPreferences = { ...prefs, updatedAt: prefs.updatedAt.toISOString() };

		if (req.user && req.user._id && mongoose.connection.readyState === 1) {
			await User.findByIdAndUpdate(req.user._id, {
				$set: { "aiActivity.savedPreferences": prefs },
			});
		}
	}

	/**
	 * Toggle or synchronize wishlist listing IDs for the current visitor/account.
	 */
	static async toggleWishlistListing(req, listingIdRaw, action = "toggle") {
		const listingId = toValidObjectIdStr(listingIdRaw);
		if (!listingId) {
			throw AppError.badRequest("Valid listing ID is required for wishlist action");
		}

		const exists = await Listing.exists({ _id: listingId, status: "published" });
		if (!exists) {
			throw AppError.notFound("Listing not found");
		}

		const sessionAct = ensureSessionActivity(req);
		const currentSet = new Set(
			(sessionAct.savedListings || []).map((id) => String(id)),
		);

		let saved = false;
		if (action === "add") {
			currentSet.add(listingId);
			saved = true;
		} else if (action === "remove") {
			currentSet.delete(listingId);
			saved = false;
		} else if (currentSet.has(listingId)) {
			currentSet.delete(listingId);
			saved = false;
		} else {
			currentSet.add(listingId);
			saved = true;
		}

		const nextSessionIds = Array.from(currentSet).slice(0, MAX_SAVED_WISHLIST);
		sessionAct.savedListings = nextSessionIds;

		let finalSavedIds = nextSessionIds;
		if (req.user && req.user._id && mongoose.connection.readyState === 1) {
			const userDoc = await User.findById(req.user._id)
				.select("+aiActivity")
				.lean();
			const dbSet = new Set(
				userDoc &&
					userDoc.aiActivity &&
					Array.isArray(userDoc.aiActivity.savedListings)
					? userDoc.aiActivity.savedListings.map((id) => String(id))
					: [],
			);
			if (action === "add") {
				dbSet.add(listingId);
				saved = true;
			} else if (action === "remove") {
				dbSet.delete(listingId);
				saved = false;
			} else if (dbSet.has(listingId)) {
				dbSet.delete(listingId);
				saved = false;
			} else {
				dbSet.add(listingId);
				saved = true;
			}
			finalSavedIds = Array.from(dbSet).slice(0, MAX_SAVED_WISHLIST);
			await User.findByIdAndUpdate(req.user._id, {
				$set: {
					"aiActivity.savedListings": finalSavedIds.map(
						(id) => new mongoose.Types.ObjectId(id),
					),
				},
			});
			sessionAct.savedListings = finalSavedIds;
		}

		return {
			listingId,
			saved,
			savedListingIds: finalSavedIds,
		};
	}

	/**
	 * Clear browsing, wishlist, search, and preference activity cleanly for the caller.
	 */
	static async clearUserActivity(req) {
		this.assertCallerAuthorization(req);

		if (req && req.session) {
			req.session.aiActivity = {
				recentlyViewed: [],
				savedListings: [],
				searchHistory: [],
				savedPreferences: null,
			};
		}

		if (req && req.user && req.user._id && mongoose.connection.readyState === 1) {
			await User.findByIdAndUpdate(req.user._id, {
				$set: {
					"aiActivity.recentlyViewed": [],
					"aiActivity.savedListings": [],
					"aiActivity.searchHistory": [],
					"aiActivity.savedPreferences": {
						destination: "",
						propertyTypes: [],
						amenities: [],
						travelPurpose: "",
						minBudget: null,
						maxBudget: null,
						updatedAt: null,
					},
				},
			});
		}

		return { cleared: true };
	}

	/**
	 * Build a strictly scoped accommodation affinity profile for the current visitor.
	 * Uses ONLY accommodation behavior signals (views, wishlist, bookings, searches, saved criteria)
	 * and NEVER reads PII or sensitive demographic/personal attributes.
	 */
	static async buildPreferenceProfile(req) {
		this.assertCallerAuthorization(req);

		const viewer = req && req.user && req.user._id ? req.user : null;
		const sessionAct = ensureSessionActivity(req);

		let dbRecentlyViewed = [];
		let dbSavedIds = [];
		let dbSearchHistory = [];
		let dbSavedPreferences = null;
		let pastBookings = [];

		if (viewer && mongoose.connection.readyState === 1) {
			const [userDoc, bookings] = await Promise.all([
				User.findById(viewer._id).select("+aiActivity").lean(),
				Booking.find({
					user: viewer._id,
					status: { $in: ["confirmed", "completed"] },
				})
					.sort({ createdAt: -1 })
					.limit(10)
					.populate(
						"listing",
						"title location country category propertyType price amenities guests bedrooms",
					)
					.lean(),
			]);

			const act = (userDoc && userDoc.aiActivity) || {};
			dbRecentlyViewed = Array.isArray(act.recentlyViewed) ? act.recentlyViewed : [];
			dbSavedIds = Array.isArray(act.savedListings)
				? act.savedListings.map((id) => String(id))
				: [];
			dbSearchHistory = Array.isArray(act.searchHistory) ? act.searchHistory : [];
			dbSavedPreferences = act.savedPreferences || null;
			pastBookings = Array.isArray(bookings) ? bookings : [];
		}

		// Merge viewed listing IDs (account history + current session, deduplicated newest first)
		const viewedIdOrder = [];
		const seenViewed = new Set();
		for (const item of [...(sessionAct.recentlyViewed || []), ...dbRecentlyViewed]) {
			const idStr = toValidObjectIdStr(item && item.listing);
			if (idStr && !seenViewed.has(idStr)) {
				seenViewed.add(idStr);
				viewedIdOrder.push(idStr);
			}
		}

		const savedListingIds = Array.from(
			new Set([
				...(viewer ? [] : sessionAct.savedListings || []),
				...(viewer ? [...dbSavedIds, ...(sessionAct.savedListings || [])] : []),
			]
				.map((id) => toValidObjectIdStr(id))
				.filter(Boolean)),
		);

		const bookedListingIds = Array.from(
			new Set(
				pastBookings
					.map((b) => toValidObjectIdStr(b && b.listing))
					.filter(Boolean),
			),
		);

		const referencedIds = Array.from(
			new Set([...viewedIdOrder.slice(0, MAX_RECENT_VIEWS), ...savedListingIds]),
		);

		const referencedListings =
			referencedIds.length > 0 && mongoose.connection.readyState === 1
				? await Listing.find({
						_id: { $in: referencedIds },
						status: "published",
					})
						.select("title location country category propertyType price amenities guests bedrooms avgRating image")
						.lean()
				: [];

		const listingById = new Map(referencedListings.map((l) => [String(l._id), l]));

		const locationWeights = new Map();
		const categoryWeights = new Map();
		const propertyTypeWeights = new Map();
		const amenityWeights = new Map();
		const purposeWeights = new Map();
		const priceSamples = [];

		// 1. Saved / Wishlisted Listings (strong explicit interest: weight 2.0)
		for (const id of savedListingIds) {
			const doc = listingById.get(id);
			if (!doc) continue;
			addScoreWeight(locationWeights, doc.location, 2.0);
			addScoreWeight(categoryWeights, doc.category, 2.0);
			addScoreWeight(propertyTypeWeights, doc.propertyType, 2.0);
			if (Array.isArray(doc.amenities)) {
				doc.amenities.forEach((am) => addScoreWeight(amenityWeights, am, 1.5));
			}
			if (doc.price > 0) priceSamples.push({ price: doc.price, weight: 2.0 });
		}

		// 2. Confirmed / Completed Previous Bookings (highest intent: weight 2.5)
		for (const booking of pastBookings) {
			const doc = booking && booking.listing;
			if (!doc || typeof doc !== "object") continue;
			addScoreWeight(locationWeights, doc.location, 2.5);
			addScoreWeight(categoryWeights, doc.category, 2.2);
			addScoreWeight(propertyTypeWeights, doc.propertyType, 2.2);
			if (Array.isArray(doc.amenities)) {
				doc.amenities.forEach((am) => addScoreWeight(amenityWeights, am, 1.6));
			}
			if (doc.price > 0) priceSamples.push({ price: doc.price, weight: 2.5 });
		}

		// 3. Previously Viewed Listings (recency decayed weight 1.3 -> 0.5)
		viewedIdOrder.slice(0, MAX_RECENT_VIEWS).forEach((id, idx) => {
			const doc = listingById.get(id);
			if (!doc) return;
			const decay = Math.max(0.5, 1.3 - idx * 0.12);
			addScoreWeight(locationWeights, doc.location, decay);
			addScoreWeight(categoryWeights, doc.category, decay);
			addScoreWeight(propertyTypeWeights, doc.propertyType, decay);
			if (Array.isArray(doc.amenities)) {
				doc.amenities.forEach((am) => addScoreWeight(amenityWeights, am, decay * 0.7));
			}
			if (doc.price > 0) priceSamples.push({ price: doc.price, weight: decay });
		});

		// 4. Search History (weight 1.4)
		const combinedSearches = viewer
			? [...(sessionAct.searchHistory || []), ...dbSearchHistory].slice(0, MAX_SEARCH_HISTORY)
			: (sessionAct.searchHistory || []).slice(0, MAX_SEARCH_HISTORY);

		for (const sr of combinedSearches) {
			if (!sr || typeof sr !== "object") continue;
			if (sr.destination) addScoreWeight(locationWeights, sr.destination, 1.4);
			if (sr.category) addScoreWeight(categoryWeights, sr.category, 1.4);
			if (sr.propertyType) addScoreWeight(propertyTypeWeights, sr.propertyType, 1.4);
			if (sr.travelPurpose) addScoreWeight(purposeWeights, sr.travelPurpose, 1.4);
			if (Array.isArray(sr.amenities)) {
				sr.amenities.forEach((am) => addScoreWeight(amenityWeights, am, 1.2));
			}
			if (sr.maxBudget && sr.maxBudget > 0) {
				priceSamples.push({ price: Number(sr.maxBudget) * 0.85, weight: 1.0 });
			}
		}

		// 5. Previously Selected Preferences (Form & Conversational Assistant)
		const assistantCriteria =
			req && req.session && req.session.aiAssistant && req.session.aiAssistant.criteria
				? req.session.aiAssistant.criteria
				: null;

		const preferenceSources = [
			sessionAct.savedPreferences,
			dbSavedPreferences,
			assistantCriteria,
		].filter(Boolean);

		let hasPrefSignal = false;
		for (const pref of preferenceSources) {
			if (pref.destination) {
				addScoreWeight(locationWeights, pref.destination, 1.8);
				hasPrefSignal = true;
			}
			if (Array.isArray(pref.propertyTypes)) {
				pref.propertyTypes.forEach((p) => {
					addScoreWeight(propertyTypeWeights, p, 1.8);
					hasPrefSignal = true;
				});
			}
			const prefAmenities = pref.preferredAmenities || pref.amenities || [];
			if (Array.isArray(prefAmenities)) {
				prefAmenities.forEach((a) => {
					addScoreWeight(amenityWeights, a, 1.5);
					hasPrefSignal = true;
				});
			}
			if (pref.travelPurpose) {
				addScoreWeight(purposeWeights, pref.travelPurpose, 1.8);
				hasPrefSignal = true;
			}
			if (pref.maxBudget && pref.maxBudget > 0) {
				priceSamples.push({ price: Number(pref.maxBudget) * 0.85, weight: 1.3 });
				hasPrefSignal = true;
			}
		}

		let targetNightlyBudget = null;
		if (priceSamples.length > 0) {
			const totalWeight = priceSamples.reduce((acc, s) => acc + s.weight, 0);
			const weightedSum = priceSamples.reduce((acc, s) => acc + s.price * s.weight, 0);
			if (totalWeight > 0) {
				targetNightlyBudget = Math.round(weightedSum / totalWeight);
			}
		}

		const signalCounts = {
			viewed: viewedIdOrder.length,
			wishlisted: savedListingIds.length,
			bookings: pastBookings.length,
			searches: combinedSearches.length,
			preferences: hasPrefSignal ? 1 : 0,
		};

		const hasHistory =
			signalCounts.viewed > 0 ||
			signalCounts.wishlisted > 0 ||
			signalCounts.bookings > 0 ||
			signalCounts.searches > 0 ||
			signalCounts.preferences > 0;

		return {
			hasHistory,
			isAuthenticated: Boolean(viewer),
			signalCounts,
			recentlyViewedIds: viewedIdOrder.slice(0, MAX_RECENT_VIEWS),
			savedListingIds,
			bookedListingIds,
			affinities: {
				locations: locationWeights,
				categories: categoryWeights,
				propertyTypes: propertyTypeWeights,
				amenities: amenityWeights,
				travelPurposes: purposeWeights,
				topLocations: getTopWeightedKeys(locationWeights, 4),
				topCategories: getTopWeightedKeys(categoryWeights, 4),
				topPropertyTypes: getTopWeightedKeys(propertyTypeWeights, 3),
				topAmenities: getTopWeightedKeys(amenityWeights, 5),
				topTravelPurposes: getTopWeightedKeys(purposeWeights, 2),
				targetNightlyBudget,
			},
		};
	}

	/**
	 * Build a scoring callback compatible with RecommendationService.scoreListing
	 * (`options.personalizationScorer`), returning a boost in [-0.05, 0.15].
	 */
	static createPersonalizationScorer(profile) {
		if (!profile || !profile.hasHistory) {
			return () => 0;
		}

		const topLocations = new Set(
			(profile.affinities.topLocations || []).map((l) => l.toLowerCase()),
		);
		const topCategories = new Set(profile.affinities.topCategories || []);
		const topPropertyTypes = new Set(profile.affinities.topPropertyTypes || []);
		const topAmenities = new Set(
			(profile.affinities.topAmenities || []).map((a) => a.toLowerCase()),
		);
		const targetBudget = profile.affinities.targetNightlyBudget;
		const savedSet = new Set(profile.savedListingIds || []);

		return (listing) => {
			if (!listing) return 0;
			let boost = 0;

			const loc = String(listing.location || "").toLowerCase();
			if (loc && topLocations.has(loc)) {
				boost += 0.07;
			}
			if (listing.category && topCategories.has(listing.category)) {
				boost += 0.04;
			}
			if (listing.propertyType && topPropertyTypes.has(listing.propertyType)) {
				boost += 0.04;
			}
			if (Array.isArray(listing.amenities) && topAmenities.size > 0) {
				const hits = listing.amenities.filter((am) =>
					topAmenities.has(String(am).toLowerCase()),
				).length;
				boost += Math.min(0.03, (hits / topAmenities.size) * 0.03);
			}
			if (targetBudget && listing.price > 0) {
				const ratio = Math.abs(listing.price - targetBudget) / Math.max(targetBudget, 1000);
				if (ratio <= 0.35) boost += 0.02;
			}
			if (savedSet.has(String(listing._id))) {
				boost += 0.03;
			}

			return Math.min(0.15, Math.max(-0.05, Number(boost.toFixed(4))));
		};
	}

	/**
	 * Generate factual personalization explanation tags for an individual property card
	 * without ever exposing private history from any user.
	 */
	static explainPersonalizationMatch(listing, profile) {
		if (!profile || !profile.hasHistory || !listing) return [];
		const reasons = [];

		const topLocs = new Set((profile.affinities.topLocations || []).map((l) => l.toLowerCase()));
		if (listing.location && topLocs.has(listing.location.toLowerCase())) {
			reasons.push(`Matches your interest in ${listing.location}`);
		}
		if (
			listing.category &&
			(profile.affinities.topCategories || []).includes(listing.category)
		) {
			reasons.push(`Aligns with your preferred ${listing.category} stays`);
		}
		if (
			listing.propertyType &&
			(profile.affinities.topPropertyTypes || []).includes(listing.propertyType)
		) {
			reasons.push(`Matches your preferred ${listing.propertyType} style`);
		}

		const topAm = new Set((profile.affinities.topAmenities || []).map((a) => a.toLowerCase()));
		const matchedAm = (listing.amenities || []).filter((am) => topAm.has(am.toLowerCase()));
		if (matchedAm.length > 0) {
			reasons.push(`Features saved amenities: ${matchedAm.slice(0, 2).join(", ")}`);
		}

		if ((profile.savedListingIds || []).includes(String(listing._id))) {
			reasons.push("Saved in your wishlist");
		}
		return reasons.slice(0, 3);
	}

	/**
	 * Get personalized "Recommended for You" stays for the current visitor
	 * (or cold-start top-rated/popular stays when visitor has no activity history).
	 */
	static async getPersonalizedRecommendations(req, rawInput = {}, options = {}) {
		const profile = await this.buildPreferenceProfile(req);
		const limit = Math.min(12, Math.max(1, parseInt(options.limit || rawInput.limit, 10) || 6));

		if (!profile.hasHistory) {
			const popular = await this.getPopularListings({ limit });
			return {
				recommendations: popular,
				personalized: false,
				coldStart: true,
				profileSummary: {
					hasHistory: false,
					signalCounts: profile.signalCounts,
				},
			};
		}

		const personalizationScorer = this.createPersonalizationScorer(profile);

		// Pull top genuine published stays and rank with personalization scorer + optional explicit query filters
		const result = await RecommendationService.recommend(
			{
				...rawInput,
				limit,
				page: parseInt(rawInput.page, 10) || 1,
			},
			{
				useGemini: false,
				personalizationScorer,
				excludeListingIds: options.excludeListingIds || [],
			},
		);

		const enriched = result.recommendations.map((rec) => {
			const personalReasons = this.explainPersonalizationMatch(rec.listing, profile);
			const combinedCriteria = Array.from(
				new Set([...personalReasons, ...(rec.matchedCriteria || [])]),
			);
			const personalPrefix =
				personalReasons.length > 0 ? `${personalReasons[0]}. ` : "";

			return {
				...rec,
				personalizationReasons: personalReasons,
				matchedCriteria: combinedCriteria,
				explanation: `${personalPrefix}${rec.explanation}`,
			};
		});

		return {
			recommendations: enriched,
			personalized: true,
			coldStart: false,
			pagination: result.pagination,
			profileSummary: {
				hasHistory: true,
				signalCounts: profile.signalCounts,
				topInterests: {
					locations: profile.affinities.topLocations,
					categories: profile.affinities.topCategories,
					propertyTypes: profile.affinities.topPropertyTypes,
					amenities: profile.affinities.topAmenities,
				},
			},
		};
	}

	/**
	 * Retrieve genuine Recently Viewed properties strictly for the current visitor.
	 */
	static async getRecentlyViewedListings(req, { limit = 6 } = {}) {
		this.assertCallerAuthorization(req);
		const profile = await this.buildPreferenceProfile(req);
		const orderedIds = profile.recentlyViewedIds.slice(0, Math.min(12, Math.max(1, limit)));

		if (orderedIds.length === 0 || mongoose.connection.readyState !== 1) {
			return [];
		}

		const docs = await Listing.find({
			_id: { $in: orderedIds },
			status: "published",
		})
			.populate("owner", "username fullName isSuperhost")
			.lean();

		const docById = new Map(docs.map((d) => [String(d._id), d]));
		return orderedIds
			.map((id) => docById.get(id))
			.filter(Boolean)
			.map((doc) => RecommendationService.normalizeListingRecord(doc));
	}

	/**
	 * Recommend similar published properties to a verified Listing ID
	 * using location, category, property type, amenities, capacity, and price similarity.
	 */
	static async getSimilarListings(listingId, { limit = 4 } = {}) {
		const validId = toValidObjectIdStr(listingId);
		if (!validId) {
			throw AppError.badRequest("Invalid listing ID");
		}

		const targetRaw = await Listing.findOne({ _id: validId, status: "published" })
			.populate("owner", "username fullName isSuperhost")
			.lean();

		if (!targetRaw) {
			throw AppError.notFound("Listing not found");
		}

		const target = RecommendationService.normalizeListingRecord(targetRaw);
		const targetAmenities = new Set(
			(target.amenities || []).map((a) => String(a).toLowerCase()),
		);

		const candidatesRaw = await Listing.find({
			_id: { $ne: target._id },
			status: "published",
		})
			.populate("owner", "username fullName isSuperhost")
			.sort({ avgRating: -1, views: -1, _id: -1 })
			.limit(120)
			.lean();

		const scored = candidatesRaw.map((doc) => {
			const cand = RecommendationService.normalizeListingRecord(doc);

			const sameLocation =
				cand.location &&
				target.location &&
				cand.location.toLowerCase() === target.location.toLowerCase()
					? 1
					: cand.country &&
						  target.country &&
						  cand.country.toLowerCase() === target.country.toLowerCase()
						? 0.45
						: 0;

			const sameCategory = cand.category && cand.category === target.category ? 1 : 0;
			const sameType = cand.propertyType && cand.propertyType === target.propertyType ? 1 : 0;

			const candAmenities = (cand.amenities || []).map((a) => String(a).toLowerCase());
			const sharedAmenities = (cand.amenities || []).filter((a) =>
				targetAmenities.has(String(a).toLowerCase()),
			);
			const unionSize = new Set([...targetAmenities, ...candAmenities]).size;
			const amenityOverlap = unionSize > 0 ? sharedAmenities.length / unionSize : 0.4;

			const priceSim = normalizePriceSimilarity(cand.price, target.price);
			const guestSim =
				Math.abs((cand.guests || 2) - (target.guests || 2)) <= 2 ? 1 : 0.5;
			const qualityScore = cand.avgRating > 0 ? Math.min(1, cand.avgRating / 5) : 0.5;

			const weighted =
				sameLocation * 0.28 +
				sameCategory * 0.16 +
				sameType * 0.14 +
				amenityOverlap * 0.18 +
				priceSim * 0.12 +
				guestSim * 0.05 +
				qualityScore * 0.07;

			const matchScore = Math.max(1, Math.min(100, Math.round(weighted * 100)));

			const reasons = [];
			if (sameLocation === 1) reasons.push(`Same destination (${cand.location})`);
			else if (sameLocation > 0) reasons.push(`In ${cand.country}`);
			if (sameType === 1) reasons.push(`Similar ${cand.propertyType} stay`);
			if (sameCategory === 1) reasons.push(`Same ${cand.category} style`);
			if (sharedAmenities.length > 0) {
				reasons.push(`Shares ${sharedAmenities.slice(0, 3).join(", ")}`);
			}
			if (priceSim >= 0.7) {
				reasons.push(`Comparable price (₹${cand.price.toLocaleString("en-IN")}/night)`);
			}

			const explanation =
				reasons.length > 0
					? `Similar to ${target.title}: ${reasons.slice(0, 3).join("; ")}.`
					: `${cand.title} is a verified Manzenia alternative in ${cand.location || cand.country}.`;

			return {
				listing: cand,
				matchScore,
				matchedCriteria: reasons,
				explanation,
			};
		});

		scored.sort((a, b) => {
			if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
			if (b.listing.avgRating !== a.listing.avgRating) return b.listing.avgRating - a.listing.avgRating;
			return a.listing.price - b.listing.price;
		});

		return {
			targetListing: {
				_id: String(target._id),
				title: target.title,
				location: target.location,
				country: target.country,
				price: target.price,
				propertyType: target.propertyType,
				category: target.category,
			},
			similarListings: scored.slice(0, Math.min(12, Math.max(1, limit))),
		};
	}

	static invalidatePopularCache() {
		popularCache.clear();
	}

	/**
	 * Recommend popular Manzenia properties using genuine persisted signals only:
	 * real view counts, Bayesian-weighted ratings, real review counts, and real Booking counts.
	 * Never invents or simulates booking statistics.
	 */
	static async getPopularListings({ limit = 6, category = null, skipCache = false } = {}) {
		if (mongoose.connection.readyState !== 1) return [];

		const safeLimit = Math.min(12, Math.max(1, limit));
		const dbKey = mongoose.connection.name || "default";
		const catKey = category && typeof category === "string" && category !== "All" ? category : "all";
		const cacheKey = `${dbKey}:${catKey}:${safeLimit}`;
		const now = Date.now();
		if (!skipCache) {
			const hit = popularCache.get(cacheKey);
			if (hit && hit.expiresAt > now) {
				return hit.items.map((item) => ({ ...item }));
			}
		}

		const query = { status: "published" };
		if (category && typeof category === "string" && category !== "All") {
			query.category = category;
		}

		const [listings, bookingStats] = await Promise.all([
			Listing.find(query)
				.populate("owner", "username fullName isSuperhost")
				.sort({ avgRating: -1, views: -1, _id: -1 })
				.limit(100)
				.lean(),
			Booking.aggregate([
				{ $match: { status: { $in: ["confirmed", "completed"] } } },
				{ $group: { _id: "$listing", confirmedBookings: { $sum: 1 } } },
			]),
		]);

		const bookingsMap = new Map(
			(bookingStats || []).map((b) => [String(b._id), Number(b.confirmedBookings || 0)]),
		);

		const maxViews = Math.max(
			1,
			...listings.map((l) => Number(l.views || 0)),
		);
		const maxBookings = Math.max(
			1,
			...listings.map((l) => bookingsMap.get(String(l._id)) || 0),
		);

		const priorMean = 0.78;
		const smoothingM = 3;

		const scored = listings.map((rawDoc) => {
			const listing = RecommendationService.normalizeListingRecord(rawDoc);
			const realBookings = bookingsMap.get(String(listing._id)) || 0;

			const normRating = listing.avgRating > 0 ? listing.avgRating / 5 : 0;
			const revCount = listing.reviewsCount || 0;
			const bayesianRating =
				revCount > 0 || listing.avgRating > 0
					? (Math.max(1, revCount) * normRating + smoothingM * priorMean) /
						(Math.max(1, revCount) + smoothingM)
					: 0.45;

			const normViews = Math.min(1, listing.views / maxViews);
			const normBookings = realBookings > 0 ? Math.min(1, realBookings / maxBookings) : 0;
			const superhostSignal = listing.owner && listing.owner.isSuperhost ? 1 : 0;

			const popularityScore =
				bayesianRating * 0.4 +
				normBookings * 0.3 +
				normViews * 0.22 +
				superhostSignal * 0.08;

			const matchScore = Math.max(1, Math.min(100, Math.round(popularityScore * 100)));

			const reasons = [];
			if (listing.avgRating > 0) {
				const revText = revCount > 0 ? ` across ${revCount} review${revCount > 1 ? "s" : ""}` : "";
				reasons.push(`Rated ${listing.avgRating.toFixed(1)}★${revText}`);
			}
			if (realBookings > 0) {
				reasons.push(`${realBookings} verified booking${realBookings > 1 ? "s" : ""}`);
			}
			if (listing.views > 0) {
				reasons.push(`${listing.views} guest view${listing.views > 1 ? "s" : ""}`);
			}
			if (listing.owner && listing.owner.isSuperhost) {
				reasons.push("Superhost property");
			}

			const explanation =
				reasons.length > 0
					? `Popular stay: ${reasons.slice(0, 3).join(", ")}.`
					: `${listing.title} in ${[listing.location, listing.country].filter(Boolean).join(", ")}.`;

			return {
				listing,
				matchScore,
				popularityStats: {
					views: listing.views,
					avgRating: listing.avgRating,
					reviewsCount: revCount,
					confirmedBookings: realBookings,
				},
				matchedCriteria: reasons,
				explanation,
			};
		});

		scored.sort((a, b) => {
			if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
			if (b.popularityStats.confirmedBookings !== a.popularityStats.confirmedBookings) {
				return b.popularityStats.confirmedBookings - a.popularityStats.confirmedBookings;
			}
			return b.listing.views - a.listing.views;
		});

		const sliced = scored.slice(0, safeLimit);
		if (!skipCache) {
			if (popularCache.size > 100) {
				popularCache.clear();
			}
			popularCache.set(cacheKey, {
				expiresAt: Date.now() + POPULAR_CACHE_TTL_MS,
				items: sliced,
			});
		}
		return sliced;
	}
}

module.exports = PersonalizationService;

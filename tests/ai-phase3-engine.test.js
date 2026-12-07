const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_ai_phase3_test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";

const Listing = require("../models/listing");
const Review = require("../models/review");
const Booking = require("../models/booking");
const User = require("../models/user");
const GeminiService = require("../services/gemini.service");
const RecommendationService = require("../services/recommendation.service");

async function startMockGeminiServer(responder) {
	const requests = [];
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			requests.push({ url: req.url, body: raw });
			const out = responder(raw);
			res.writeHead(out.status || 200, { "Content-Type": "application/json" });
			if ((out.status || 200) >= 400) {
				res.end(JSON.stringify({ error: { code: out.status, message: out.message || "Error" } }));
				return;
			}
			res.end(
				JSON.stringify({
					candidates: [
						{
							content: { role: "model", parts: [{ text: JSON.stringify(out.json) }] },
							finishReason: "STOP",
						},
					],
				}),
			);
		});
	});
	await new Promise((resolve, reject) => {
		server.on("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		getRequests: () => [...requests],
		close: () => new Promise((r) => server.close(r)),
	};
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA AI PHASE 3: CORE RECOMMENDATION ENGINE TEST SUITE          ");
	console.log("========================================================================\n");

	await mongoose.connect(TEST_DB_URL, { serverSelectionTimeoutMS: 5000 });
	await mongoose.connection.db.dropDatabase();

	let mockGemini;
	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`   [PASS] ${label}`);
	};

	try {
		// Seed test users, listings, reviews, and bookings
		const hostUser = await User.create({
			email: "host_phase3@example.com",
			username: "host_phase3",
			fullName: "Aarav Host",
			role: "host",
			isSuperhost: true,
			emailVerified: true,
		});
		const guestUser = await User.create({
			email: "guest_phase3@example.com",
			username: "guest_phase3",
			fullName: "Priya Traveler",
			role: "traveler",
			emailVerified: true,
		});

		const rev1 = await Review.create({ comment: "Stunning views", rating: 5, author: guestUser._id });
		const rev2 = await Review.create({ comment: "Very clean and spacious", rating: 5, author: guestUser._id });
		const rev3 = await Review.create({ comment: "Good value", rating: 4, author: guestUser._id });

		const manaliTopVilla = await Listing.create({
			title: "Himalayan Pine Ridge Villa",
			description: "Peaceful mountain-view villa for families with private garden and parking.",
			price: 4200,
			location: "Manali",
			country: "India",
			category: "Mountains",
			propertyType: "Villa",
			status: "published",
			bedrooms: 3,
			bathrooms: 2,
			guests: 6,
			amenities: ["Wifi", "Free Parking", "Kitchen", "Hot Tub"],
			avgRating: 4.9,
			reviews: [rev1._id, rev2._id],
			views: 110,
			owner: hostUser._id,
			image: { url: "/images/manali-villa.jpg", filename: "manali-villa.jpg" },
		});

		const manaliBudgetCabin = await Listing.create({
			title: "Cozy Beas River Cabin",
			description: "Mountain-view wooden cabin near Old Manali with free parking.",
			price: 3200,
			location: "Manali",
			country: "India",
			category: "Mountains",
			propertyType: "Cabin",
			status: "published",
			bedrooms: 2,
			bathrooms: 1,
			guests: 4,
			amenities: ["Wifi", "Free Parking"],
			avgRating: 4.4,
			reviews: [rev3._id],
			views: 45,
			owner: hostUser._id,
		});

		const manaliLuxuryOverBudget = await Listing.create({
			title: "Royal Snow Peak Estate",
			description: "Luxury estate in Manali with indoor heated pool.",
			price: 12000,
			location: "Manali",
			country: "India",
			category: "Mountains",
			propertyType: "Villa",
			status: "published",
			bedrooms: 5,
			bathrooms: 4,
			guests: 8,
			amenities: ["Wifi", "Pool", "Free Parking", "Hot Tub"],
			avgRating: 5.0,
			reviews: [rev1._id, rev2._id],
			views: 180,
			owner: hostUser._id,
		});

		const manaliSmallRoom = await Listing.create({
			title: "Solo Backpacker Studio Manali",
			description: "Compact room for 1-2 guests in Manali.",
			price: 1500,
			location: "Manali",
			country: "India",
			category: "Rooms",
			propertyType: "Room",
			status: "published",
			bedrooms: 1,
			bathrooms: 1,
			guests: 2,
			amenities: ["Wifi"],
			avgRating: 4.3,
			views: 20,
			owner: hostUser._id,
		});

		const manaliDraft = await Listing.create({
			title: "Unpublished Draft Chalet Manali",
			description: "Should never be recommended.",
			price: 3000,
			location: "Manali",
			country: "India",
			category: "Mountains",
			propertyType: "Cabin",
			status: "draft",
			guests: 4,
			amenities: ["Wifi", "Free Parking", "Pool"],
			avgRating: 5.0,
			owner: hostUser._id,
		});

		const goaBeachVilla = await Listing.create({
			title: "Goa Azure Pool Villa",
			description: "Tropical beachfront villa in Goa with private pool and workspace.",
			price: 4800,
			location: "Goa",
			country: "India",
			category: "Amazing Pools",
			propertyType: "Villa",
			status: "published",
			bedrooms: 3,
			bathrooms: 3,
			guests: 6,
			amenities: ["Wifi", "Pool", "Air Conditioning", "Dedicated Workspace"],
			avgRating: 4.95,
			reviews: [rev1._id, rev2._id, rev3._id],
			views: 250,
			owner: hostUser._id,
		});

		const nycLoft = await Listing.create({
			title: "SoHo Workation Loft",
			description: "Modern apartment in downtown New York.",
			price: 8500,
			location: "New York",
			country: "United States",
			category: "Iconic Cities",
			propertyType: "Apartment",
			status: "published",
			bedrooms: 2,
			bathrooms: 2,
			guests: 4,
			amenities: ["Wifi", "Dedicated Workspace", "Air Conditioning"],
			avgRating: 4.7,
			views: 90,
			owner: hostUser._id,
		});

		// Listing with intentionally sparse/missing optional fields
		const minimalDoc = await Listing.collection.insertOne({
			title: "Minimal Heritage Cottage",
			description: "Simple cottage in Jaipur.",
			price: 2400,
			location: "Jaipur",
			country: "India",
			status: "published",
			owner: hostUser._id,
			createdAt: new Date(),
			updatedAt: new Date(),
		});

		// Confirmed booking blocking manaliTopVilla on 2026-12-20..2026-12-23
		await Booking.create({
			listing: manaliTopVilla._id,
			user: guestUser._id,
			checkIn: new Date("2026-12-20T00:00:00.000Z"),
			checkOut: new Date("2026-12-23T00:00:00.000Z"),
			guests: 4,
			totalNights: 3,
			nightlyPrice: 4200,
			cleaningFee: 500,
			taxAmount: 2358,
			totalPrice: 15458,
			status: "confirmed",
			paymentStatus: "paid",
		});

		// Cancelled booking on manaliBudgetCabin for same dates (must NOT block availability)
		await Booking.create({
			listing: manaliBudgetCabin._id,
			user: guestUser._id,
			checkIn: new Date("2026-12-20T00:00:00.000Z"),
			checkOut: new Date("2026-12-23T00:00:00.000Z"),
			guests: 2,
			totalNights: 3,
			nightlyPrice: 3200,
			cleaningFee: 500,
			taxAmount: 1818,
			totalPrice: 11918,
			status: "cancelled",
			paymentStatus: "refunded",
		});

		// 1. Mandatory destination, budget, guest capacity & status visibility
		console.log("1. Testing mandatory filters (destination, budget, guests, published-only)...");
		const res1 = await RecommendationService.recommend({
			destination: "Manali",
			maxBudget: 5000,
			guests: 4,
		});
		const ids1 = res1.recommendations.map((r) => String(r.listing._id));
		assert(ids1.includes(String(manaliTopVilla._id)), "Eligible Manali villa must be included");
		assert(ids1.includes(String(manaliBudgetCabin._id)), "Eligible Manali cabin must be included");
		assert(!ids1.includes(String(manaliLuxuryOverBudget._id)), "Over-budget listing must be excluded");
		assert(!ids1.includes(String(manaliSmallRoom._id)), "Under-capacity listing (2 < 4 guests) must be excluded");
		assert(!ids1.includes(String(manaliDraft._id)), "Draft listing must never be recommended");
		assert(!ids1.includes(String(goaBeachVilla._id)), "Non-matching destination (Goa) must be excluded");
		assert.strictEqual(res1.recommendations[0].listing._id.toString(), String(manaliTopVilla._id), "Higher-rated villa should rank above cabin");
		assert.strictEqual(res1.engineMeta.sourceOfTruth, "mongodb");
		pass("Mandatory constraints and visibility rules enforced strictly");

		// 2. Country alias matching ("USA" -> "United States")
		console.log("\n2. Testing country alias matching...");
		const usaRes = await RecommendationService.recommend({ destination: "USA" });
		assert.strictEqual(usaRes.recommendations.length, 1);
		assert.strictEqual(String(usaRes.recommendations[0].listing._id), String(nycLoft._id));
		pass("Country alias matching verified ('USA' -> 'United States')");

		// 3. Property type & strict vs preferred amenities matching
		console.log("\n3. Testing property type and amenity matching...");
		const villaRes = await RecommendationService.recommend({
			destination: "India",
			propertyType: "Villa",
			preferredAmenities: ["Pool", "Dedicated Workspace"],
		});
		assert(villaRes.recommendations.length >= 2);
		for (const item of villaRes.recommendations) {
			assert.strictEqual(item.listing.propertyType, "Villa", "Property type must strictly match Villa");
		}
		assert.strictEqual(
			String(villaRes.recommendations[0].listing._id),
			String(goaBeachVilla._id),
			"Villa with both Pool and Dedicated Workspace must rank #1",
		);

		const strictPoolRes = await RecommendationService.recommend({
			destination: "Manali",
			requiredAmenities: ["Pool"],
		});
		assert.strictEqual(strictPoolRes.recommendations.length, 1);
		assert.strictEqual(String(strictPoolRes.recommendations[0].listing._id), String(manaliLuxuryOverBudget._id));
		pass("Property type filter, preferred amenity ranking, and strict amenity filter verified");

		// 4. Date availability filtering against Booking conflicts
		console.log("\n4. Testing Booking date availability exclusion and invalid date rejection...");
		const availRes = await RecommendationService.recommend({
			destination: "Manali",
			checkIn: "2026-12-21",
			checkOut: "2026-12-22",
			guests: 4,
			maxBudget: 5000,
		});
		const availIds = availRes.recommendations.map((r) => String(r.listing._id));
		assert(!availIds.includes(String(manaliTopVilla._id)), "Confirmed booked listing must be excluded for overlapping dates");
		assert(availIds.includes(String(manaliBudgetCabin._id)), "Listing with cancelled booking must remain available");

		let dateErrCaught = false;
		try {
			await RecommendationService.recommend({
				destination: "Manali",
				checkIn: "2026-12-25",
				checkOut: "2026-12-22",
			});
		} catch (e) {
			dateErrCaught = e.statusCode === 400;
		}
		assert(dateErrCaught, "Reversed checkIn/checkOut must raise HTTP 400 AppError");
		pass("Booking conflict exclusion and date validation verified");

		// 5. Verified explanations & configurable scoring weights
		console.log("\n5. Testing verified explanations and custom scoring weights...");
		const explainedItem = res1.recommendations[0];
		assert(explainedItem.matchScore >= 1 && explainedItem.matchScore <= 100);
		assert(explainedItem.explanation.includes("Himalayan Pine Ridge Villa"));
		assert(explainedItem.explanation.includes("4,200"));
		assert(explainedItem.explanation.includes("Manali"));
		assert(Array.isArray(explainedItem.matchedCriteria) && explainedItem.matchedCriteria.length >= 3);
		assert.strictEqual(typeof explainedItem.scoreBreakdown.ratingQuality, "number");

		const weightedScoreDefault = RecommendationService.scoreListing(manaliBudgetCabin.toObject(), {
			destination: "Manali",
			maxBudget: 5000,
			preferredAmenities: ["Pool", "Hot Tub"],
		});
		const weightedScoreAmenityHeavy = RecommendationService.scoreListing(
			manaliBudgetCabin.toObject(),
			{
				destination: "Manali",
				maxBudget: 5000,
				preferredAmenities: ["Pool", "Hot Tub"],
			},
			{ amenityMatch: 0.85, locationRelevance: 0.05, budgetFit: 0.05, ratingQuality: 0.05, capacityAndTypeFit: 0, purposeAndEngagement: 0 },
		);
		assert(
			weightedScoreAmenityHeavy.matchScore < weightedScoreDefault.matchScore,
			"Heavy amenity weight must penalize missing amenities more strongly",
		);
		pass("Grounded explanations and configurable scoring weights verified");

		// 6. Pagination & limits
		console.log("\n6. Testing pagination and result limits...");
		const page1 = await RecommendationService.recommend({ destination: "India", page: 1, limit: 2 });
		const page2 = await RecommendationService.recommend({ destination: "India", page: 2, limit: 2 });
		assert.strictEqual(page1.recommendations.length, 2);
		assert.strictEqual(page1.pagination.currentPage, 1);
		assert.strictEqual(page1.pagination.hasNextPage, true);
		assert.strictEqual(page2.pagination.currentPage, 2);
		assert.strictEqual(page2.pagination.hasPrevPage, true);
		assert.notStrictEqual(
			String(page1.recommendations[0].listing._id),
			String(page2.recommendations[0].listing._id),
		);
		pass("Deterministic ranking pagination verified");

		// 7. Missing listing attributes handling
		console.log("\n7. Testing graceful handling of sparse/missing listing attributes...");
		const jaipurRes = await RecommendationService.recommend({ destination: "Jaipur" });
		assert.strictEqual(jaipurRes.recommendations.length, 1);
		const jaipurItem = jaipurRes.recommendations[0];
		assert.strictEqual(String(jaipurItem.listing._id), String(minimalDoc.insertedId));
		assert.strictEqual(jaipurItem.listing.image.url, "/images/listing-placeholder.jpg");
		assert.strictEqual(jaipurItem.listing.avgRating, 0);
		assert.deepStrictEqual(jaipurItem.listing.amenities, []);
		assert.strictEqual(jaipurItem.listing.guests, 2);
		assert(jaipurItem.matchScore >= 1);
		pass("Sparse MongoDB listing documents handled cleanly with safe defaults");

		// 8. Empty search results & factual relaxation guidance
		console.log("\n8. Testing empty search results and relaxation suggestions...");
		const emptyDestRes = await RecommendationService.recommend({ destination: "AtlantisNowhere999" });
		assert.strictEqual(emptyDestRes.recommendations.length, 0);
		assert.strictEqual(emptyDestRes.pagination.totalItems, 0);
		assert(emptyDestRes.emptyState && emptyDestRes.emptyState.suggestions.length > 0);
		assert(
			emptyDestRes.emptyState.suggestions.some((s) => s.includes("Manali") || s.includes("Goa")),
			"Empty state suggestions should surface real destinations from MongoDB",
		);

		const emptyBudgetRes = await RecommendationService.recommend({
			destination: "Manali",
			maxBudget: 100,
		});
		assert.strictEqual(emptyBudgetRes.recommendations.length, 0);
		assert(
			emptyBudgetRes.emptyState.suggestions.some((s) => s.includes("1,500")),
			"Budget empty state should reflect real lowest Manali price (₹1,500)",
		);
		pass("Empty result handling and factual MongoDB suggestions verified");

		// 9. Rule-based fallback mechanism (when Gemini is disabled/unavailable)
		console.log("\n9. Testing rule-based fallback natural language recommendation engine...");
		GeminiService.resetStateForTests();
		const fallbackRes = await RecommendationService.recommend(
			{
				naturalQuery:
					"I want to visit Manali with my family for three days. We are four people and have a budget of ₹5,000 per night. I want a mountain-view property with parking and good reviews.",
			},
			{ useGemini: false },
		);
		assert.strictEqual(fallbackRes.engineMeta.source, "rule_based_fallback");
		assert.strictEqual(fallbackRes.engineMeta.fallbackUsed, true);
		assert.strictEqual(fallbackRes.criteria.destination, "Manali");
		assert.strictEqual(fallbackRes.criteria.guests, 4);
		assert.strictEqual(fallbackRes.criteria.maxBudget, 5000);
		assert.strictEqual(fallbackRes.criteria.travelPurpose, "family");
		assert(fallbackRes.criteria.preferredAmenities.includes("Free Parking"));
		assert(fallbackRes.criteria.categories.includes("Mountains"));
		assert.strictEqual(fallbackRes.recommendations.length, 2);
		assert.strictEqual(
			String(fallbackRes.recommendations[0].listing._id),
			String(manaliTopVilla._id),
		);
		pass("Rule-based NLP parser and fallback ranking verified end-to-end");

		// 10. Gemini-backed NLP + MongoDB truth enforcement (fictional Gemini hallucinations ignored)
		console.log("\n10. Testing Gemini intent parsing integrated with MongoDB truth enforcement...");
		mockGemini = await startMockGeminiServer(() => ({
			status: 200,
			json: {
				destination: "Goa",
				keywords: ["beachfront", "workspace"],
				checkIn: null,
				checkOut: null,
				guests: 4,
				bedrooms: 2,
				minBudget: null,
				maxBudget: 6000,
				propertyTypes: ["Villa"],
				categories: ["Amazing Pools"],
				amenities: ["Pool", "Dedicated Workspace"],
				minRating: 4.5,
				travelPurpose: "workation",
				missingInfoQuestions: [],
				summary: "Workation villa in Goa with pool and workspace under ₹6,000.",
				fictionalListingName: "Imaginary Floating Palace",
			},
		}));

		GeminiService.resetStateForTests();
		const geminiRes = await RecommendationService.recommend(
			{ naturalQuery: "Looking for a workation villa in Goa with pool and desk under 6k" },
			{
				useGemini: true,
				geminiOptions: {
					apiKey: "AIzaFakeMockKeyPhase3Test123456",
					baseUrl: mockGemini.url,
					enabled: true,
					timeoutMs: 2500,
				},
			},
		);
		assert.strictEqual(geminiRes.engineMeta.source, "gemini");
		assert.strictEqual(geminiRes.engineMeta.usedGemini, true);
		assert.strictEqual(geminiRes.recommendations.length, 1);
		assert.strictEqual(String(geminiRes.recommendations[0].listing._id), String(goaBeachVilla._id));
		assert.strictEqual(geminiRes.recommendations[0].listing.title, "Goa Azure Pool Villa");
		assert(!JSON.stringify(geminiRes.recommendations).includes("Imaginary Floating Palace"));
		pass("Gemini preference parsing combined with strict MongoDB source-of-truth verified");

		// 11. Automatic fallback when Gemini fails mid-request (503/429)
		console.log("\n11. Testing automatic fallback when Gemini fails with HTTP 503...");
		await mockGemini.close();
		mockGemini = await startMockGeminiServer(() => ({
			status: 503,
			message: "Model overloaded",
		}));
		GeminiService.resetStateForTests();
		const autoFallbackRes = await RecommendationService.recommend(
			{ naturalQuery: "Romantic cabin in Manali under ₹4,000 with Free Parking" },
			{
				useGemini: true,
				geminiOptions: {
					apiKey: "AIzaFakeMockKeyPhase3Test123456",
					baseUrl: mockGemini.url,
					enabled: true,
					timeoutMs: 1500,
					maxAttempts: 1,
				},
			},
		);
		assert.strictEqual(autoFallbackRes.engineMeta.source, "rule_based_fallback");
		assert.strictEqual(autoFallbackRes.engineMeta.fallbackUsed, true);
		assert.strictEqual(autoFallbackRes.recommendations.length, 1);
		assert.strictEqual(String(autoFallbackRes.recommendations[0].listing._id), String(manaliBudgetCabin._id));
		pass("Automatic fallback on Gemini outage verified");

		console.log("\n========================================================================");
		console.log(`   ALL ${passed} PHASE 3 RECOMMENDATION ENGINE TESTS PASSED (100%)         `);
		console.log("========================================================================");
	} finally {
		if (mockGemini) {
			await mockGemini.close().catch(() => {});
		}
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await mongoose.disconnect().catch(() => {});
	}
}

runTests().catch((err) => {
	console.error("\n[TEST FAILED]:", err);
	process.exit(1);
});

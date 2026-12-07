const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_ai_phase4_test";
const FAKE_GEMINI_KEY = "AIzaSyPhase4TestSecretDoNotLeak9988";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.UPLOAD_STORAGE = "local";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "phase4_test_session_secret_key_min_32";
process.env.AI_RECOMMENDATIONS_ENABLED = "true";
process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
process.env.GEMINI_MODEL = "gemini-3.8-flash";
process.env.AI_RETRY_ATTEMPTS = "0";
process.env.AI_REQUEST_TIMEOUT_MS = "4000";

async function startMockGeminiServer(getResponse) {
	const requests = [];
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			requests.push({ url: req.url, body: raw });
			const out = getResponse(raw);
			const status = out.status || 200;
			res.writeHead(status, { "Content-Type": "application/json" });
			if (status >= 400) {
				res.end(
					JSON.stringify({
						error: {
							code: status,
							message: out.message || "Simulated Gemini outage",
						},
					}),
				);
				return;
			}
			res.end(
				JSON.stringify({
					candidates: [
						{
							content: {
								role: "model",
								parts: [{ text: JSON.stringify(out.json) }],
							},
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

function createHttpClient(baseUrl) {
	const cookies = {};

	return async function request(urlPath, { method = "GET", headers = {}, body = null } = {}) {
		const reqHeaders = { ...headers };
		const cookieStr = Object.entries(cookies)
			.map(([k, v]) => `${k}=${v}`)
			.join("; ");
		if (cookieStr) {
			reqHeaders["Cookie"] = cookieStr;
		}

		let payloadStr = null;
		if (body !== null && body !== undefined) {
			if (typeof body === "string") {
				payloadStr = body;
			} else {
				payloadStr = JSON.stringify(body);
				if (!reqHeaders["Content-Type"]) {
					reqHeaders["Content-Type"] = "application/json";
				}
			}
			reqHeaders["Content-Length"] = Buffer.byteLength(payloadStr);
		}

		return new Promise((resolve, reject) => {
			const req = http.request(
				`${baseUrl}${urlPath}`,
				{ method, headers: reqHeaders },
				(res) => {
					const setCookies = res.headers["set-cookie"];
					if (Array.isArray(setCookies)) {
						for (const rawCookie of setCookies) {
							const kv = rawCookie.split(";")[0];
							const eqIdx = kv.indexOf("=");
							if (eqIdx > 0) {
								const key = kv.slice(0, eqIdx).trim();
								const val = kv.slice(eqIdx + 1).trim();
								cookies[key] = val;
							}
						}
					}

					let data = "";
					res.on("data", (chunk) => (data += chunk));
					res.on("end", () => {
						let json = null;
						try {
							json = JSON.parse(data);
						} catch {
							// non-JSON response (HTML SSR, etc.)
						}
						resolve({
							status: res.statusCode,
							headers: res.headers,
							body: data,
							json,
						});
					});
				},
			);
			req.on("error", reject);
			if (payloadStr !== null) {
				req.write(payloadStr);
			}
			req.end();
		});
	};
}

function futureDate(daysAhead) {
	const d = new Date(Date.now() + daysAhead * 86400000);
	return d.toISOString().slice(0, 10);
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA AI PHASE 4: STRUCTURED AI FORM & INTEGRATION TEST SUITE     ");
	console.log("========================================================================\n");

	let mockMode = "normal";
	const mockGemini = await startMockGeminiServer(() => {
		if (mockMode === "outage") {
			return { status: 503, message: "Upstream Gemini unavailable" };
		}
		return {
			status: 200,
			json: {
				destination: "Manali",
				minBudget: null,
				maxBudget: 5500,
				guests: 4,
				bedrooms: null,
				propertyTypes: ["Cabin", "Villa"],
				desiredAmenities: ["Free Parking", "Wifi"],
				travelPurpose: "family",
				keywords: ["mountain view", "peaceful"],
			},
		};
	});

	process.env.GEMINI_API_BASE = mockGemini.url;

	const env = require("../config/env");
	// Ensure mock endpoint even if env module was cached previously
	env.GEMINI_API_BASE = mockGemini.url;
	env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
	env.AI_RECOMMENDATIONS_ENABLED = true;

	await mongoose.connect(TEST_DB_URL, { serverSelectionTimeoutMS: 5000 });
	await mongoose.connection.db.dropDatabase();

	const User = require("../models/user");
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const app = require("../app");

	const appServer = http.createServer(app);
	await new Promise((resolve, reject) => {
		appServer.on("error", reject);
		appServer.listen(0, "127.0.0.1", resolve);
	});
	const baseUrl = `http://127.0.0.1:${appServer.address().port}`;
	const client = createHttpClient(baseUrl);

	let passed = 0;
	const pass = (name) => {
		passed++;
		console.log(`  [PASS] ${name}`);
	};

	let seededListings = [];
	let csrfToken = "";

	try {
		// Seed realistic users, listings, and bookings
		const host = new User({
			email: "host_phase4@manzenia.test",
			username: "phase4host",
			fullName: "Phase 4 Host",
			isVerified: true,
			isSuperhost: true,
		});
		await User.register(host, "HostPass!234");

		const traveler = new User({
			email: "guest_phase4@manzenia.test",
			username: "phase4guest",
			fullName: "Phase 4 Traveler",
			isVerified: true,
		});
		await User.register(traveler, "GuestPass!234");

		seededListings = await Listing.insertMany([
			{
				title: "Pinecrest Mountain View Cabin",
				description: "Peaceful timber mountain view cabin in Old Manali with fast fiber Wifi and free private parking.",
				image: { url: "https://images.unsplash.com/photo-1518780664697-55e3ad937233?w=800", filename: "p1" },
				price: 4500,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
				category: "Mountains",
				propertyType: "Cabin",
				bedrooms: 2,
				bathrooms: 2,
				guests: 5,
				amenities: ["Wifi", "Free Parking", "Kitchen", "Dedicated Workspace"],
				avgRating: 4.9,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 220,
			},
			{
				title: "Solang Valley Snow Villa",
				description: "Booked luxury mountain villa with hot tub and parking in Manali.",
				image: { url: "https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?w=800", filename: "p2" },
				price: 5200,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.16, 32.31] },
				category: "Mountains",
				propertyType: "Villa",
				bedrooms: 3,
				bathrooms: 2,
				guests: 6,
				amenities: ["Wifi", "Free Parking", "Hot Tub"],
				avgRating: 4.7,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 150,
			},
			{
				title: "Beas Riverfront Cozy Cottage",
				description: "Budget cottage in Manali near apple orchards with Wifi.",
				image: { url: "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?w=800", filename: "p3" },
				price: 3800,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.18, 32.25] },
				category: "Mountains",
				propertyType: "Cottage",
				bedrooms: 2,
				bathrooms: 1,
				guests: 4,
				amenities: ["Wifi", "Kitchen"],
				avgRating: 4.4,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 90,
			},
			{
				title: "Azure Lagoon Pool Villa",
				description: "Romantic beachfront pool villa in North Goa with Hot Tub and Wifi.",
				image: { url: "https://images.unsplash.com/photo-1582268611958-ebfd161ef9cf?w=800", filename: "p4" },
				price: 7800,
				location: "Goa",
				country: "India",
				geometry: { type: "Point", coordinates: [73.76, 15.55] },
				category: "Amazing Pools",
				propertyType: "Villa",
				bedrooms: 3,
				bathrooms: 3,
				guests: 6,
				amenities: ["Wifi", "Pool", "Hot Tub", "Air Conditioning", "Free Parking"],
				avgRating: 4.85,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 310,
			},
		]);

		const conflictIn = futureDate(14);
		const conflictOut = futureDate(17);
		await Booking.create({
			listing: seededListings[1]._id, // Solang Valley Snow Villa
			user: traveler._id,
			checkIn: new Date(`${conflictIn}T00:00:00.000Z`),
			checkOut: new Date(`${conflictOut}T00:00:00.000Z`),
			guests: 4,
			totalNights: 3,
			nightlyPrice: 5200,
			totalPrice: 15600,
			status: "confirmed",
			paymentStatus: "paid",
		});

		// 1. SSR GET /recommendations page & form elements & security audit
		const pageRes = await client("/recommendations");
		assert.strictEqual(pageRes.status, 200, "GET /recommendations should return HTTP 200");
		const csrfMatch = pageRes.body.match(/<meta name="csrf-token" content="([^"]+)"/);
		assert(csrfMatch && csrfMatch[1], "CSRF meta token should be present on /recommendations");
		csrfToken = csrfMatch[1];

		const requiredFieldNames = [
			'name="destination"',
			'name="checkIn"',
			'name="checkOut"',
			'name="guests"',
			'name="bedrooms"',
			'name="minBudget"',
			'name="maxBudget"',
			'name="propertyType"',
			'name="preferredAmenities"',
			'name="travelPurpose"',
			'name="additionalPreferences"',
			'id="aiRecommendForm"',
			"/js/ai-recommend.js",
		];
		for (const marker of requiredFieldNames) {
			assert(
				pageRes.body.includes(marker),
				`GET /recommendations HTML should include '${marker}'`,
			);
		}
		assert(
			!pageRes.body.includes(FAKE_GEMINI_KEY),
			"GEMINI_API_KEY must NEVER be exposed in SSR HTML",
		);
		assert(
			!/\sonclick=|\sonchange=/i.test(pageRes.body),
			"Recommendation page HTML must respect strict CSP without inline event attributes",
		);
		pass("GET /recommendations SSR form renders all 11 fields securely without inline JS or leaked API key");

		// 2. Client asset /js/ai-recommend.js clean & free of secrets
		const jsRes = await client("/js/ai-recommend.js");
		assert.strictEqual(jsRes.status, 200, "Client script /js/ai-recommend.js should be served");
		assert(!jsRes.body.includes(FAKE_GEMINI_KEY), "Client script must not contain API key");
		pass("GET /js/ai-recommend.js serves cleanly without credentials");

		// 3. Preserve Home, Listings & Navbar integration + Verify Floating Dock & Profile Dropdown Cleanup
		const homeRes = await client("/home");
		assert.strictEqual(homeRes.status, 200);
		assert(homeRes.body.includes('href="/recommendations"'), "Home page should link to /recommendations");
		assert(homeRes.body.includes('id="heroSearchWrapper"'), "Home hero search wrapper must stay intact");

		const listingsRes = await client("/listings");
		assert.strictEqual(listingsRes.status, 200);
		assert(listingsRes.body.includes('href="/recommendations"'), "Listings toolbar should link to /recommendations");
		assert(listingsRes.body.includes('href="/listings">Hotels</a>'), "Navbar Hotels link must remain intact");
		assert(!listingsRes.body.includes("Find Your Sanctuary"), "Listings page must keep existing header layout");

		// Verify profile dropdown excludes AI links while floating bottom-right dock renders both
		const dropdownMatch = listingsRes.body.match(
			/<ul[^>]*aria-labelledby="userDropdownMenu"[^>]*>([\s\S]*?)<\/ul>/,
		);
		assert(dropdownMatch && dropdownMatch[1], "Account dropdown menu must exist");
		assert(
			!dropdownMatch[1].includes("AI Stay Finder") &&
				!dropdownMatch[1].includes("AI Travel Assistant") &&
				!dropdownMatch[1].includes('href="/recommendations"') &&
				!dropdownMatch[1].includes('href="/assistant"'),
			"Guest account dropdown must NOT include AI Stay Finder or AI Travel Assistant",
		);
		assert(
			dropdownMatch[1].includes('href="/login"') &&
				dropdownMatch[1].includes('href="/listings/new"'),
			"Guest account dropdown must preserve existing navigation items",
		);
		assert(
			listingsRes.body.includes('class="ai-floating-dock no-print"') &&
				listingsRes.body.includes('data-ai-fab="finder"') &&
				listingsRes.body.includes('data-ai-fab="assistant"'),
			"Bottom-right floating AI dock must render both stacked action buttons",
		);
		pass("Existing /home, /listings, profile dropdown, and floating bottom-right AI dock verified");

		// 4. GET /api/v1/ai/status sanitized metadata
		const statusRes = await client("/api/v1/ai/status");
		assert.strictEqual(statusRes.status, 200);
		assert.strictEqual(statusRes.json.status, "success");
		assert.strictEqual(statusRes.json.data.enabled, true);
		assert.strictEqual(statusRes.json.data.configured, true);
		assert(!JSON.stringify(statusRes.json).includes(FAKE_GEMINI_KEY), "Status API must never leak API key");
		pass("GET /api/v1/ai/status returns sanitized metadata without API key");

		// Helper for valid CSRF browser headers
		const postAi = (payload, extraHeaders = {}) =>
			client("/api/v1/ai/recommendations", {
				method: "POST",
				headers: {
					Origin: baseUrl,
					Referer: `${baseUrl}/recommendations`,
					Accept: "application/json",
					"X-CSRF-Token": csrfToken,
					...extraHeaders,
				},
				body: payload,
			});

		// 5. CSRF enforcement check
		const noCsrfRes = await client("/api/v1/ai/recommendations", {
			method: "POST",
			headers: {
				Origin: baseUrl,
				Referer: `${baseUrl}/recommendations`,
				Accept: "application/json",
			},
			body: { destination: "Manali" },
		});
		assert.strictEqual(noCsrfRes.status, 403, "POST without X-CSRF-Token in browser session must return 403");
		pass("POST /api/v1/ai/recommendations enforces CSRF protection");

		// 6. Comprehensive validation tests (400 errors + field breakdown)
		const badPayloads = [
			{
				label: "reversed dates",
				body: { checkIn: futureDate(10), checkOut: futureDate(8) },
			},
			{
				label: "single date without checkout",
				body: { checkIn: futureDate(10) },
			},
			{
				label: "past check-in date",
				body: { checkIn: "2020-01-10", checkOut: "2020-01-12" },
			},
			{
				label: "maxBudget lower than minBudget",
				body: { minBudget: 8000, maxBudget: 3000 },
			},
			{
				label: "unsupported propertyType",
				body: { propertyType: "Spaceship" },
			},
			{
				label: "unsupported amenity",
				body: { preferredAmenities: ["Helipad"] },
			},
			{
				label: "invalid travelPurpose",
				body: { travelPurpose: "teleportation" },
			},
			{
				label: "guests exceeding max 50",
				body: { guests: 99 },
			},
			{
				label: "additionalPreferences > 800 chars",
				body: { additionalPreferences: "a".repeat(805) },
			},
		];

		for (const tc of badPayloads) {
			const badRes = await postAi(tc.body);
			assert.strictEqual(
				badRes.status,
				400,
				`Expected HTTP 400 for ${tc.label}, got ${badRes.status}: ${badRes.body}`,
			);
			assert(
				badRes.json && badRes.json.status === "fail",
				`Expected status 'fail' for ${tc.label}`,
			);
		}
		pass("Joi validation rejects malformed dates, budgets, enums, guests, and oversized inputs with 400");

		// 7. NoSQL operator injection payload handled safely without 500
		const nosqlRes = await postAi({ destination: { $gt: "" } });
		assert(
			nosqlRes.status === 200 || nosqlRes.status === 400,
			`NoSQL operator injection should never crash with 500 (got ${nosqlRes.status})`,
		);
		pass("MongoDB operator payloads do not cause injection or server errors");

		// 8. Structured + Natural Language Gemini-interpreted recommendation + MongoDB verification
		const aiRes = await postAi({
			destination: "Manali",
			maxBudget: 5500,
			guests: 4,
			preferredAmenities: ["Free Parking", "Wifi"],
			travelPurpose: "family",
			additionalPreferences: "Looking for a peaceful mountain view cabin near orchards",
		});
		assert.strictEqual(aiRes.status, 200, `Expected 200 from AI endpoint, got ${aiRes.status}: ${aiRes.body}`);
		const aiData = aiRes.json.data;
		assert.strictEqual(aiData.engineMeta.usedGemini, true, "Mock Gemini should be used");
		assert.strictEqual(aiData.engineMeta.sourceOfTruth, "mongodb");
		assert(mockGemini.getRequests().length >= 1, "Backend should call Gemini endpoint");
		assert(aiData.recommendations.length >= 2, "Should match Manali properties under 5500");

		const topRec = aiData.recommendations[0];
		assert.strictEqual(
			String(topRec.listing._id),
			String(seededListings[0]._id),
			"Pinecrest Mountain View Cabin (parking + wifi + high rating + mountain view) should rank #1",
		);
		assert(topRec.matchScore >= 1 && topRec.matchScore <= 100);
		assert(Array.isArray(topRec.matchedCriteria) && topRec.matchedCriteria.length > 0);
		assert(
			typeof topRec.explanation === "string" &&
				topRec.explanation.includes("Pinecrest Mountain View Cabin"),
			"Explanation must cite real verified property name",
		);
		for (const rec of aiData.recommendations) {
			assert(rec.listing.price <= 5500, "Mandatory maxBudget must be strictly enforced");
			assert(rec.listing.guests >= 4, "Mandatory guests must be strictly enforced");
			assert(/manali/i.test(rec.listing.location), "Mandatory destination must match");
		}
		pass("POST /api/v1/ai/recommendations combines Gemini NLU + MongoDB strict filtering + explainable ranking");

		// 9. Date conflict availability exclusion
		const availRes = await postAi({
			destination: "Manali",
			checkIn: conflictIn,
			checkOut: conflictOut,
			guests: 4,
			maxBudget: 5500,
		});
		assert.strictEqual(availRes.status, 200);
		const returnedIds = availRes.json.data.recommendations.map((r) => String(r.listing._id));
		assert(
			!returnedIds.includes(String(seededListings[1]._id)),
			"Booked Solang Valley Snow Villa must be excluded on overlapping dates",
		);
		assert(
			returnedIds.includes(String(seededListings[0]._id)),
			"Available Pinecrest Mountain View Cabin should still appear",
		);
		pass("Booking conflict exclusion filters unavailable stays for requested check-in/check-out");

		// 10. Strict amenities toggle test
		const strictRes = await postAi({
			preferredAmenities: ["Wifi", "Hot Tub"],
			strictAmenities: true,
		});
		assert.strictEqual(strictRes.status, 200);
		assert(strictRes.json.data.recommendations.length >= 1);
		for (const rec of strictRes.json.data.recommendations) {
			assert(rec.listing.amenities.includes("Wifi") && rec.listing.amenities.includes("Hot Tub"));
		}
		pass("strictAmenities=true enforces all selected amenities against MongoDB data");

		// 11. SSR Query Prefill on GET /recommendations + non-crashing SSR validation error
		const ssrSearchRes = await client("/recommendations?destination=Manali&maxBudget=5500&guests=4");
		assert.strictEqual(ssrSearchRes.status, 200);
		assert(ssrSearchRes.body.includes("Pinecrest Mountain View Cabin"), "SSR query prefill renders matched listing");
		assert(ssrSearchRes.body.includes(`/listings/${seededListings[0]._id}`), "SSR card links to real listing detail route");
		assert(ssrSearchRes.body.includes("% Match"), "SSR card displays match score badge");

		const ssrInvalidRes = await client("/recommendations?minBudget=9000&maxBudget=2000");
		assert.strictEqual(ssrInvalidRes.status, 200, "Invalid GET query params should render form cleanly with inline validation message");
		assert(
			ssrInvalidRes.body.includes("Maximum budget must be greater than or equal to minimum budget"),
			"Inline SSR validation message should appear",
		);
		pass("GET /recommendations supports SSR prefill links and graceful inline validation alerts");

		// 12. Pagination slicing
		const page1Res = await postAi({ limit: 2, page: 1 });
		const page2Res = await postAi({ limit: 2, page: 2 });
		assert.strictEqual(page1Res.status, 200);
		assert.strictEqual(page2Res.status, 200);
		assert.strictEqual(page1Res.json.data.recommendations.length, 2);
		assert.strictEqual(page1Res.json.data.pagination.hasNextPage, true);
		assert.strictEqual(page2Res.json.data.pagination.hasPrevPage, true);
		const p1Ids = new Set(page1Res.json.data.recommendations.map((r) => String(r.listing._id)));
		for (const rec of page2Res.json.data.recommendations) {
			assert(!p1Ids.has(String(rec.listing._id)), "Page 2 listings must not duplicate Page 1");
		}
		pass("Pagination returns disjoint slices and accurate pagination metadata");

		// 13. Empty search result state
		const emptyRes = await postAi({ destination: "AtlantisNonExistent999" });
		assert.strictEqual(emptyRes.status, 200);
		assert.strictEqual(emptyRes.json.data.recommendations.length, 0);
		assert.strictEqual(emptyRes.json.data.pagination.totalItems, 0);
		assert(emptyRes.json.data.emptyState && emptyRes.json.data.emptyState.suggestions.length > 0);
		pass("Empty search results return helpful suggestions without fabricated properties");

		// 14. Rule-based fallback when Gemini API is unavailable
		mockMode = "outage";
		const fallbackRes = await postAi({
			destination: "Goa",
			additionalPreferences: "beachfront pool villa with wifi",
		});
		assert.strictEqual(fallbackRes.status, 200, "Endpoint must stay operational during Gemini outage");
		assert.strictEqual(fallbackRes.json.data.engineMeta.usedGemini, false);
		assert.strictEqual(fallbackRes.json.data.engineMeta.fallbackUsed, true);
		assert(
			fallbackRes.json.data.recommendations.some((r) => String(r.listing._id) === String(seededListings[3]._id)),
			"Rule-based fallback should retrieve Azure Lagoon Pool Villa in Goa",
		);
		pass("Rule-based fallback delivers verified recommendations seamlessly when Gemini fails");

		// 15. Dedicated AI rate limiter (aiLimiter) check
		let hit429 = false;
		for (let i = 0; i < 6; i++) {
			const rlRes = await postAi(
				{ destination: "Manali" },
				{ "x-test-rate-limit": "1" },
			);
			if (rlRes.status === 429) {
				hit429 = true;
				break;
			}
		}
		assert(hit429, "aiLimiter should return HTTP 429 when request burst exceeds limit");
		pass("aiLimiter protects recommendation endpoint from request bursts (HTTP 429)");

		console.log(`\n=== PHASE 4 RESULT: ${passed}/15 PASSED, 0 FAILED ===\n`);
	} finally {
		try {
			await mongoose.connection.db.dropDatabase();
		} catch {}
		await mongoose.disconnect().catch(() => {});
		await new Promise((r) => appServer.close(r)).catch(() => {});
		await mockGemini.close().catch(() => {});
	}
}

runTests()
	.then(() => {
		process.exit(0);
	})
	.catch((err) => {
		console.error("Phase 4 Test Failure:", err);
		process.exit(1);
	});

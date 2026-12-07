const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_ai_phase5_test";
const FAKE_GEMINI_KEY = "AIzaSyPhase5AssistantSecretDoNotLeak4455";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.UPLOAD_STORAGE = "local";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "phase5_test_session_secret_key_min_32";
process.env.AI_RECOMMENDATIONS_ENABLED = "true";
process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
process.env.GEMINI_MODEL = "gemini-3.8-flash";
process.env.AI_RETRY_ATTEMPTS = "1";
process.env.AI_REQUEST_TIMEOUT_MS = "4000";

async function startMockGeminiServer(responder) {
	const requests = [];
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			requests.push({ url: req.url, body: raw });
			const out = responder(raw);
			const status = out.status || 200;
			res.writeHead(status, { "Content-Type": "application/json" });
			if (status >= 400) {
				res.end(
					JSON.stringify({
						error: { code: status, message: out.message || "Simulated outage" },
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
			payloadStr = typeof body === "string" ? body : JSON.stringify(body);
			if (!reqHeaders["Content-Type"]) {
				reqHeaders["Content-Type"] = "application/json";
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
								cookies[kv.slice(0, eqIdx).trim()] = kv.slice(eqIdx + 1).trim();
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
							// HTML/JS asset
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
			if (payloadStr !== null) req.write(payloadStr);
			req.end();
		});
	};
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA AI PHASE 5: CONVERSATIONAL ASSISTANT TEST SUITE           ");
	console.log("========================================================================\n");

	let mockMode = "normal";
	const mockGemini = await startMockGeminiServer((rawBody) => {
		if (mockMode === "outage") {
			return { status: 503, message: "Gemini temporarily overloaded" };
		}

		let promptText = "";
		try {
			const parsed = JSON.parse(rawBody);
			promptText =
				parsed?.contents?.[0]?.parts?.map((p) => p.text || "").join(" ") || rawBody;
		} catch {
			promptText = rawBody;
		}

		if (promptText.includes("AtlantisNonExistent999")) {
			return {
				status: 200,
				json: {
					intent: "search",
					resetCriteria: false,
					clearFields: [],
					destination: "AtlantisNonExistent999",
					keywords: [],
					propertyTypes: [],
					categories: [],
					amenities: [],
					removedAmenities: [],
					preferHighRating: false,
					missingInfoQuestions: [],
					assistantMessage: "Let me search AtlantisNonExistent999 for you.",
				},
			};
		}

		if (promptText.includes("Show stays within my budget")) {
			return {
				status: 200,
				json: {
					intent: "clarify",
					resetCriteria: false,
					clearFields: [],
					keywords: [],
					propertyTypes: [],
					categories: [],
					amenities: [],
					removedAmenities: [],
					preferHighRating: false,
					missingInfoQuestions: [
						"What is your target nightly budget range (in INR)?",
					],
					assistantMessage: "Please let me know your budget per night.",
				},
			};
		}

		if (promptText.includes("Remove the parking filter and switch destination to Goa")) {
			return {
				status: 200,
				json: {
					intent: "remove_filter",
					resetCriteria: false,
					clearFields: [],
					destination: "Goa",
					keywords: ["beach"],
					propertyTypes: [],
					categories: [],
					amenities: ["Pool"],
					removedAmenities: ["Free Parking"],
					preferHighRating: false,
					missingInfoQuestions: ["Do you have travel dates in mind?"],
					assistantMessage: "Switched to Goa with a pool and removed parking.",
				},
			};
		}

		if (promptText.includes("Actually increase budget to")) {
			return {
				status: 200,
				json: {
					intent: "modify",
					resetCriteria: false,
					clearFields: [],
					maxBudget: 8000,
					keywords: [],
					propertyTypes: [],
					categories: [],
					amenities: ["Wifi"],
					removedAmenities: [],
					preferHighRating: false,
					missingInfoQuestions: [],
					assistantMessage: "Updated budget to ₹8,000 and added Wifi.",
				},
			};
		}

		// Example Phase 5 family prompt
		return {
			status: 200,
			json: {
				intent: "search",
				resetCriteria: false,
				clearFields: [],
				destination: "Manali",
				stayNights: 3,
				guests: 4,
				maxBudget: 5000,
				keywords: ["mountain view"],
				propertyTypes: [],
				categories: ["Mountains"],
				amenities: ["Free Parking"],
				minRating: 4,
				preferHighRating: true,
				travelPurpose: "family",
				removedAmenities: [],
				missingInfoQuestions: [
					"What exact check-in and check-out dates are you considering?",
				],
				assistantMessage: "Looking for mountain-view family stays in Manali under ₹5,000/night.",
			},
		};
	});

	process.env.GEMINI_API_BASE = mockGemini.url;
	const env = require("../config/env");
	env.GEMINI_API_BASE = mockGemini.url;
	env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
	env.AI_RECOMMENDATIONS_ENABLED = true;

	await mongoose.connect(TEST_DB_URL, { serverSelectionTimeoutMS: 5000 });
	await mongoose.connection.db.dropDatabase();

	const User = require("../models/user");
	const Listing = require("../models/listing");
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
		const host = new User({
			email: "host_phase5@manzenia.test",
			username: "phase5host",
			fullName: "Phase 5 Host",
			isVerified: true,
			isSuperhost: true,
		});
		await User.register(host, "HostPass!234");

		seededListings = await Listing.insertMany([
			{
				title: "Himalayan Vista Mountain Retreat",
				description: "Scenic mountain-view family home in Manali with free parking and peaceful cedar woods.",
				image: { url: "https://images.unsplash.com/photo-1518780664697-55e3ad937233?w=800", filename: "m1" },
				price: 4600,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.1892, 32.2432] },
				category: "Mountains",
				propertyType: "Cottage",
				bedrooms: 2,
				bathrooms: 2,
				guests: 5,
				amenities: ["Free Parking", "Wifi", "Kitchen"],
				avgRating: 4.85,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 280,
			},
			{
				title: "Beas Ridge Luxury Chalet",
				description: "Spacious mountain view chalet in Manali with free parking, Wifi and hot tub.",
				image: { url: "https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?w=800", filename: "m2" },
				price: 6800,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.17, 32.26] },
				category: "Mountains",
				propertyType: "Cabin",
				bedrooms: 3,
				bathrooms: 2,
				guests: 6,
				amenities: ["Free Parking", "Wifi", "Hot Tub"],
				avgRating: 4.75,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 190,
			},
			{
				title: "Cedar Creek Affordable Inn",
				description: "Budget friendly Manali hotel room with mountain views.",
				image: { url: "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?w=800", filename: "m3" },
				price: 2900,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.18, 32.24] },
				category: "Mountains",
				propertyType: "Hotel",
				bedrooms: 1,
				bathrooms: 1,
				guests: 4,
				amenities: ["Wifi"],
				avgRating: 4.1,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 140,
			},
			{
				title: "Azure Lagoon Goa Pool Villa",
				description: "Sunlit tropical villa in Goa with private swimming pool and Wifi.",
				image: { url: "https://images.unsplash.com/photo-1582268611958-ebfd161ef9cf?w=800", filename: "g1" },
				price: 7400,
				location: "Goa",
				country: "India",
				geometry: { type: "Point", coordinates: [73.76, 15.55] },
				category: "Amazing Pools",
				propertyType: "Villa",
				bedrooms: 3,
				bathrooms: 3,
				guests: 6,
				amenities: ["Pool", "Wifi", "Air Conditioning"],
				avgRating: 4.9,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 330,
			},
		]);

		// 1. Dedicated SSR GET /assistant chatbot page & security checks
		const pageRes = await client("/assistant");
		assert.strictEqual(pageRes.status, 200, "GET /assistant should return HTTP 200");
		const csrfMatch = pageRes.body.match(/<meta name="csrf-token" content="([^"]+)"/);
		assert(csrfMatch && csrfMatch[1], "CSRF token meta tag should be rendered");
		csrfToken = csrfMatch[1];

		const requiredMarkers = [
			'id="aiChatForm"',
			'id="aiChatInput"',
			'id="aiChatMessages"',
			'id="aiChatResetBtn"',
			'id="aiChatCriteriaChips"',
			"/js/ai-assistant.js",
			"Find affordable hotels in Manali.",
			"Recommend family-friendly properties.",
			"Find properties with swimming pools.",
			"Show stays within my budget.",
			"Find alternatives to this property.",
		];
		for (const marker of requiredMarkers) {
			assert(
				pageRes.body.includes(marker),
				`GET /assistant HTML should include '${marker}'`,
			);
		}
		assert(!pageRes.body.includes(FAKE_GEMINI_KEY), "Must never expose Gemini key in HTML");
		assert(!/\sonclick=|\sonchange=/i.test(pageRes.body), "Must not use inline JS handlers");
		pass("GET /assistant renders chatbot UI, suggested prompts, CSRF meta, and CSP-safe markup");

		// 2. Client asset & navigation preservation
		const jsRes = await client("/js/ai-assistant.js");
		assert.strictEqual(jsRes.status, 200);
		assert(!jsRes.body.includes(FAKE_GEMINI_KEY));

		const navHostRes = await client("/home");
		assert.strictEqual(navHostRes.status, 200);
		assert(navHostRes.body.includes('href="/assistant"'), "Navbar/Home should link to /assistant");

		const recRes = await client("/recommendations");
		assert.strictEqual(recRes.status, 200);
		assert(recRes.body.includes('href="/assistant"'), "Structured form should link to /assistant");
		pass("/js/ai-assistant.js served cleanly and /assistant linked across Manzenia navigation");

		// 3. Initial GET /api/v1/ai/assistant state
		const initStateRes = await client("/api/v1/ai/assistant");
		assert.strictEqual(initStateRes.status, 200);
		assert.strictEqual(initStateRes.json.status, "success");
		assert(Array.isArray(initStateRes.json.data.messages) && initStateRes.json.data.messages.length >= 1);
		assert(Array.isArray(initStateRes.json.data.suggestedPrompts));
		assert(!JSON.stringify(initStateRes.json).includes(FAKE_GEMINI_KEY));
		pass("GET /api/v1/ai/assistant returns initial welcome conversation without secrets");

		const postChat = (urlPath, payload, extraHeaders = {}) =>
			client(urlPath, {
				method: "POST",
				headers: {
					Origin: baseUrl,
					Referer: `${baseUrl}/assistant`,
					Accept: "application/json",
					"X-CSRF-Token": csrfToken,
					...extraHeaders,
				},
				body: payload,
			});

		// 4. CSRF check
		const badCsrf = await client("/api/v1/ai/assistant/message", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json" },
			body: { message: "Find hotels in Manali" },
		});
		assert.strictEqual(badCsrf.status, 403, "Missing CSRF token must return 403");
		pass("POST /api/v1/ai/assistant/message enforces CSRF protection");

		// 5. Validation checks
		const emptyMsgRes = await postChat("/api/v1/ai/assistant/message", { message: "   " });
		assert.strictEqual(emptyMsgRes.status, 400);
		const nosqlMsgRes = await postChat("/api/v1/ai/assistant/message", { message: { $gt: "" } });
		assert.strictEqual(nosqlMsgRes.status, 400);
		const tooLongRes = await postChat("/api/v1/ai/assistant/message", { message: "x".repeat(805) });
		assert.strictEqual(tooLongRes.status, 400);
		const badIdRes = await postChat("/api/v1/ai/assistant/message", {
			message: "",
			referenceListingId: "invalid-id",
		});
		assert.strictEqual(badIdRes.status, 400);
		pass("Joi input validation rejects empty, oversized, malformed ID, and NoSQL operator inputs");

		// 6. Turn 1: Phase 5 Example Prompt (Gemini NLU + MongoDB Verification + Follow-up)
		const turn1Res = await postChat("/api/v1/ai/assistant/message", {
			message:
				"I want to visit Manali with my family for three days. We are four people and have a budget of ₹5,000 per night. I want a mountain-view property with parking and good reviews.",
		});
		assert.strictEqual(turn1Res.status, 200, turn1Res.body);
		const t1 = turn1Res.json.data;
		assert.strictEqual(t1.engineMeta.usedGemini, true);
		assert.strictEqual(t1.criteria.destination, "Manali");
		assert.strictEqual(t1.criteria.guests, 4);
		assert.strictEqual(t1.criteria.maxBudget, 5000);
		assert.strictEqual(t1.criteria.stayNights, 3);
		assert.strictEqual(t1.criteria.travelPurpose, "family");
		assert(t1.criteria.preferredAmenities.includes("Free Parking"));
		assert(t1.recommendations.length >= 2, "Should match Manali properties under ₹5,000");
		assert(
			t1.recommendations.every((r) => r.listing.price <= 5000 && r.listing.guests >= 4),
			"MongoDB constraints must be strictly respected",
		);
		assert.strictEqual(
			String(t1.recommendations[0].listing._id),
			String(seededListings[0]._id),
			"Himalayan Vista Mountain Retreat should rank #1",
		);
		assert(
			Array.isArray(t1.followUpQuestions) && t1.followUpQuestions.length >= 1,
			"Should ask helpful follow-up question for missing calendar dates",
		);
		pass("Turn 1 extracts Phase 5 example prompt via Gemini, verifies MongoDB matches, and asks date follow-up");

		// 7. Turn 2: Modify preferences incrementally preserving context
		const turn2Res = await postChat("/api/v1/ai/assistant/message", {
			message: "Actually increase budget to ₹8,000 and add Wifi",
		});
		assert.strictEqual(turn2Res.status, 200);
		const t2 = turn2Res.json.data;
		assert.strictEqual(t2.criteria.destination, "Manali", "Destination should persist across turns");
		assert.strictEqual(t2.criteria.guests, 4, "Guest count should persist across turns");
		assert.strictEqual(t2.criteria.maxBudget, 8000, "Max budget should update to 8000");
		assert(t2.criteria.preferredAmenities.includes("Free Parking"));
		assert(t2.criteria.preferredAmenities.includes("Wifi"));
		assert(
			t2.recommendations.some((r) => String(r.listing._id) === String(seededListings[1]._id)),
			"Raising budget to ₹8,000 should unlock Beas Ridge Luxury Chalet (₹6,800)",
		);
		pass("Turn 2 modifies budget & amenities while preserving conversation context");

		// 8. Turn 3: Remove filter & switch destination
		const turn3Res = await postChat("/api/v1/ai/assistant/message", {
			message: "Remove the parking filter and switch destination to Goa with swimming pool",
		});
		assert.strictEqual(turn3Res.status, 200);
		const t3 = turn3Res.json.data;
		assert.strictEqual(t3.criteria.destination, "Goa");
		assert(!t3.criteria.preferredAmenities.includes("Free Parking"), "Parking filter must be removed");
		assert(t3.criteria.preferredAmenities.includes("Pool"), "Pool filter must be added");
		assert(
			t3.recommendations.some((r) => String(r.listing._id) === String(seededListings[3]._id)),
			"Should recommend Azure Lagoon Goa Pool Villa",
		);
		pass("Turn 3 removes previous amenity filter and switches destination cleanly");

		// 9. Session reload persists SSR chat cards & criteria
		const reloadRes = await client("/assistant");
		assert.strictEqual(reloadRes.status, 200);
		assert(reloadRes.body.includes("Azure Lagoon Goa Pool Villa"));
		assert(reloadRes.body.includes("Manali") && reloadRes.body.includes("Goa"));
		pass("GET /assistant restores conversation turns and verified property cards from session");

		// 10. "Find alternatives to this property"
		const altRes = await postChat("/api/v1/ai/assistant/message", {
			message: "",
			referenceListingId: String(seededListings[0]._id), // Himalayan Vista Mountain Retreat
		});
		assert.strictEqual(altRes.status, 200);
		const altIds = altRes.json.data.recommendations.map((r) => String(r.listing._id));
		assert(
			!altIds.includes(String(seededListings[0]._id)),
			"Alternatives must exclude the target listing itself",
		);
		assert(altIds.length >= 1, "Alternatives search should return real Manali alternatives");
		assert(altRes.json.data.reply.includes("Himalayan Vista Mountain Retreat"));
		pass("Find alternatives returns verified nearby alternatives excluding the selected property");

		// 11. Restart conversation + missing info prompt handling
		const resetRes = await postChat("/api/v1/ai/assistant/reset", {});
		assert.strictEqual(resetRes.status, 200);
		assert.strictEqual(resetRes.json.data.criteria.destination, null);
		assert.strictEqual(resetRes.json.data.criteria.maxBudget, null);
		assert.strictEqual(resetRes.json.data.messages.length, 1);

		const clarifyBudgetRes = await postChat("/api/v1/ai/assistant/message", {
			message: "Show stays within my budget.",
		});
		assert.strictEqual(clarifyBudgetRes.status, 200);
		assert(
			/budget/i.test(clarifyBudgetRes.json.data.reply),
			"Asking 'within my budget' without prior budget should ask follow-up for budget",
		);
		assert.strictEqual(clarifyBudgetRes.json.data.recommendations.length, 0);
		pass("Conversation restart clears criteria and assistant asks follow-up when budget is missing");

		// 12. Empty results graceful handling
		const emptyRes = await postChat("/api/v1/ai/assistant/message", {
			message: "Find stays in AtlantisNonExistent999",
		});
		assert.strictEqual(emptyRes.status, 200);
		assert.strictEqual(emptyRes.json.data.recommendations.length, 0);
		assert(emptyRes.json.data.emptyState && emptyRes.json.data.emptyState.suggestions.length > 0);
		pass("Empty search results provide clear feedback and factual suggestions");

		// Reset before offline fallback sequence
		await postChat("/api/v1/ai/assistant/reset", {});

		// 13. Gemini 503 outage -> multi-turn rule-based conversational fallback
		mockMode = "outage";
		const offTurn1 = await postChat("/api/v1/ai/assistant/message", {
			message: "I want to visit Manali for 4 guests under ₹5000 with parking",
		});
		assert.strictEqual(offTurn1.status, 200);
		assert.strictEqual(offTurn1.json.data.engineMeta.usedGemini, false);
		assert.strictEqual(offTurn1.json.data.engineMeta.fallbackUsed, true);
		assert.strictEqual(offTurn1.json.data.criteria.destination, "Manali");
		assert.strictEqual(offTurn1.json.data.criteria.maxBudget, 5000);
		assert(offTurn1.json.data.recommendations.length >= 1);

		const offTurn2 = await postChat("/api/v1/ai/assistant/message", {
			message: "Change budget to ₹7000 and remove parking",
		});
		assert.strictEqual(offTurn2.status, 200);
		assert.strictEqual(offTurn2.json.data.engineMeta.fallbackUsed, true);
		assert.strictEqual(offTurn2.json.data.criteria.destination, "Manali");
		assert.strictEqual(offTurn2.json.data.criteria.maxBudget, 7000);
		assert(!offTurn2.json.data.criteria.preferredAmenities.includes("Free Parking"));
		assert(
			offTurn2.json.data.recommendations.some(
				(r) => String(r.listing._id) === String(seededListings[1]._id),
			),
		);
		pass("Rule-based fallback supports multi-turn context, updates, and filter removal during Gemini outage");

		// 14. aiLimiter protection check
		let hit429 = false;
		for (let i = 0; i < 6; i++) {
			const rl = await postChat(
				"/api/v1/ai/assistant/message",
				{ message: "Manali stays" },
				{ "x-test-rate-limit": "1" },
			);
			if (rl.status === 429) {
				hit429 = true;
				break;
			}
		}
		assert(hit429, "aiLimiter should return HTTP 429 when chat request burst exceeds limit");
		pass("aiLimiter protects conversational assistant endpoint (HTTP 429)");

		console.log(`\n=== PHASE 5 RESULT: ${passed}/14 PASSED, 0 FAILED ===\n`);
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
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 5 Test Failure:", err);
		process.exit(1);
	});

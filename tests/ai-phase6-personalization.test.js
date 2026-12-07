const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_ai_phase6_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.UPLOAD_STORAGE = "local";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "phase6_test_session_secret_key_min_32";
process.env.AI_RECOMMENDATIONS_ENABLED = "false";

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
						} catch {}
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

function futureDateObj(daysAhead) {
	return new Date(Date.now() + daysAhead * 86400000);
}

async function loginClient(client, baseUrl, username, password) {
	const loginPage = await client("/login");
	const csrfMatch = loginPage.body.match(/name="_csrf" value="([^"]+)"/) ||
		loginPage.body.match(/<meta name="csrf-token" content="([^"]+)"/);
	const csrf = csrfMatch ? csrfMatch[1] : "";

	const formBody = new URLSearchParams({
		username,
		password,
		_csrf: csrf,
	}).toString();

	const res = await client("/login", {
		method: "POST",
		headers: {
			Origin: baseUrl,
			Referer: `${baseUrl}/login`,
			"Content-Type": "application/x-www-form-urlencoded",
		},
		body: formBody,
	});
	assert(res.status === 302 || res.status === 200, `Expected login redirect/200, got ${res.status}`);

	const recPage = await client("/recommendations");
	const tokenMatch = recPage.body.match(/<meta name="csrf-token" content="([^"]+)"/);
	return tokenMatch ? tokenMatch[1] : csrf;
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA AI PHASE 6: PERSONALIZATION & PRIVACY TEST SUITE          ");
	console.log("========================================================================\n");

	await mongoose.connect(TEST_DB_URL, { serverSelectionTimeoutMS: 5000 });
	await mongoose.connection.db.dropDatabase();

	const User = require("../models/user");
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const PersonalizationService = require("../services/personalization.service");
	const app = require("../app");

	const appServer = http.createServer(app);
	await new Promise((resolve, reject) => {
		appServer.on("error", reject);
		appServer.listen(0, "127.0.0.1", resolve);
	});
	const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

	let passed = 0;
	const pass = (name) => {
		passed++;
		console.log(`  [PASS] ${name}`);
	};

	try {
		const host = new User({
			email: "host_phase6@manzenia.test",
			username: "phase6host",
			fullName: "Phase 6 Host",
			emailVerified: true,
			isSuperhost: true,
		});
		await User.register(host, "HostPass!234");

		const userA = new User({
			email: "alice_phase6@manzenia.test",
			username: "alicep6",
			fullName: "Alice Traveler",
			phone: "9998887776",
			city: "Pune",
			emailVerified: true,
		});
		await User.register(userA, "AlicePass!234");

		const userB = new User({
			email: "bob_phase6@manzenia.test",
			username: "bobp6",
			fullName: "Bob Explorer",
			phone: "8887776665",
			city: "Mumbai",
			emailVerified: true,
		});
		await User.register(userB, "BobPass!234");

		const listings = await Listing.insertMany([
			{
				title: "Cedarcrest Mountain Cabin",
				description: "Peaceful timber cabin in Manali with Free Parking and Wifi.",
				image: { url: "https://images.unsplash.com/photo-1518780664697-55e3ad937233?w=800", filename: "p6_1" },
				price: 4500,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.18, 32.24] },
				category: "Mountains",
				propertyType: "Cabin",
				bedrooms: 2,
				bathrooms: 2,
				guests: 4,
				amenities: ["Wifi", "Free Parking", "Kitchen"],
				avgRating: 4.8,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 180,
			},
			{
				title: "Solang Pine Peak Cabin",
				description: "Cosy mountain cabin in Manali near ski slopes with parking and fireplace.",
				image: { url: "https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?w=800", filename: "p6_2" },
				price: 4800,
				location: "Manali",
				country: "India",
				geometry: { type: "Point", coordinates: [77.16, 32.31] },
				category: "Mountains",
				propertyType: "Cabin",
				bedrooms: 2,
				bathrooms: 2,
				guests: 4,
				amenities: ["Wifi", "Free Parking", "Kitchen"],
				avgRating: 4.7,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 110,
			},
			{
				title: "Sunset Cove Goa Pool Villa",
				description: "Bright beachside pool villa in Goa with private swimming pool and AC.",
				image: { url: "https://images.unsplash.com/photo-1582268611958-ebfd161ef9cf?w=800", filename: "p6_3" },
				price: 6200,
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
				views: 310,
			},
			{
				title: "Palm Breeze Goa Poolside Villa",
				description: "Luxury pool villa in Goa ideal for coastal retreats.",
				image: { url: "https://images.unsplash.com/photo-1505693416388-ac5ce068fe85?w=800", filename: "p6_4" },
				price: 5900,
				location: "Goa",
				country: "India",
				geometry: { type: "Point", coordinates: [73.77, 15.56] },
				category: "Amazing Pools",
				propertyType: "Villa",
				bedrooms: 3,
				bathrooms: 2,
				guests: 6,
				amenities: ["Pool", "Wifi", "Air Conditioning"],
				avgRating: 4.75,
				reviews: [],
				owner: host._id,
				status: "published",
				views: 95,
			},
			{
				title: "Unpublished Draft Villa",
				description: "Draft stay that must never appear in recommendations.",
				image: { url: "/images/listing-placeholder.jpg", filename: "p6_draft" },
				price: 2000,
				location: "Manali",
				country: "India",
				category: "Mountains",
				propertyType: "Villa",
				guests: 4,
				amenities: ["Wifi"],
				avgRating: 5.0,
				owner: host._id,
				status: "draft",
				views: 999,
			},
		]);

		// Genuine confirmed bookings (2 for Sunset Cove Goa, 1 for Cedarcrest Manali)
		await Booking.insertMany([
			{
				listing: listings[2]._id,
				user: userB._id,
				checkIn: futureDateObj(20),
				checkOut: futureDateObj(23),
				guests: 4,
				totalNights: 3,
				nightlyPrice: 6200,
				totalPrice: 18600,
				status: "confirmed",
				paymentStatus: "paid",
			},
			{
				listing: listings[2]._id,
				user: userB._id,
				checkIn: futureDateObj(30),
				checkOut: futureDateObj(32),
				guests: 2,
				totalNights: 2,
				nightlyPrice: 6200,
				totalPrice: 12400,
				status: "completed",
				paymentStatus: "paid",
			},
			{
				listing: listings[0]._id,
				user: userA._id,
				checkIn: futureDateObj(40),
				checkOut: futureDateObj(42),
				guests: 3,
				totalNights: 2,
				nightlyPrice: 4500,
				totalPrice: 9000,
				status: "confirmed",
				paymentStatus: "paid",
			},
		]);

		// 1. Cold-start recommendation behavior for anonymous new visitor without history
		const anonClient = createHttpClient(baseUrl);
		const coldRes = await anonClient("/api/v1/ai/personalized");
		assert.strictEqual(coldRes.status, 200);
		assert.strictEqual(coldRes.json.data.personalized, false);
		assert.strictEqual(coldRes.json.data.coldStart, true);
		assert.strictEqual(coldRes.json.data.profileSummary.hasHistory, false);
		assert.deepStrictEqual(coldRes.json.data.recentlyViewed, []);
		assert(coldRes.json.data.recommendations.length >= 4, "Cold-start visitor should receive popular recommendations");
		assert(
			!coldRes.json.data.recommendations.some((r) => String(r.listing._id) === String(listings[4]._id)),
			"Draft listings must never appear in recommendations",
		);
		assert(
			String(coldRes.headers["cache-control"] || "").includes("no-store"),
			"Personalized endpoint should use private no-store cache headers",
		);
		pass("Cold-start visitor with zero history receives verified popular stays without errors");

		// 2. Popular listings computed from genuine MongoDB views/ratings/bookings
		const popRes = await anonClient("/api/v1/ai/popular");
		assert.strictEqual(popRes.status, 200);
		const popItems = popRes.json.data.popular;
		assert.strictEqual(
			String(popItems[0].listing._id),
			String(listings[2]._id),
			"Sunset Cove Goa (2 confirmed bookings + 310 views + 4.9★) should lead genuine popularity",
		);
		assert.strictEqual(popItems[0].popularityStats.confirmedBookings, 2);
		assert.strictEqual(popItems[0].popularityStats.views, 310);
		assert(!popItems.some((p) => String(p.listing._id) === String(listings[4]._id)));
		pass("GET /api/v1/ai/popular computes ranking from genuine views, ratings, and bookings");

		// 3. Similar property suggestions (API + SSR /listings/:id)
		const simRes = await anonClient(`/api/v1/ai/listings/${listings[0]._id}/similar`);
		assert.strictEqual(simRes.status, 200);
		const simList = simRes.json.data.similarListings;
		assert(simList.length >= 2);
		assert(
			!simList.some((s) => String(s.listing._id) === String(listings[0]._id)),
			"Similar stays must exclude the reference listing itself",
		);
		assert.strictEqual(
			String(simList[0].listing._id),
			String(listings[1]._id),
			"Solang Pine Peak Cabin (same Manali + Cabin + Mountains + Wifi/Parking + price) should rank #1 similar to Cedarcrest",
		);
		assert.strictEqual((await anonClient("/api/v1/ai/listings/bad-id/similar")).status, 400);
		assert.strictEqual(
			(await anonClient(`/api/v1/ai/listings/${new mongoose.Types.ObjectId()}/similar`)).status,
			404,
		);

		const showPageRes = await anonClient(`/listings/${listings[0]._id}`);
		assert.strictEqual(showPageRes.status, 200);
		assert(showPageRes.body.includes("Similar Stays You Might Like"));
		assert(showPageRes.body.includes("Solang Pine Peak Cabin"));
		assert(showPageRes.body.includes(`/assistant?listingId=${listings[0]._id}`));
		pass("Similar properties API & SSR /listings/:id section return verified attribute matches");

		// 4. User A activity accumulation (viewed, searched, wishlisted, preferences, booked)
		const clientA = createHttpClient(baseUrl);
		const csrfA = await loginClient(clientA, baseUrl, "alicep6", "AlicePass!234");

		// View listings 0 and 1 via real show routes
		await clientA(`/listings/${listings[0]._id}`);
		await clientA(`/listings/${listings[1]._id}`);

		const rvResA = await clientA("/api/v1/ai/activity/recently-viewed");
		assert.strictEqual(rvResA.status, 200);
		assert.strictEqual(rvResA.json.data.recentlyViewed.length, 2);
		assert.strictEqual(
			String(rvResA.json.data.recentlyViewed[0]._id),
			String(listings[1]._id),
			"Most recently viewed listing must appear first",
		);

		// Perform search + save wishlist + submit AI form preferences
		await clientA("/listings?q=Manali&category=Mountains");

		// Ensure CSRF enforced on wishlist & delete
		const badWishCsrf = await clientA("/api/v1/ai/activity/wishlist", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json" },
			body: { listingId: String(listings[1]._id), action: "add" },
		});
		assert.strictEqual(badWishCsrf.status, 403, "Wishlist activity mutation requires CSRF");

		const wishRes = await clientA("/api/v1/ai/activity/wishlist", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
			body: { listingId: String(listings[1]._id), action: "add" },
		});
		assert.strictEqual(wishRes.status, 200);
		assert.strictEqual(wishRes.json.data.saved, true);

		await clientA("/api/v1/ai/recommendations", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
			body: {
				destination: "Manali",
				preferredAmenities: ["Free Parking", "Kitchen"],
				travelPurpose: "family",
			},
		});

		const persA = await clientA("/api/v1/ai/personalized");
		assert.strictEqual(persA.status, 200);
		assert.strictEqual(persA.json.data.personalized, true);
		const sigA = persA.json.data.profileSummary.signalCounts;
		assert(sigA.viewed >= 2 && sigA.wishlisted >= 1 && sigA.bookings >= 1 && sigA.searches >= 1 && sigA.preferences >= 1);
		assert(
			["Manali", "Mountains"].includes(
				persA.json.data.recommendations[0].listing.location,
			),
			"User A personalized top match should reflect Manali/Mountains affinity",
		);
		assert(
			persA.json.data.recommendations[0].personalizationReasons.length > 0,
			"Personalized cards should explain affinity alignment safely",
		);

		// SSR /recommendations displays Recently Viewed & Personalized sections cleanly for Alice
		const recSsrA = await clientA("/recommendations");
		assert.strictEqual(recSsrA.status, 200);
		assert(recSsrA.body.includes("Recommended Based on Your Activity"));
		assert(recSsrA.body.includes("Recently Viewed Stays"));
		pass("User A personalized ranking incorporates views, wishlist, bookings, searches, and preferences");

		// 5. Differential personalized ranking for User B (Goa + Pool affinity) on identical empty query
		const clientB = createHttpClient(baseUrl);
		await loginClient(clientB, baseUrl, "bobp6", "BobPass!234");
		// Bob already has 2 Goa bookings; let's also view Palm Breeze Goa Poolside Villa
		await clientB(`/listings/${listings[3]._id}`);

		const broadFormA = await clientA("/api/v1/ai/recommendations", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
			body: {},
		});
		const csrfB = await (async () => {
			const p = await clientB("/recommendations");
			return p.body.match(/<meta name="csrf-token" content="([^"]+)"/)[1];
		})();
		const broadFormB = await clientB("/api/v1/ai/recommendations", {
			method: "POST",
			headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfB },
			body: {},
		});
		assert.strictEqual(broadFormA.json.data.recommendations[0].listing.location, "Manali");
		assert.strictEqual(broadFormB.json.data.recommendations[0].listing.location, "Goa");
		pass("Personalization shifts ranking dynamically per user for identical broad queries");

		// 6. Strict Privacy & Authorization Isolation Checks
		// User B must NOT see User A's recently viewed or User A's wishlist or searches
		const rvResB = await clientB("/api/v1/ai/activity/recently-viewed");
		assert.strictEqual(rvResB.status, 200);
		assert.strictEqual(rvResB.json.data.recentlyViewed.length, 1);
		assert.strictEqual(String(rvResB.json.data.recentlyViewed[0]._id), String(listings[3]._id));

		const persB = await clientB("/api/v1/ai/personalized");
		assert.strictEqual(persB.json.data.profileSummary.signalCounts.wishlisted, 0);
		assert(
			!persB.json.data.profileSummary.topInterests.locations.includes("Manali"),
			"User B profile must never leak User A's Manali interests",
		);

		// Parameter tampering (userId spoofing) MUST be blocked with HTTP 403
		assert.strictEqual(
			(await clientA(`/api/v1/ai/personalized?userId=${userB._id}`)).status,
			403,
			"Cross-user userId override on /personalized must return 403",
		);
		assert.strictEqual(
			(await clientA(`/api/v1/ai/activity/recently-viewed?userId=${userB._id}`)).status,
			403,
			"Cross-user userId override on /recently-viewed must return 403",
		);
		assert.strictEqual(
			(
				await clientA("/api/v1/ai/activity/wishlist", {
					method: "POST",
					headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
					body: { listingId: String(listings[0]._id), action: "add", userId: String(userB._id) },
				})
			).status,
			403,
			"Cross-user userId override on wishlist POST must return 403",
		);
		assert.strictEqual(
			(
				await clientA(`/api/v1/ai/activity?userId=${userB._id}`, {
					method: "DELETE",
					headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
				})
			).status,
			403,
			"Cross-user userId override on DELETE activity must return 403",
		);

		// Verify User.toJSON() and public profile NEVER expose aiActivity or PII
		const userFresh = await User.findById(userA._id).select("+aiActivity");
		const serializedUser = JSON.stringify(userFresh.toJSON());
		assert(!serializedUser.includes("aiActivity"), "User.toJSON() must strip aiActivity");
		assert(!serializedUser.includes("recentlyViewed"), "User.toJSON() must strip recentlyViewed");

		const profileSerializeCheck = await PersonalizationService.buildPreferenceProfile({
			user: userA,
			session: {},
			query: {},
			body: {},
		});
		const affJson = JSON.stringify(profileSerializeCheck);
		assert(!affJson.includes("9998887776") && !affJson.includes("alice_phase6"), "Preference profile must not store PII/phone/email");
		pass("Cross-user isolation, 403 authorization guards, and non-PII profile boundaries verified");

		// 7. User A clears own browsing & preference history cleanly via privacy endpoint
		const delRes = await clientA("/api/v1/ai/activity", {
			method: "DELETE",
			headers: { Origin: baseUrl, Accept: "application/json", "X-CSRF-Token": csrfA },
		});
		assert.strictEqual(delRes.status, 200);
		const rvAfterClear = await clientA("/api/v1/ai/activity/recently-viewed");
		assert.strictEqual(rvAfterClear.json.data.recentlyViewed.length, 0);
		const persAfterClear = await clientA("/api/v1/ai/personalized");
		assert.strictEqual(persAfterClear.json.data.profileSummary.signalCounts.viewed, 0);
		assert.strictEqual(persAfterClear.json.data.profileSummary.signalCounts.wishlisted, 0);
		assert.strictEqual(persAfterClear.json.data.profileSummary.signalCounts.searches, 0);
		assert.strictEqual(
			persAfterClear.json.data.profileSummary.signalCounts.bookings,
			1,
			"Clearing browsing activity preserves genuine past Bookings while wiping tracking history",
		);
		pass("DELETE /api/v1/ai/activity clears browsing/search/wishlist history safely while preserving real bookings");

		// 8. Logout isolation check (new session after logout sees cold-start rather than logged-out user history)
		const logoutPage = await clientB("/recommendations");
		const csrfLogout = logoutPage.body.match(/<meta name="csrf-token" content="([^"]+)"/)[1];
		await clientB("/logout", {
			method: "POST",
			headers: {
				Origin: baseUrl,
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body: new URLSearchParams({ _csrf: csrfLogout }).toString(),
		});
		const afterLogoutPers = await clientB("/api/v1/ai/personalized");
		assert.strictEqual(afterLogoutPers.json.data.personalized, false);
		assert.strictEqual(afterLogoutPers.json.data.coldStart, true);
		assert.strictEqual(afterLogoutPers.json.data.recentlyViewed.length, 0);
		pass("Logging out clears session personalization so subsequent visitors start clean");

		console.log(`\n=== PHASE 6 RESULT: ${passed}/8 PASSED, 0 FAILED ===\n`);
	} finally {
		try {
			await mongoose.connection.db.dropDatabase();
		} catch {}
		await mongoose.disconnect().catch(() => {});
		await new Promise((r) => appServer.close(r)).catch(() => {});
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 6 Test Failure:", err);
		process.exit(1);
	});

const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase3_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase3_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase3_guest_token_secret_min_32";

/**
 * Lightweight stateful cookie + HTTP client bound to an ephemeral local test server.
 */
function createHttpClient(baseUrl) {
	const cookies = new Map();

	function storeSetCookies(headers) {
		const rawList = headers["set-cookie"];
		if (!rawList) return;
		const arr = Array.isArray(rawList) ? rawList : [rawList];
		for (const cookieStr of arr) {
			const [pair] = cookieStr.split(";");
			const eqIdx = pair.indexOf("=");
			if (eqIdx > 0) {
				const name = pair.slice(0, eqIdx).trim();
				const value = pair.slice(eqIdx + 1).trim();
				if (value) {
					cookies.set(name, value);
				} else {
					cookies.delete(name);
				}
			}
		}
	}

	function getCookieHeader() {
		if (!cookies.size) return "";
		return Array.from(cookies.entries())
			.map(([k, v]) => `${k}=${v}`)
			.join("; ");
	}

	function request(method, reqPath, { headers = {}, body = null } = {}) {
		return new Promise((resolve, reject) => {
			const target = new URL(reqPath, baseUrl);
			const reqHeaders = { ...headers };
			const cookieHeader = getCookieHeader();
			if (cookieHeader) {
				reqHeaders.Cookie = cookieHeader;
			}
			let payload = null;
			if (body !== null && body !== undefined) {
				if (Buffer.isBuffer(body) || typeof body === "string") {
					payload = body;
				} else if (body instanceof URLSearchParams) {
					payload = body.toString();
					reqHeaders["Content-Type"] =
						reqHeaders["Content-Type"] || "application/x-www-form-urlencoded";
				} else {
					payload = JSON.stringify(body);
					reqHeaders["Content-Type"] = reqHeaders["Content-Type"] || "application/json";
				}
				reqHeaders["Content-Length"] = Buffer.byteLength(payload);
			}

			const req = http.request(
				{
					hostname: target.hostname,
					port: target.port,
					path: `${target.pathname}${target.search}`,
					method,
					headers: reqHeaders,
				},
				(res) => {
					storeSetCookies(res.headers);
					const chunks = [];
					res.on("data", (chunk) => chunks.push(chunk));
					res.on("end", () => {
						const text = Buffer.concat(chunks).toString("utf8");
						let json = null;
						if (String(res.headers["content-type"] || "").includes("application/json")) {
							try {
								json = JSON.parse(text);
							} catch {}
						}
						resolve({
							status: res.statusCode,
							headers: res.headers,
							text,
							json,
						});
					});
				}
			);
			req.on("error", reject);
			if (payload !== null) {
				req.write(payload);
			}
			req.end();
		});
	}

	async function fetchCsrf(pagePath = "/login") {
		const res = await request("GET", pagePath);
		const match = res.text.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
		return match ? match[1] : "";
	}

	async function login(username, password) {
		const csrf = await fetchCsrf("/login");
		const form = new URLSearchParams();
		form.append("_csrf", csrf);
		form.append("username", username);
		form.append("password", password);
		const res = await request("POST", "/login", {
			body: form,
			headers: { Origin: baseUrl },
		});
		assert.strictEqual(res.status, 302, `Expected 302 login redirect for ${username}, got ${res.status}`);
		assert(
			!String(res.headers.location || "").includes("/login"),
			`Login failed for ${username}, redirected to ${res.headers.location}`
		);
		return fetchCsrf("/listings");
	}

	return { request, fetchCsrf, login, cookies };
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 3: KNOWLEDGE BASE & ADMIN GOVERNANCE ");
	console.log("========================================================================\n");

	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`  [PASS] ${label}`);
	};

	const { connectDB, disconnectDB, syncAllIndexes } = require("../config/database");
	await connectDB(TEST_DB_URL);
	await mongoose.connection.db.dropDatabase();
	await syncAllIndexes();

	const User = require("../models/user");
	const SupportKnowledgeItem = require("../models/supportKnowledgeItem");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportSettings = require("../models/supportSettings");
	const SupportKnowledgeService = require("../services/supportKnowledge.service");
	const SupportFoundationService = require("../services/supportFoundation.service");
	const app = require("../app");

	let server = null;
	try {
		// Create Admin & Standard Traveler users
		const adminUser = await User.register(
			new User({
				username: "supportadmin",
				email: "supportadmin@manzenia.test",
				role: "admin",
				emailVerified: true,
			}),
			"AdminPass!234"
		);

		await User.register(
			new User({
				username: "regularguest",
				email: "guest@manzenia.test",
				role: "traveler",
				emailVerified: true,
			}),
			"GuestPass!234"
		);

		// ------------------------------------------------------------------
		// 1. Seeded Knowledge, Non-Clobbering Restore, Search & Localization
		// ------------------------------------------------------------------
		SupportKnowledgeService.resetStateForTests();
		const seedRes = await SupportKnowledgeService.ensureDefaultKnowledgeSeeded();
		assert(seedRes.seeded >= 10, "Should seed >= 10 verified Manzenia knowledge entries");
		const totalSeeded = await SupportKnowledgeItem.countDocuments();
		assert.strictEqual(totalSeeded, seedRes.seeded);
		assert.strictEqual(totalSeeded, 11);
		pass(`Verified knowledge seed initialized (${totalSeeded} bilingual entries)`);

		// Customize one seeded item and delete another, then verify restoreMissingDefaults preserves edit & restores deleted
		const allSeeded = await SupportKnowledgeItem.find().sort({ displayOrder: 1 }).lean();
		const policyDoc = allSeeded.find((d) => d.isOfficialPolicy && d.policySourceUrl);
		const removableDoc = allSeeded.find((d) => String(d._id) !== String(policyDoc?._id));
		assert(policyDoc, "Official policy seed entry with policySourceUrl must exist");
		assert(removableDoc, "Second seeded entry must exist");
		await SupportKnowledgeService.updateKnowledgeItem(
			policyDoc._id,
			{ summary: "Custom admin-edited summary for policy entry." },
			adminUser
		);
		await SupportKnowledgeItem.deleteOne({ slug: removableDoc.slug });
		const restoreRes = await SupportKnowledgeService.restoreMissingDefaults(adminUser);
		assert.strictEqual(restoreRes.inserted, 1, "Only the deleted seed slug should be restored");
		const afterRestore = await SupportKnowledgeItem.findOne({ slug: policyDoc.slug });
		assert.strictEqual(afterRestore.summary, "Custom admin-edited summary for policy entry.");
		const restoredOther = await SupportKnowledgeItem.findOne({ slug: removableDoc.slug });
		assert(restoredOther, "Deleted seed slug must be restored by restoreMissingDefaults");
		pass("restoreMissingDefaults restores missing slugs without overwriting admin edits");

		// Search in English & Hindi + cache invalidation check
		const enSearch = await SupportKnowledgeService.searchKnowledge({
			query: "Razorpay UPI refund",
			language: "en",
			publishedOnly: true,
		});
		assert(enSearch.items.length >= 1, "English search should match payment/refund entries");

		const hiSearch = await SupportKnowledgeService.searchKnowledge({
			query: "भुगतान",
			language: "hi",
			publishedOnly: true,
		});
		assert(hiSearch.items.length >= 1, "Hindi Devanagari search should match Hindi entries");
		assert.strictEqual(hiSearch.items[0].resolvedLanguage, "hi");
		assert.strictEqual(hiSearch.items[0].translationAvailable, true);
		pass("Multilingual knowledge search supports English and Hindi queries");

		// Cache invalidation: create published item, verify search finds it, unpublish it, verify immediately hidden
		const ephemeral = await SupportKnowledgeService.createKnowledgeItem(
			{
				type: "faq",
				category: "technical",
				title: "Unique Solstice Cache Invalidation Check",
				summary: "Solstice verification summary",
				content: "Solstice token XYZ987 verification body content.",
				keywords: ["solstice987"],
				isPublished: true,
			},
			adminUser
		);
		const cacheWarmSearch = await SupportKnowledgeService.searchKnowledge({
			query: "Solstice",
			language: "en",
			publishedOnly: true,
		});
		assert.strictEqual(cacheWarmSearch.items.length, 1);

		await SupportKnowledgeService.toggleKnowledgePublish(ephemeral._id, adminUser);
		const afterUnpublishSearch = await SupportKnowledgeService.searchKnowledge({
			query: "Solstice",
			language: "en",
			publishedOnly: true,
		});
		assert.strictEqual(
			afterUnpublishSearch.items.length,
			0,
			"Unpublished item must disappear immediately from public knowledge search"
		);
		await SupportKnowledgeService.deleteKnowledgeItem(ephemeral._id, adminUser);
		pass("Cache invalidates immediately when publishing status changes");

		// ------------------------------------------------------------------
		// 2. Start Ephemeral HTTP Server & Verify Strict RBAC + CSRF
		// ------------------------------------------------------------------
		server = http.createServer(app);
		await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
		const { port } = server.address();
		const baseUrl = `http://127.0.0.1:${port}`;

		const anonClient = createHttpClient(baseUrl);
		const anonSsr = await anonClient.request("GET", "/admin/support/knowledge");
		assert.strictEqual(anonSsr.status, 302, "Anonymous SSR access must redirect to /login");
		assert(String(anonSsr.headers.location || "").includes("/login"));

		const anonApi = await anonClient.request("GET", "/api/v1/admin/support/knowledge");
		assert.strictEqual(anonApi.status, 401, "Anonymous Admin Support API must return 401");

		const anonSettingsApi = await anonClient.request("GET", "/api/v1/admin/support/settings");
		assert.strictEqual(anonSettingsApi.status, 401);
		pass("Anonymous users blocked from admin support SSR routes and APIs");

		// Standard non-admin user blocked (redirected from SSR admin, 403 on API)
		const guestClient = createHttpClient(baseUrl);
		await guestClient.login("regularguest", "GuestPass!234");
		const guestSsr = await guestClient.request("GET", "/admin/support/knowledge");
		assert.strictEqual(guestSsr.status, 302, "Non-admin user must be redirected away from SSR support admin");
		assert.strictEqual(guestSsr.headers.location, "/listings");
		const guestSettingsSsr = await guestClient.request("GET", "/admin/support/settings");
		assert.strictEqual(guestSettingsSsr.status, 302);
		assert.strictEqual(guestSettingsSsr.headers.location, "/listings");
		const guestApi = await guestClient.request("GET", "/api/v1/admin/support/knowledge");
		assert.strictEqual(guestApi.status, 403, "Non-admin user must get 403 on API support admin");
		pass("Non-admin authenticated travelers strictly denied access (SSR 302 redirect & API 403)");

		// ------------------------------------------------------------------
		// 3. Admin SSR Console, CSRF Check, Create/Edit/Preview/Toggle/Delete
		// ------------------------------------------------------------------
		const adminClient = createHttpClient(baseUrl);
		const adminCsrf = await adminClient.login("supportadmin", "AdminPass!234");

		const dashRes = await adminClient.request("GET", "/admin");
		assert.strictEqual(dashRes.status, 200);
		assert(dashRes.text.includes("/admin/support/knowledge"), "Admin dashboard links to Knowledge Base");
		assert(dashRes.text.includes("/admin/support/settings"), "Admin dashboard links to Chatbot Settings");

		const listRes = await adminClient.request("GET", "/admin/support/knowledge");
		assert.strictEqual(listRes.status, 200);
		assert(listRes.text.includes("Support Knowledge Base"));

		const newFormRes = await adminClient.request("GET", "/admin/support/knowledge/new");
		assert.strictEqual(newFormRes.status, 200);
		assert(newFormRes.text.includes("Live Customer Preview"));

		// CSRF rejection check
		const noCsrfRes = await adminClient.request("POST", "/admin/support/knowledge", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				type: "faq",
				category: "general",
				title: "No CSRF Token Attempt",
				content: "Should fail CSRF check cleanly.",
			}),
		});
		assert.strictEqual(noCsrfRes.status, 403, "POST without CSRF token must return 403");
		pass("Admin dashboard & SSR pages render and enforce CSRF protection");

		// Create bilingual entry via SSR HTML form POST (simulating hidden+checkbox pair)
		const createForm = new URLSearchParams();
		createForm.append("_csrf", adminCsrf);
		createForm.append("type", "faq");
		createForm.append("category", "payment");
		createForm.append("displayOrder", "25");
		createForm.append("slug", "check-booking-gst-invoice");
		createForm.append("policySourceUrl", "/bookings");
		createForm.append("isPublished", "false");
		createForm.append("isPublished", "true");
		createForm.append("isOfficialPolicy", "false");
		createForm.append("title", "How can I download my Manzenia booking receipt?");
		createForm.append("summary", "Download your confirmed booking receipt directly from My Bookings.");
		createForm.append(
			"content",
			"Go to My Bookings after signing in and open your confirmed reservation receipt page."
		);
		createForm.append("keywords", "receipt, invoice, payment proof");
		createForm.append("hiTitle", "मैं अपनी मंज़ेनिया बुकिंग रसीद कैसे डाउनलोड कर सकता हूँ?");
		createForm.append("hiSummary", "My Bookings से अपनी पुष्ट बुकिंग रसीद सीधे डाउनलोड करें।");
		createForm.append(
			"hiContent",
			"साइन इन करने के बाद My Bookings में जाएं और अपनी पुष्ट बुकिंग की रसीद खोलें।"
		);
		createForm.append("hiKeywords", "रसीद, भुगतान, चालान");

		const createRes = await adminClient.request("POST", "/admin/support/knowledge", {
			headers: { Origin: baseUrl },
			body: createForm,
		});
		assert.strictEqual(createRes.status, 302, "SSR knowledge creation must redirect to preview");
		const createdLocation = String(createRes.headers.location || "");
		assert(createdLocation.endsWith("/preview"));

		const previewRes = await adminClient.request("GET", createdLocation);
		assert.strictEqual(previewRes.status, 200);
		assert(previewRes.text.includes("How can I download my Manzenia booking receipt?"));
		assert(previewRes.text.includes("मैं अपनी मंज़ेनिया बुकिंग रसीद कैसे डाउनलोड कर सकता हूँ?"));
		pass("Admin SSR create + bilingual preview renders English & Hindi safely");

		// Verify Edit Form with unchecked isPublished hidden="false" properly sets draft mode
		const createdItem = await SupportKnowledgeItem.findOne({ slug: "check-booking-gst-invoice" });
		assert(createdItem, "Created item must exist in MongoDB");
		assert.strictEqual(createdItem.isPublished, true);

		const editPageRes = await adminClient.request("GET", `/admin/support/knowledge/${createdItem._id}/edit`);
		assert.strictEqual(editPageRes.status, 200);

		const unpublishEditForm = new URLSearchParams();
		unpublishEditForm.append("_csrf", adminCsrf);
		unpublishEditForm.append("type", "faq");
		unpublishEditForm.append("category", "payment");
		unpublishEditForm.append("isPublished", "false"); // unchecked switch via hidden input
		unpublishEditForm.append("isOfficialPolicy", "false");
		unpublishEditForm.append("title", "How can I download my Manzenia booking receipt?");
		unpublishEditForm.append("summary", "Updated summary from SSR edit form.");
		unpublishEditForm.append(
			"content",
			"Go to My Bookings after signing in and open your confirmed reservation receipt page."
		);

		const editPostRes = await adminClient.request(
			"POST",
			`/admin/support/knowledge/${createdItem._id}`,
			{ headers: { Origin: baseUrl }, body: unpublishEditForm }
		);
		assert.strictEqual(editPostRes.status, 302);
		const editedDoc = await SupportKnowledgeItem.findById(createdItem._id);
		assert.strictEqual(editedDoc.isPublished, false, "Unchecked form switch must unpublish entry");
		assert.strictEqual(editedDoc.summary, "Updated summary from SSR edit form.");
		pass("Admin SSR edit + unchecked publish checkbox properly saves draft status");

		// ------------------------------------------------------------------
		// 4. JSON Admin API CRUD + Partial PATCH + Audit Logs
		// ------------------------------------------------------------------
		const apiHeaders = {
			Origin: baseUrl,
			"X-CSRF-Token": adminCsrf,
			Accept: "application/json",
		};

		const apiToggleRes = await adminClient.request(
			"PATCH",
			`/api/v1/admin/support/knowledge/${createdItem._id}/toggle-publish`,
			{ headers: apiHeaders }
		);
		assert.strictEqual(apiToggleRes.status, 200);
		assert.strictEqual(apiToggleRes.json.data.item.isPublished, true);

		// Partial PATCH omitting booleans must NOT clobber isPublished
		const apiPatchRes = await adminClient.request(
			"PATCH",
			`/api/v1/admin/support/knowledge/${createdItem._id}`,
			{
				headers: apiHeaders,
				body: { summary: "Partial JSON PATCH summary." },
			}
		);
		assert.strictEqual(apiPatchRes.status, 200);
		assert.strictEqual(apiPatchRes.json.data.item.isPublished, true);
		assert.strictEqual(apiPatchRes.json.data.item.summary, "Partial JSON PATCH summary.");

		const apiSearchHiRes = await adminClient.request(
			"GET",
			`/api/v1/admin/support/knowledge/search?q=${encodeURIComponent("रसीद")}&language=hi`,
			{ headers: { Accept: "application/json" } }
		);
		assert.strictEqual(apiSearchHiRes.status, 200);
		assert(
			apiSearchHiRes.json.data.items.some((it) => it.slug === "check-booking-gst-invoice"),
			"Live API search in Hindi must find newly published Hindi entry"
		);

		const apiDeleteRes = await adminClient.request(
			"DELETE",
			`/api/v1/admin/support/knowledge/${createdItem._id}`,
			{ headers: apiHeaders }
		);
		assert.strictEqual(apiDeleteRes.status, 200);
		const afterDelete = await SupportKnowledgeItem.findById(createdItem._id);
		assert.strictEqual(afterDelete, null);

		const auditCount = await SupportAuditLog.countDocuments({
			targetType: "knowledge",
			targetId: "check-booking-gst-invoice",
		});
		assert(auditCount >= 4, `Expected >= 4 audit log entries for CRUD lifecycle, got ${auditCount}`);
		pass("Admin JSON API CRUD, partial PATCH boolean preservation, and audit trail verified");

		// ------------------------------------------------------------------
		// 5. Chatbot Enable/Disable & Availability Controls
		// ------------------------------------------------------------------
		const settingsPageRes = await adminClient.request("GET", "/admin/support/settings");
		assert.strictEqual(settingsPageRes.status, 200);
		assert(settingsPageRes.text.includes("Customer Support Chatbot Settings"));

		// Quick 1-click toggle OFF
		const toggleOffRes = await adminClient.request("POST", "/admin/support/settings/toggle-chatbot", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({ _csrf: adminCsrf, returnTo: "knowledge" }),
		});
		assert.strictEqual(toggleOffRes.status, 302);
		let runtimeSettings = await SupportFoundationService.getSettings();
		assert.strictEqual(runtimeSettings.chatbotEnabled, false);

		// SSR form submit with 1 single checked category & custom EN/HI availability messages
		const settingsForm = new URLSearchParams();
		settingsForm.append("_csrf", adminCsrf);
		settingsForm.append("_settingsForm", "1");
		settingsForm.append("chatbotEnabled", "false");
		settingsForm.append("availabilityMessage", "Scheduled maintenance: please submit a ticket.");
		settingsForm.append("availabilityMessageHi", "रखरखाव जारी है: कृपया सहायता टिकट बनाएं।");
		settingsForm.append("enabledCategories", "refund"); // single checkbox value test!
		settingsForm.append("escalationConfidenceThreshold", "0.65");
		settingsForm.append("dailyChatRequestCap", "450");
		settingsForm.append("autoEscalateUrgent", "true");
		settingsForm.append("emailNotificationsEnabled", "false");
		settingsForm.append("notifyOnEvents", "ticket_created");

		const saveSettingsRes = await adminClient.request("POST", "/admin/support/settings", {
			headers: { Origin: baseUrl },
			body: settingsForm,
		});
		assert.strictEqual(saveSettingsRes.status, 302);
		runtimeSettings = await SupportFoundationService.getSettings();
		assert.strictEqual(runtimeSettings.chatbotEnabled, false);
		assert.deepStrictEqual(runtimeSettings.enabledCategories, ["refund"]);
		assert.strictEqual(runtimeSettings.escalationConfidenceThreshold, 0.65);
		assert.strictEqual(runtimeSettings.dailyChatRequestCap, 450);
		assert.strictEqual(
			runtimeSettings.availabilityMessageHi,
			"रखरखाव जारी है: कृपया सहायता टिकट बनाएं।"
		);

		// Re-enable via Admin API
		const reenableRes = await adminClient.request("PATCH", "/api/v1/admin/support/settings", {
			headers: apiHeaders,
			body: { chatbotEnabled: true },
		});
		assert.strictEqual(reenableRes.status, 200);
		assert.strictEqual(reenableRes.json.data.settings.chatbotEnabled, true);
		pass("Chatbot enable/disable toggles and availability controls persist accurately");

		// ------------------------------------------------------------------
		// 6. CSP Hygiene & Isolation from Existing AI Recommendations / Assistant
		// ------------------------------------------------------------------
		const viewFiles = [
			"views/admin/support/knowledge.ejs",
			"views/admin/support/knowledge-form.ejs",
			"views/admin/support/knowledge-preview.ejs",
			"views/admin/support/settings.ejs",
		];
		for (const relPath of viewFiles) {
			const src = fs.readFileSync(path.join(__dirname, "..", relPath), "utf8");
			assert(!/\bonclick\s*=/i.test(src), `${relPath} must not use inline onclick= (CSP violation)`);
			assert(!/\bonsubmit\s*=/i.test(src), `${relPath} must not use inline onsubmit= (CSP violation)`);
			assert(!/\bonchange\s*=/i.test(src), `${relPath} must not use inline onchange= (CSP violation)`);
			assert(!/<style[\s>]/i.test(src), `${relPath} must not use inline <style> blocks`);
		}

		// Verify existing AI pages remain unaffected
		const recRes = await adminClient.request("GET", "/recommendations");
		assert.strictEqual(recRes.status, 200, "Existing /recommendations page must remain 200 OK");
		const assistantRes = await adminClient.request("GET", "/assistant");
		assert.strictEqual(assistantRes.status, 200, "Existing /assistant page must remain 200 OK");
		pass("Strict CSP hygiene verified and existing AI recommendation/assistant pages unaffected");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 3 Knowledge & Admin Governance Summary: ${passed} passed, 0 failed`);
		console.log("------------------------------------------------------------------------");
	} finally {
		if (server) {
			if (typeof server.closeAllConnections === "function") {
				server.closeAllConnections();
			}
			await new Promise((resolve) => server.close(resolve));
		}
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await disconnectDB().catch(() => {});
	}
}

runTests()
	.then(() => {
		process.exit(0);
	})
	.catch((err) => {
		console.error("Phase 3 test failure:", err);
		process.exit(1);
	});

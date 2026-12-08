const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase5_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase5_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase5_guest_token_secret_min_32";
process.env.SUPPORT_CHATBOT_ENABLED = "true";
process.env.SUPPORT_GEMINI_API_KEY = "AIzaSySupportPhase5TestKey123456789";
process.env.SUPPORT_GEMINI_MODEL = "gemini-3.8-flash";

async function startMockGeminiServer() {
	const queue = [];
	const server = http.createServer((req, res) => {
		let raw = "";
		req.on("data", (c) => (raw += c));
		req.on("end", () => {
			const next = queue.shift() || {
				status: 200,
				json: {
					intent: "policy_query",
					detectedLanguage: "en",
					confidence: 0.9,
					needsEscalation: false,
					suggestedCategory: "cancellation",
					suggestedPriority: "low",
					citedSlugs: [],
					navigationTargets: ["/terms"],
					followUpQuestions: ["Need help opening My Bookings?"],
					collectFields: [],
					reply: "Mocked customer support response verified against Manzenia policy.",
				},
			};
			res.writeHead(next.status || 200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					candidates: [
						{
							content: {
								role: "model",
								parts: [{ text: JSON.stringify(next.json || {}) }],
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
		enqueue: (b) => queue.push(b),
		close: () =>
			new Promise((resolve) => {
				if (typeof server.closeAllConnections === "function") server.closeAllConnections();
				server.close(resolve);
			}),
	};
}

function createHttpClient(baseUrl) {
	const cookies = new Map();
	function storeCookies(headers) {
		const raw = headers["set-cookie"];
		if (!raw) return;
		const list = Array.isArray(raw) ? raw : [raw];
		for (const item of list) {
			const [kv] = item.split(";");
			const eq = kv.indexOf("=");
			if (eq > 0) cookies.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
		}
	}
	return function request(method, reqPath, { headers = {}, body = null } = {}) {
		return new Promise((resolve, reject) => {
			const target = new URL(reqPath, baseUrl);
			const reqHeaders = { ...headers };
			if (cookies.size) {
				reqHeaders.Cookie = Array.from(cookies.entries())
					.map(([k, v]) => `${k}=${v}`)
					.join("; ");
			}
			let payload = null;
			if (body !== null && body !== undefined) {
				if (typeof body === "string" || Buffer.isBuffer(body)) {
					payload = body;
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
					storeCookies(res.headers);
					const chunks = [];
					res.on("data", (c) => chunks.push(c));
					res.on("end", () => {
						const text = Buffer.concat(chunks).toString("utf8");
						let json = null;
						if (String(res.headers["content-type"] || "").includes("application/json")) {
							try {
								json = JSON.parse(text);
							} catch {}
						}
						resolve({ status: res.statusCode, headers: res.headers, text, json });
					});
				},
			);
			req.on("error", reject);
			if (payload !== null) req.write(payload);
			req.end();
		});
	};
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 5: FLOATING WIDGET & /support HUB    ");
	console.log("========================================================================\n");

	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`  [PASS] ${label}`);
	};

	const mockGemini = await startMockGeminiServer();
	process.env.SUPPORT_GEMINI_API_BASE = mockGemini.url;

	const { connectDB, disconnectDB, syncAllIndexes } = require("../config/database");
	await connectDB(TEST_DB_URL);
	await mongoose.connection.db.dropDatabase();
	await syncAllIndexes();

	const SupportKnowledgeService = require("../services/supportKnowledge.service");
	const SupportGeminiService = require("../services/supportGemini.service");
	SupportKnowledgeService.resetStateForTests();
	SupportGeminiService.resetStateForTests();

	const app = require("../app");
	const server = http.createServer(app);
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;
	const request = createHttpClient(baseUrl);

	try {
		// 1. Static CSS & JS Asset Delivery + No Secrets / InnerHTML + Visual Regression Fixes
		const cssRes = await request("GET", "/css/support-widget.css");
		assert.strictEqual(cssRes.status, 200);
		assert(cssRes.text.includes(":root,\n.mz-support-root,\n.mz-support-page-chat-card") || cssRes.text.includes(".mz-support-page-chat-card"), "Support CSS tokens must scope cleanly to /support embedded chat");
		assert(cssRes.text.includes("right: calc(1.5rem + 68px)"), "Desktop widget must sit cleanly beside .ai-floating-dock");
		assert(cssRes.text.includes("body:has(#mzSupportPageChatCard) .mz-support-root"), "Redundant floating launcher must hide on /support");
		assert(cssRes.text.includes(".mz-support-prompts.is-compact"));
		assert(cssRes.text.includes("min-height: 180px"));
		assert(cssRes.text.includes(".mz-support-panel"));

		const widgetJsRes = await request("GET", "/js/support-widget.js");
		assert.strictEqual(widgetJsRes.status, 200);
		assert(!widgetJsRes.text.includes("AIzaSySupportPhase5TestKey"));
		assert(!/\.innerHTML\s*=/.test(widgetJsRes.text), "Widget JS must never use innerHTML");
		assert(!/window\.confirm\s*\(/.test(widgetJsRes.text), "Widget JS should use non-blocking inline reset confirmation");
		assert(widgetJsRes.text.includes("appendFormattedMessageText"), "Widget JS must format markdown bold text safely");
		assert(widgetJsRes.text.includes("data-mz-reset-armed"));

		const pageJsRes = await request("GET", "/js/support-page.js");
		assert.strictEqual(pageJsRes.status, 200);
		assert(!pageJsRes.text.includes("AIzaSySupportPhase5TestKey"));
		assert(!/\.innerHTML\s*=/.test(pageJsRes.text), "Support page JS must never use innerHTML");
		assert(pageJsRes.text.includes("mzSupportWidgetRoot"), "/support page script must hide redundant floating launcher");
		pass("Isolated CSS & JS assets serve HTTP 200 cleanly without secrets or unsafe DOM sinks");

		// 2. Shared Layout Floating Widget + Footer / Navbar Help Links + AI Dock Isolation
		const homeRes = await request("GET", "/home");
		assert.strictEqual(homeRes.status, 200);
		const listingsRes = await request("GET", "/listings");
		assert.strictEqual(listingsRes.status, 200);

		for (const page of [homeRes, listingsRes]) {
			assert(page.text.includes('id="mzSupportWidgetRoot"'), "Floating widget must mount via boilerplate");
			assert(page.text.includes('id="mzSupportLauncherBtn"'));
			assert(page.text.includes('id="mzSupportPanel"'));
			assert(page.text.includes('id="mzSupportMinBtn"'));
			assert(page.text.includes('id="mzSupportCloseBtn"'));
			assert(page.text.includes('id="mzSupportWidgetResetBtn"'));
			assert(page.text.includes("/css/support-widget.css"));
			assert(page.text.includes("/js/support-widget.js"));
			assert(!page.text.includes('id="mzQuickGuestName"'), "Logged-out widget must not show guest ticket creation inputs");
			assert(!page.text.includes('id="mzQuickGuestEmail"'));
			assert(page.text.includes("/login?next=%2Fsupport%23ticket-form"), "Logged-out widget must prompt login to create a ticket");
			assert(page.text.includes('class="ai-floating-dock no-print"'), "Existing AI dock must remain untouched");
			assert(page.text.includes('href="/support"'), "Navigation/footer must link to /support");
			assert(!/\bonclick\s*=|\bonsubmit\s*=|\bonchange\s*=/i.test(page.text), "Must respect strict CSP without inline handlers");
		}
		pass("Floating support widget, Help Center links, and isolated AI dock verified on shared pages");

		// 3. Dedicated /support Page SSR + Query Localization + All Required Sections
		const supportRes = await request("GET", "/support");
		assert.strictEqual(supportRes.status, 200);
		const csrfMatch = supportRes.text.match(/<meta\s+name="csrf-token"\s+content="([^"]+)"/i);
		assert(csrfMatch && csrfMatch[1], "/support must emit CSRF token meta");
		const csrfToken = csrfMatch[1];

		for (const marker of [
			'id="mzSupportPageChatCard"',
			'id="mzSupportPageMessages"',
			'id="mzSupportPageForm"',
			'id="mzSupportPageResetBtn"',
			'id="mzSupportPagePrompts"',
			'id="mzSupportFaqSearchForm"',
			'id="ticket-form"',
			'id="ticket-tracking"',
			'href="/terms"',
			'href="/privacy"',
			"/js/support-page.js",
			'data-mz-faq-cat="all"',
		]) {
			assert(supportRes.text.includes(marker), `/support HTML must include ${marker}`);
		}
		assert(supportRes.text.includes("/login?next=%2Fsupport%23ticket-form"), "/support must require login before rendering ticket creation form");
		assert(!supportRes.text.includes('name="guestContact[fullName]"'), "Logged-out /support page must not expose guest ticket form");
		assert(!supportRes.text.includes("AIzaSySupportPhase5TestKey"));

		// Verify nonce attached cleanly to support scripts
		assert(/<script[^>]*nonce="[^"]+"[^>]*src="\/js\/support-page\.js/.test(supportRes.text));
		assert(/<script[^>]*nonce="[^"]+"[^>]*src="\/js\/support-widget\.js/.test(supportRes.text));

		// Check localized Hindi SSR query on /support
		const hiSupportRes = await request("GET", "/support?language=hi&category=cancellation");
		assert.strictEqual(hiSupportRes.status, 200);
		assert(hiSupportRes.text.includes("रद्दीकरण") || hiSupportRes.text.includes("बुकिंग"));
		pass("Dedicated /support page renders chatbot, categories, FAQs, ticket sections, policies, and Hindi queries");

		// 4. Live Chat Interaction & Knowledge Filter API Flow from Widget/Page Client
		const chatInit = await request("GET", "/support/api/chat");
		assert.strictEqual(chatInit.status, 200);
		assert(chatInit.json.data.welcomeMessage.length > 20);
		assert(Array.isArray(chatInit.json.data.suggestedPrompts));

		const chatSend = await request("POST", "/support/api/chat", {
			headers: {
				Origin: baseUrl,
				"X-CSRF-Token": csrfToken,
				"X-Requested-With": "XMLHttpRequest",
				Accept: "application/json",
			},
			body: { message: "What is Manzenia's cancellation policy?", language: "en", action: "message" },
		});
		assert.strictEqual(chatSend.status, 200);
		assert(chatSend.json.data.reply.includes("Manzenia"));
		assert(chatSend.json.data.messages.length >= 2);

		const chatReset = await request("POST", "/support/api/chat/reset", {
			headers: {
				Origin: baseUrl,
				"X-CSRF-Token": csrfToken,
				"X-Requested-With": "XMLHttpRequest",
				Accept: "application/json",
			},
			body: { language: "en" },
		});
		assert.strictEqual(chatReset.status, 200);
		assert.strictEqual(chatReset.json.data.messages.length, 0);

		const kbHiApi = await request("GET", "/support/api/knowledge?category=payment&language=hi");
		assert.strictEqual(kbHiApi.status, 200);
		assert(kbHiApi.json.data.items.length >= 1);
		pass("Widget & /support interactive API endpoints (init, chat, reset, localized FAQ search) verified");

		// 5. CSP Source Hygiene on EJS Views & Existing AI Route Isolation
		for (const rel of ["views/includes/support-widget.ejs", "views/support/index.ejs"]) {
			const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
			assert(!/\bonclick\s*=|\bonsubmit\s*=|\bonchange\s*=|\boninput\s*=/i.test(src), `${rel} contains inline event handler`);
			assert(!/<style[\s>]/i.test(src), `${rel} contains inline <style>`);
		}

		const recRes = await request("GET", "/recommendations");
		assert.strictEqual(recRes.status, 200);
		const astRes = await request("GET", "/assistant");
		assert.strictEqual(astRes.status, 200);
		pass("Strict CSP hygiene and existing /recommendations & /assistant routes unaffected");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 5 Support UI & Widget Summary: ${passed} passed, 0 failed`);
		console.log("------------------------------------------------------------------------");
	} finally {
		if (typeof server.closeAllConnections === "function") server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		await mockGemini.close().catch(() => {});
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await disconnectDB().catch(() => {});
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 5 test failure:", err);
		process.exit(1);
	});

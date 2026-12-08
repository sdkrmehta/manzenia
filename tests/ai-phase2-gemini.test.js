const http = require("http");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");

const env = require("../config/env");
const GeminiService = require("../services/gemini.service");
const { redactSensitive, parseJsonSafely } = require("../services/gemini.service");

async function startMockGeminiServer() {
	const requests = [];
	const queue = [];

	const server = http.createServer((req, res) => {
		let rawBody = "";
		req.on("data", (chunk) => {
			rawBody += chunk;
		});
		req.on("end", () => {
			let parsedBody = {};
			try {
				parsedBody = JSON.parse(rawBody || "{}");
			} catch {
				parsedBody = {};
			}

			requests.push({
				method: req.method,
				url: req.url,
				hasApiKeyHeader: Boolean(req.headers["x-goog-api-key"]),
				body: parsedBody,
			});

			const nextBehavior = queue.shift() || { status: 200, payload: {} };
			const delayMs = Number(nextBehavior.delayMs || 0);

			const respond = () => {
				if (res.writableEnded || req.destroyed) return;
				res.writeHead(nextBehavior.status || 200, {
					"Content-Type": "application/json",
				});
				if (nextBehavior.rawResponse !== undefined) {
					res.end(nextBehavior.rawResponse);
					return;
				}
				if ((nextBehavior.status || 200) >= 400) {
					res.end(
						JSON.stringify({
							error: {
								code: nextBehavior.status,
								message: nextBehavior.errorMessage || "Simulated Gemini error",
								status: nextBehavior.errorStatus || "ERROR",
							},
						}),
					);
					return;
				}
				const textPayload =
					typeof nextBehavior.text === "string"
						? nextBehavior.text
						: JSON.stringify(nextBehavior.json || {});
				res.end(
					JSON.stringify({
						candidates: [
							{
								content: {
									role: "model",
									parts: [{ text: textPayload }],
								},
								finishReason: "STOP",
							},
						],
						usageMetadata: {
							promptTokenCount: 42,
							candidatesTokenCount: 28,
							totalTokenCount: 70,
						},
					}),
				);
			};

			if (delayMs > 0) {
				const t = setTimeout(respond, delayMs);
				req.on("close", () => clearTimeout(t));
			} else {
				respond();
			}
		});
	});

	await new Promise((resolve, reject) => {
		server.on("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});

	const addr = server.address();
	return {
		url: `http://127.0.0.1:${addr.port}`,
		enqueue: (behavior) => queue.push(behavior),
		getRequests: () => [...requests],
		clearRequests: () => {
			requests.length = 0;
			queue.length = 0;
		},
		close: () => new Promise((resolve) => server.close(resolve)),
	};
}

function runEnvSubprocessCheck(extraEnv) {
	const script = `
		const env = require("./config/env");
		console.log(JSON.stringify({
			hasKey: Boolean(env.GEMINI_API_KEY),
			isGeminiConfigured: env.isGeminiConfigured,
			model: env.GEMINI_MODEL,
			enabled: env.AI_RECOMMENDATIONS_ENABLED,
			maxReq: env.AI_MAX_REQUESTS_PER_USER,
			timeoutMs: env.AI_REQUEST_TIMEOUT_MS
		}));
	`;
	const cleanEnv = { ...process.env };
	delete cleanEnv.GEMINI_API_KEY;
	delete cleanEnv.GEMINI_API_KEY_FILE;
	delete cleanEnv.GEMINI_MODEL;
	delete cleanEnv.AI_RECOMMENDATIONS_ENABLED;
	delete cleanEnv.AI_MAX_REQUESTS_PER_USER;
	delete cleanEnv.AI_REQUEST_TIMEOUT_MS;
	Object.assign(cleanEnv, extraEnv);

	const out = execFileSync(process.execPath, ["-e", script], {
		cwd: path.join(__dirname, ".."),
		env: cleanEnv,
		encoding: "utf8",
	});
	return JSON.parse(out.trim().split("\n").pop());
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA AI PHASE 2: GEMINI INFRASTRUCTURE & INTEGRATION TESTS       ");
	console.log("========================================================================\n");

	let mockGemini;
	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`   [PASS] ${label}`);
	};

	try {
		// 1. Verify .env.example documentation & absence of hardcoded secrets
		console.log("1. Verifying .env.example AI configuration and frontend secret isolation...");
		const envExample = fs.readFileSync(path.join(__dirname, "../.env.example"), "utf8");
		for (const key of [
			"GEMINI_API_KEY=",
			"GEMINI_MODEL=",
			"AI_RECOMMENDATIONS_ENABLED=",
			"AI_MAX_REQUESTS_PER_USER=",
			"AI_REQUEST_TIMEOUT_MS=",
		]) {
			assert(envExample.includes(key), `.env.example must define ${key}`);
		}
		assert(!/AIza[0-9A-Za-z_-]{15,}/.test(envExample), ".env.example must not contain real Gemini API keys");

		const publicJsFiles = fs.readdirSync(path.join(__dirname, "../public/js"));
		for (const f of publicJsFiles) {
			const content = fs.readFileSync(path.join(__dirname, "../public/js", f), "utf8");
			assert(!content.includes("GEMINI_API_KEY"), `Frontend script ${f} must never reference GEMINI_API_KEY`);
			assert(!content.includes("@google/genai"), `Frontend script ${f} must never import @google/genai`);
		}
		pass(".env.example documented cleanly and frontend contains zero Gemini credentials");

		// 2. Verify config/env.js defaults, toggles, and placeholder rejection
		console.log("\n2. Verifying config/env.js defaults, placeholder filtering, and feature toggle...");
		const defaultCfg = runEnvSubprocessCheck({ GEMINI_API_KEY: "" });
		assert.strictEqual(defaultCfg.hasKey, false, "Empty GEMINI_API_KEY must not mark configured");
		assert.strictEqual(defaultCfg.isGeminiConfigured, false);
		assert.strictEqual(defaultCfg.model, "gemini-3.8-flash");
		assert.strictEqual(defaultCfg.enabled, true);
		assert.strictEqual(defaultCfg.maxReq, 20);
		assert.strictEqual(defaultCfg.timeoutMs, 10000);

		const placeholderCfg = runEnvSubprocessCheck({
			GEMINI_API_KEY: "your_gemini_api_key_here",
			AI_RECOMMENDATIONS_ENABLED: "false",
			GEMINI_MODEL: "gemini-3.6-flash",
			AI_MAX_REQUESTS_PER_USER: "12",
			AI_REQUEST_TIMEOUT_MS: "4500",
		});
		assert.strictEqual(placeholderCfg.hasKey, false, "Placeholder API key must be ignored");
		assert.strictEqual(placeholderCfg.enabled, false, "AI_RECOMMENDATIONS_ENABLED=false must disable AI");
		assert.strictEqual(placeholderCfg.model, "gemini-3.6-flash");
		assert.strictEqual(placeholderCfg.maxReq, 12);
		assert.strictEqual(placeholderCfg.timeoutMs, 4500);
		assert(typeof env.GEMINI_MODEL === "string" && env.GEMINI_MODEL.length > 0);
		pass("Environment defaults, custom overrides, and placeholder filtering verified");

		// 3. Start local mock Gemini HTTP server using the real @google/genai client
		console.log("\n3. Starting mock Gemini HTTP server for real SDK transport verification...");
		mockGemini = await startMockGeminiServer();
		const testApiKey = "AIzaTestFakeSecretKey9876543210";
		const baseOpts = {
			apiKey: testApiKey,
			baseUrl: mockGemini.url,
			model: "gemini-3.8-flash",
			enabled: true,
			timeoutMs: 2500,
			maxAttempts: 2,
			retryBaseDelayMs: 30,
			maxRequestsPerUser: 5,
			rateLimitWindowMs: 60000,
			quotaCooldownMs: 5000,
		};
		pass(`Mock Gemini server listening at ${mockGemini.url}`);

		// 4. Feature disabled & unconfigured guards
		console.log("\n4. Testing AI feature enable/disable and unconfigured guards...");
		GeminiService.resetStateForTests();
		const disabledRes = await GeminiService.generateStructuredJson({
			...baseOpts,
			enabled: false,
			prompt: "Find villas in Goa",
		});
		assert.strictEqual(disabledRes.ok, false);
		assert.strictEqual(disabledRes.fallbackRequired, true);
		assert.strictEqual(disabledRes.code, "AI_DISABLED");
		assert.strictEqual(mockGemini.getRequests().length, 0, "Disabled AI must not send HTTP requests");

		const unconfiguredRes = await GeminiService.generateStructuredJson({
			...baseOpts,
			apiKey: "",
			prompt: "Find villas in Goa",
		});
		assert.strictEqual(unconfiguredRes.ok, false);
		assert.strictEqual(unconfiguredRes.fallbackRequired, true);
		assert.strictEqual(unconfiguredRes.code, "AI_NOT_CONFIGURED");
		assert.strictEqual(mockGemini.getRequests().length, 0, "Unconfigured AI must not send HTTP requests");

		const statusSnapshot = GeminiService.getStatus({ ...baseOpts });
		assert.strictEqual(statusSnapshot.available, true);
		assert.strictEqual("apiKey" in statusSnapshot, false, "getStatus must never expose apiKey");
		assert.strictEqual(JSON.stringify(statusSnapshot).includes(testApiKey), false);
		pass("Enable/disable toggle, unconfigured guard, and safe status snapshot verified");

		// 5. Structured JSON generation, schema enforcement & sanitization of hallucinated fields
		console.log("\n5. Testing structured JSON generation and validation of Gemini output...");
		mockGemini.clearRequests();
		mockGemini.enqueue({
			status: 200,
			json: {
				destination: "Manali",
				keywords: ["mountain view", "family"],
				checkIn: "2026-12-20",
				checkOut: "2026-12-23",
				guests: 4,
				bedrooms: 2,
				minBudget: null,
				maxBudget: 5000,
				propertyTypes: ["villa", "InvalidSpaceship"],
				categories: ["mountains", "FakeCategory"],
				amenities: ["free parking", "pool", "HelicopterPad"],
				minRating: 4.5,
				travelPurpose: "FAMILY",
				missingInfoQuestions: [],
				summary: "Family-friendly mountain-view stays in Manali up to ₹5,000/night.",
				hallucinatedListingId: "65f1234567890abcdef12345",
				inventedPrice: 1,
			},
		});

		const prefResult = await GeminiService.extractTravelPreferences(
			"I want to visit Manali with my family for three days, 4 people, budget 5000 per night with pool and parking",
			{},
			{ ...baseOpts, userKey: "user:alpha" },
		);
		assert.strictEqual(prefResult.ok, true, `Expected structured preference extraction success, got ${prefResult.message}`);
		assert.strictEqual(prefResult.data.destination, "Manali");
		assert.strictEqual(prefResult.data.guests, 4);
		assert.strictEqual(prefResult.data.maxBudget, 5000);
		assert.deepStrictEqual(prefResult.data.propertyTypes, ["Villa"]);
		assert.deepStrictEqual(prefResult.data.categories, ["Mountains"]);
		assert.deepStrictEqual(prefResult.data.amenities, ["Free Parking", "Pool"]);
		assert.strictEqual(prefResult.data.travelPurpose, "family");
		assert.strictEqual("hallucinatedListingId" in prefResult.data, false, "Unknown hallucinated fields must be stripped");
		assert.strictEqual("inventedPrice" in prefResult.data, false, "Unknown fields must be stripped");

		const sentReq = mockGemini.getRequests()[0];
		assert.strictEqual(sentReq.hasApiKeyHeader, true, "SDK must attach x-goog-api-key header");
		assert(sentReq.url.includes("gemini-3.8-flash:generateContent"), `Unexpected path: ${sentReq.url}`);
		assert.strictEqual(sentReq.body?.generationConfig?.responseMimeType, "application/json");
		assert(sentReq.body?.generationConfig?.responseSchema, "SDK must send responseSchema");
		pass("Structured JSON extraction, enum normalization, and unknown-field stripping verified");

		// 6. Malformed JSON & schema failure validation
		console.log("\n6. Testing malformed JSON and schema validation rejection...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		mockGemini.enqueue({ status: 200, text: "{not valid json" });
		const malformedRes = await GeminiService.extractTravelPreferences("Villa in Goa", {}, baseOpts);
		assert.strictEqual(malformedRes.ok, false);
		assert.strictEqual(malformedRes.fallbackRequired, true);
		assert.strictEqual(malformedRes.code, "INVALID_RESPONSE");

		mockGemini.enqueue({
			status: 200,
			text: "```json\n{\"destination\":\"Goa\",\"keywords\":[],\"propertyTypes\":[],\"categories\":[],\"amenities\":[],\"guests\":999,\"summary\":\"Too many guests\"}\n```",
		});
		const outOfRangeRes = await GeminiService.extractTravelPreferences("Villa in Goa", {}, baseOpts);
		assert.strictEqual(outOfRangeRes.ok, false);
		assert.strictEqual(outOfRangeRes.fallbackRequired, true);
		assert.strictEqual(outOfRangeRes.code, "INVALID_RESPONSE");

		const fencedParsed = parseJsonSafely("```json\n{\"ok\":true}\n```");
		assert.strictEqual(fencedParsed.ok, true);
		assert.strictEqual(fencedParsed.data.ok, true);
		pass("Malformed JSON and out-of-range schema validation rejected cleanly");

		// 7. Timeout handling
		console.log("\n7. Testing timeout enforcement...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		mockGemini.enqueue({ status: 200, delayMs: 1200, json: { ok: true } });
		const tStart = Date.now();
		const timeoutRes = await GeminiService.generateStructuredJson({
			...baseOpts,
			timeoutMs: 180,
			attemptTimeoutMs: 180,
			maxAttempts: 1,
			prompt: "Timeout test prompt",
		});
		const tElapsed = Date.now() - tStart;
		assert.strictEqual(timeoutRes.ok, false);
		assert.strictEqual(timeoutRes.fallbackRequired, true);
		assert.strictEqual(timeoutRes.code, "TIMEOUT");
		assert(tElapsed < 900, `Timeout should abort rapidly (<900ms), took ${tElapsed}ms`);
		pass(`Request timeout enforced cleanly in ${tElapsed}ms`);

		// 8. Transient 503 retry recovery & non-retryable 400 fast-fail
		console.log("\n8. Testing bounded retries on 503 and fast-fail on 400...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		mockGemini.enqueue({ status: 503, errorMessage: "Service temporarily unavailable", errorStatus: "UNAVAILABLE" });
		mockGemini.enqueue({ status: 200, json: { destination: "Jaipur", keywords: [], propertyTypes: [], categories: [], amenities: [], summary: "Jaipur stays" } });
		const retryRes = await GeminiService.extractTravelPreferences("Jaipur heritage stay", {}, baseOpts);
		assert.strictEqual(retryRes.ok, true, "Second attempt after 503 must succeed");
		assert.strictEqual(retryRes.attempts, 2);
		assert.strictEqual(retryRes.model, "gemini-3.6-flash", "503 on gemini-3.8-flash must fail over to gemini-3.6-flash on attempt 2");
		assert.strictEqual(mockGemini.getRequests().length, 2);
		assert(mockGemini.getRequests()[0].url.includes("gemini-3.8-flash:generateContent"));
		assert(mockGemini.getRequests()[1].url.includes("gemini-3.6-flash:generateContent"));

		mockGemini.clearRequests();
		mockGemini.enqueue({ status: 400, errorMessage: "Invalid argument", errorStatus: "INVALID_ARGUMENT" });
		const badReqRes = await GeminiService.extractTravelPreferences("Bad request test", {}, baseOpts);
		assert.strictEqual(badReqRes.ok, false);
		assert.strictEqual(badReqRes.code, "BAD_REQUEST");
		assert.strictEqual(badReqRes.attempts, 1, "400 errors must not be retried");
		assert.strictEqual(mockGemini.getRequests().length, 1);
		pass("Bounded retry on 503 and fast-fail on 400 verified");

		// 9. Upstream 429 quota exhaustion & cooldown circuit protection
		console.log("\n9. Testing upstream 429 quota exhaustion and cooldown guard...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		mockGemini.enqueue({ status: 429, errorMessage: "Quota exceeded for free tier", errorStatus: "RESOURCE_EXHAUSTED" });
		const quotaRes1 = await GeminiService.extractTravelPreferences("Goa villas", {}, baseOpts);
		assert.strictEqual(quotaRes1.ok, false);
		assert.strictEqual(quotaRes1.fallbackRequired, true);
		assert.strictEqual(quotaRes1.code, "QUOTA_EXHAUSTED");
		assert.strictEqual(quotaRes1.statusCode, 429);
		assert.strictEqual(quotaRes1.attempts, 1, "429 must fail fast to fallback without retry storm");

		const quotaRes2 = await GeminiService.extractTravelPreferences("Goa villas", {}, baseOpts);
		assert.strictEqual(quotaRes2.ok, false);
		assert.strictEqual(quotaRes2.code, "QUOTA_EXHAUSTED");
		assert.strictEqual(mockGemini.getRequests().length, 1, "Cooldown must short-circuit second call without hitting API");
		pass("Upstream 429 quota exhaustion and cooldown short-circuit verified");

		// 10. Per-user request rate limit enforcement
		console.log("\n10. Testing per-user AI request limit...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		const rateOpts = { ...baseOpts, maxRequestsPerUser: 2 };
		mockGemini.enqueue({ status: 200, json: { destination: "Goa", keywords: [], propertyTypes: [], categories: [], amenities: [], summary: "1" } });
		mockGemini.enqueue({ status: 200, json: { destination: "Goa", keywords: [], propertyTypes: [], categories: [], amenities: [], summary: "2" } });
		mockGemini.enqueue({ status: 200, json: { destination: "Goa", keywords: [], propertyTypes: [], categories: [], amenities: [], summary: "3" } });

		const u1 = await GeminiService.extractTravelPreferences("Stay 1", {}, { ...rateOpts, userKey: "user:101" });
		const u2 = await GeminiService.extractTravelPreferences("Stay 2", {}, { ...rateOpts, userKey: "user:101" });
		const u3 = await GeminiService.extractTravelPreferences("Stay 3", {}, { ...rateOpts, userKey: "user:101" });
		const otherUser = await GeminiService.extractTravelPreferences("Stay other", {}, { ...rateOpts, userKey: "user:202" });

		assert.strictEqual(u1.ok, true);
		assert.strictEqual(u2.ok, true);
		assert.strictEqual(u3.ok, false);
		assert.strictEqual(u3.code, "USER_RATE_LIMIT");
		assert.strictEqual(u3.statusCode, 429);
		assert.strictEqual(otherUser.ok, true, "Per-user limit must be isolated per user key");
		assert.strictEqual(mockGemini.getRequests().length, 3, "Rate-limited 3rd request must not hit Gemini API");
		pass("Per-user AI rate limit and cross-user isolation verified");

		// 11. Safe logging & redaction check (API key must never appear in logs or outputs)
		console.log("\n11. Testing sensitive data redaction in logs and error responses...");
		GeminiService.resetStateForTests();
		mockGemini.clearRequests();
		const capturedLogs = [];
		const origWarn = console.warn;
		const origError = console.error;
		console.warn = (...args) => capturedLogs.push(args.join(" "));
		console.error = (...args) => capturedLogs.push(args.join(" "));
		try {
			mockGemini.enqueue({
				status: 401,
				errorMessage: `API key not valid: ${testApiKey} for user@example.com`,
				errorStatus: "UNAUTHENTICATED",
			});
			const authErrRes = await GeminiService.generateStructuredJson({
				...baseOpts,
				prompt: "Secret check",
			});
			assert.strictEqual(authErrRes.ok, false);
			assert.strictEqual(authErrRes.code, "AUTH_ERROR");
			assert.strictEqual(JSON.stringify(authErrRes).includes(testApiKey), false, "Response must never include API key");
		} finally {
			console.warn = origWarn;
			console.error = origError;
		}
		const joinedLogs = capturedLogs.join("\n");
		assert.strictEqual(joinedLogs.includes(testApiKey), false, "Console logs must never expose Gemini API key");
		assert.strictEqual(joinedLogs.includes("user@example.com"), false, "Console logs must redact email PII");
		const redactedSample = redactSensitive("key=AIzaSyAbcdef1234567890 Bearer tokensecret12345 user@test.com");
		assert(!redactedSample.includes("AIzaSyAbcdef"));
		assert(!redactedSample.includes("tokensecret12345"));
		assert(!redactedSample.includes("user@test.com"));
		pass("Sensitive key and PII redaction verified across logs and responses");

		console.log("\n========================================================================");
		console.log(`   ALL ${passed} PHASE 2 GEMINI INFRASTRUCTURE TESTS PASSED (100%)          `);
		console.log("========================================================================");
	} finally {
		if (mockGemini) {
			await mockGemini.close().catch(() => {});
		}
	}
}

runTests().catch((err) => {
	console.error("\n[TEST FAILED]:", err);
	process.exit(1);
});

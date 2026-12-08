const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase8_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase8_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase8_guest_token_secret_min_32";
process.env.SUPPORT_CHATBOT_ENABLED = "true";
process.env.SUPPORT_GEMINI_API_KEY = "";
process.env.SUPPORT_EMAIL_NOTIFICATIONS_ENABLED = "true";
process.env.SUPPORT_ADMIN_NOTIFICATION_EMAIL = "alerts@example.com";
process.env.RESEND_API_KEY = "re_test_mock_phase8_key";
process.env.RESEND_FROM_EMAIL = "Manzenia Support <support@example.com>";
process.env.EMAIL_RETRY_ATTEMPTS = "3";
process.env.EMAIL_RETRY_BASE_DELAY_MS = "25";

function createMockResendServer() {
	const sentEmails = [];
	const behavior = {
		failNextCount: 0,
		failStatusCode: 500,
		alwaysFail: false,
	};
	let counter = 0;

	const server = http.createServer((req, res) => {
		if (req.method === "POST" && req.url === "/emails") {
			const chunks = [];
			req.on("data", (c) => chunks.push(c));
			req.on("end", () => {
				let parsed = {};
				try {
					parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				} catch {}

				if (behavior.alwaysFail || behavior.failNextCount > 0) {
					if (behavior.failNextCount > 0) behavior.failNextCount -= 1;
					res.writeHead(behavior.failStatusCode, { "Content-Type": "application/json" });
					return res.end(
						JSON.stringify({
							name: "mock_resend_error",
							message: `Simulated Resend HTTP ${behavior.failStatusCode}`,
							statusCode: behavior.failStatusCode,
						}),
					);
				}

				counter += 1;
				const msgId = `mock_email_${counter}`;
				sentEmails.push({ id: msgId, ...parsed });
				res.writeHead(200, { "Content-Type": "application/json" });
				return res.end(JSON.stringify({ id: msgId }));
			});
			return;
		}
		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ message: "Not found" }));
	});

	return { server, sentEmails, behavior };
}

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
				if (value) cookies.set(name, value);
				else cookies.delete(name);
			}
		}
	}

	function request(method, reqPath, { headers = {}, body = null } = {}) {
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
						resolve({ status: res.statusCode, headers: res.headers, text, json });
					});
				},
			);
			req.on("error", reject);
			if (payload !== null) req.write(payload);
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
		assert.strictEqual(res.status, 302);
		assert(!String(res.headers.location || "").includes("/login"), `Login failed for ${username}`);
		return fetchCsrf("/support");
	}

	return { request, fetchCsrf, login };
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 8: EMAIL, ALERTS & ANALYTICS        ");
	console.log("========================================================================\n");

	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`  [PASS] ${label}`);
	};

	const mockResend = createMockResendServer();
	await new Promise((resolve) => mockResend.server.listen(0, "127.0.0.1", resolve));
	const resendUrl = `http://127.0.0.1:${mockResend.server.address().port}`;
	process.env.RESEND_BASE_URL = resendUrl;

	const { connectDB, disconnectDB, syncAllIndexes } = require("../config/database");
	await connectDB(TEST_DB_URL);
	await mongoose.connection.db.dropDatabase();
	await syncAllIndexes();

	const User = require("../models/user");
	const SupportNotification = require("../models/supportNotification");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportKnowledgeService = require("../services/supportKnowledge.service");
	const EmailService = require("../services/email.service");
	const app = require("../app");

	await SupportKnowledgeService.ensureDefaultKnowledgeSeeded();

	const adminUser = await User.register(
		new User({ username: "p8admin", email: "p8admin@example.com", fullName: "Ops Director", role: "admin", emailVerified: true }),
		"AdminPass!234",
	);
	const customerA = await User.register(
		new User({ username: "p8cust_a", email: "cust_a@example.com", fullName: "Meera Nair", role: "traveler", emailVerified: true }),
		"CustPassA!234",
	);
	const customerB = await User.register(
		new User({ username: "p8cust_b", email: "cust_b@example.com", fullName: "Arjun Rao", role: "traveler", emailVerified: true }),
		"CustPassB!234",
	);
	await User.register(
		new User({ username: "p8devika", email: "devika.cust@example.com", fullName: "Devika Sen", role: "traveler", emailVerified: true }),
		"DevikaPass!234",
	);

	const appServer = http.createServer(app);
	await new Promise((resolve) => appServer.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${appServer.address().port}`;

	try {
		// ------------------------------------------------------------------
		// 1. Existing EmailService Templates Preserved & New Support Templates Validated
		// ------------------------------------------------------------------
		const otpPreview = EmailService.buildOtpEmailContent({
			fullName: "Meera Nair",
			otpCode: "123456",
			ttlSeconds: 300,
		});
		assert(otpPreview.subject.includes("Verify your Manzenia account"));

		const adminAlertMail = EmailService.buildSupportAdminAlertEmail({
			eventType: "urgent_ticket",
			priority: "urgent",
			ticketId: "TKT-20261207-ABC123",
			title: "Double billing detected",
			summary: "Customer charged twice via UPI",
			category: "payment",
			actorName: "Meera Nair",
			actionUrl: `${baseUrl}/admin/support/tickets/TKT-20261207-ABC123`,
		});
		assert(adminAlertMail.subject.includes("[URGENT]"));
		assert(adminAlertMail.html.includes("TKT-20261207-ABC123"));
		pass("Support email templates built cleanly while preserving existing OTP/booking email methods");

		// ------------------------------------------------------------------
		// 2. Transient Retry & Full Notification Dispatch (Guest + Customer)
		// ------------------------------------------------------------------
		// Simulate transient 429 on first Resend attempt -> automatic retry succeeds!
		mockResend.behavior.failNextCount = 1;
		mockResend.behavior.failStatusCode = 429;

		const guestClient = createHttpClient(baseUrl);
		const gCsrf = await guestClient.fetchCsrf("/support");

		// Start English & Hindi conversations for analytics + unresolved questions testing
		await guestClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": gCsrf, Accept: "application/json" },
			body: {
				message: "How does cancellation and refund work on Manzenia?",
				language: "en",
				action: "message",
			},
		});
		await guestClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": gCsrf, Accept: "application/json" },
			body: {
				message: "मुझे अपने खाते में लॉगिन समस्या हो रही है, मदद चाहिए",
				language: "hi",
				action: "message",
			},
		});
		// Unresolved / escalated query
		await guestClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": gCsrf, Accept: "application/json" },
			body: {
				message: "My UPI payment was deducted twice and I need a human agent immediately!",
				language: "en",
				action: "message",
			},
		});

		// Unauthenticated visitor cannot generate ticket before login
		const blockedAnonTicket = await guestClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": gCsrf, Accept: "application/json" },
			body: {
				subject: "Unauthenticated attempt",
				description: "Should be blocked prior to login.",
				guestContact: { fullName: "Devika Sen", email: "devika.cust@example.com" },
			},
		});
		assert.strictEqual(blockedAnonTicket.status, 401);

		// Verified customer logs in first, chats with escalation trigger, then creates urgent ticket
		const devikaClient = createHttpClient(baseUrl);
		const dCsrf = await devikaClient.login("p8devika", "DevikaPass!234");
		await devikaClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": dCsrf, Accept: "application/json" },
			body: {
				message: "My UPI payment was deducted twice and I need human reconciliation!",
				language: "en",
				action: "message",
			},
		});
		const custUrgentTicketRes = await devikaClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": dCsrf, Accept: "application/json" },
			body: {
				subject: "Urgent duplicate UPI debit needs manual reconciliation",
				description: "Amount debited twice during stay reservation, no booking created.",
				category: "payment",
				priority: "urgent",
				source: "chatbot",
			},
		});
		assert.strictEqual(
			custUrgentTicketRes.status,
			201,
			`Expected 201 on logged-in ticket create, got ${custUrgentTicketRes.status}: ${JSON.stringify(custUrgentTicketRes.json || custUrgentTicketRes.text)}`,
		);
		const guestTicket = custUrgentTicketRes.json.data.ticket;
		assert.strictEqual(custUrgentTicketRes.json.data.guestAccessToken, null);

		const adminNotifDoc = await SupportNotification.findOne({
			ticket: guestTicket._id,
			recipientRole: "admin",
		}).lean();
		const customerNotifDoc = await SupportNotification.findOne({
			ticket: guestTicket._id,
			recipientRole: "customer",
		}).lean();
		assert(adminNotifDoc && adminNotifDoc.emailDelivery.status === "sent");
		assert(adminNotifDoc.emailDelivery.attempts >= 2, "Transient 429 must trigger retry and log >= 2 attempts");
		assert(customerNotifDoc && customerNotifDoc.emailDelivery.status === "sent");

		// Verify BOTH admin & customer emails arrived at mock Resend
		const adminEmails = mockResend.sentEmails.filter((e) => e.to === "alerts@example.com");
		const customerEmails = mockResend.sentEmails.filter((e) => e.to === "devika.cust@example.com");
		assert(adminEmails.length >= 1);
		assert(customerEmails.length >= 1);
		pass("Resend automatic retry on 429, dual admin+customer alerts, and login gate verified");

		// ------------------------------------------------------------------
		// 3. Outage Failure Persistence & Manual Admin Email Retry
		// ------------------------------------------------------------------
		mockResend.behavior.alwaysFail = true;
		mockResend.behavior.failStatusCode = 502;

		const clientA = createHttpClient(baseUrl);
		const csrfA = await clientA.login("p8cust_a", "CustPassA!234");

		const failedTicketRes = await clientA.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				subject: "Question about invoice PDF while Resend is temporarily down",
				description: "Testing graceful ticket creation even when Resend returns 502.",
				category: "payment",
				priority: "high",
				source: "support_page",
			},
		});
		assert.strictEqual(failedTicketRes.status, 201, "Email outage must never break primary ticket creation");
		const custTicket = failedTicketRes.json.data.ticket;

		const failedNotif = await SupportNotification.findOne({
			ticket: custTicket._id,
			recipientRole: "admin",
		}).lean();
		assert(failedNotif && failedNotif.emailDelivery.status === "failed");
		assert(failedNotif.emailDelivery.attempts === 3, "Expected all 3 configured retry attempts to run cleanly");
		assert(failedNotif.emailDelivery.lastError.includes("502"));

		// Restore Resend and test admin reply -> customer notification delivery + manual retry of failed email
		mockResend.behavior.alwaysFail = false;

		const adminClient = createHttpClient(baseUrl);
		const adminCsrf = await adminClient.login("p8admin", "AdminPass!234");

		const retryRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/notifications/${failedNotif._id}/retry-email`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			},
		);
		assert.strictEqual(retryRes.status, 200);
		assert.strictEqual(retryRes.json.data.notification.emailDelivery.status, "sent");

		const retryAudit = await SupportAuditLog.findOne({
			action: "notification.email_retried",
			targetId: String(failedNotif._id),
		}).lean();
		assert(retryAudit);
		pass("Outage degrades gracefully, records failed status, and admin retry succeeds cleanly");

		// ------------------------------------------------------------------
		// 4. Customer Notifications & Cross-User Isolation
		// ------------------------------------------------------------------
		const replyRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/tickets/${custTicket.ticketId}/reply`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: {
					body: "Hello Meera! Your invoice PDF is ready in /bookings under your trip details.",
					isInternalNote: false,
				},
			},
		);
		assert.strictEqual(replyRes.status, 201);

		const custEmailDelivered = mockResend.sentEmails.some(
			(e) => e.to === "cust_a@example.com" && String(e.subject || "").includes(custTicket.ticketId),
		);
		assert.strictEqual(custEmailDelivered, true, "Admin reply must email customer A");

		const custFeedRes = await clientA.request("GET", "/support/api/notifications", {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(custFeedRes.status, 200);
		assert(custFeedRes.json.data.unreadCount >= 2);
		const custNotifId = custFeedRes.json.data.notifications[0]._id;

		// Customer A SSR ticket page renders Recent Support Alerts banner cleanly
		const custTicketsPage = await clientA.request("GET", "/support/tickets");
		assert.strictEqual(custTicketsPage.status, 200);
		assert(custTicketsPage.text.includes("Recent Support Alerts"));

		// Cross-user isolation: Traveler B cannot read or mark Traveler A's notification
		const clientB = createHttpClient(baseUrl);
		const csrfB = await clientB.login("p8cust_b", "CustPassB!234");
		const bReadAttempt = await clientB.request(
			"POST",
			`/support/api/notifications/${custNotifId}/read`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": csrfB, Accept: "application/json" },
			},
		);
		assert.strictEqual(bReadAttempt.status, 403);

		const aReadOk = await clientA.request("POST", `/support/api/notifications/${custNotifId}/read`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
		});
		assert.strictEqual(aReadOk.status, 200);
		assert.strictEqual(aReadOk.json.data.notification.isRead, true);

		const aReadAll = await clientA.request("POST", "/support/api/notifications/read-all", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
		});
		assert.strictEqual(aReadAll.status, 200);
		const custFeedAfter = await clientA.request("GET", "/support/api/notifications");
		assert.strictEqual(custFeedAfter.json.data.unreadCount, 0);
		pass("Customer notifications, admin reply email delivery, read state, and 403 cross-user isolation verified");

		// ------------------------------------------------------------------
		// 5. Admin Notifications Console, Unread Dashboard Badge & RBAC
		// ------------------------------------------------------------------
		const nonAdminNotifApi = await clientA.request("GET", "/api/v1/admin/support/notifications");
		assert.strictEqual(nonAdminNotifApi.status, 403);
		const nonAdminAnalyticsApi = await clientA.request("GET", "/api/v1/admin/support/analytics");
		assert.strictEqual(nonAdminAnalyticsApi.status, 403);
		const nonAdminNotifSsr = await clientA.request("GET", "/admin/support/notifications");
		assert.strictEqual(nonAdminNotifSsr.status, 302);

		const dashRes = await adminClient.request("GET", "/admin");
		assert.strictEqual(dashRes.status, 200);
		assert(dashRes.text.includes("/admin/support/notifications"));
		assert(dashRes.text.includes("/admin/support/analytics"));
		assert(dashRes.text.includes("Customer Support Alerts"));

		const adminNotifPage = await adminClient.request("GET", "/admin/support/notifications");
		assert.strictEqual(adminNotifPage.status, 200);
		assert(adminNotifPage.text.includes(guestTicket.ticketId));

		const adminReadOne = await adminClient.request(
			"POST",
			`/api/v1/admin/support/notifications/${adminNotifDoc._id}/read`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			},
		);
		assert.strictEqual(adminReadOne.status, 200);
		assert.strictEqual(adminReadOne.json.data.notification.isRead, true);

		const adminReadAll = await adminClient.request("POST", "/admin/support/notifications/read-all", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({ _csrf: adminCsrf }),
		});
		assert.strictEqual(adminReadAll.status, 302);
		const adminListAfter = await adminClient.request("GET", "/api/v1/admin/support/notifications");
		assert.strictEqual(adminListAfter.json.data.stats.unread, 0);
		pass("Admin dashboard alert badge, notification console, mark-read flows, and RBAC verified");

		// ------------------------------------------------------------------
		// 6. Admin Chatbot & Unresolved Question Analytics + CSP & AI Isolation
		// ------------------------------------------------------------------
		const analyticsApiRes = await adminClient.request("GET", "/api/v1/admin/support/analytics?days=30");
		assert.strictEqual(analyticsApiRes.status, 200);
		const an = analyticsApiRes.json.data;
		assert(an.conversations.total >= 1);
		assert(an.conversations.escalated >= 1);
		assert(an.conversations.byLanguage.some((l) => l.language === "hi" || l.language === "en"));
		assert(an.tickets.total >= 2);
		assert(an.tickets.avgFirstResponseMinutes !== null);
		assert(an.emailHealth.sent >= 3);
		assert(an.unresolvedQuestions.length >= 1);

		const analyticsSsrRes = await adminClient.request("GET", "/admin/support/analytics?days=30");
		assert.strictEqual(analyticsSsrRes.status, 200);
		assert(analyticsSsrRes.text.includes("Recent Unresolved &amp; Escalated Customer Questions"));
		assert(analyticsSsrRes.text.includes(guestTicket.ticketId));

		for (const rel of [
			"views/admin/support/notifications.ejs",
			"views/admin/support/analytics.ejs",
			"views/support/tickets.ejs",
		]) {
			const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
			assert(!/\bonclick\s*=|\bonsubmit\s*=|\bonchange\s*=|\binnerHTML\b|<style/i.test(src), `${rel} violates strict CSP`);
		}

		const recRes = await clientA.request("GET", "/recommendations");
		assert.strictEqual(recRes.status, 200);
		const astRes = await clientA.request("GET", "/assistant");
		assert.strictEqual(astRes.status, 200);
		pass("Support & unresolved-question analytics, CSP compliance, and AI system isolation verified");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 8 Email, Notifications & Analytics Summary: ${passed} passed, 0 failed`);
		console.log("------------------------------------------------------------------------");
	} finally {
		if (typeof appServer.closeAllConnections === "function") appServer.closeAllConnections();
		await new Promise((resolve) => appServer.close(resolve));
		if (typeof mockResend.server.closeAllConnections === "function") mockResend.server.closeAllConnections();
		await new Promise((resolve) => mockResend.server.close(resolve));
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await disconnectDB().catch(() => {});
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 8 test failure:", err);
		process.exit(1);
	});

const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase6_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase6_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase6_guest_token_secret_min_32";
process.env.SUPPORT_CHATBOT_ENABLED = "true";
process.env.SUPPORT_GEMINI_API_KEY = "";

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
		assert(
			!String(res.headers.location || "").includes("/login"),
			`Login failed for ${username}`,
		);
		return fetchCsrf("/support");
	}

	return { request, fetchCsrf, login };
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 6: TICKETS & ADMIN MANAGEMENT        ");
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
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const SupportConversation = require("../models/supportConversation");
	const SupportNotification = require("../models/supportNotification");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportInterventionAudit = require("../models/supportInterventionAudit");
	const app = require("../app");

	const adminUser = await User.register(
		new User({ username: "tktadmin", email: "tktadmin@manzenia.test", fullName: "Support Lead", role: "admin", emailVerified: true }),
		"AdminPass!234",
	);
	const hostUser = await User.register(
		new User({ username: "tkthost", email: "tkthost@manzenia.test", fullName: "Vikram Host", role: "host", emailVerified: true }),
		"HostPass!234",
	);
	const customerA = await User.register(
		new User({ username: "customera", email: "ca@manzenia.test", fullName: "Alice Traveler", role: "traveler", emailVerified: true }),
		"CustPassA!234",
	);
	const customerB = await User.register(
		new User({ username: "customerb", email: "cb@manzenia.test", fullName: "Bob Traveler", role: "traveler", emailVerified: true }),
		"CustPassB!234",
	);
	await User.register(
		new User({ username: "customerc", email: "cc@manzenia.test", fullName: "Ravi Kumar", role: "traveler", emailVerified: true }),
		"CustPassC!234",
	);

	const stay = await Listing.create({
		title: "Lotus Hill Villa",
		description: "Verified boutique villa stay.",
		price: 6000,
		location: "Udaipur",
		country: "India",
		owner: hostUser._id,
		status: "published",
	});

	const bookingA = await Booking.create({
		listing: stay._id,
		user: customerA._id,
		checkIn: new Date("2026-12-22T00:00:00.000Z"),
		checkOut: new Date("2026-12-25T00:00:00.000Z"),
		guests: 2,
		totalNights: 3,
		nightlyPrice: 6000,
		totalPrice: 20660,
		status: "confirmed",
		paymentStatus: "paid",
	});

	const bookingB = await Booking.create({
		listing: stay._id,
		user: customerB._id,
		checkIn: new Date("2026-12-28T00:00:00.000Z"),
		checkOut: new Date("2026-12-30T00:00:00.000Z"),
		guests: 2,
		totalNights: 2,
		nightlyPrice: 6000,
		totalPrice: 13940,
		status: "confirmed",
		paymentStatus: "paid",
	});

	const server = http.createServer(app);
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;

	try {
		// ------------------------------------------------------------------
		// 1. Login-Required Ticket Generation & Post-Login Chatbot Escalation
		// ------------------------------------------------------------------
		const guest1 = createHttpClient(baseUrl);
		const g1Csrf = await guest1.fetchCsrf("/support");

		// Unauthenticated visitor may chat cleanly, and escalation guidance prompts login first
		const anonChatRes = await guest1.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": g1Csrf, Accept: "application/json" },
			body: { message: "I need human help with double billing!", language: "en", action: "message" },
		});
		assert.strictEqual(anonChatRes.status, 200);
		assert.strictEqual(anonChatRes.json.data.needsEscalation, true);
		assert(
			anonChatRes.json.data.suggestedActions.some((a) => String(a.target || "").startsWith("/login")),
			"Anonymous escalation guidance must direct user to log in before ticket generation",
		);

		// Unauthenticated users MUST be blocked from generating support tickets via API and SSR
		const unauthApiRes = await guest1.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": g1Csrf, Accept: "application/json" },
			body: {
				subject: "Payment deducted twice during checkout",
				description: "My UPI payment debited twice cleanly; need refund reconciliation.",
				category: "payment",
				priority: "urgent",
				source: "chatbot",
				guestContact: {
					fullName: "Ravi Kumar",
					email: "ravi.guest@example.com",
					phone: "9876543210",
				},
			},
		});
		assert.strictEqual(unauthApiRes.status, 401, "POST /support/api/tickets must reject anonymous users with 401");

		const unauthV1Res = await guest1.request("POST", "/api/v1/support/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": g1Csrf, Accept: "application/json" },
			body: {
				subject: "Unauthorized ticket attempt",
				description: "Should require login before ticket creation.",
			},
		});
		assert.strictEqual(unauthV1Res.status, 401, "POST /api/v1/support/tickets must reject anonymous users with 401");

		const unauthSsrRes = await guest1.request("POST", "/support/tickets", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: g1Csrf,
				subject: "SSR guest attempt",
				description: "Attempting SSR ticket post before login.",
			}),
		});
		assert.strictEqual(unauthSsrRes.status, 302);
		assert(String(unauthSsrRes.headers.location || "").includes("/login"), "Unauthenticated SSR ticket POST must redirect to /login");

		// Verify /login?next=%2Fsupport%23ticket-form preserves destination right back to ticket form after login
		const redirectClient = createHttpClient(baseUrl);
		const loginNextCsrf = await redirectClient.fetchCsrf("/login?next=%2Fsupport%23ticket-form");
		const loginNextRes = await redirectClient.request("POST", "/login", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: loginNextCsrf,
				username: "customerc",
				password: "CustPassC!234",
			}),
		});
		assert.strictEqual(loginNextRes.status, 302);
		assert.strictEqual(loginNextRes.headers.location, "/support#ticket-form", "Login must return user cleanly to /support#ticket-form");
		const custCCsrf = await redirectClient.fetchCsrf("/support");

		// Logged-in customer chats and escalates into a ticket via API (chatbot source)
		await redirectClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCCsrf, Accept: "application/json" },
			body: { message: "I need human help with double billing!", language: "en", action: "message" },
		});

		const createChatTicketRes = await redirectClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCCsrf, Accept: "application/json" },
			body: {
				subject: "Payment deducted twice during checkout",
				description: "My UPI payment debited twice cleanly; need refund reconciliation.",
				category: "payment",
				priority: "urgent",
				source: "chatbot",
			},
		});
		assert.strictEqual(createChatTicketRes.status, 201);
		const custChatTicket = createChatTicketRes.json.data.ticket;
		assert(/^TKT-\d{8}-[A-Z0-9]{6,}$/.test(custChatTicket.ticketId));
		assert.strictEqual(custChatTicket.isGuest, false);
		assert.strictEqual(createChatTicketRes.json.data.guestAccessToken, null);
		assert.strictEqual(custChatTicket.escalated, true);

		// Linked conversation marked escalated
		const linkedConv = await SupportConversation.findOne({ linkedTicket: custChatTicket._id }).lean();
		assert(linkedConv && linkedConv.status === "escalated");

		// Admin dashboard notification generated cleanly
		const adminAlert = await SupportNotification.findOne({ ticket: custChatTicket._id, recipientRole: "admin" }).lean();
		assert(adminAlert && adminAlert.eventType === "urgent_ticket");
		pass("Unauthenticated ticket creation blocked (401/302); post-login ticket generation & chatbot link verified");

		// Separate anonymous visitor or non-owner cannot access ticket without authorization
		const snooper = createHttpClient(baseUrl);
		const snooperNoAuth = await snooper.request("GET", `/support/api/tickets/${custChatTicket.ticketId}`);
		assert.strictEqual(snooperNoAuth.status, 403, "Ticket access without login must return 403");

		const snooperWrongTok = await snooper.request("GET", `/support/api/tickets/${custChatTicket.ticketId}`, {
			headers: { "X-Support-Token": "0".repeat(64) },
		});
		assert.strictEqual(snooperWrongTok.status, 403, "Wrong token on user-owned ticket must return 403");

		const snooperSsr = await snooper.request("GET", `/support/tickets/${custChatTicket.ticketId}`);
		assert.strictEqual(snooperSsr.status, 403);

		// Invalid guest lookup fails cleanly without revealing ticket details
		const snooperCsrf = await snooper.fetchCsrf("/support/tickets");
		const badLookupRes = await snooper.request("POST", "/support/tickets/lookup", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: snooperCsrf,
				ticketId: custChatTicket.ticketId,
				token: "0".repeat(64),
			}),
		});
		assert.strictEqual(badLookupRes.status, 302);
		assert.strictEqual(badLookupRes.headers.location, "/support/tickets");

		// Verified ticket owner opens SSR detail cleanly
		const ownerDetailSsr = await redirectClient.request("GET", `/support/tickets/${custChatTicket.ticketId}`);
		assert.strictEqual(ownerDetailSsr.status, 200);
		assert(ownerDetailSsr.text.includes("Payment deducted twice during checkout"));
		pass("Strict customer ownership and lookup isolation enforced on logged-in tickets");

		// ------------------------------------------------------------------
		// 2. Customer Authenticated Tickets & Cross-User Isolation
		// ------------------------------------------------------------------
		const anonListApi = await snooper.request("GET", "/support/api/tickets");
		assert.strictEqual(anonListApi.status, 401, "Listing tickets API requires authentication");

		const clientA = createHttpClient(baseUrl);
		const csrfA = await clientA.login("customera", "CustPassA!234");
		const clientB = createHttpClient(baseUrl);
		const csrfB = await clientB.login("customerb", "CustPassB!234");

		// Customer A cannot link Customer B's booking
		const spoofBookingRes = await clientA.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				subject: "Help with booking",
				description: "Attempting cross-user booking link.",
				bookingId: String(bookingB._id),
			},
		});
		assert.strictEqual(spoofBookingRes.status, 403, "Must block linking another customer's booking");

		// Customer A creates valid booking-linked ticket via SSR /support#ticket-form route
		const createCustSsr = await clientA.request("POST", "/support/tickets", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: csrfA,
				source: "support_page",
				category: "booking",
				priority: "high",
				bookingId: String(bookingA._id),
				subject: "Early check-in request for Lotus Hill Villa",
				description: "Can we request early check-in at 11 AM for our upcoming stay?",
			}),
		});
		assert.strictEqual(createCustSsr.status, 302);
		const custTicketLocation = createCustSsr.headers.location;
		const custTicketId = custTicketLocation.split("/").pop();
		assert(/^TKT-\d{8}-[A-Z0-9]{6,}$/.test(custTicketId));

		// Customer A dashboard shows only Customer A's ticket
		const listASsr = await clientA.request("GET", "/support/tickets");
		assert.strictEqual(listASsr.status, 200);
		assert(listASsr.text.includes(custTicketId));
		assert(!listASsr.text.includes(custChatTicket.ticketId));

		// Customer B cannot read, reply to, or reopen Customer A's ticket
		const bReadA = await clientB.request("GET", `/support/api/tickets/${custTicketId}`);
		assert.strictEqual(bReadA.status, 403);
		const bReplyA = await clientB.request("POST", `/support/api/tickets/${custTicketId}/messages`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfB, Accept: "application/json" },
			body: { body: "Trying to reply to Alice's ticket" },
		});
		assert.strictEqual(bReplyA.status, 403);
		const bListApi = await clientB.request("GET", "/support/api/tickets");
		assert.strictEqual(bListApi.status, 200);
		assert.strictEqual(bListApi.json.data.tickets.length, 0);
		pass("Customer ticket dashboard, booking ownership, and strict cross-user isolation verified");

		// ------------------------------------------------------------------
		// 3. Property Host Primary Resolution + Admin Escalated Intervention & Internal Note Isolation
		// ------------------------------------------------------------------
		const nonAdminQueue = await clientA.request("GET", "/api/v1/admin/support/tickets");
		assert.strictEqual(nonAdminQueue.status, 403);

		const hostClient = createHttpClient(baseUrl);
		const hostCsrf = await hostClient.login("tkthost", "HostPass!234");
		const adminClient = createHttpClient(baseUrl);
		const adminCsrf = await adminClient.login("tktadmin", "AdminPass!234");

		const adminDash = await adminClient.request("GET", "/admin");
		assert.strictEqual(adminDash.status, 200);
		assert(adminDash.text.includes("/admin/support/tickets"));

		const adminQueueRes = await adminClient.request("GET", `/admin/support/tickets?search=${custTicketId}`);
		assert.strictEqual(adminQueueRes.status, 200);
		assert(adminQueueRes.text.includes("Early check-in request for Lotus Hill Villa"));

		// Verify unescalated admin attempt to normally resolve or reply on host-owned ticket is blocked (403)
		const blockedAdminResolve = await adminClient.request(
			"PATCH",
			`/api/v1/admin/support/tickets/${custTicketId}`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: { status: "resolved", note: "Trying normal resolution as admin" },
			},
		);
		assert.strictEqual(blockedAdminResolve.status, 403, "Admin must not perform normal resolution on unescalated host ticket");

		// Verified Property Host updates status to in_progress, posts public reply, and marks resolved
		const hostStatusRes = await hostClient.request(
			"POST",
			`/host/support/tickets/${custTicketId}/status`,
			{
				headers: { Origin: baseUrl },
				body: new URLSearchParams({
					_csrf: hostCsrf,
					status: "in_progress",
					note: "Checking housekeeping schedule for 11 AM.",
				}),
			},
		);
		assert.strictEqual(hostStatusRes.status, 302);

		// Admin can save an Internal Admin Note ONLY (hidden from BOTH customer AND host!)
		const internalNoteRes = await adminClient.request(
			"POST",
			`/admin/support/tickets/${custTicketId}/reply`,
			{
				headers: { Origin: baseUrl },
				body: new URLSearchParams([
					["_csrf", adminCsrf],
					["isInternalNote", "false"],
					["isInternalNote", "true"],
					["body", "INTERNAL ONLY: Housekeeping escalation contact noted."],
				]),
			},
		);
		assert.strictEqual(internalNoteRes.status, 302);

		// Property Host sends public response (auto-transitions to awaiting_customer)
		const hostReplyRes = await hostClient.request(
			"POST",
			`/host/support/tickets/${custTicketId}/reply`,
			{
				headers: { Origin: baseUrl },
				body: new URLSearchParams({
					_csrf: hostCsrf,
					body: "Hello Alice! Housekeeping confirmed early 11 AM check-in is approved.",
				}),
			},
		);
		assert.strictEqual(hostReplyRes.status, 302);

		// Admin detail shows BOTH internal note & host reply
		const adminDetailRes = await adminClient.request("GET", `/admin/support/tickets/${custTicketId}`);
		assert.strictEqual(adminDetailRes.status, 200);
		assert(adminDetailRes.text.includes("INTERNAL ONLY: Housekeeping escalation"));
		assert(adminDetailRes.text.includes("11 AM check-in is approved"));

		// Host detail shows public reply and NEVER internal admin note
		const hostDetailRes = await hostClient.request("GET", `/host/support/tickets/${custTicketId}`);
		assert.strictEqual(hostDetailRes.status, 200);
		assert(!hostDetailRes.text.includes("INTERNAL ONLY"), "Host view must NOT leak internal admin notes");

		// Customer A detail shows ONLY public reply and NEVER internal admin note
		const custADetailRes = await clientA.request("GET", `/support/tickets/${custTicketId}`);
		assert.strictEqual(custADetailRes.status, 200);
		assert(custADetailRes.text.includes("11 AM check-in is approved"));
		assert(
			!custADetailRes.text.includes("INTERNAL ONLY"),
			"Customer ticket view MUST NEVER expose internal admin notes",
		);
		assert(custADetailRes.text.includes("awaiting_customer"));

		const custAApiDetail = await clientA.request("GET", `/support/api/tickets/${custTicketId}`);
		assert.strictEqual(custAApiDetail.status, 200);
		assert(custAApiDetail.json.data.messages.every((m) => m.isInternalNote === false));
		pass("Host console resolution, unescalated admin block, internal note secrecy, and public reply sync verified");

		// Customer replies (`awaiting_customer` -> `awaiting_host`), Host resolves, Customer reopens & escalates -> Admin intervenes with audit!
		const custReplyRes = await clientA.request("POST", `/support/tickets/${custTicketId}/reply`, {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({ _csrf: csrfA, body: "Thank you! Please also check gated parking." }),
		});
		assert.strictEqual(custReplyRes.status, 302);

		const hostResolveRes = await hostClient.request(
			"POST",
			`/api/v1/host/support/tickets/${custTicketId}/resolve`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": hostCsrf, Accept: "application/json" },
				body: { resolutionNote: "Confirmed check-in, parking slot pending." },
			},
		);
		assert.strictEqual(hostResolveRes.status, 200);
		assert.strictEqual(hostResolveRes.json.data.ticket.status, "resolved");

		// Direct reply blocked while resolved; reopen restores `open` and increments reopenCount
		const blockedReply = await clientA.request("POST", `/support/api/tickets/${custTicketId}/messages`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: { body: "Reply after resolve" },
		});
		assert.strictEqual(blockedReply.status, 400);

		const reopenRes = await clientA.request("POST", `/support/tickets/${custTicketId}/reopen`, {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({ _csrf: csrfA, reason: "Need parking gate code before arrival" }),
		});
		assert.strictEqual(reopenRes.status, 302);

		const reopenedCheck = await clientA.request("GET", `/support/api/tickets/${custTicketId}`);
		assert.strictEqual(reopenedCheck.status, 200);
		assert.strictEqual(reopenedCheck.json.data.ticket.status, "open");
		assert.strictEqual(reopenedCheck.json.data.ticket.reopenCount, 1);

		// Customer escalates reopened ticket -> Admin intervenes exceptionally with mandatory reason & audit trail
		const escalateRes = await clientA.request("POST", `/support/api/tickets/${custTicketId}/escalate`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: { reason: "Host resolved ticket before providing the parking gate access code." },
		});
		assert.strictEqual(escalateRes.status, 200);
		assert.strictEqual(escalateRes.json.data.ticket.escalated, true);

		const adminInterveneRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/tickets/${custTicketId}/intervene`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: {
					actionPerformed: "exceptional_resolve",
					interventionReasonCategory: "escalated_by_customer",
					interventionReason: "Verified parking gate code with host and shared exceptional confirmation.",
					remarks: "Gate code #4421 confirmed.",
					replyBody: "Parking gate code verified and provided directly to guest.",
				},
			},
		);
		assert.strictEqual(adminInterveneRes.status, 200);
		assert.strictEqual(adminInterveneRes.json.data.ticket.status, "resolved");
		assert(adminInterveneRes.json.data.interventionAudit && adminInterveneRes.json.data.interventionAudit.ticketId === custTicketId);

		const intAuditCount = await SupportInterventionAudit.countDocuments({ ticketId: custTicketId });
		assert(intAuditCount >= 1, "Intervention audit trail must be persisted");

		const auditLogs = await SupportAuditLog.find({ targetType: "ticket", targetId: custTicketId }).lean();
		assert(auditLogs.length >= 6, "Full ticket audit trail must be persisted");
		pass("Full customer reply, host resolve, reopen, escalation, admin intervention & audit logs verified");

		// ------------------------------------------------------------------
		// 4. Logged-In Ticket Rate Limiter, Unauthenticated Guard & CSP/AI Isolation
		// ------------------------------------------------------------------
		const freshVisitor = createHttpClient(baseUrl);
		const fvCsrf = await freshVisitor.fetchCsrf("/support");
		const unauthTicketSsr = await freshVisitor.request("POST", "/support/tickets", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: fvCsrf,
				source: "support_page",
				category: "technical_problem",
				priority: "low",
				subject: "Image upload guidance",
				description: "Checking gallery format instructions.",
			}),
		});
		assert.strictEqual(unauthTicketSsr.status, 302);
		assert(String(unauthTicketSsr.headers.location || "").includes("/login"));

		// Ticket rate limiter test (authenticated customer)
		let hit429 = false;
		for (let i = 0; i < 6; i++) {
			const rlRes = await clientB.request("POST", "/support/api/tickets", {
				headers: {
					Origin: baseUrl,
					"X-CSRF-Token": csrfB,
					Accept: "application/json",
					"X-Test-Rate-Limit": "1",
				},
				body: {
					subject: `Rate limit burst ${i}`,
					description: "Testing rate limit bucket isolation.",
				},
			});
			if (rlRes.status === 429) {
				hit429 = true;
				break;
			}
		}
		assert.strictEqual(hit429, true, "supportTicketLimiter must enforce 429 on bursts");

		for (const rel of [
			"views/includes/support-widget.ejs",
			"views/support/index.ejs",
			"views/support/tickets.ejs",
			"views/support/ticket-detail.ejs",
			"views/admin/support/tickets.ejs",
			"views/admin/support/ticket-detail.ejs",
		]) {
			const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
			assert(!/\bonclick\s*=|\bonsubmit\s*=|\bonchange\s*=/i.test(src), `${rel} violates strict CSP`);
		}

		const recRes = await clientA.request("GET", "/recommendations");
		assert.strictEqual(recRes.status, 200);
		const astRes = await clientA.request("GET", "/assistant");
		assert.strictEqual(astRes.status, 200);
		pass("Login-gated ticket submission, rate limiter, CSP hygiene, and AI isolation verified");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 6 Support Tickets & Admin Console Summary: ${passed} passed, 0 failed`);
		console.log("------------------------------------------------------------------------");
	} finally {
		if (typeof server.closeAllConnections === "function") server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await disconnectDB().catch(() => {});
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 6 test failure:", err);
		process.exit(1);
	});

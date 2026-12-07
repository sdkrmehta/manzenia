const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase7_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase7_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase7_guest_token_secret_min_32";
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

function addDays(baseMs, days) {
	return new Date(baseMs + days * 24 * 60 * 60 * 1000);
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 7: BOOKING & REFUND ASSISTANCE       ");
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
	const Payment = require("../models/payment");
	const BookingNightLock = require("../models/bookingNightLock");
	const SupportBookingRequest = require("../models/supportBookingRequest");
	const SupportConversation = require("../models/supportConversation");
	const SupportNotification = require("../models/supportNotification");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportMessage = require("../models/supportMessage");
	const app = require("../app");

	const nowMs = Date.now();

	const adminUser = await User.register(
		new User({ username: "bkgadmin", email: "bkgadmin@manzenia.test", fullName: "Booking Admin", role: "admin", emailVerified: true }),
		"AdminPass!234",
	);
	const travelerA = await User.register(
		new User({ username: "travelera", email: "ta@manzenia.test", fullName: "Ananya Sharma", role: "traveler", emailVerified: true }),
		"TravPassA!234",
	);
	const travelerB = await User.register(
		new User({ username: "travelerb", email: "tb@manzenia.test", fullName: "Kabir Patel", role: "traveler", emailVerified: true }),
		"TravPassB!234",
	);

	const villaStay = await Listing.create({
		title: "Emerald Ridge Sanctuary",
		description: "Quiet mountain chalet verified by Manzenia.",
		price: 7500,
		location: "Mussoorie",
		country: "India",
		owner: adminUser._id,
		status: "published",
	});

	// 1) Eligible future paid booking for Traveler A (with BookingNightLock)
	const eligibleIn = addDays(nowMs, 25);
	const eligibleOut = addDays(nowMs, 28);
	const bookingEligible = await Booking.create({
		listing: villaStay._id,
		user: travelerA._id,
		checkIn: eligibleIn,
		checkOut: eligibleOut,
		guests: 2,
		totalNights: 3,
		nightlyPrice: 7500,
		totalPrice: 25650,
		status: "confirmed",
		paymentStatus: "paid",
	});
	const payEligible = await Payment.create({
		booking: bookingEligible._id,
		user: travelerA._id,
		transactionId: "TXN_P7_ELIG_001",
		orderId: "ORD_P7_ELIG_001",
		receiptNumber: "RCPT_P7_ELIG_001",
		amount: 25650,
		paymentMethod: "upi",
		status: "paid",
		gateway: "manzenia_pay",
	});
	bookingEligible.payment = payEligible._id;
	await bookingEligible.save();

	const lockDate1 = eligibleIn.toISOString().slice(0, 10);
	const lockDate2 = addDays(nowMs, 26).toISOString().slice(0, 10);
	await BookingNightLock.create([
		{ listing: villaStay._id, night: lockDate1, booking: bookingEligible._id },
		{ listing: villaStay._id, night: lockDate2, booking: bookingEligible._id },
	]);

	// 2) Past check-in booking for Traveler A (ineligible for self-cancel)
	const bookingPast = await Booking.create({
		listing: villaStay._id,
		user: travelerA._id,
		checkIn: addDays(nowMs, -2),
		checkOut: addDays(nowMs, 2),
		guests: 2,
		totalNights: 4,
		nightlyPrice: 7500,
		totalPrice: 34200,
		status: "confirmed",
		paymentStatus: "paid",
	});

	// 3) Future eligible paid booking for 2-step chat cancellation test (Traveler A)
	const bookingChatCancel = await Booking.create({
		listing: villaStay._id,
		user: travelerA._id,
		checkIn: addDays(nowMs, 40),
		checkOut: addDays(nowMs, 42),
		guests: 2,
		totalNights: 2,
		nightlyPrice: 7500,
		totalPrice: 17100,
		status: "confirmed",
		paymentStatus: "paid",
	});
	const payChat = await Payment.create({
		booking: bookingChatCancel._id,
		user: travelerA._id,
		transactionId: "TXN_P7_CHAT_001",
		orderId: "ORD_P7_CHAT_001",
		receiptNumber: "RCPT_P7_CHAT_001",
		amount: 17100,
		paymentMethod: "card",
		status: "paid",
		gateway: "manzenia_pay",
	});
	bookingChatCancel.payment = payChat._id;
	await bookingChatCancel.save();

	// 4) Future booking with Razorpay missing gatewayPaymentId to simulate refund gateway failure
	const bookingGatewayFail = await Booking.create({
		listing: villaStay._id,
		user: travelerA._id,
		checkIn: addDays(nowMs, 55),
		checkOut: addDays(nowMs, 57),
		guests: 1,
		totalNights: 2,
		nightlyPrice: 7500,
		totalPrice: 17100,
		status: "confirmed",
		paymentStatus: "paid",
	});
	const payGatewayFail = await Payment.create({
		booking: bookingGatewayFail._id,
		user: travelerA._id,
		transactionId: "TXN_P7_RZP_FAIL",
		orderId: "ORD_P7_RZP_FAIL",
		receiptNumber: "RCPT_P7_RZP_FAIL",
		amount: 17100,
		paymentMethod: "card",
		status: "paid",
		gateway: "razorpay",
		gatewayPaymentId: null,
	});
	bookingGatewayFail.payment = payGatewayFail._id;
	await bookingGatewayFail.save();

	// 5) Traveler B booking occupying dates 70..73 (creates conflict for reschedule check!)
	const bookingB = await Booking.create({
		listing: villaStay._id,
		user: travelerB._id,
		checkIn: addDays(nowMs, 70),
		checkOut: addDays(nowMs, 73),
		guests: 2,
		totalNights: 3,
		nightlyPrice: 7500,
		totalPrice: 25650,
		status: "confirmed",
		paymentStatus: "paid",
	});

	const server = http.createServer(app);
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;

	try {
		// ------------------------------------------------------------------
		// 1. Anonymous & Cross-User Isolation
		// ------------------------------------------------------------------
		const anon = createHttpClient(baseUrl);
		const anonCsrf = await anon.fetchCsrf("/support");

		const anonList = await anon.request("GET", "/support/api/booking-assistance/bookings", {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(anonList.status, 401);

		const anonInspect = await anon.request("GET", `/api/v1/support/booking-assistance/bookings/${bookingEligible._id}`, {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(anonInspect.status, 401);

		const anonCancel = await anon.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": anonCsrf, Accept: "application/json" },
			body: { bookingId: String(bookingEligible._id), reason: "Attempt anon cancel", confirmed: true },
		});
		assert.strictEqual(anonCancel.status, 401);

		const anonSsrCancel = await anon.request("POST", "/support/booking-assistance/cancel", {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: anonCsrf,
				bookingId: String(bookingEligible._id),
				reason: "Anon SSR attempt",
				confirmed: "true",
			}),
		});
		assert.strictEqual(anonSsrCancel.status, 302);
		assert(String(anonSsrCancel.headers.location || "").includes("/login"));

		const anonPage = await anon.request("GET", "/support");
		assert.strictEqual(anonPage.status, 200);
		assert(anonPage.text.includes("Sign in required for private booking assistance"));
		assert(!anonPage.text.includes("TXN_P7_ELIG_001"));

		const clientB = createHttpClient(baseUrl);
		const csrfB = await clientB.login("travelerb", "TravPassB!234");

		const bInspectA = await clientB.request("GET", `/support/api/booking-assistance/bookings/${bookingEligible._id}`, {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(bInspectA.status, 403);

		const bCancelA = await clientB.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfB, Accept: "application/json" },
			body: { bookingId: String(bookingEligible._id), reason: "Cross user spoof", confirmed: true },
		});
		assert.strictEqual(bCancelA.status, 403);

		const bReqA = await clientB.request("POST", "/api/v1/support/booking-assistance/request", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfB, Accept: "application/json" },
			body: { bookingId: String(bookingEligible._id), requestType: "reschedule", reason: "Cross user request" },
		});
		assert.strictEqual(bReqA.status, 403);
		pass("Anonymous block and cross-user booking ownership isolation enforced (401/403)");

		// ------------------------------------------------------------------
		// 2. Booking Status & Eligibility Inspection
		// ------------------------------------------------------------------
		const clientA = createHttpClient(baseUrl);
		const csrfA = await clientA.login("travelera", "TravPassA!234");

		const listA = await clientA.request("GET", "/support/api/booking-assistance/bookings", {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(listA.status, 200);
		const fetchedIds = listA.json.data.bookings.map((b) => String(b._id));
		assert(fetchedIds.includes(String(bookingEligible._id)));
		assert(!fetchedIds.includes(String(bookingB._id)), "Traveler B's booking must never leak to Traveler A");

		const inspectEligible = await clientA.request("GET", `/support/api/booking-assistance/bookings/${bookingEligible._id}`, {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(inspectEligible.status, 200);
		assert.strictEqual(inspectEligible.json.data.eligibility.eligibleForSelfCancel, true);
		assert.strictEqual(inspectEligible.json.data.eligibility.code, "ELIGIBLE");

		const inspectPast = await clientA.request("GET", `/support/api/booking-assistance/bookings/${bookingPast._id}`, {
			headers: { Accept: "application/json" },
		});
		assert.strictEqual(inspectPast.status, 200);
		assert.strictEqual(inspectPast.json.data.eligibility.eligibleForSelfCancel, false);
		assert.strictEqual(inspectPast.json.data.eligibility.code, "CHECKIN_PASSED");

		const supportPageA = await clientA.request("GET", "/support");
		assert.strictEqual(supportPageA.status, 200);
		assert(supportPageA.text.includes('id="booking-assistance"'));
		assert(supportPageA.text.includes("Emerald Ridge Sanctuary"));
		pass("Customer booking inspection & eligibility engine verified on API & SSR");

		// ------------------------------------------------------------------
		// 3. Explicit Confirmation Gate + Idempotent Self-Cancellation + Refund
		// ------------------------------------------------------------------
		const previewCancel = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingEligible._id),
				reason: "Schedule shifted due to flight change",
				confirmed: false,
			},
		});
		assert.strictEqual(previewCancel.status, 200);
		assert.strictEqual(previewCancel.json.data.requiresConfirmation, true);

		const unmutatedCheck = await Booking.findById(bookingEligible._id).lean();
		assert.strictEqual(unmutatedCheck.status, "confirmed", "Unconfirmed cancel request must not cancel booking");

		const idemKeyCancel = "phase7-cancel-idem-001";
		const execCancel = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingEligible._id),
				reason: "Confirmed self-cancellation due to flight change",
				confirmed: true,
				idempotencyKey: idemKeyCancel,
			},
		});
		assert.strictEqual(execCancel.status, 200);
		assert.strictEqual(execCancel.json.data.requiresConfirmation, false);
		assert.strictEqual(execCancel.json.data.booking.status, "cancelled");
		assert.strictEqual(execCancel.json.data.booking.paymentStatus, "refunded");
		assert(execCancel.json.data.refund && execCancel.json.data.refund.refundId);

		// Verify DB booking, payment, night locks, audit log
		const dbCancelled = await Booking.findById(bookingEligible._id).lean();
		const dbPayment = await Payment.findById(payEligible._id).lean();
		const remainingLocks = await BookingNightLock.countDocuments({ booking: bookingEligible._id });
		const cancelAudit = await SupportAuditLog.findOne({
			action: "booking.cancelled_via_support",
			targetId: String(bookingEligible._id),
		}).lean();
		assert.strictEqual(dbCancelled.status, "cancelled");
		assert.strictEqual(dbCancelled.paymentStatus, "refunded");
		assert.strictEqual(dbPayment.status, "refunded");
		assert.strictEqual(remainingLocks, 0);
		assert(cancelAudit);

		// Replay with identical idempotencyKey
		const replayCancel = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingEligible._id),
				reason: "Duplicate retry click",
				confirmed: true,
				idempotencyKey: idemKeyCancel,
			},
		});
		assert.strictEqual(replayCancel.status, 200);
		assert.strictEqual(replayCancel.json.data.idempotentReplay, true);

		// Non-replay attempt on already cancelled booking returns 400
		const dupNewKey = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingEligible._id),
				reason: "Another attempt with fresh key",
				confirmed: true,
				idempotencyKey: "phase7-cancel-idem-fresh-002",
			},
		});
		assert.strictEqual(dupNewKey.status, 400);
		pass("Explicit confirmation gate, idempotent self-cancellation, refund, lock release & audit verified");

		// ------------------------------------------------------------------
		// 4. Ineligible Cancellation Escalation & Gateway Failure Handling
		// ------------------------------------------------------------------
		const pastEscalate = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingPast._id),
				reason: "Medical emergency during stay; requesting compassionate refund exception",
				confirmed: true,
				idempotencyKey: "phase7-past-cancel-req-001",
			},
		});
		assert.strictEqual(pastEscalate.status, 200);
		assert.strictEqual(pastEscalate.json.data.escalatedToAdmin, true);
		assert.strictEqual(pastEscalate.json.data.bookingRequest.status, "pending_admin");
		assert(pastEscalate.json.data.ticket && pastEscalate.json.data.ticket.ticketId);
		const pastBookingCheck = await Booking.findById(bookingPast._id).lean();
		assert.strictEqual(pastBookingCheck.status, "confirmed", "Ineligible booking must await admin decision");

		// Gateway refund failure (Razorpay payment with null gatewayPaymentId) escalates to urgent ticket without fake refund
		const rzpFailRes = await clientA.request("POST", "/support/api/booking-assistance/cancel", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingGatewayFail._id),
				reason: "Need to cancel Razorpay booking",
				confirmed: true,
				idempotencyKey: "phase7-rzp-fail-001",
			},
		});
		assert(rzpFailRes.status === 400 || rzpFailRes.status === 502);
		const failedReqDoc = await SupportBookingRequest.findOne({ idempotencyKey: "phase7-rzp-fail-001" })
			.populate("ticket", "ticketId priority escalated")
			.lean();
		assert(failedReqDoc && failedReqDoc.status === "failed");
		assert(failedReqDoc.ticket && failedReqDoc.ticket.priority === "urgent" && failedReqDoc.ticket.escalated === true);
		const bFailAfter = await Booking.findById(bookingGatewayFail._id).lean();
		assert.strictEqual(bFailAfter.status, "confirmed", "Gateway refund failure must not mark booking cancelled");
		assert.strictEqual(bFailAfter.paymentStatus, "paid", "Gateway refund failure must never fake refunded state");
		pass("Ineligible cancellation escalation and Razorpay gateway failure escalation verified");

		// ------------------------------------------------------------------
		// 5. Reschedule & Payment-Issue Assistance Requests
		// ------------------------------------------------------------------
		const conflictCheckIn = addDays(nowMs, 71).toISOString().slice(0, 10);
		const conflictCheckOut = addDays(nowMs, 74).toISOString().slice(0, 10);

		const rescheduleRes = await clientA.request("POST", "/support/api/booking-assistance/request", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingPast._id),
				requestType: "reschedule",
				reason: "Please move dates to next month if villa is free.",
				idempotencyKey: "phase7-resched-001",
				requestedDetails: {
					newCheckIn: conflictCheckIn,
					newCheckOut: conflictCheckOut,
					notes: "Flexible +/- 1 day",
				},
			},
		});
		assert.strictEqual(rescheduleRes.status, 201);
		assert.strictEqual(rescheduleRes.json.data.bookingRequest.status, "pending_admin");
		assert(rescheduleRes.json.data.ticket && rescheduleRes.json.data.ticket.ticketId);

		const paymentIssueRes = await clientA.request("POST", "/support/api/booking-assistance/request", {
			headers: { Origin: baseUrl, "X-CSRF-Token": csrfA, Accept: "application/json" },
			body: {
				bookingId: String(bookingPast._id),
				requestType: "payment_issue",
				reason: "Bank debited fee but receipt still shows pending sync.",
				idempotencyKey: "phase7-pay-issue-001",
			},
		});
		assert.strictEqual(paymentIssueRes.status, 201);
		assert.strictEqual(paymentIssueRes.json.data.bookingRequest.requestType, "payment_issue");
		pass("Reschedule and payment issue assistance requests with linked tickets verified");

		// ------------------------------------------------------------------
		// 6. Two-Step Chatbot Booking Confirmation Flow
		// ------------------------------------------------------------------
		const chatClient = createHttpClient(baseUrl);
		const chatCsrf = await chatClient.login("travelera", "TravPassA!234");

		// Ensure fresh chat session
		await chatClient.request("POST", "/support/api/chat/reset", {
			headers: { Origin: baseUrl, "X-CSRF-Token": chatCsrf, Accept: "application/json" },
			body: { language: "en" },
		});

		const chatTurn1 = await chatClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": chatCsrf, Accept: "application/json" },
			body: {
				message: `Please cancel my booking ${bookingChatCancel._id}`,
				language: "en",
				action: "message",
			},
		});
		assert.strictEqual(chatTurn1.status, 200);
		assert.strictEqual(chatTurn1.json.data.intent, "booking_cancel");
		const pendingConfirm = chatTurn1.json.data.pendingConfirmation;
		assert(pendingConfirm && pendingConfirm.confirmActionId, "Chat turn 1 must issue confirmActionId");
		assert.strictEqual(String(pendingConfirm.bookingId), String(bookingChatCancel._id));

		const stillActiveChatB = await Booking.findById(bookingChatCancel._id).lean();
		assert.strictEqual(stillActiveChatB.status, "confirmed", "Turn 1 must not cancel before confirmation");

		const convBeforeConfirm = await SupportConversation.findById(chatTurn1.json.data.conversationId).lean();
		assert(convBeforeConfirm && convBeforeConfirm.pendingAction && convBeforeConfirm.pendingAction.idempotencyKey === pendingConfirm.confirmActionId);

		const chatTurn2 = await chatClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": chatCsrf, Accept: "application/json" },
			body: {
				message: "Confirm cancel",
				confirmActionId: pendingConfirm.confirmActionId,
				language: "en",
				action: "message",
			},
		});
		assert.strictEqual(chatTurn2.status, 200);
		assert(chatTurn2.json.data.bookingCancelled && chatTurn2.json.data.bookingCancelled.status === "cancelled");
		assert.strictEqual(chatTurn2.json.data.bookingCancelled.paymentStatus, "refunded");
		assert(String(chatTurn2.json.data.reply || "").toLowerCase().includes("refund"));

		const dbChatCancelled = await Booking.findById(bookingChatCancel._id).lean();
		assert.strictEqual(dbChatCancelled.status, "cancelled");
		assert.strictEqual(dbChatCancelled.paymentStatus, "refunded");

		const convAfterConfirm = await SupportConversation.findById(chatTurn1.json.data.conversationId).lean();
		assert(!convAfterConfirm.pendingAction, "Confirmed pendingAction must be cleared cleanly");
		pass("Two-step chatbot booking cancellation confirmation and refund flow verified");

		// ------------------------------------------------------------------
		// 7. Admin Booking Requests Console, Conflict Detection & Decisions
		// ------------------------------------------------------------------
		const nonAdminAccess = await clientA.request("GET", "/admin/support/requests");
		assert.strictEqual(nonAdminAccess.status, 302);
		const nonAdminApi = await clientA.request("GET", "/api/v1/admin/support/requests");
		assert.strictEqual(nonAdminApi.status, 403);

		const adminClient = createHttpClient(baseUrl);
		const adminCsrf = await adminClient.login("bkgadmin", "AdminPass!234");

		const adminDash = await adminClient.request("GET", "/admin");
		assert.strictEqual(adminDash.status, 200);
		assert(adminDash.text.includes("/admin/support/requests"));

		const adminReqPage = await adminClient.request("GET", "/admin/support/requests");
		assert.strictEqual(adminReqPage.status, 200);
		assert(adminReqPage.text.includes("Date Conflict Detected"), "Admin console must highlight overlapping reschedule dates");

		const adminReqApi = await adminClient.request("GET", "/api/v1/admin/support/requests");
		assert.strictEqual(adminReqApi.status, 200);
		const reschedEntry = adminReqApi.json.data.requests.find((r) => r.idempotencyKey === "phase7-resched-001");
		assert(reschedEntry && reschedEntry.rescheduleConflict === true);

		// Reject overlapping reschedule request
		const rejectRes = await adminClient.request("POST", `/api/v1/admin/support/requests/${reschedEntry._id}/decide`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			body: {
				decision: "reject",
				adminNote: "Requested new dates are already reserved by another guest.",
			},
		});
		assert.strictEqual(rejectRes.status, 200);
		assert.strictEqual(rejectRes.json.data.bookingRequest.status, "rejected");

		// Approve & execute past cancellation request cleanly on behalf of customer
		const pastCancelReqId = pastEscalate.json.data.bookingRequest._id;
		const approveExecRes = await adminClient.request("POST", `/api/v1/admin/support/requests/${pastCancelReqId}/decide`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			body: {
				decision: "approve",
				executeCancellation: true,
				adminNote: "Compassionate exception approved by support lead.",
			},
		});
		assert.strictEqual(approveExecRes.status, 200);
		assert.strictEqual(approveExecRes.json.data.bookingRequest.status, "executed");

		const pastAfterAdmin = await Booking.findById(bookingPast._id).lean();
		assert.strictEqual(pastAfterAdmin.status, "cancelled");

		const linkedMsg = await SupportMessage.findOne({
			ticket: pastEscalate.json.data.ticket._id,
			senderRole: "admin",
		}).lean();
		assert(linkedMsg && linkedMsg.body.includes("Approved & Cancellation Executed"));

		const customerAlert = await SupportNotification.findOne({
			recipientUser: travelerA._id,
			eventType: "booking_request_updated",
		}).lean();
		assert(customerAlert);

		// SSR POST decision on payment_issue request
		const payIssueReqId = paymentIssueRes.json.data.bookingRequest._id;
		const ssrApprovePay = await adminClient.request("POST", `/admin/support/requests/${payIssueReqId}/decide`, {
			headers: { Origin: baseUrl },
			body: new URLSearchParams({
				_csrf: adminCsrf,
				decision: "approve",
				adminNote: "Reconciled UPI transaction with Razorpay ledger.",
			}),
		});
		assert.strictEqual(ssrApprovePay.status, 302);
		const payReqAfterSsr = await SupportBookingRequest.findById(payIssueReqId).lean();
		assert.strictEqual(payReqAfterSsr.status, "approved");
		pass("Admin RBAC, conflict detection, reject/approve+execute decisions, SSR decide, ticket sync & audit verified");

		// ------------------------------------------------------------------
		// 8. CSP Hygiene & AI Feature Isolation
		// ------------------------------------------------------------------
		for (const rel of [
			"views/admin/support/requests.ejs",
			"views/support/index.ejs",
			"public/js/support-widget.js",
		]) {
			const src = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
			assert(!/\bonclick\s*=|\bonsubmit\s*=|\bonchange\s*=|\binnerHTML\b|<style/i.test(src), `${rel} violates strict CSP`);
		}

		const recRes = await clientA.request("GET", "/recommendations");
		assert.strictEqual(recRes.status, 200);
		const astRes = await clientA.request("GET", "/assistant");
		assert.strictEqual(astRes.status, 200);
		pass("Strict CSP hygiene and AI recommendations/assistant isolation verified");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 7 Booking & Refund Assistance Summary: ${passed} passed, 0 failed`);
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
		console.error("Phase 7 test failure:", err);
		process.exit(1);
	});

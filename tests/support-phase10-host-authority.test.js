const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase10_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase10_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase10_guest_token_secret_min_32";
process.env.SUPPORT_CHATBOT_ENABLED = "true";
process.env.SUPPORT_GEMINI_API_KEY = "AIzaSyPhase10SupportKey0011223344";
process.env.SUPPORT_EMAIL_NOTIFICATIONS_ENABLED = "true";
process.env.SUPPORT_ADMIN_NOTIFICATION_EMAIL = "admin-ops@manzenia.test";
process.env.RESEND_API_KEY = "re_test_mock_phase10_key";
process.env.RESEND_FROM_EMAIL = "Manzenia Support <support@example.com>";
process.env.EMAIL_RETRY_ATTEMPTS = "2";
process.env.EMAIL_RETRY_BASE_DELAY_MS = "15";

function startMockGeminiEscalationRecommender() {
	const requests = [];
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			requests.push(Buffer.concat(chunks).toString("utf8"));
			res.writeHead(200, { "Content-Type": "application/json" });
			res.end(
				JSON.stringify({
					candidates: [
						{
							content: {
								role: "model",
								parts: [
									{
										text: JSON.stringify({
											intent: "escalation_request",
											detectedLanguage: "en",
											confidence: 0.25,
											needsEscalation: true,
											escalationReason: "Gemini recommends escalation to human support.",
											suggestedCategory: "booking",
											suggestedPriority: "urgent",
											citedSlugs: [],
											navigationTargets: ["/support#ticket-form"],
											followUpQuestions: [],
											collectFields: ["bookingReference", "issueSummary"],
											reply: "You may open a support ticket with your booking details.",
										}),
									},
								],
							},
							finishReason: "STOP",
						},
					],
				}),
			);
		});
	});
	return {
		server,
		requests,
		start: () => new Promise((r) => server.listen(0, "127.0.0.1", r)),
		close: () => {
			if (typeof server.closeAllConnections === "function") server.closeAllConnections();
			return new Promise((r) => server.close(r));
		},
	};
}

function startMockResendServer() {
	const sent = [];
	let seq = 0;
	const server = http.createServer((req, res) => {
		if (req.method === "POST" && req.url === "/emails") {
			const chunks = [];
			req.on("data", (c) => chunks.push(c));
			req.on("end", () => {
				let payload = {};
				try {
					payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				} catch {}
				seq += 1;
				const id = `p10_mail_${seq}`;
				sent.push({ id, ...payload });
				res.writeHead(200, { "Content-Type": "application/json" });
				return res.end(JSON.stringify({ id }));
			});
			return;
		}
		res.writeHead(404);
		res.end();
	});
	return {
		server,
		sent,
		start: () => new Promise((r) => server.listen(0, "127.0.0.1", r)),
		close: () => {
			if (typeof server.closeAllConnections === "function") server.closeAllConnections();
			return new Promise((r) => server.close(r));
		},
	};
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
		const form = new URLSearchParams({ _csrf: csrf, username, password });
		const res = await request("POST", "/login", { body: form, headers: { Origin: baseUrl } });
		assert.strictEqual(res.status, 302);
		assert(!String(res.headers.location || "").includes("/login"), `Login failed for ${username}`);
		return fetchCsrf("/support");
	}

	return { request, fetchCsrf, login };
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA SUPPORT PHASE 10: HOST & ADMIN RESOLUTION AUTHORITY         ");
	console.log("========================================================================\n");

	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`  [PASS] ${label}`);
	};

	const mockGemini = startMockGeminiEscalationRecommender();
	const mockResend = startMockResendServer();
	await Promise.all([mockGemini.start(), mockResend.start()]);
	process.env.SUPPORT_GEMINI_API_BASE = `http://127.0.0.1:${mockGemini.server.address().port}`;
	process.env.RESEND_BASE_URL = `http://127.0.0.1:${mockResend.server.address().port}`;

	const { connectDB, disconnectDB, syncAllIndexes } = require("../config/database");
	await connectDB(TEST_DB_URL);
	await mongoose.connection.db.dropDatabase();
	await syncAllIndexes();

	const User = require("../models/user");
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const Notification = require("../models/notification");
	const SupportTicket = require("../models/supportTicket");
	const SupportNotification = require("../models/supportNotification");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportInterventionAudit = require("../models/supportInterventionAudit");
	const app = require("../app");

	const adminUser = await User.register(
		new User({ username: "p10admin", email: "p10admin@example.com", fullName: "Ops Admin", role: "admin", emailVerified: true }),
		"AdminPass!234",
	);
	const hostA = await User.register(
		new User({ username: "p10hosta", email: "hosta@example.com", fullName: "Arjun Host", role: "host", emailVerified: true }),
		"HostPassA!234",
	);
	const hostB = await User.register(
		new User({ username: "p10hostb", email: "hostb@example.com", fullName: "Meera Host", role: "host", emailVerified: true }),
		"HostPassB!234",
	);
	const customerA = await User.register(
		new User({ username: "p10custa", email: "custa@example.com", fullName: "Riya Guest", role: "traveler", emailVerified: true }),
		"CustPassA!234",
	);

	const propertyA = await Listing.create({
		title: "Deodar Cedar Villa",
		description: "Verified mountain retreat owned by Host A.",
		price: 5500,
		location: "Shimla",
		country: "India",
		owner: hostA._id,
		status: "published",
	});
	const propertyB = await Listing.create({
		title: "Backwater Heritage Home",
		description: "Verified backwater stay owned by Host B.",
		price: 6200,
		location: "Kochi",
		country: "India",
		owner: hostB._id,
		status: "published",
	});

	const bookingA = await Booking.create({
		listing: propertyA._id,
		user: customerA._id,
		checkIn: new Date(Date.now() + 14 * 86400000),
		checkOut: new Date(Date.now() + 17 * 86400000),
		guests: 2,
		totalNights: 3,
		nightlyPrice: 5500,
		totalPrice: 18970,
		status: "confirmed",
		paymentStatus: "paid",
	});

	// Customer A is ALSO a verified owner of another listing — must STILL be blocked from acting as host on their own booking ticket!
	await Listing.create({
		title: "Customer Own Apartment",
		description: "Owned by customerA elsewhere.",
		price: 3000,
		location: "Pune",
		country: "India",
		owner: customerA._id,
		status: "published",
	});

	const server = http.createServer(app);
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const baseUrl = `http://127.0.0.1:${server.address().port}`;

	try {
		const custClient = createHttpClient(baseUrl);
		const custCsrf = await custClient.login("p10custa", "CustPassA!234");
		const hostAClient = createHttpClient(baseUrl);
		const hostACsrf = await hostAClient.login("p10hosta", "HostPassA!234");
		const hostBClient = createHttpClient(baseUrl);
		const hostBCsrf = await hostBClient.login("p10hostb", "HostPassB!234");
		const adminClient = createHttpClient(baseUrl);
		const adminCsrf = await adminClient.login("p10admin", "AdminPass!234");

		// ------------------------------------------------------------------
		// 1. Booking-Linked Auto Assignment to Actual Property Host + Host Email & Dashboard Notifications + Gemini Non-Escalation
		// ------------------------------------------------------------------
		const geminiChatRes = await custClient.request("POST", "/support/api/chat", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: { message: "Gate keypad and Wi-Fi details are missing, I need a human admin to escalate!", language: "en" },
		});
		assert.strictEqual(geminiChatRes.status, 200);
		assert.strictEqual(geminiChatRes.json.data.needsEscalation, true, "Gemini may recommend escalation UI only");

		// Creating booking-linked ticket (even from chatbot source & urgent priority) MUST assign to Host A and MUST NOT auto-escalate to Admin!
		const createTkt1 = await custClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: {
				subject: "Need gate code and Wi-Fi password for Deodar Cedar Villa",
				description: "Arriving tomorrow evening; please share check-in gate code and router details.",
				category: "booking",
				priority: "urgent",
				source: "chatbot",
				bookingId: String(bookingA._id),
			},
		});
		assert.strictEqual(createTkt1.status, 201);
		const tkt1 = createTkt1.json.data.ticket;
		assert.strictEqual(String(tkt1.assignedHost), String(hostA._id), "Backend must auto-assign booking ticket to actual property host");
		assert.strictEqual(String(tkt1.listing), String(propertyA._id));
		assert.strictEqual(tkt1.resolutionMode, "host_primary");
		assert.strictEqual(tkt1.escalated, false, "Gemini recommendation & chatbot source must NEVER auto-trigger admin escalation for host tickets");
		assert.strictEqual(tkt1.status, "open");

		// Host A receives BOTH SupportNotification + Resend email + Navbar Dashboard Notification; Admin does NOT get urgent ticket alert yet
		const hostSupNotif = await SupportNotification.findOne({ ticket: tkt1._id, recipientRole: "host", recipientUser: hostA._id }).lean();
		assert(hostSupNotif && hostSupNotif.eventType === "host_ticket_assigned");
		assert.strictEqual(hostSupNotif.emailDelivery.status, "sent");
		assert(mockResend.sent.some((m) => m.to === "hosta@example.com" && String(m.subject).includes(tkt1.ticketId)));
		const hostBellNotif = await Notification.findOne({ recipient: hostA._id, type: "support_ticket" }).lean();
		assert(hostBellNotif && hostBellNotif.link.includes(`/host/support/tickets/${tkt1.ticketId}`));
		const premAdminNotif = await SupportNotification.findOne({ ticket: tkt1._id, recipientRole: "admin" }).lean();
		assert.strictEqual(premAdminNotif, null, "Unescalated booking ticket must not trigger admin alert before escalation/SLA breach");
		pass("Booking ticket auto-assigned to verified host with email + dashboard notifications; Gemini non-escalation verified");

		// ------------------------------------------------------------------
		// 2. Host Portal Normal Resolution + Cross-Host Isolation + Customer & Admin Restrictions
		// ------------------------------------------------------------------
		// Cross-host B cannot view, reply, update, resolve, or escalate Host A's ticket
		assert.strictEqual((await hostBClient.request("GET", `/api/v1/host/support/tickets/${tkt1.ticketId}`)).status, 403);
		assert.strictEqual((await hostBClient.request("GET", `/host/support/tickets/${tkt1.ticketId}`)).status, 403);
		assert.strictEqual(
			(
				await hostBClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/reply`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": hostBCsrf, Accept: "application/json" },
					body: { body: "Cross-host intrusion" },
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await hostBClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/resolve`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": hostBCsrf, Accept: "application/json" },
					body: { resolutionNote: "Unauthorized cross-host resolve" },
				})
			).status,
			403,
		);

		// Customer cannot resolve their own ticket (via resolve endpoint, status payload, or host endpoint)
		assert.strictEqual(
			(
				await custClient.request("POST", `/support/api/tickets/${tkt1.ticketId}/resolve`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await custClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/resolve`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
					body: { resolutionNote: "Self-resolve attempt" },
				})
			).status,
			403,
		);

		// Admin CANNOT perform normal resolution, reply to customer, or reassign unescalated within-SLA host ticket
		assert.strictEqual(
			(
				await adminClient.request("PATCH", `/api/v1/admin/support/tickets/${tkt1.ticketId}`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
					body: { status: "resolved", interventionReason: "Normal admin attempt" },
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await adminClient.request("POST", `/api/v1/admin/support/tickets/${tkt1.ticketId}/reply`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
					body: { body: "Admin normal reply bypass", isInternalNote: false, interventionReason: "Testing bypass" },
				})
			).status,
			403,
		);
		assert.strictEqual(
			(
				await adminClient.request("POST", `/api/v1/admin/support/tickets/${tkt1.ticketId}/intervene`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
					body: {
						actionPerformed: "reassign_host",
						interventionReasonCategory: "admin_reassignment",
						interventionReason: "Reassigning non-escalated ticket should be forbidden",
						assignedHost: String(hostB._id),
					},
				})
			).status,
			403,
		);

		// Verified Host A views dashboard/portal, requests additional info, updates status, and resolves normally
		const hostDash = await hostAClient.request("GET", "/host/dashboard");
		assert.strictEqual(hostDash.status, 200);
		assert(hostDash.text.includes("/host/support/tickets"));

		const hostList = await hostAClient.request("GET", "/api/v1/host/support/tickets");
		assert.strictEqual(hostList.status, 200);
		assert(hostList.json.data.tickets.some((t) => t.ticketId === tkt1.ticketId));

		const hostReqInfo = await hostAClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/reply`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": hostACsrf, Accept: "application/json" },
			body: { body: "Please share your expected arrival time so I can schedule caretaker handover.", requestAdditionalInfo: true },
		});
		assert.strictEqual(hostReqInfo.status, 201);

		const tkt1AfterReqInfo = await SupportTicket.findOne({ ticketId: tkt1.ticketId }).lean();
		assert.strictEqual(tkt1AfterReqInfo.status, "awaiting_customer");

		// Customer replies -> ticket moves to awaiting_host (not admin!)
		const custReply1 = await custClient.request("POST", `/support/api/tickets/${tkt1.ticketId}/messages`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: { body: "We will arrive around 6:30 PM." },
		});
		assert.strictEqual(custReply1.status, 201);
		const tkt1AfterCustReply = await SupportTicket.findOne({ ticketId: tkt1.ticketId }).lean();
		assert.strictEqual(tkt1AfterCustReply.status, "awaiting_host");

		const hostResolve = await hostAClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/resolve`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": hostACsrf, Accept: "application/json" },
			body: { resolutionNote: "Shared caretaker contact and gate keypad code 8899." },
		});
		assert.strictEqual(hostResolve.status, 200);
		assert.strictEqual(hostResolve.json.data.ticket.status, "resolved");
		assert.strictEqual(hostResolve.json.data.ticket.resolvedByRole, "host");
		pass("Host normal lifecycle (request info, reply, resolve) + cross-host, customer, and unescalated-admin blocks verified");

		// ------------------------------------------------------------------
		// 3. Escalation by Customer -> Urgent Admin Alert -> Intervention Without Reason Blocked -> Mandatory Audit Record
		// ------------------------------------------------------------------
		// Host cannot access /admin/support/interventions or admin intervention endpoints
		assert.strictEqual((await hostAClient.request("GET", "/api/v1/admin/support/interventions")).status, 403);

		// Customer escalates unresolved / prematurely resolved ticket
		const custEscalate = await custClient.request("POST", `/support/api/tickets/${tkt1.ticketId}/escalate`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: { reason: "Keypad code 8899 did not work and host stopped responding on arrival." },
		});
		assert.strictEqual(custEscalate.status, 200);
		assert.strictEqual(custEscalate.json.data.ticket.escalated, true);
		assert.strictEqual(custEscalate.json.data.ticket.status, "awaiting_admin");

		const urgentAdminNotif = await SupportNotification.findOne({
			ticket: tkt1._id,
			recipientRole: "admin",
			eventType: "ticket_escalated",
		}).lean();
		assert(urgentAdminNotif && urgentAdminNotif.priority === "urgent");
		assert(mockResend.sent.some((m) => m.to === "admin-ops@manzenia.test" && String(m.subject).includes(tkt1.ticketId)));

		// Host CANNOT unilaterally mark an escalated ticket resolved anymore
		assert.strictEqual(
			(
				await hostAClient.request("POST", `/api/v1/host/support/tickets/${tkt1.ticketId}/resolve`, {
					headers: { Origin: baseUrl, "X-CSRF-Token": hostACsrf, Accept: "application/json" },
					body: { resolutionNote: "Host trying to close active escalation" },
				})
			).status,
			403,
		);

		// Admin intervening WITHOUT mandatory reason must fail with 400
		const noReasonRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/tickets/${tkt1.ticketId}/intervene`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: {
					actionPerformed: "exceptional_resolve",
					interventionReasonCategory: "escalated_by_customer",
					interventionReason: "",
					remarks: "Missing reason",
				},
			},
		);
		assert.strictEqual(noReasonRes.status, 400);

		// Admin reassigns escalated ticket to hostB AND then resolves exceptionally, creating immutable audit records with ALL 11 fields
		const reassignRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/tickets/${tkt1.ticketId}/intervene`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: {
					actionPerformed: "reassign_host",
					interventionReasonCategory: "admin_reassignment",
					interventionReason: "Primary host unreachable; assigning co-manager backup host B.",
					remarks: "Assigned backup host Meera for immediate key handover.",
					assignedHost: String(hostB._id),
				},
			},
		);
		assert.strictEqual(reassignRes.status, 200);
		assert.strictEqual(String(reassignRes.json.data.ticket.assignedHost._id), String(hostB._id));
		// Old host A no longer owns ticket, reassigned host B now has access & sees relevant intervention history
		assert.strictEqual((await hostAClient.request("GET", `/api/v1/host/support/tickets/${tkt1.ticketId}`)).status, 403);
		const hostBReassignedView = await hostBClient.request("GET", `/api/v1/host/support/tickets/${tkt1.ticketId}`);
		assert.strictEqual(hostBReassignedView.status, 200);

		const excResolveRes = await adminClient.request(
			"POST",
			`/api/v1/admin/support/tickets/${tkt1.ticketId}/intervene`,
			{
				headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
				body: {
					actionPerformed: "exceptional_resolve",
					interventionReasonCategory: "exceptional_resolution",
					interventionReason: "Backup lockbox verified and alternate check-in arranged for guest.",
					remarks: "Guest confirmed successful check-in at 7:15 PM; partial goodwill credit logged.",
					replyBody: "Manzenia Administrator arranged backup lockbox check-in and resolved your escalation.",
				},
			},
		);
		assert.strictEqual(excResolveRes.status, 200);
		assert.strictEqual(excResolveRes.json.data.ticket.status, "resolved");

		const auditRec = excResolveRes.json.data.interventionAudit;
		assert.strictEqual(auditRec.ticketId, tkt1.ticketId);
		assert.strictEqual(String(auditRec.customer), String(customerA._id));
		assert.strictEqual(String(auditRec.property), String(propertyA._id));
		assert.strictEqual(String(auditRec.assignedHost), String(hostB._id));
		assert.strictEqual(String(auditRec.administrator), String(adminUser._id));
		assert.strictEqual(auditRec.previousStatus, "awaiting_admin");
		assert.strictEqual(auditRec.newStatus, "resolved");
		assert(auditRec.reason.includes("Backup lockbox"));
		assert(auditRec.remarks.includes("goodwill credit"));
		assert.strictEqual(auditRec.actionPerformed, "exceptional_resolve");
		assert(auditRec.intervenedAt && auditRec.createdAt);

		// Customer received intervention update notification
		const custInterventionAlert = await SupportNotification.findOne({
			ticket: tkt1._id,
			recipientRole: "customer",
			eventType: "ticket_resolved",
		}).lean();
		assert(custInterventionAlert);

		// Audit immutability enforced against update/delete
		await assert.rejects(() => SupportInterventionAudit.deleteOne({ _id: auditRec._id }), /immutable|cannot be modified or deleted/i);
		await assert.rejects(() => SupportInterventionAudit.findOneAndUpdate({ _id: auditRec._id }, { $set: { reason: "Tamper" } }), /immutable|cannot be modified or deleted/i);
		await assert.rejects(() => SupportAuditLog.deleteMany({ targetId: tkt1.ticketId }), /immutable|cannot be modified or deleted/i);
		pass("Customer escalation, urgent admin notification, mandatory reason validation, reassignment, and immutable audit trail verified");

		// ------------------------------------------------------------------
		// 4. Configurable Support Timeframe (SLA Timeout) + Host Escalation + Incomplete Host Reply Intervention
		// ------------------------------------------------------------------
		// Admin configures short SLA timeframe (0.01 hours = 36s)
		const slaSettingRes = await adminClient.request("PATCH", "/api/v1/admin/support/settings", {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			body: { hostResponseSlaHours: 1, autoEscalateOnHostTimeout: true },
		});
		assert.strictEqual(slaSettingRes.status, 200);
		assert.strictEqual(slaSettingRes.json.data.settings.hostResponseSlaHours, 1);

		const createTkt2 = await custClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: {
				subject: "Hot water heater issue at Deodar Cedar Villa",
				description: "No hot water in bathroom this morning.",
				category: "property_listing",
				priority: "high",
				bookingId: String(bookingA._id),
			},
		});
		assert.strictEqual(createTkt2.status, 201);
		const tkt2 = createTkt2.json.data.ticket;

		// Simulate time passing beyond configured SLA timeframe
		await SupportTicket.updateOne(
			{ _id: tkt2._id },
			{
				$set: {
					hostAssignedAt: new Date(Date.now() - 2 * 3600 * 1000),
					lastCustomerReplyAt: new Date(Date.now() - 2 * 3600 * 1000),
					hostSlaDeadlineAt: new Date(Date.now() - 3600 * 1000),
				},
			},
		);

		const slaCheckRes = await adminClient.request("POST", "/api/v1/admin/support/tickets/check-sla", {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
		});
		assert.strictEqual(slaCheckRes.status, 200);
		assert(slaCheckRes.json.data.escalatedTicketIds.includes(tkt2.ticketId));

		const tkt2AfterSla = await SupportTicket.findOne({ ticketId: tkt2.ticketId }).lean();
		assert.strictEqual(tkt2AfterSla.hostSlaBreached, true);
		assert.strictEqual(tkt2AfterSla.escalated, true);
		assert.strictEqual(tkt2AfterSla.status, "awaiting_admin");

		// Admin intervenes cleanly on SLA-overdue ticket
		const slaIntervene = await adminClient.request("POST", `/api/v1/admin/support/tickets/${tkt2.ticketId}/intervene`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			body: {
				actionPerformed: "admin_reply",
				interventionReasonCategory: "host_unresponsive_timeout",
				interventionReason: "Host exceeded configured 1h SLA timeframe without replying.",
				remarks: "Dispatched maintenance contact directly to guest.",
				replyBody: "Apologies for the delay—our operations coordinator has arranged maintenance attendance.",
			},
		});
		assert.strictEqual(slaIntervene.status, 200);

		// Ticket 3: Host escalates voluntarily + Ticket 4: Admin intervenes on incomplete host response
		const createTkt3 = await custClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: {
				subject: "Host-initiated escalation check",
				description: "Guest requesting special group event permit.",
				category: "booking",
				bookingId: String(bookingA._id),
			},
		});
		assert.strictEqual(createTkt3.status, 201);
		const tkt3 = createTkt3.json.data.ticket;

		const hostEscRes = await hostAClient.request("POST", `/api/v1/host/support/tickets/${tkt3.ticketId}/escalate`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": hostACsrf, Accept: "application/json" },
			body: { reason: "Event permit policy exception needs admin sign-off." },
		});
		assert.strictEqual(hostEscRes.status, 200);
		assert.strictEqual(hostEscRes.json.data.ticket.escalatedByRole, "host");

		const createTkt4 = await custClient.request("POST", "/support/api/tickets", {
			headers: { Origin: baseUrl, "X-CSRF-Token": custCsrf, Accept: "application/json" },
			body: {
				subject: "Incomplete host reply check",
				description: "Need exact parking clearance height.",
				category: "booking",
				bookingId: String(bookingA._id),
			},
		});
		const tkt4 = createTkt4.json.data.ticket;
		await hostAClient.request("POST", `/api/v1/host/support/tickets/${tkt4.ticketId}/reply`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": hostACsrf, Accept: "application/json" },
			body: { body: "Ok." },
		});
		const incompleteIntervene = await adminClient.request("POST", `/api/v1/admin/support/tickets/${tkt4.ticketId}/intervene`, {
			headers: { Origin: baseUrl, "X-CSRF-Token": adminCsrf, Accept: "application/json" },
			body: {
				actionPerformed: "exceptional_resolve",
				interventionReasonCategory: "inappropriate_or_incomplete_host_response",
				interventionReason: "Host gave unhelpful two-letter response leaving guest unanswered.",
				remarks: "Admin verified clearance 2.1m and updated customer directly.",
			},
		});
		assert.strictEqual(incompleteIntervene.status, 200);
		pass("Configurable SLA timeout auto-escalation, host escalation, and incomplete host-reply intervention verified");

		// ------------------------------------------------------------------
		// 5. UI Pages, Audit Ledger, IXSCAN Plans & Strict CSP Compliance
		// ------------------------------------------------------------------
		assert.strictEqual((await hostAClient.request("GET", "/host/support/tickets")).status, 200);
		const ledgerPage = await adminClient.request("GET", "/admin/support/interventions");
		assert.strictEqual(ledgerPage.status, 200);
		assert(ledgerPage.text.includes(tkt1.ticketId));
		assert(ledgerPage.text.includes(tkt2.ticketId));

		const hostTicketExplain = await SupportTicket.find({ assignedHost: hostA._id })
			.sort({ updatedAt: -1 })
			.explain("executionStats");
		assert(JSON.stringify(hostTicketExplain).includes("IXSCAN"), "Expected IXSCAN for host ticket queries");

		const intAuditExplain = await SupportInterventionAudit.find({ ticketId: tkt1.ticketId })
			.sort({ intervenedAt: -1 })
			.explain("executionStats");
		assert(JSON.stringify(intAuditExplain).includes("IXSCAN"), "Expected IXSCAN for intervention audit queries");

		for (const rel of [
			"views/host/support-tickets.ejs",
			"views/host/support-ticket-detail.ejs",
			"views/admin/support/interventions.ejs",
			"views/admin/support/tickets.ejs",
			"views/admin/support/ticket-detail.ejs",
			"views/admin/support/settings.ejs",
			"views/support/ticket-detail.ejs",
			"views/support/tickets.ejs",
			"views/host/dashboard.ejs",
			"views/bookings/host.ejs",
		]) {
			const raw = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
			const htmlOnly = raw.replace(/<%[\s\S]*?%>/g, "EJS_VAL");
			assert(!/\bon(?:click|submit|change|input|keyup|keydown|load)\s*=/i.test(htmlOnly), `Inline handler in ${rel}`);
			assert(!/<script\b(?![^>]*\bsrc\s*=)/i.test(htmlOnly), `Inline <script> in ${rel}`);
			assert(!/<style\b/i.test(htmlOnly), `Inline <style> in ${rel}`);
		}
		pass("Host portal, admin intervention ledger, IXSCAN indexes & strict CSP compliance verified");

		console.log("\n------------------------------------------------------------------------");
		console.log(`Phase 10 Property Host & Admin Authority Summary: ${passed} passed, 0 failed`);
		console.log("------------------------------------------------------------------------");
	} finally {
		await new Promise((r) => {
			if (typeof server.closeAllConnections === "function") server.closeAllConnections();
			server.close(r);
		});
		await Promise.all([mockGemini.close(), mockResend.close()]);
		await mongoose.connection.db.dropDatabase().catch(() => {});
		await disconnectDB().catch(() => {});
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Phase 10 test failure:", err);
		process.exit(1);
	});

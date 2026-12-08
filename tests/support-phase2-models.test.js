const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execFileSync } = require("child_process");
const mongoose = require("mongoose");

const TEST_DB_URL =
	process.env.TEST_MONGO_URL || "mongodb://127.0.0.1:27017/manzenia_support_phase2_test";

process.env.NODE_ENV = "test";
process.env.ATLASDB_URL = TEST_DB_URL;
process.env.MONGO_URL = TEST_DB_URL;
process.env.DB_URL = TEST_DB_URL;
process.env.MONGO_REQUIRE_TLS = "false";
process.env.RATE_LIMIT_STORE = "memory";
process.env.SESSION_SECRET =
	process.env.SESSION_SECRET || "support_phase2_test_session_secret_32_chars";
process.env.SUPPORT_GUEST_TOKEN_SECRET =
	process.env.SUPPORT_GUEST_TOKEN_SECRET || "support_phase2_guest_token_secret_min_32";

function runSupportEnvCheck(extraEnv = {}) {
	const script = `
		const env = require("./config/env");
		console.log(JSON.stringify({
			enabled: env.SUPPORT_CHATBOT_ENABLED,
			hasSupportKey: Boolean(env.SUPPORT_GEMINI_API_KEY),
			supportKey: env.SUPPORT_GEMINI_API_KEY,
			isSupportConfigured: env.isSupportGeminiConfigured,
			supportModel: env.SUPPORT_GEMINI_MODEL,
			reqLimit: env.SUPPORT_CHATBOT_REQUEST_LIMIT,
			dailyLimit: env.SUPPORT_CHATBOT_DAILY_LIMIT,
			timeoutMs: env.SUPPORT_CHATBOT_TIMEOUT_MS,
			maxMsgLen: env.SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH,
			emailEnabled: env.SUPPORT_EMAIL_NOTIFICATIONS_ENABLED,
			adminEmail: env.SUPPORT_ADMIN_NOTIFICATION_EMAIL,
			aiKey: env.GEMINI_API_KEY,
			aiModel: env.GEMINI_MODEL
		}));
	`;
	const cleanEnv = { ...process.env };
	for (const k of [
		"GEMINI_API_KEY",
		"GEMINI_API_KEY_FILE",
		"GEMINI_MODEL",
		"SUPPORT_CHATBOT_ENABLED",
		"SUPPORT_GEMINI_API_KEY",
		"SUPPORT_GEMINI_API_KEY_FILE",
		"SUPPORT_GEMINI_MODEL",
		"SUPPORT_CHATBOT_REQUEST_LIMIT",
		"SUPPORT_CHATBOT_DAILY_LIMIT",
		"SUPPORT_CHATBOT_TIMEOUT_MS",
		"SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH",
		"SUPPORT_EMAIL_NOTIFICATIONS_ENABLED",
		"SUPPORT_ADMIN_NOTIFICATION_EMAIL",
	]) {
		delete cleanEnv[k];
	}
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
	console.log("   MANZENIA CUSTOMER SUPPORT PHASE 2: MODELS, INDEXES & VALIDATION      ");
	console.log("========================================================================\n");

	let passed = 0;
	const pass = (label) => {
		passed += 1;
		console.log(`  [PASS] ${label}`);
	};

	const { connectDB, disconnectDB, syncAllIndexes } = require("../config/database");
	await connectDB(TEST_DB_URL);
	await mongoose.connection.db.dropDatabase();

	const User = require("../models/user");
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const SupportConversation = require("../models/supportConversation");
	const SupportTicket = require("../models/supportTicket");
	const SupportMessage = require("../models/supportMessage");
	const SupportKnowledgeItem = require("../models/supportKnowledgeItem");
	const SupportBookingRequest = require("../models/supportBookingRequest");
	const SupportNotification = require("../models/supportNotification");
	const SupportAuditLog = require("../models/supportAuditLog");
	const SupportInterventionAudit = require("../models/supportInterventionAudit");
	const SupportSettings = require("../models/supportSettings");
	const SupportFoundationService = require("../services/supportFoundation.service");
	const {
		supportChatMessageSchema,
		supportTicketCreateSchema,
		supportKnowledgeItemSchema,
		supportBookingActionSchema,
		supportSettingsSchema,
	} = require("../validators");
	const {
		generateTicketId,
		generateGuestAccessToken,
		hashGuestAccessToken,
	} = require("../utils/supportHelpers");

	try {
		// 1. Environment config & .env.example validation
		const envEx = fs.readFileSync(path.join(__dirname, "../.env.example"), "utf8");
		for (const key of [
			"SUPPORT_CHATBOT_ENABLED=",
			"SUPPORT_GEMINI_API_KEY=",
			"SUPPORT_GEMINI_MODEL=",
			"SUPPORT_CHATBOT_REQUEST_LIMIT=",
			"SUPPORT_CHATBOT_DAILY_LIMIT=",
			"SUPPORT_CHATBOT_TIMEOUT_MS=",
			"SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH=",
			"SUPPORT_EMAIL_NOTIFICATIONS_ENABLED=",
			"SUPPORT_ADMIN_NOTIFICATION_EMAIL=",
			"SUPPORT_GUEST_TOKEN_SECRET=",
		]) {
			assert(envEx.includes(key), `.env.example must contain ${key}`);
		}
		assert(!/AIza[0-9A-Za-z_-]{15,}/.test(envEx), ".env.example must not contain real keys");

		const defaults = runSupportEnvCheck({
			GEMINI_API_KEY: "",
			SUPPORT_GEMINI_API_KEY: "",
		});
		assert.strictEqual(defaults.enabled, true);
		assert.strictEqual(defaults.hasSupportKey, false);
		assert.strictEqual(defaults.supportModel, "gemini-3.8-flash");
		assert.strictEqual(defaults.reqLimit, 25);
		assert.strictEqual(defaults.dailyLimit, 200);
		assert.strictEqual(defaults.timeoutMs, 10000);
		assert.strictEqual(defaults.maxMsgLen, 1000);

		const reused = runSupportEnvCheck({
			GEMINI_API_KEY: "AIzaSharedRecommendationKey123456",
			SUPPORT_GEMINI_API_KEY: "",
		});
		assert.strictEqual(reused.supportKey, "AIzaSharedRecommendationKey123456");
		assert.strictEqual(reused.aiKey, "AIzaSharedRecommendationKey123456");

		const isolated = runSupportEnvCheck({
			GEMINI_API_KEY: "AIzaRecKey1234567890",
			GEMINI_MODEL: "gemini-3.8-flash",
			SUPPORT_GEMINI_API_KEY: "AIzaSupportDedicatedKey9876",
			SUPPORT_GEMINI_MODEL: "gemini-3.5-flash-lite",
			SUPPORT_CHATBOT_ENABLED: "false",
			SUPPORT_ADMIN_NOTIFICATION_EMAIL: "support-ops@manzenia.test",
		});
		assert.strictEqual(isolated.enabled, false);
		assert.strictEqual(isolated.supportKey, "AIzaSupportDedicatedKey9876");
		assert.strictEqual(isolated.supportModel, "gemini-3.5-flash-lite");
		assert.strictEqual(isolated.aiKey, "AIzaRecKey1234567890");
		assert.strictEqual(isolated.aiModel, "gemini-3.8-flash");
		assert.strictEqual(isolated.adminEmail, "support-ops@manzenia.test");
		pass("Support environment configuration, placeholders, and AI isolation verified");

		// 2. Sync all indexes across existing + support models
		const syncResults = await syncAllIndexes();
		assert.strictEqual(syncResults.length, 21, "Should synchronize all 12 existing + 9 support models");
		const errors = syncResults.filter((r) => r.status !== "synchronized");
		assert.strictEqual(errors.length, 0, `Index sync errors: ${JSON.stringify(errors)}`);
		pass(`All ${syncResults.length} MongoDB models synchronized indexes cleanly`);

		// Seed existing domain records (User, Admin, Listing, Booking) to prove full compatibility
		const customer = await User.create({
			email: "cust_p2@manzenia.test",
			username: "cust_p2",
			fullName: "Phase 2 Customer",
			emailVerified: true,
			role: "traveler",
		});
		const otherCustomer = await User.create({
			email: "other_p2@manzenia.test",
			username: "other_p2",
			fullName: "Other Customer",
			emailVerified: true,
			role: "traveler",
		});
		const admin = await User.create({
			email: "admin_p2@manzenia.test",
			username: "admin_p2",
			fullName: "Phase 2 Admin",
			emailVerified: true,
			role: "admin",
		});
		const listing = await Listing.create({
			title: "Phase 2 Cozy Cabin",
			description: "Cozy pine forest cabin.",
			price: 3500,
			location: "Manali",
			country: "India",
			owner: admin._id,
		});
		const booking = await Booking.create({
			listing: listing._id,
			user: customer._id,
			checkIn: new Date(Date.now() + 10 * 86400000),
			checkOut: new Date(Date.now() + 12 * 86400000),
			guests: 2,
			totalNights: 2,
			nightlyPrice: 3500,
			cleaningFee: 500,
			taxAmount: 1350,
			totalPrice: 8850,
			status: "confirmed",
			paymentStatus: "paid",
		});

		// 3. SupportConversation model & multilingual subdocuments
		const conv = await SupportConversation.create({
			sessionKey: `user:${customer._id}`,
			user: customer._id,
			preferredLanguage: "hi",
			messages: [
				{
					role: "user",
					text: "मेरी बुकिंग की स्थिति क्या है?",
					language: "hi",
					intent: "booking_status",
					source: "deterministic",
				},
				{
					role: "assistant",
					text: "मैं आपकी बुकिंग जांचने में मदद कर सकता हूँ।",
					language: "hi",
					intent: "booking_status",
					source: "gemini",
				},
			],
		});
		assert.strictEqual(conv.preferredLanguage, "hi");
		assert.strictEqual(conv.messages.length, 2);
		pass("SupportConversation model stores multilingual turns and session context");

		// 4. SupportTicket schema constraints, CSPRNG guest token security & booking ownership guard
		await assert.rejects(
			() =>
				SupportTicket.create({
					ticketId: generateTicketId(),
					subject: "Orphan ticket",
					description: "Should fail without user or isGuest",
				}),
			/user|ValidationError/i,
		);
		await assert.rejects(
			() =>
				SupportTicket.create({
					ticketId: generateTicketId(),
					isGuest: true,
					subject: "Missing guest email",
					description: "Should fail without guest email and hash",
				}),
			/guestContact|ValidationError/i,
		);

		// Cross-user booking link prevention
		await assert.rejects(
			() =>
				SupportFoundationService.createTicketRecord(
					{
						subject: "Cancel someone else's booking",
						description: "Attempting cross-user booking ID injection",
						category: "cancellation",
						bookingId: String(booking._id),
					},
					{ user: otherCustomer },
				),
			(err) => err.statusCode === 403,
		);

		// Reject unauthenticated ticket creation even if guestContact payload is provided
		await assert.rejects(
			() =>
				SupportFoundationService.createTicketRecord(
					{
						subject: "Unauthenticated guest ticket attempt",
						description: "Attempting to create a ticket without logging in.",
						category: "account_login",
						priority: "medium",
						guestContact: {
							fullName: "Visitor Priya",
							email: "priya.guest@example.com",
						},
					},
					{ user: null, ipAddress: "10.0.0.2" },
				),
			(err) => err.statusCode === 401,
		);

		const authResult = await SupportFoundationService.createTicketRecord(
			{
				subject: "Question about confirmed booking",
				description: "Need confirmation invoice copy for my stay.",
				category: "booking",
				priority: "high",
				bookingId: String(booking._id),
				conversationId: String(conv._id),
			},
			{ user: customer, ipAddress: "127.0.0.1" },
		);
		assert(authResult.ticket.ticketId.startsWith("TKT-"));
		assert.strictEqual(authResult.ticket.isGuest, false);
		assert.strictEqual(authResult.guestAccessToken, null);
		assert.strictEqual(String(authResult.ticket.booking), String(booking._id));

		// Verify legacy token hashing + lookup still verify safely for pre-existing legacy DB records
		const legacyToken = generateGuestAccessToken();
		const legacyTicketId = generateTicketId();
		await SupportTicket.create({
			ticketId: legacyTicketId,
			isGuest: true,
			guestContact: { fullName: "Legacy Guest", email: "legacy@example.com" },
			guestAccessTokenHash: hashGuestAccessToken(legacyToken, legacyTicketId),
			guestAccessTokenExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
			subject: "Legacy pre-login ticket",
			description: "Legacy ticket stored prior to authenticated-only creation.",
			category: "account_login",
			priority: "medium",
			status: "awaiting_admin",
			language: "en",
		});
		const validLegacyLookup = await SupportFoundationService.verifyGuestTicketAccess(
			legacyTicketId,
			legacyToken,
		);
		assert(validLegacyLookup && validLegacyLookup.ticketId === legacyTicketId);
		assert.strictEqual(
			"guestAccessTokenHash" in validLegacyLookup.toJSON(),
			false,
			"guestAccessTokenHash must never serialize in JSON responses",
		);
		const badTokenLookup = await SupportFoundationService.verifyGuestTicketAccess(
			legacyTicketId,
			generateGuestAccessToken(),
		);
		assert.strictEqual(badTokenLookup, null);

		await assert.rejects(
			() =>
				SupportFoundationService.assertTicketAccess(authResult.ticket.ticketId, {
					user: otherCustomer,
				}),
			(err) => err.statusCode === 403,
		);
		const adminAccess = await SupportFoundationService.assertTicketAccess(
			authResult.ticket.ticketId,
			{ user: admin },
		);
		assert.strictEqual(adminAccess.accessRole, "admin");

		// Ticket status transitions & reopen counter
		await SupportFoundationService.transitionTicketStatus(authResult.ticket.ticketId, {
			toStatus: "resolved",
			actorUser: admin,
			actorRole: "admin",
			note: "Invoice link shared",
		});
		const reopened = await SupportFoundationService.transitionTicketStatus(
			authResult.ticket.ticketId,
			{
				toStatus: "open",
				actorUser: customer,
				actorRole: "customer",
				note: "Need GST number update",
			},
		);
		assert.strictEqual(reopened.status, "open");
		assert.strictEqual(reopened.reopenCount, 1);
		assert(reopened.statusHistory.length >= 3);
		await assert.rejects(
			() =>
				SupportFoundationService.transitionTicketStatus(reopened.ticketId, {
					toStatus: "open",
					actorUser: customer,
					actorRole: "customer",
				}),
			/Invalid ticket status transition/i,
		);

		const initialMsgs = await SupportMessage.find({ ticket: authResult.ticket._id });
		assert.strictEqual(initialMsgs.length, 1);
		assert.strictEqual(initialMsgs[0].senderRole, "customer");
		pass("SupportTicket, SupportMessage, CSPRNG guest tokens, ownership, and state transitions verified");

		// 5. SupportKnowledgeItem with Hindi translation & text index search
		const kb = await SupportKnowledgeItem.create({
			slug: "cancellation-and-refund-policy",
			type: "policy",
			category: "cancellation",
			title: "Manzenia Cancellation and Refund Policy",
			summary: "Official rules for cancelling stays and receiving refunds.",
			content:
				"Guests may cancel eligible reservations before check-in from My Bookings. Refunds are credited back to the original payment source.",
			keywords: ["cancel", "refund", "policy", "booking"],
			isOfficialPolicy: true,
			policySourceUrl: "/terms",
			isPublished: true,
			translations: {
				hi: {
					title: "मानज़ेनिया रद्दीकरण और रिफंड नीति",
					summary: "बुकिंग रद्द करने और रिफंड प्राप्त करने के आधिकारिक नियम।",
					content:
						"अतिथि चेक-इन से पहले पात्र बुकिंग रद्द कर सकते हैं। रिफंड मूल भुगतान माध्यम में वापस किया जाता है।",
					keywords: ["रद्द", "रिफंड", "बुकिंग"],
				},
			},
			createdBy: admin._id,
		});
		assert.strictEqual(kb.translations.get("hi").title.includes("रिफंड"), true);
		const textMatches = await SupportKnowledgeItem.find(
			{ $text: { $search: "refund cancellation" }, isPublished: true },
			{ score: { $meta: "textScore" } },
		).sort({ score: { $meta: "textScore" } });
		assert.strictEqual(textMatches.length, 1);
		assert.strictEqual(textMatches[0].slug, "cancellation-and-refund-policy");

		const ticketExplain = await SupportTicket.find({ user: customer._id })
			.sort({ updatedAt: -1 })
			.explain("executionStats");
		assert(JSON.stringify(ticketExplain).includes("IXSCAN"), "Ticket lookup must use IXSCAN");
		pass("SupportKnowledgeItem multilingual storage, weighted text index, and IXSCAN verified");

		// 6. SupportBookingRequest idempotency key uniqueness
		const idempKey = "cancel_req_unique_001";
		const br1 = await SupportBookingRequest.create({
			requestType: "cancellation",
			executionMode: "automated_eligible",
			status: "pending_confirmation",
			user: customer._id,
			booking: booking._id,
			idempotencyKey: idempKey,
			reason: "Change in travel dates",
		});
		assert.strictEqual(br1.idempotencyKey, idempKey);
		await assert.rejects(
			() =>
				SupportBookingRequest.create({
					requestType: "cancellation",
					executionMode: "automated_eligible",
					status: "pending_confirmation",
					user: customer._id,
					booking: booking._id,
					idempotencyKey: idempKey,
					reason: "Duplicate submit",
				}),
			(err) => err && err.code === 11000,
		);
		pass("SupportBookingRequest idempotency uniqueness enforced");

		// 7. SupportNotification, SupportAuditLog secret redaction & SupportSettings RBAC
		const notif = await SupportNotification.create({
			recipientRole: "admin",
			recipientUser: admin._id,
			recipientEmail: admin.email,
			eventType: "ticket_escalated",
			priority: "high",
			title: "Escalated Support Ticket",
			message: `Ticket ${authResult.ticket.ticketId} requires admin attention.`,
			link: `/admin/support/tickets/${authResult.ticket.ticketId}`,
			ticket: authResult.ticket._id,
			emailDelivery: { enabled: true, status: "pending" },
		});
		assert.strictEqual(notif.isRead, false);

		const audit = await SupportFoundationService.recordAuditLog({
			actorUser: admin._id,
			actorRole: "admin",
			action: "ticket.secret_check",
			targetType: "ticket",
			targetId: authResult.ticket.ticketId,
			metadata: {
				apiKey: "AIzaSecret1234567890",
				password: "MySecretPassword1",
				note: "Safe note with re_secret123456789",
			},
			ipAddress: "192.168.1.55",
		});
		assert.strictEqual(audit.metadata.apiKey, "[REDACTED]");
		assert.strictEqual(audit.metadata.password, "[REDACTED]");
		assert(!String(audit.metadata.note).includes("re_secret123456789"));
		assert(audit.ipHash && audit.ipHash !== "192.168.1.55");

		const settings = await SupportFoundationService.getSettings();
		assert.strictEqual(settings.key, "global");
		assert.strictEqual(settings.chatbotEnabled, true);
		await assert.rejects(
			() => SupportFoundationService.updateSettings({ chatbotEnabled: false }, customer),
			(err) => err.statusCode === 403,
		);
		const updatedSettings = await SupportFoundationService.updateSettings(
			{ chatbotEnabled: false, dailyChatRequestCap: 150, hostResponseSlaHours: 12 },
			admin,
		);
		assert.strictEqual(updatedSettings.chatbotEnabled, false);
		assert.strictEqual(updatedSettings.dailyChatRequestCap, 150);
		assert.strictEqual(updatedSettings.hostResponseSlaHours, 12);

		const intAudit = await SupportFoundationService.recordInterventionAudit({
			ticket: authResult.ticket,
			customer: customer._id,
			customerLabel: customer.username,
			property: listing._id,
			assignedHost: admin._id,
			administrator: admin,
			administratorName: admin.fullName,
			previousStatus: "open",
			newStatus: "awaiting_admin",
			interventionReasonCategory: "unresolved_complaint",
			reason: "Verifying immutable intervention audit schema record.",
			remarks: "Phase 2 audit check.",
			actionPerformed: "review_escalated_ticket",
			ipAddress: "127.0.0.1",
		});
		assert.strictEqual(intAudit.ticketId, authResult.ticket.ticketId);
		await assert.rejects(
			() => SupportInterventionAudit.deleteOne({ _id: intAudit._id }),
			/immutable|cannot be modified or deleted/i,
		);
		await assert.rejects(
			() => SupportAuditLog.updateOne({ _id: audit._id }, { $set: { action: "tampered" } }),
			/immutable|cannot be modified or deleted/i,
		);
		pass("SupportNotification, SupportAuditLog/InterventionAudit immutability & redaction, and SupportSettings RBAC verified");

		// 8. Joi validators validation checks
		assert(supportChatMessageSchema.validate({ message: "" }).error);
		assert(!supportChatMessageSchema.validate({ action: "reset" }).error);
		assert(!supportChatMessageSchema.validate({ message: "Help me cancel", language: "en" }).error);
		assert(
			supportTicketCreateSchema.validate({
				subject: "ab",
				description: "too short",
			}).error,
		);
		assert(
			supportKnowledgeItemSchema.validate({
				title: "XSS URL test",
				content: "Testing safe policy URL check",
				policySourceUrl: "javascript:alert(1)",
			}).error,
		);
		assert(
			!supportBookingActionSchema.validate({
				bookingId: String(booking._id),
				requestType: "cancellation",
				reason: "Plans changed unexpectedly",
				confirmed: true,
			}).error,
		);
		assert(supportSettingsSchema.validate({}).error, "Empty settings update must fail");
		pass("Support Joi validators reject invalid payloads and dangerous URLs cleanly");

		console.log(`\n=== SUPPORT PHASE 2 RESULT: ${passed}/8 PASSED, 0 FAILED ===\n`);
	} finally {
		try {
			await mongoose.connection.db.dropDatabase();
		} catch {}
		await disconnectDB();
	}
}

runTests()
	.then(() => process.exit(0))
	.catch((err) => {
		console.error("Support Phase 2 Test Failure:", err);
		process.exit(1);
	});

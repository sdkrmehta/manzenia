const path = require("path");
const { fork } = require("child_process");
const mongoose = require("mongoose");

const PORT = 8098;
const BASE_URL = `http://localhost:${PORT}`;

function assert(condition, message) {
	if (!condition) {
		throw new Error(`Assertion Failed: ${message}`);
	}
}

async function runTests() {
	console.log("========================================================================");
	console.log("   MANZENIA PHASE 18: BOOKING CONFIRMATION & HOST NOTIFICATION EMAILS   ");
	console.log("========================================================================\n");

	const {
		createHttpClient,
		startMockResendServer,
		startMockRazorpayServer,
		signupAndVerifyClient,
	} = require("./helpers/testHarness");

	const mockResend = await startMockResendServer();
	const mockRazorpay = await startMockRazorpayServer();

	// Configure test-process env before loading env/services for direct retry helper checks
	process.env.PAYMENT_PROVIDER = "razorpay";
	process.env.PAYMENT_GATEWAY_MODE = "strict";
	process.env.APP_BASE_URL = BASE_URL;
	process.env.RESEND_API_KEY = "re_test_mock_key_phase18";
	process.env.RESEND_SENDER_NAME = "Manzenia";
	process.env.RESEND_FROM_EMAIL = "Manzenia <manzenia@surajdeepkumarmehta.dev>";
	process.env.SUPPORT_EMAIL = "manzenia@surajdeepkumarmehta.dev";
	process.env.EMAIL_RETRY_ATTEMPTS = "4";
	process.env.EMAIL_RETRY_BASE_DELAY_MS = "40";
	process.env.RESEND_BASE_URL = mockResend.url;
	process.env.RAZORPAY_API_BASE = mockRazorpay.url;
	process.env.RAZORPAY_KEY_ID = mockRazorpay.keyId;
	process.env.RAZORPAY_KEY_SECRET = mockRazorpay.keySecret;
	process.env.RAZORPAY_WEBHOOK_SECRET = mockRazorpay.webhookSecret;

	const env = require("../config/env");
	const User = require("../models/user");
	const EmailOtp = require("../models/emailOtp");
	const Listing = require("../models/listing");
	const Booking = require("../models/booking");
	const BookingNightLock = require("../models/bookingNightLock");
	const Payment = require("../models/payment");
	const WebhookEvent = require("../models/webhookEvent");
	const Notification = require("../models/notification");
	const PaymentService = require("../services/payment.service");

	let serverProc = null;
	const createdUserIds = [];
	const createdListingIds = [];
	const createdBookingIds = [];
	const createdPaymentIds = [];
	const createdWebhookEventIds = [];
	const timestamp = Date.now();

	try {
		console.log(`1. Starting Manzenia server on port ${PORT} with mocked Resend & Razorpay...`);
		serverProc = fork(path.join(__dirname, "../server.js"), [], {
			env: {
				...process.env,
				PORT: String(PORT),
				PAYMENT_PROVIDER: "razorpay",
				PAYMENT_GATEWAY_MODE: "strict",
				APP_BASE_URL: BASE_URL,
				RESEND_API_KEY: "re_test_mock_key_phase18",
				RESEND_SENDER_NAME: "Manzenia",
				RESEND_FROM_EMAIL: "Manzenia <manzenia@surajdeepkumarmehta.dev>",
				SUPPORT_EMAIL: "manzenia@surajdeepkumarmehta.dev",
				EMAIL_RETRY_ATTEMPTS: "4",
				EMAIL_RETRY_BASE_DELAY_MS: "40",
				RESEND_BASE_URL: mockResend.url,
				OTP_HASH_SECRET: "phase18-super-secret-hmac-key-for-otp-hashing",
				RAZORPAY_API_BASE: mockRazorpay.url,
				RAZORPAY_KEY_ID: mockRazorpay.keyId,
				RAZORPAY_KEY_SECRET: mockRazorpay.keySecret,
				RAZORPAY_WEBHOOK_SECRET: mockRazorpay.webhookSecret,
			},
			stdio: "pipe",
		});

		await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				reject(new Error("Server startup timed out after 25 seconds"));
			}, 25000);

			serverProc.stdout.on("data", (data) => {
				if (data.toString().includes(`listening on port ${PORT}`)) {
					clearTimeout(timeout);
					resolve();
				}
			});

			serverProc.stderr.on("data", (data) => {
				console.error("[Server Error]", data.toString());
			});

			serverProc.on("exit", (code) => {
				clearTimeout(timeout);
				if (code !== 0) {
					reject(new Error(`Server exited prematurely with code ${code}`));
				}
			});
		});
		console.log(`   [PASS] Server ready on port ${PORT}.\n`);

		await mongoose.connect(env.DB_URL);

		const anonClient = createHttpClient(BASE_URL);
		const hostAClient = createHttpClient(BASE_URL);
		const guestBClient = createHttpClient(BASE_URL);
		const hostCClient = createHttpClient(BASE_URL);

		// 2. Register & verify User A (Host A), User B (Customer), User C (Second Host)
		console.log("2. Registering User A (Host A), User B (Customer), and User C (Host C)...");
		const hostAEmail = `host.alpha.${timestamp}@example.com`;
		const guestBEmail = `customer.beta.${timestamp}@example.com`;
		const hostCEmail = `host.gamma.${timestamp}@example.com`;

		await signupAndVerifyClient(hostAClient, mockResend, {
			fullName: "Aarav Host Alpha",
			username: `host_alpha_${timestamp}`,
			email: hostAEmail,
		});
		await signupAndVerifyClient(guestBClient, mockResend, {
			fullName: "Priya Customer Beta",
			username: `guest_beta_${timestamp}`,
			email: guestBEmail,
		});
		await signupAndVerifyClient(hostCClient, mockResend, {
			fullName: "Kabir Host Gamma",
			username: `host_gamma_${timestamp}`,
			email: hostCEmail,
		});

		const [hostADoc, guestBDoc, hostCDoc] = await Promise.all([
			User.findOne({ email: hostAEmail }).lean(),
			User.findOne({ email: guestBEmail }).lean(),
			User.findOne({ email: hostCEmail }).lean(),
		]);
		createdUserIds.push(hostADoc._id, guestBDoc._id, hostCDoc._id);
		console.log("   [PASS] All three accounts registered and OTP-verified.\n");

		// 3. Host A creates 2 hotels; Host C creates 1 hotel
		console.log("3. Creating hotel listings under distinct owners (Host A x2, Host C x1)...");
		const createListing = async (client, listingPayload) => {
			const res = await client("/api/v1/listings", {
				method: "POST",
				headers: { Accept: "application/json", "Content-Type": "application/json" },
				body: { listing: listingPayload },
			});
			assert(res.status === 201, `Listing creation failed: ${res.status} ${res.body}`);
			const doc = res.json().data;
			createdListingIds.push(doc._id);
			return doc;
		};

		const listingA1 = await createListing(hostAClient, {
			title: "Jaipur Pink Sandstone Haveli",
			description: "Heritage courtyard hotel in Jaipur with rooftop dining.",
			price: 5000,
			location: "Jaipur",
			country: "India",
			category: "Castles",
			propertyType: "Hotel",
			guests: 4,
		});
		const listingA2 = await createListing(hostAClient, {
			title: "Udaipur Lakefront Heritage Palace",
			description: "Lakeside boutique hotel overlooking Lake Pichola.",
			price: 7000,
			location: "Udaipur",
			country: "India",
			category: "Castles",
			propertyType: "Hotel",
			guests: 4,
		});
		const listingC1 = await createListing(hostCClient, {
			title: "Munnar Tea Mist Retreat",
			description: "Cloud-kissed estate hotel in the Western Ghats.",
			price: 4500,
			location: "Munnar",
			country: "India",
			category: "Mountains",
			propertyType: "Hotel",
			guests: 3,
		});
		console.log("   [PASS] Created listings for Host A and Host C.\n");

		// Helper to create booking + Razorpay payment link
		const createBookingAndLink = async ({
			client,
			listingId,
			checkIn,
			checkOut,
			guests = 2,
			billingEmail = null,
			billingName = "Priya Customer Beta",
		}) => {
			const bookRes = await client(`/api/v1/listings/${listingId}/bookings`, {
				method: "POST",
				headers: { Accept: "application/json", "Content-Type": "application/json" },
				body: { booking: { checkIn, checkOut, guests } },
			});
			assert(bookRes.status === 201, `Booking failed: ${bookRes.status} ${bookRes.body}`);
			const booking = bookRes.json().data;
			createdBookingIds.push(booking._id);

			const linkRes = await client("/api/v1/payments/payment-links", {
				method: "POST",
				headers: { Accept: "application/json", "Content-Type": "application/json" },
				body: {
					bookingId: booking._id,
					amount: booking.totalPrice,
					billingDetails: {
						fullName: billingName,
						email: billingEmail || guestBEmail,
						phone: "+91 9876543210",
						addressLine1: "14 Connaught Place",
						city: "New Delhi",
						state: "Delhi",
						postalCode: "110001",
						country: "India",
					},
				},
			});
			assert(linkRes.status === 201, `Payment link failed: ${linkRes.status} ${linkRes.body}`);
			const payment = linkRes.json().data;
			createdPaymentIds.push(payment._id);
			return { booking, payment };
		};

		// Reset email recorder after OTP signup so we track only booking emails cleanly
		mockResend.reset();

		// 4. User B books Host A's Listing A1 -> pending booking sends 0 emails -> Razorpay payment link verified -> both emails sent!
		console.log("4. Testing User B booking Host A's hotel & Razorpay callback verification emails...");
		const { booking: bookingA1, payment: paymentA1 } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingA1._id,
			checkIn: "2027-04-10",
			checkOut: "2027-04-12",
			guests: 2,
			billingEmail: `billing-alias-${timestamp}@example.com`,
		});

		assert(
			mockResend.getEmails().length === 0,
			"Unpaid pending booking must NOT send any confirmation or host notification emails",
		);

		const simA1 = mockRazorpay.simulatePaymentCaptured(paymentA1.paymentLinkId, {
			method: "upi",
		});
		const cbA1Res = await guestBClient(`/payments/razorpay/callback?${simA1.callbackQueryString}`);
		assert(
			cbA1Res.status === 302 && cbA1Res.headers.location === `/payments/receipt/${paymentA1._id}`,
			`Callback must verify & redirect to receipt, got ${cbA1Res.status}`,
		);

		const confirmedA1 = await Booking.findById(bookingA1._id).lean();
		const paidPaymentA1 = await Payment.findById(paymentA1._id).lean();
		assert(confirmedA1.status === "confirmed" && confirmedA1.paymentStatus === "paid", "Booking A1 must be confirmed and paid");
		assert(paidPaymentA1.emailNotifications?.customer?.status === "sent", "Customer email status must be 'sent'");
		assert(paidPaymentA1.emailNotifications?.host?.status === "sent", "Host email status must be 'sent'");

		// Verify API payment response does not leak private emailNotifications metadata
		const apiPayA1 = await guestBClient(`/api/v1/payments/${paymentA1._id}`);
		assert(apiPayA1.status === 200, "Customer should view own payment receipt via API");
		assert(
			apiPayA1.json().data.emailNotifications === undefined,
			"Payment API JSON must NOT expose internal emailNotifications or host email to customer",
		);

		const customerEmailsA1 = mockResend.getEmailsFor(guestBEmail);
		const hostAEmailsA1 = mockResend.getEmailsFor(hostAEmail);
		const manzeniaEmails = mockResend.getEmailsFor("manzenia@surajdeepkumarmehta.dev");
		const billingAliasEmails = mockResend.getEmailsFor(`billing-alias-${timestamp}@example.com`);

		assert(customerEmailsA1.length === 1, `Customer registered email must receive 1 confirmation email, got ${customerEmailsA1.length}`);
		assert(hostAEmailsA1.length === 1, `Host A registered email must receive 1 booking email, got ${hostAEmailsA1.length}`);
		assert(manzeniaEmails.length === 0, `manzenia@surajdeepkumarmehta.dev must NOT receive host notifications, got ${manzeniaEmails.length}`);
		assert(billingAliasEmails.length === 0, "Customer confirmation must go to registered email, not billing-alias override");

		const custMail1 = customerEmailsA1[0];
		assert(
			custMail1.from === "Manzenia <manzenia@surajdeepkumarmehta.dev>",
			`Customer email sender must be Manzenia <manzenia@surajdeepkumarmehta.dev>, got ${custMail1.from}`,
		);
		assert(
			custMail1.subject === "Booking Confirmed! Your Manzenia Reservation is Successful",
			`Unexpected customer email subject: ${custMail1.subject}`,
		);
		for (const expected of [
			"Priya Customer Beta",
			"Jaipur Pink Sandstone Haveli",
			"Jaipur, India",
			"10 Apr 2027",
			"12 Apr 2027",
			"2 Guest",
			"INR",
			paidPaymentA1.amount.toLocaleString("en-IN"),
			String(bookingA1._id),
			paidPaymentA1.receiptNumber,
			"Successful",
			"Confirmed",
			"manzenia@surajdeepkumarmehta.dev",
		]) {
			assert(
				custMail1.html.includes(expected) && custMail1.text.includes(expected),
				`Customer email HTML & text must include '${expected}'`,
			);
		}
		assert(
			!custMail1.html.includes("re_test_mock_key") &&
				!custMail1.html.includes(mockRazorpay.keySecret) &&
				!custMail1.html.includes(mockRazorpay.webhookSecret),
			"Customer email must never expose sensitive secrets",
		);

		const hostMail1 = hostAEmailsA1[0];
		assert(
			hostMail1.from === "Manzenia <manzenia@surajdeepkumarmehta.dev>",
			`Host email sender must be Manzenia <manzenia@surajdeepkumarmehta.dev>, got ${hostMail1.from}`,
		);
		assert(
			hostMail1.subject === "New Hotel Booking Received – Jaipur Pink Sandstone Haveli",
			`Unexpected host email subject: ${hostMail1.subject}`,
		);
		for (const expected of [
			"Aarav Host Alpha",
			"Priya Customer Beta",
			guestBEmail,
			"Jaipur Pink Sandstone Haveli",
			"10 Apr 2027",
			"12 Apr 2027",
			"2 Guest",
			"INR",
			paidPaymentA1.amount.toLocaleString("en-IN"),
			String(bookingA1._id),
			paidPaymentA1.receiptNumber,
			"Paid (Verified via Razorpay)",
			"Confirmed",
		]) {
			assert(
				hostMail1.html.includes(expected) && hostMail1.text.includes(expected),
				`Host email HTML & text must include '${expected}'`,
			);
		}
		assert(
			!hostMail1.html.includes("re_test_mock_key") &&
				!hostMail1.html.includes(mockRazorpay.keySecret) &&
				!hostMail1.html.includes(mockRazorpay.webhookSecret),
			"Host email must never expose sensitive secrets",
		);
		console.log("   [PASS] Customer (User B) and Listing Owner (User A) each received distinct, branded, verified emails.\n");

		// 5. Multi-owner & Multi-listing routing via signed Razorpay Webhooks + Deduplication
		console.log("5. Testing Multi-Owner Routing, Webhook Verification, and Duplicate Replay Deduplication...");
		// 5a. User B books Host A's second listing (A2) via signed payment_link.paid webhook
		const { booking: bookingA2, payment: paymentA2 } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingA2._id,
			checkIn: "2027-05-01",
			checkOut: "2027-05-03",
			guests: 3,
		});
		const simA2 = mockRazorpay.simulatePaymentCaptured(paymentA2.paymentLinkId, {
			method: "card",
		});
		const evtA2Id = `evt_p18_a2_${timestamp}`;
		createdWebhookEventIds.push(evtA2Id);
		const whA2 = mockRazorpay.buildWebhookPayload(
			"payment_link.paid",
			{
				payment_link: { entity: simA2.paymentLinkEntity },
				payment: { entity: simA2.paymentEntity },
			},
			evtA2Id,
		);
		const whA2Res = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whA2.signature,
				"x-razorpay-event-id": whA2.eventId,
			},
			body: whA2.rawBody,
		});
		assert(whA2Res.status === 200, `Webhook A2 must succeed, got ${whA2Res.status}`);
		assert(mockResend.getEmailsFor(hostAEmail).length === 2, "Host A must receive notification for second listing A2");
		assert(mockResend.getEmailsFor(hostCEmail).length === 0, "Host C must NOT receive notifications for Host A's listing");
		assert(
			mockResend.getLatestEmailFor(hostAEmail).subject === "New Hotel Booking Received – Udaipur Lakefront Heritage Palace",
			"Host A second notification must reference listing A2",
		);

		// 5b. Duplicate webhook replay (same eventId) + different eventId (payment.captured) + browser callback -> 0 extra emails!
		const emailCountBeforeReplay = mockResend.getEmails().length;
		const replaySameEvt = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whA2.signature,
				"x-razorpay-event-id": whA2.eventId,
			},
			body: whA2.rawBody,
		});
		assert(replaySameEvt.status === 200 && replaySameEvt.json().data.idempotent === true, "Replay with same eventId must be idempotent");

		const evtA2DupId = `evt_p18_a2_dup_${timestamp}`;
		createdWebhookEventIds.push(evtA2DupId);
		const whA2CapturedDup = mockRazorpay.buildWebhookPayload(
			"payment.captured",
			{ payment: { entity: simA2.paymentEntity } },
			evtA2DupId,
		);
		const replayDiffEvt = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whA2CapturedDup.signature,
				"x-razorpay-event-id": whA2CapturedDup.eventId,
			},
			body: whA2CapturedDup.rawBody,
		});
		assert(replayDiffEvt.status === 200 && replayDiffEvt.json().data.idempotent === true, "Subsequent payment.captured webhook must be idempotent");

		const cbAfterWh = await guestBClient(`/payments/razorpay/callback?${simA2.callbackQueryString}`);
		assert(cbAfterWh.status === 302, "Browser callback after webhook must still redirect cleanly");
		assert(
			mockResend.getEmails().length === emailCountBeforeReplay,
			`Duplicate webhooks/callbacks must send ZERO duplicate emails (${emailCountBeforeReplay} -> ${mockResend.getEmails().length})`,
		);

		// 5c. User B books Host C's listing (C1) via signed webhook -> Host C notified, Host A & Manzenia NOT notified!
		const { booking: bookingC1, payment: paymentC1 } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingC1._id,
			checkIn: "2027-06-05",
			checkOut: "2027-06-07",
			guests: 2,
		});
		const simC1 = mockRazorpay.simulatePaymentCaptured(paymentC1.paymentLinkId, {
			method: "netbanking",
		});
		const evtC1Id = `evt_p18_c1_${timestamp}`;
		createdWebhookEventIds.push(evtC1Id);
		const whC1 = mockRazorpay.buildWebhookPayload(
			"payment_link.paid",
			{
				payment_link: { entity: simC1.paymentLinkEntity },
				payment: { entity: simC1.paymentEntity },
			},
			evtC1Id,
		);
		const whC1Res = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whC1.signature,
				"x-razorpay-event-id": whC1.eventId,
			},
			body: whC1.rawBody,
		});
		assert(whC1Res.status === 200, "Webhook C1 must succeed");
		assert(mockResend.getEmailsFor(hostCEmail).length === 1, "Host C must receive 1 email for Listing C1");
		assert(mockResend.getEmailsFor(hostAEmail).length === 2, "Host A must NOT receive Host C's notification");
		assert(mockResend.getEmailsFor(guestBEmail).length === 3, "Customer User B must now have 3 confirmation emails");
		assert(mockResend.getEmailsFor("manzenia@surajdeepkumarmehta.dev").length === 0, "Manzenia general email must still have 0 host emails");
		assert(
			mockResend.getLatestEmailFor(hostCEmail).subject === "New Hotel Booking Received – Munnar Tea Mist Retreat",
			"Host C notification must reference Listing C1",
		);
		console.log("   [PASS] Multi-owner isolation, multi-listing routing & duplicate replay deduplication verified.\n");

		// 6. Security & Negative Cases: Invalid Signatures, Failed Payments, Amount/Currency Mismatches
		console.log("6. Testing Failed Payments, Tampered Signatures, and Amount/Currency Mismatch Guards...");
		const { booking: bookingFail, payment: paymentFail } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingA1._id,
			checkIn: "2027-07-01",
			checkOut: "2027-07-03",
			guests: 2,
		});
		const countBeforeFailures = mockResend.getEmails().length;

		// 6a. Invalid webhook signature
		const fakeWh = mockRazorpay.buildWebhookPayload(
			"payment_link.paid",
			{
				payment_link: { entity: { id: paymentFail.paymentLinkId, status: "paid", amount: paymentFail.amount * 100, amount_paid: paymentFail.amount * 100 } },
			},
			`evt_p18_badsig_${timestamp}`,
		);
		const badSigWhRes = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": "0000badhmacsignature0000",
				"x-razorpay-event-id": fakeWh.eventId,
			},
			body: fakeWh.rawBody,
		});
		assert(badSigWhRes.status === 401, `Tampered webhook signature must return 401, got ${badSigWhRes.status}`);

		// 6b. Currency mismatch in webhook
		const simCurrencyMismatch = mockRazorpay.simulatePaymentCaptured(paymentFail.paymentLinkId, {
			method: "card",
		});
		simCurrencyMismatch.paymentEntity.currency = "USD";
		const evtCurrId = `evt_p18_curr_${timestamp}`;
		createdWebhookEventIds.push(evtCurrId);
		const whCurrMismatch = mockRazorpay.buildWebhookPayload(
			"payment_link.paid",
			{
				payment_link: { entity: simCurrencyMismatch.paymentLinkEntity },
				payment: { entity: simCurrencyMismatch.paymentEntity },
			},
			evtCurrId,
		);
		const currWhRes = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whCurrMismatch.signature,
				"x-razorpay-event-id": whCurrMismatch.eventId,
			},
			body: whCurrMismatch.rawBody,
		});
		assert(currWhRes.status === 400, `Currency mismatch webhook must return 400, got ${currWhRes.status}`);

		// 6c. payment.failed webhook
		const evtFailedId = `evt_p18_fail_${timestamp}`;
		createdWebhookEventIds.push(evtFailedId);
		const whFailed = mockRazorpay.buildWebhookPayload(
			"payment.failed",
			{
				payment: {
					entity: {
						id: `pay_failed_${timestamp}`,
						payment_link_id: paymentFail.paymentLinkId,
						notes: { bookingId: String(bookingFail._id) },
						status: "failed",
						error_description: "Insufficient funds",
					},
				},
			},
			evtFailedId,
		);
		// Attach paymentLinkId via payment_link entity or gatewayPaymentId match via notesBookingId
		const whFailedPayload = mockRazorpay.buildWebhookPayload(
			"payment.failed",
			{
				payment_link: { entity: { id: paymentFail.paymentLinkId, reference_id: paymentFail.paymentLinkReferenceId } },
				payment: {
					entity: {
						id: `pay_failed_${timestamp}`,
						status: "failed",
						error_description: "Insufficient funds",
						notes: { bookingId: String(bookingFail._id) },
					},
				},
			},
			evtFailedId,
		);
		const failedWhRes = await anonClient("/api/v1/payments/webhook", {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-razorpay-signature": whFailedPayload.signature,
				"x-razorpay-event-id": whFailedPayload.eventId,
			},
			body: whFailedPayload.rawBody,
		});
		assert(failedWhRes.status === 200, `payment.failed webhook must return 200, got ${failedWhRes.status}`);
		const failedBookingDoc = await Booking.findById(bookingFail._id).lean();
		const failedPaymentDoc = await Payment.findById(paymentFail._id).lean();
		assert(failedBookingDoc.status === "cancelled" && failedPaymentDoc.status === "failed", "Failed payment must cancel booking and mark payment failed");
		assert(
			mockResend.getEmails().length === countBeforeFailures,
			"Invalid signatures, currency mismatches, and failed payments must trigger ZERO booking emails",
		);
		console.log("   [PASS] Failed payments, invalid signatures & mismatches sent zero emails.\n");

		// 7. Reliable Email Retries (Transient Failure Recovery) & Booking Survival on Persistent Outage
		console.log("7. Testing Transient Email Retries & Persistent Failure Non-Cancellation...");
		// 7a. Transient outage (2 failures then success on 3rd attempt)
		const { booking: bookingRetry, payment: paymentRetry } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingA1._id,
			checkIn: "2027-08-01",
			checkOut: "2027-08-03",
			guests: 2,
		});
		const simRetry = mockRazorpay.simulatePaymentCaptured(paymentRetry.paymentLinkId, {
			method: "upi",
		});
		mockResend.setFailureMode({ failNext: 2, statusCode: 500, message: "Temporary Resend 500" });
		const cbRetryRes = await guestBClient(`/payments/razorpay/callback?${simRetry.callbackQueryString}`);
		assert(cbRetryRes.status === 302, "Booking confirmation callback must succeed even when Resend experiences transient errors");

		const paymentAfterRetry = await Payment.findById(paymentRetry._id).lean();
		const bookingAfterRetry = await Booking.findById(bookingRetry._id).lean();
		assert(bookingAfterRetry.status === "confirmed" && bookingAfterRetry.paymentStatus === "paid", "Booking must be confirmed");
		assert(paymentAfterRetry.emailNotifications.customer.status === "sent", "Customer email must recover to 'sent' via retry");
		assert(paymentAfterRetry.emailNotifications.host.status === "sent", "Host email must recover to 'sent' via retry");
		assert(
			paymentAfterRetry.emailNotifications.customer.attempts >= 2 ||
				paymentAfterRetry.emailNotifications.host.attempts >= 2,
			"At least one email channel must record retry attempts >= 2",
		);

		// 7b. Persistent outage (failNext: true) -> booking STILL stays confirmed & paid!
		const { booking: bookingOutage, payment: paymentOutage } = await createBookingAndLink({
			client: guestBClient,
			listingId: listingC1._id,
			checkIn: "2027-09-01",
			checkOut: "2027-09-03",
			guests: 2,
		});
		const simOutage = mockRazorpay.simulatePaymentCaptured(paymentOutage.paymentLinkId, {
			method: "card",
		});
		mockResend.setFailureMode({ failNext: true, statusCode: 500, message: "Persistent Resend outage" });
		const cbOutageRes = await guestBClient(`/payments/razorpay/callback?${simOutage.callbackQueryString}`);
		mockResend.setFailureMode(null);

		assert(
			cbOutageRes.status === 302 && cbOutageRes.headers.location === `/payments/receipt/${paymentOutage._id}`,
			"Email failure must NEVER fail or cancel the confirmed booking redirect",
		);
		const confirmedOutageBooking = await Booking.findById(bookingOutage._id).lean();
		const failedEmailPayment = await Payment.findById(paymentOutage._id).lean();
		assert(
			confirmedOutageBooking.status === "confirmed" && confirmedOutageBooking.paymentStatus === "paid",
			"Booking MUST remain confirmed and paid despite persistent email delivery failure",
		);
		assert(
			failedEmailPayment.emailNotifications.customer.status === "failed" &&
				failedEmailPayment.emailNotifications.customer.attempts === 4,
			`Customer channel must exhaust 4 retry attempts and mark failed, got ${JSON.stringify(failedEmailPayment.emailNotifications.customer)}`,
		);
		assert(
			failedEmailPayment.emailNotifications.host.status === "failed" &&
				failedEmailPayment.emailNotifications.host.attempts === 4,
			`Host channel must exhaust 4 retry attempts and mark failed, got ${JSON.stringify(failedEmailPayment.emailNotifications.host)}`,
		);

		// Verify explicit retry helper recovers once Resend is healthy again
		const recoveredPayment = await PaymentService.retryFailedBookingEmails(paymentOutage._id);
		assert(
			recoveredPayment.emailNotifications.customer.status === "sent" &&
				recoveredPayment.emailNotifications.host.status === "sent",
			"Explicit retryFailedBookingEmails must recover both failed email channels",
		);
		console.log("   [PASS] Transient retries, non-cancellation on persistent outage & manual retry recovery verified.\n");

		// 8. Missing Host Owner / Missing Email Safe Handling (NEVER fallback to Manzenia general email)
		console.log("8. Testing Missing Listing Owner / Missing Host Email Safe Handling...");
		const orphanHostClient = createHttpClient(BASE_URL);
		const orphanHostEmail = `orphan.host.${timestamp}@example.com`;
		await signupAndVerifyClient(orphanHostClient, mockResend, {
			fullName: "Orphan Host",
			username: `orphan_host_${timestamp}`,
			email: orphanHostEmail,
		});
		const orphanHostDoc = await User.findOne({ email: orphanHostEmail }).lean();
		createdUserIds.push(orphanHostDoc._id);

		const orphanListing = await createListing(orphanHostClient, {
			title: "Goa Cliffside Mystery Villa",
			description: "Villa whose owner record disappears before checkout confirmation.",
			price: 4000,
			location: "Goa",
			country: "India",
			category: "Trending",
			propertyType: "Villa",
			guests: 4,
		});

		const { booking: bookingOrphan, payment: paymentOrphan } = await createBookingAndLink({
			client: guestBClient,
			listingId: orphanListing._id,
			checkIn: "2027-10-01",
			checkOut: "2027-10-03",
			guests: 2,
		});

		// Remove the listing owner user document so owner lookup fails safely
		await User.deleteOne({ _id: orphanHostDoc._id });

		const custCountBeforeOrphan = mockResend.getEmailsFor(guestBEmail).length;
		const manzeniaCountBeforeOrphan = mockResend.getEmailsFor("manzenia@surajdeepkumarmehta.dev").length;
		const simOrphan = mockRazorpay.simulatePaymentCaptured(paymentOrphan.paymentLinkId, {
			method: "upi",
		});
		const cbOrphanRes = await guestBClient(`/payments/razorpay/callback?${simOrphan.callbackQueryString}`);
		assert(
			cbOrphanRes.status === 302 && cbOrphanRes.headers.location === `/payments/receipt/${paymentOrphan._id}`,
			"Missing host email must not block customer confirmation redirect",
		);

		const orphanBookingAfter = await Booking.findById(bookingOrphan._id).lean();
		const orphanPaymentAfter = await Payment.findById(paymentOrphan._id).lean();
		assert(
			orphanBookingAfter.status === "confirmed" && orphanBookingAfter.paymentStatus === "paid",
			"Booking must stay confirmed when host email is missing",
		);
		assert(
			orphanPaymentAfter.emailNotifications.customer.status === "sent" &&
				mockResend.getEmailsFor(guestBEmail).length === custCountBeforeOrphan + 1,
			"Customer must still receive booking confirmation when host email is missing",
		);
		assert(
			orphanPaymentAfter.emailNotifications.host.status === "skipped" &&
				orphanPaymentAfter.emailNotifications.host.lastError.includes("could not be identified"),
			`Host notification must be marked 'skipped' safely, got ${JSON.stringify(orphanPaymentAfter.emailNotifications.host)}`,
		);
		assert(
			mockResend.getEmailsFor("manzenia@surajdeepkumarmehta.dev").length === manzeniaCountBeforeOrphan,
			"manzenia@surajdeepkumarmehta.dev MUST NEVER receive fallback host notifications when owner is missing",
		);
		assert(
			mockResend.getEmailsFor(orphanHostEmail).length === 1, // only initial signup OTP, 0 booking notifications
			"Deleted/unidentifiable host must not receive booking notification",
		);
		console.log("   [PASS] Missing host handled safely without fallback to Manzenia general email.\n");

		console.log("========================================================================");
		console.log("   ALL PHASE 18 BOOKING EMAIL NOTIFICATION TESTS PASSED SUCCESSFULLY!   ");
		console.log("========================================================================");
	} finally {
		try {
			if (createdWebhookEventIds.length > 0) {
				await WebhookEvent.deleteMany({ eventId: { $in: createdWebhookEventIds } });
			}
			if (createdBookingIds.length > 0) {
				await BookingNightLock.deleteMany({ booking: { $in: createdBookingIds } });
				await Notification.deleteMany({ relatedBooking: { $in: createdBookingIds } });
				await Booking.deleteMany({ _id: { $in: createdBookingIds } });
			}
			if (createdPaymentIds.length > 0) {
				await Payment.deleteMany({ _id: { $in: createdPaymentIds } });
			}
			if (createdListingIds.length > 0) {
				await Listing.deleteMany({ _id: { $in: createdListingIds } });
			}
			if (createdUserIds.length > 0) {
				await EmailOtp.deleteMany({ user: { $in: createdUserIds } });
				await User.deleteMany({ _id: { $in: createdUserIds } });
			}
		} catch (cleanupErr) {
			console.error("[Phase 18 Cleanup Warning]:", cleanupErr.message);
		}
		if (serverProc) {
			serverProc.kill("SIGTERM");
		}
		await mockResend.close().catch(() => {});
		await mockRazorpay.close().catch(() => {});
		await mongoose.disconnect().catch(() => {});
	}
}

let exitCode = 0;
runTests()
	.catch((err) => {
		console.error("\n[TEST FAILED]:", err.message);
		if (err.stack) console.error(err.stack);
		exitCode = 1;
	})
	.finally(() => {
		process.exit(exitCode);
	});

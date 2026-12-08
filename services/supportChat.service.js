const crypto = require("crypto");
const mongoose = require("mongoose");
const Booking = require("../models/booking");
const SupportConversation = require("../models/supportConversation");
const SupportFoundationService = require("./supportFoundation.service");
const SupportKnowledgeService = require("./supportKnowledge.service");
const SupportLanguageService = require("./supportLanguage.service");
const SupportPrivacyService = require("./supportPrivacy.service");
const SupportGeminiService = require("./supportGemini.service");
const SupportBookingService = require("./supportBooking.service");
const env = require("../config/env");
const {
	SUPPORT_LANGUAGES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
} = require("../utils/supportHelpers");

const MAX_CONVERSATION_TURNS = 30;
const OBJECT_ID_IN_TEXT_RX = /\b([a-f0-9]{24})\b/i;

const PRIVATE_BOOKING_PHRASE_RX =
	/\b(my\s+booking|my\s+reservation|my\s+trip|my\s+stay|booking\s+status|reservation\s+status|check\s+(?:my\s+)?booking|is\s+my\s+booking\s+confirmed|cancel\s+my\s+booking|reschedule\s+my\s+booking|my\s+refund\s+status|status\s+of\s+(?:my\s+)?booking)\b|मेरी\s+बुकिंग|मेरा\s+बुकिंग|बुकिंग\s+(?:स्टेटस|स्थिति)|meri\s+booking|mera\s+booking/i;

const GENERAL_POLICY_HINT_RX =
	/\b(policy|policies|how\s+does|how\s+do|rules|guidelines|terms|privacy|generally|works)\b|नियम|पॉलिसी|कैसे\s+(?:काम|करें|करते)/i;

const EXPLICIT_ESCALATION_RX =
	/\b(human|real\s+person|agent|representative|administrator|admin|supervisor|support\s+team|talk\s+to\s+someone|speak\s+to\s+(?:an?\s+)?(?:admin|human|person)|escalate|create\s+(?:a\s+)?ticket|open\s+(?:a\s+)?ticket|file\s+(?:a\s+)?complaint)\b|इंसान|एडमिन|प्रशासक|अधिकारी|सहायता\s+टीम|शिकायत\s+दर्ज|टिकट\s+बनाना|टिकट\s+बनाएं/i;

const URGENT_ESCALATION_RX =
	/\b(double\s*charged?|charged\s+twice|(?:deducted|debited|charged)\s+(?:twice|multiple\s+times|2\s+times)|(?:money|amount|payment)\s+(?:was\s+|got\s+)?(?:deducted|debited|charged).{0,40}(?:failed|not\s+confirmed|no\s+booking|twice|multiple)|unauthorized\s+(?:charge|transaction)|fraud|scam|hacked|account\s+locked)\b|दो\s+बार\s+(?:पैसे|राशि|भुगतान)|पैसे\s+कट\s+गए\s+लेकिन\s+बुकिंग\s+नहीं/i;

const ACTION_LABEL_MAP = {
	en: {
		"/login": "Sign In to Account",
		"/login?next=%2Fsupport%23ticket-form": "Log In to Create Ticket",
		"/signup": "Create Account",
		"/verify-email": "Verify Email OTP",
		"/bookings": "View My Bookings",
		"/listings": "Browse Properties",
		"/listings/new": "List a Property",
		"/host/dashboard": "Host Dashboard",
		"/profile": "Account Profile",
		"/terms": "Terms & Cancellation Policy",
		"/privacy": "Privacy Policy",
		"/support": "Support Center",
		"/support/tickets": "Track Support Tickets",
		"/support#booking-assistance": "Booking & Refund Assistance",
		"/support#ticket-form": "Create Support Ticket",
		"/support#ticket-tracking": "Track Support Tickets",
	},
	hi: {
		"/login": "खाते में लॉगिन करें",
		"/login?next=%2Fsupport%23ticket-form": "टिकट बनाने के लिए लॉगिन करें",
		"/signup": "नया खाता बनाएं",
		"/verify-email": "ईमेल OTP सत्यापित करें",
		"/bookings": "मेरी बुकिंग देखें",
		"/listings": "प्रॉपर्टी देखें",
		"/listings/new": "प्रॉपर्टी लिस्ट करें",
		"/host/dashboard": "होस्ट डैशबोर्ड",
		"/profile": "मेरा प्रोफ़ाइल",
		"/terms": "नियम और रद्दीकरण नीति",
		"/privacy": "गोपनीयता नीति",
		"/support": "सहायता केंद्र",
		"/support/tickets": "सपोर्ट टिकट ट्रैक करें",
		"/support#booking-assistance": "बुकिंग और रिफंड सहायता",
		"/support#ticket-form": "सपोर्ट टिकट बनाएं",
		"/support#ticket-tracking": "सपोर्ट टिकट ट्रैक करें",
	},
};

function getActionLabel(target, language = "en") {
	const langMap = language === "hi" ? ACTION_LABEL_MAP.hi : ACTION_LABEL_MAP.en;
	return langMap[target] || ACTION_LABEL_MAP.en[target] || "Open Page";
}

function classifyDeterministicMeta(message = "") {
	const lower = String(message || "").toLowerCase();

	if (URGENT_ESCALATION_RX.test(message)) {
		return {
			intent: lower.includes("hack") || lower.includes("locked") ? "account_auth" : "payment_issue",
			suggestedCategory: lower.includes("hack") || lower.includes("locked") ? "account_login" : "payment",
			suggestedPriority: "urgent",
			needsEscalation: true,
			escalationReason: "Urgent billing, duplicate debit, or account security issue requires administrator review.",
			navTargets: ["/support#ticket-form", "/bookings"],
		};
	}

	if (EXPLICIT_ESCALATION_RX.test(message)) {
		const isComplaint = /complaint|शिकायत/i.test(message);
		return {
			intent: isComplaint ? "complaint" : "escalation_request",
			suggestedCategory: isComplaint ? "complaint" : "general_enquiry",
			suggestedPriority: isComplaint ? "high" : "medium",
			needsEscalation: true,
			escalationReason: "Customer requested human administrator support or ticket escalation.",
			navTargets: ["/support#ticket-form", "/support/tickets"],
		};
	}

	if (/\b(refund|reimburse|money\s*back|credit\s*back)\b|रिफंड|वापसी|वापस/i.test(message)) {
		return {
			intent: "refund_query",
			suggestedCategory: "refund",
			suggestedPriority: "medium",
			needsEscalation: /\b(delay|not\s+received|missing|pending|still\s+haven'?t)\b|नहीं\s+मिला|लंबित/i.test(message),
			escalationReason: "Unresolved refund status check or delay.",
			navTargets: ["/bookings", "/terms", "/support#ticket-form"],
		};
	}

	if (/\b(cancel|cancellation)\b|रद्द|रद्दीकरण/i.test(message)) {
		return {
			intent: "booking_cancel",
			suggestedCategory: "cancellation",
			suggestedPriority: "medium",
			needsEscalation: false,
			escalationReason: "",
			navTargets: ["/support#booking-assistance", "/bookings", "/terms"],
		};
	}

	if (/\b(reschedule|change\s+dates|modify\s+dates|postpone)\b|तारीख\s+बदल/i.test(message)) {
		return {
			intent: "booking_reschedule",
			suggestedCategory: "booking",
			suggestedPriority: "medium",
			needsEscalation: true,
			escalationReason: "Booking date changes / rescheduling require administrator review.",
			navTargets: ["/support#booking-assistance", "/bookings", "/support#ticket-form"],
		};
	}

	if (/\b(razorpay|upi|card|payment|checkout|invoice|receipt|pay)\b|भुगतान|पेमेंट|रसीद/i.test(message)) {
		const isFailure = /\b(fail|failed|error|stuck|declined|problem)\b|विफल|अटक/i.test(message);
		return {
			intent: "payment_issue",
			suggestedCategory: "payment",
			suggestedPriority: isFailure ? "high" : "low",
			needsEscalation: isFailure,
			escalationReason: isFailure ? "Payment failure reported by customer." : "",
			navTargets: ["/bookings", "/support#ticket-form"],
		};
	}

	if (/\b(login|log\s*in|sign\s*in|signup|register|otp|verify|password|account)\b|लॉगिन|साइन\s*इन|खाता|ओटीपी|पासवर्ड/i.test(message)) {
		const isBroken = /\b(cannot|can't|unable|blocked|error|not\s+receiving|didn't\s+get)\b|नहीं\s+(?:आ|हो)/i.test(message);
		return {
			intent: "account_auth",
			suggestedCategory: "account_login",
			suggestedPriority: isBroken ? "medium" : "low",
			needsEscalation: isBroken,
			escalationReason: isBroken ? "Account sign-in or email verification troubleshooting needed." : "",
			navTargets: ["/login", "/signup", "/verify-email"],
		};
	}

	if (/\b(host|list\s+(?:a\s+)?property|publish\s+listing|create\s+listing|become\s+a\s+host)\b|मेज़बान|प्रॉपर्टी\s+लिस्ट/i.test(message)) {
		return {
			intent: "listing_hosting",
			suggestedCategory: "property_listing",
			suggestedPriority: "low",
			needsEscalation: false,
			escalationReason: "",
			navTargets: ["/listings/new", "/host/dashboard", "/listings"],
		};
	}

	if (/\b(privacy|terms|legal|policy|data\s+protection|gdpr|cookie)\b|गोपनीयता|शर्तें|नियम/i.test(message)) {
		return {
			intent: "policy_query",
			suggestedCategory: "general_enquiry",
			suggestedPriority: "low",
			needsEscalation: false,
			escalationReason: "",
			navTargets: ["/terms", "/privacy"],
		};
	}

	if (/^(hi|hello|hey|namaste|namaskar|good\s+(?:morning|afternoon|evening)|नमस्ते|हेलो)\b[!.\s]*$/i.test(message.trim())) {
		return {
			intent: "greeting",
			suggestedCategory: "general_enquiry",
			suggestedPriority: "low",
			needsEscalation: false,
			escalationReason: "",
			navTargets: ["/listings", "/support"],
		};
	}

	return {
		intent: "general_faq",
		suggestedCategory: "general_enquiry",
		suggestedPriority: "low",
		needsEscalation: false,
		escalationReason: "",
		navTargets: ["/listings", "/support"],
	};
}

function buildSuggestedActions({
	navTargets = [],
	citedArticles = [],
	needsEscalation = false,
	requiresAuth = false,
	isAuthenticated = false,
	language = "en",
}) {
	const actions = [];
	const seenTargets = new Set();
	const pushAction = (type, target, customLabel = "") => {
		if (!target || typeof target !== "string" || !target.startsWith("/") || seenTargets.has(target)) {
			return;
		}
		seenTargets.add(target);
		actions.push({
			type,
			label: customLabel || getActionLabel(target, language),
			target,
		});
	};

	const wantsTicketCta = Boolean(
		needsEscalation || navTargets.some((t) => typeof t === "string" && t.includes("ticket")),
	);
	if (!isAuthenticated && (requiresAuth || wantsTicketCta)) {
		pushAction("login", "/login?next=%2Fsupport%23ticket-form");
	} else if (requiresAuth) {
		pushAction("login", "/login");
	}
	for (const art of citedArticles) {
		if (art.policySourceUrl && art.policySourceUrl.startsWith("/")) {
			pushAction("policy", art.policySourceUrl);
		}
	}
	for (const t of navTargets) {
		if (!isAuthenticated && typeof t === "string" && t.includes("ticket")) {
			continue;
		}
		pushAction(t.includes("ticket") ? "ticket" : "navigate", t);
	}
	if (needsEscalation) {
		if (isAuthenticated) {
			pushAction("ticket", "/support#ticket-form");
		} else {
			pushAction("login", "/login?next=%2Fsupport%23ticket-form");
		}
	}
	return actions.slice(0, 4);
}

class SupportChatService {
	/**
	 * Compute isolated session key scoped cleanly to user or browser session.
	 */
	static buildSessionKey(req) {
		if (req && req.user && req.user._id) {
			return `user:${String(req.user._id)}`;
		}
		const sid = req && req.sessionID ? String(req.sessionID) : "anonymous";
		return `guest:${sid}`;
	}

	/**
	 * Public sanitized chatbot availability, settings, and quota snapshot (zero secrets exposed).
	 */
	static async getPublicStatus({ overrides = {} } = {}) {
		const settings = await SupportFoundationService.getSettings();
		const effectiveDailyCap = Math.min(
			env.SUPPORT_CHATBOT_DAILY_LIMIT || 200,
			settings.dailyChatRequestCap || 200,
		);
		const geminiStatus = SupportGeminiService.getStatus({
			enabled: Boolean(env.SUPPORT_CHATBOT_ENABLED && settings.chatbotEnabled),
			dailyLimit: effectiveDailyCap,
			...overrides,
		});

		return {
			chatbotEnabled: Boolean(env.SUPPORT_CHATBOT_ENABLED && settings.chatbotEnabled),
			availabilityMessage: settings.availabilityMessage || "",
			availabilityMessageHi: settings.availabilityMessageHi || "",
			supportedLanguages: ["en", "hi"],
			extensibleLanguages: SUPPORT_LANGUAGES,
			enabledCategories: settings.enabledCategories || SUPPORT_TICKET_CATEGORIES,
			aiConfigured: geminiStatus.configured,
			aiAvailable: geminiStatus.available,
			model: geminiStatus.model,
			inQuotaCooldown: geminiStatus.inQuotaCooldown,
			dailyLimit: geminiStatus.dailyLimit,
			dailyRemaining: geminiStatus.dailyRemaining,
			maxRequestsPerWindow: geminiStatus.maxRequestsPerWindow,
			escalationConfidenceThreshold: settings.escalationConfidenceThreshold,
		};
	}

	/**
	 * Retrieve or initialize conversation view for the active session (preserving strict ownership).
	 */
	static async getConversationState({ session = null, user = null, sessionKey = "" } = {}) {
		const resolvedKey = sessionKey || (user && user._id ? `user:${user._id}` : "guest:anonymous");
		let conversation = null;

		if (session && session.supportConversationId && mongoose.Types.ObjectId.isValid(session.supportConversationId)) {
			const candidate = await SupportConversation.findById(session.supportConversationId).lean();
			if (candidate && candidate.status !== "closed") {
				const ownerMatch =
					(user && user._id && candidate.user && String(candidate.user) === String(user._id)) ||
					(!candidate.user && candidate.sessionKey === resolvedKey);
				if (ownerMatch) {
					conversation = candidate;
				}
			}
		}

		const statusSnapshot = await this.getPublicStatus();
		const lang = (conversation && conversation.preferredLanguage) || "en";
		const copy = SupportLanguageService.getCopy(lang);

		return {
			conversationId: conversation ? String(conversation._id) : null,
			isAuthenticated: Boolean(user && user._id),
			preferredLanguage: lang,
			status: conversation ? conversation.status : "active",
			messages: conversation ? conversation.messages : [],
			welcomeMessage: copy.welcome,
			suggestedPrompts: copy.suggestedPrompts,
			chatbotEnabled: statusSnapshot.chatbotEnabled,
			availabilityMessage: lang === "hi" && statusSnapshot.availabilityMessageHi
				? statusSnapshot.availabilityMessageHi
				: statusSnapshot.availabilityMessage,
			statusSnapshot,
		};
	}

	/**
	 * Reset the active support conversation cleanly (independent from AI recommendation assistant).
	 */
	static async resetConversation({ session = null, user = null, sessionKey = "", language = "en" } = {}) {
		const resolvedKey = sessionKey || (user && user._id ? `user:${user._id}` : "guest:anonymous");
		if (session && session.supportConversationId && mongoose.Types.ObjectId.isValid(session.supportConversationId)) {
			const existing = await SupportConversation.findById(session.supportConversationId);
			if (existing) {
				const ownerMatch =
					(user && user._id && existing.user && String(existing.user) === String(user._id)) ||
					(!existing.user && existing.sessionKey === resolvedKey);
				if (ownerMatch) {
					existing.status = "closed";
					await existing.save();
				}
			}
			delete session.supportConversationId;
		}
		return this.getConversationState({ session, user, sessionKey: resolvedKey, language });
	}

	/**
	 * Server-only booking lookup strictly scoped to the authenticated owner (or admin),
	 * NEVER passed to Gemini and NEVER accessible to anonymous visitors.
	 */
	static async _lookupOwnBookingsSafely(user, rawMessage) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			return { authorized: false, bookings: [], explicitMissing: false };
		}

		const idMatch = String(rawMessage || "").match(OBJECT_ID_IN_TEXT_RX);
		if (idMatch && idMatch[1]) {
			const requestedId = idMatch[1];
			const filter =
				user.role === "admin"
					? { _id: requestedId }
					: { _id: requestedId, user: user._id };
			const exact = await Booking.findOne(filter)
				.populate("listing", "title location")
				.select("listing checkIn checkOut status paymentStatus totalPrice guests createdAt")
				.lean();
			if (!exact) {
				return { authorized: true, bookings: [], explicitMissing: true };
			}
			return { authorized: true, bookings: [exact], explicitMissing: false };
		}

		const list = await Booking.find({ user: user._id })
			.sort({ createdAt: -1 })
			.limit(3)
			.populate("listing", "title location")
			.select("listing checkIn checkOut status paymentStatus totalPrice guests createdAt")
			.lean();
		return { authorized: true, bookings: list, explicitMissing: false };
	}

	static _formatBookingSummaryReply({ bookings = [], explicitMissing = false, language = "en", intent = "booking_status" }) {
		const isHi = language === "hi";
		if (explicitMissing) {
			return {
				reply: isHi
					? "आपके साइन-इन किए गए खाते में यह बुकिंग ID नहीं मिली। गोपनीयता नियमों के अनुसार आप केवल अपनी ही बुकिंग देख सकते हैं। कृपया My Bookings (/bookings) में जांचें या सपोर्ट टिकट बनाएं।"
					: "I could not find that booking ID under your signed-in account. For security, only your own bookings can be accessed. Please check My Bookings (/bookings) or submit a support ticket.",
				navTargets: ["/bookings", "/support#ticket-form"],
				needsEscalation: false,
			};
		}

		if (!bookings.length) {
			return {
				reply: isHi
					? "आपके खाते में अभी कोई बुकिंग रिकॉर्ड नहीं मिला। आप Properties (/listings) पर जाकर नई बुकिंग कर सकते हैं या किसी अलग समस्या के लिए सपोर्ट टिकट बना सकते हैं।"
					: "You do not have any bookings recorded on this account yet. You can browse stays at /listings or create a support ticket if you need help locating an older reservation.",
				navTargets: ["/listings", "/bookings", "/support#ticket-form"],
				needsEscalation: false,
			};
		}

		const formatDate = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "N/A");
		const lines = bookings.map((b) => {
			const title = (b.listing && b.listing.title) || "Manzenia Stay";
			const shortId = String(b._id).slice(-6).toUpperCase();
			if (isHi) {
				return `• बुकिंग #${shortId} (${title}): ${formatDate(b.checkIn)} से ${formatDate(b.checkOut)} | स्थिति: ${b.status} | भुगतान: ${b.paymentStatus} | कुल: ₹${b.totalPrice}`;
			}
			return `• Booking #${shortId} (${title}): ${formatDate(b.checkIn)} to ${formatDate(b.checkOut)} | Status: ${b.status} | Payment: ${b.paymentStatus} | Total: ₹${b.totalPrice}`;
		});

		let guidance = "";
		if (intent === "booking_cancel" || intent === "refund_query") {
			guidance = isHi
				? "\n\nआप My Bookings (/bookings) से पात्र बुकिंग रद्द करने या रिफंड विवरण देखने के लिए आगे बढ़ सकते हैं, या सहायता हेतु टिकट बना सकते हैं।"
				: "\n\nYou can manage eligible cancellations or check payment details from My Bookings (/bookings), or submit a support ticket for administrator review.";
		} else if (intent === "booking_reschedule") {
			guidance = isHi
				? "\n\nबुकिंग की तारीखें बदलने (Reschedule) के लिए प्रशासक की स्वीकृति आवश्यक है—कृपया सपोर्ट टिकट बनाएं।"
				: "\n\nDate changes/rescheduling require administrator review—please submit a support ticket with your preferred new dates.";
		} else {
			guidance = isHi
				? "\n\nअधिक विवरण या रसीद देखने के लिए My Bookings (/bookings) खोलें।"
				: "\n\nOpen My Bookings (/bookings) for complete reservation details and receipts.";
		}

		const header = isHi
			? "आपके खाते की नवीनतम बुकिंग स्थिति:\n"
			: "Here is the verified status of your recent Manzenia booking(s):\n";

		return {
			reply: `${header}${lines.join("\n")}${guidance}`,
			navTargets: intent === "booking_reschedule" ? ["/bookings", "/support#ticket-form"] : ["/bookings"],
			needsEscalation: intent === "booking_reschedule",
		};
	}

	/**
	 * Build grounded deterministic response using published MongoDB KB items & safety templates.
	 */
	static _buildDeterministicFallback({
		scrubbedMessage,
		language,
		copy,
		kbItems = [],
		meta,
		isAuthenticated,
		isUnsupportedLang,
	}) {
		const isHi = language === "hi";
		const prefixNotice = isUnsupportedLang && copy.unsupportedLanguageNotice
			? `${copy.unsupportedLanguageNotice}\n\n`
			: "";

		if (meta.intent === "greeting") {
			return {
				intent: "greeting",
				detectedLanguage: language,
				confidence: 0.95,
				needsEscalation: false,
				escalationReason: "",
				suggestedCategory: "general_enquiry",
				suggestedPriority: "low",
				citedArticles: [],
				navTargets: meta.navTargets,
				followUpQuestions: copy.suggestedPrompts.slice(0, 2),
				collectFields: [],
				reply: `${prefixNotice}${copy.welcome}`,
			};
		}

		if (kbItems.length > 0 && meta.intent !== "escalation_request") {
			const top = kbItems[0];
			const secondary = kbItems[1];
			const policyTag = top.isOfficialPolicy
				? isHi
					? "[आधिकारिक नीति] "
					: "[Official Manzenia Policy] "
				: "";
			const bodyParts = [
				`${prefixNotice}${policyTag}**${top.title}**\n${top.content}`,
			];
			if (top.policySourceUrl) {
				bodyParts.push(
					isHi
						? `सत्यापित पृष्ठ देखें: ${top.policySourceUrl}`
						: `Verified reference: ${top.policySourceUrl}`,
				);
			}
			if (secondary) {
				bodyParts.push(
					isHi
						? `संबंधित सहायता: ${secondary.title}`
						: `Related guide: ${secondary.title}`,
				);
			}
			if (meta.needsEscalation) {
				bodyParts.push(copy.adminRequiredNotice);
				if (!isAuthenticated && copy.loginRequiredForTicketNote) {
					bodyParts.push(copy.loginRequiredForTicketNote);
				}
			}

			return {
				intent: meta.intent,
				detectedLanguage: language,
				confidence: top.isOfficialPolicy ? 0.85 : 0.72,
				needsEscalation: meta.needsEscalation,
				escalationReason: meta.escalationReason,
				suggestedCategory: meta.suggestedCategory,
				suggestedPriority: meta.suggestedPriority,
				citedArticles: kbItems.slice(0, 2).map((k) => ({
					articleId: k._id,
					slug: k.slug,
					title: k.title,
					policySourceUrl: k.policySourceUrl || "",
					isOfficialPolicy: Boolean(k.isOfficialPolicy),
				})),
				navTargets: meta.navTargets,
				followUpQuestions: isAuthenticated
					? []
					: copy.suggestedPrompts.slice(0, 2),
				collectFields: isAuthenticated && meta.needsEscalation
					? ["bookingReference", "issueSummary"]
					: [],
				reply: bodyParts.join("\n\n"),
			};
		}

		const fallbackBase = meta.needsEscalation
			? `${prefixNotice}${copy.adminRequiredNotice}`
			: `${prefixNotice}${copy.noKbMatchFallback}`;
		const fallbackText =
			!isAuthenticated && copy.loginRequiredForTicketNote
				? `${fallbackBase}\n\n${copy.loginRequiredForTicketNote}`
				: fallbackBase;

		return {
			intent: meta.intent,
			detectedLanguage: language,
			confidence: meta.needsEscalation ? 0.4 : 0.3,
			needsEscalation: true,
			escalationReason:
				meta.escalationReason ||
				"No matching verified knowledge base entry found for this customer query.",
			suggestedCategory: meta.suggestedCategory,
			suggestedPriority: meta.suggestedPriority,
			citedArticles: [],
			navTargets: isAuthenticated
				? Array.from(new Set([...meta.navTargets, "/support#ticket-form"]))
				: Array.from(new Set([...meta.navTargets, "/login?next=%2Fsupport%23ticket-form"])),
			followUpQuestions: [],
			collectFields: isAuthenticated
				? ["bookingReference", "issueSummary"]
				: [],
			reply: fallbackText,
		};
	}

	/**
	 * Process a customer support message end-to-end:
	 * language detection -> PII firewall -> chatbot toggle & auth guards ->
	 * KB grounding -> Gemini AI / safe deterministic fallback -> conversation persistence.
	 */
	static async processMessage({
		req = null,
		session = undefined,
		user = undefined,
		message = "",
		languageHint = "",
		action = "message",
		confirmActionId = "",
		ipAddress = "",
		geminiOverrides = {},
	} = {}) {
		const activeSession = session !== undefined ? session : (req && req.session) || null;
		const activeUser = user !== undefined ? user : (req && req.user) || null;
		const sessionKey = req ? this.buildSessionKey(req) : (activeUser?._id ? `user:${activeUser._id}` : "guest:unit");
		const isAuthenticated = Boolean(activeUser && activeUser._id && mongoose.Types.ObjectId.isValid(activeUser._id));

		if (action === "reset") {
			return {
				reset: true,
				...(await this.resetConversation({
					session: activeSession,
					user: activeUser,
					sessionKey,
					language: languageHint || "en",
				})),
			};
		}

		// Load or initialize owned conversation for history & preferred language continuity
		let conversation = null;
		if (activeSession && activeSession.supportConversationId && mongoose.Types.ObjectId.isValid(activeSession.supportConversationId)) {
			const candidate = await SupportConversation.findById(activeSession.supportConversationId);
			if (candidate && candidate.status !== "closed") {
				const ownerMatch =
					(isAuthenticated && candidate.user && String(candidate.user) === String(activeUser._id)) ||
					(!candidate.user && candidate.sessionKey === sessionKey);
				if (ownerMatch) conversation = candidate;
			}
		}

		const prevPrefLang = (conversation && conversation.preferredLanguage) || "en";
		const langAnalysis = SupportLanguageService.detectLanguage(message, {
			preferredLanguage: prevPrefLang,
			explicitLanguage: languageHint,
		});
		const targetLanguage = langAnalysis.detectedLanguage;
		const copy = SupportLanguageService.getCopy(targetLanguage);

		// Privacy & credential inspection (NEVER send secrets/PII to Gemini or store raw secrets in transcripts)
		const privacyResult = SupportPrivacyService.inspectAndScrubText(message);
		const scrubbedUserMessage = privacyResult.scrubbedText || "[REDACTED]";
		const sensitiveWarning = privacyResult.hadSensitiveCredentials ? copy.sensitiveWarning : "";

		const settings = await SupportFoundationService.getSettings();
		const deterministicMeta = classifyDeterministicMeta(scrubbedUserMessage);

		// Retrieve published knowledge items localized for the customer's detected language
		const kbSearch = await SupportKnowledgeService.searchKnowledge({
			query: scrubbedUserMessage,
			language: targetLanguage === "hi" ? "hi" : "en",
			publishedOnly: true,
			limit: 4,
		});
		const kbItems = kbSearch.items || [];

		// 1. Check Admin Chatbot Availability Control
		const chatbotEnabled = Boolean(env.SUPPORT_CHATBOT_ENABLED && settings.chatbotEnabled);
		let responsePayload = null;
		let responseSource = "deterministic";
		let pendingActionUpdate;

		// Check if user is explicitly confirming a pending booking cancellation from the current conversation
		const pendingAct = conversation && conversation.pendingAction;
		const hasActivePendingCancel = Boolean(
			isAuthenticated &&
				pendingAct &&
				pendingAct.actionType === "cancel_booking" &&
				pendingAct.bookingId &&
				pendingAct.expiresAt &&
				new Date(pendingAct.expiresAt).getTime() > Date.now(),
		);
		const explicitCancelConfirm =
			hasActivePendingCancel &&
			((typeof confirmActionId === "string" &&
				confirmActionId.trim() &&
				confirmActionId.trim() === pendingAct.idempotencyKey) ||
				/^(?:confirm(?:\s+cancel(?:lation)?)?|yes\s*,?\s*cancel(?:\s+it)?|हाँ\s*रद्द\s*करें)$/i.test(
					String(message || "").trim(),
				));

		if (explicitCancelConfirm) {
			try {
				const execRes = await SupportBookingService.executeCancellation(
					{
						bookingId: String(pendingAct.bookingId),
						confirmed: true,
						reason: "Customer confirmed cancellation via support chat.",
						idempotencyKey: pendingAct.idempotencyKey,
					},
					activeUser,
					{ ipAddress, conversationId: conversation._id },
				);
				pendingActionUpdate = null;

				if (execRes.escalatedToAdmin && execRes.ticket) {
					const tktId = execRes.ticket.ticketId;
					responsePayload = {
						intent: "booking_cancel",
						detectedLanguage: targetLanguage,
						confidence: 0.95,
						needsEscalation: true,
						escalationReason: "Ineligible automated cancellation routed to administrator review.",
						suggestedCategory: "cancellation",
						suggestedPriority: "medium",
						citedArticles: [],
						suggestedActions: buildSuggestedActions({
							navTargets: [`/support/tickets/${tktId}`, "/bookings"],
							needsEscalation: true,
							language: targetLanguage,
						}),
						followUpQuestions: [],
						collectFields: [],
						reply:
							targetLanguage === "hi"
								? `इस बुकिंग के लिए प्रशासक समीक्षा आवश्यक है। आपका अनुरोध टिकट ${tktId} बना दिया गया है।`
								: `Administrator review is required for this cancellation. Support ticket ${tktId} has been created cleanly.`,
					};
				} else {
					const refundedText =
						execRes.booking && execRes.booking.paymentStatus === "refunded"
							? targetLanguage === "hi"
								? ` (पूर्ण रिफंड प्रक्रिया पूरी हुई${execRes.refund?.refundId ? `, संदर्भ: ${execRes.refund.refundId}` : ""})`
								: ` (Full refund processed${execRes.refund?.refundId ? `, ref: ${execRes.refund.refundId}` : ""})`
							: "";
					const shortBid = String(execRes.booking?._id || pendingAct.bookingId)
						.slice(-6)
						.toUpperCase();
					responsePayload = {
						intent: "booking_cancel",
						detectedLanguage: targetLanguage,
						confidence: 1,
						needsEscalation: false,
						escalationReason: "",
						suggestedCategory: "cancellation",
						suggestedPriority: "low",
						citedArticles: [],
						suggestedActions: buildSuggestedActions({
							navTargets: ["/bookings"],
							language: targetLanguage,
						}),
						followUpQuestions: [],
						collectFields: [],
						bookingCancelled: execRes.booking,
						reply:
							targetLanguage === "hi"
								? `आपकी बुकिंग #${shortBid} सफलतापूर्वक रद्द कर दी गई है${refundedText}।`
								: `Your booking #${shortBid} has been cancelled cleanly${refundedText}.`,
					};
				}
				responseSource = "deterministic";
			} catch (cancelErr) {
				pendingActionUpdate = null;
				responsePayload = {
					intent: "booking_cancel",
					detectedLanguage: targetLanguage,
					confidence: 0.9,
					needsEscalation: true,
					escalationReason: cancelErr.message,
					suggestedCategory: "refund",
					suggestedPriority: "urgent",
					citedArticles: [],
					suggestedActions: buildSuggestedActions({
						navTargets: ["/support/tickets", "/bookings"],
						needsEscalation: true,
						language: targetLanguage,
					}),
					followUpQuestions: [],
					collectFields: [],
					reply: cancelErr.message,
				};
				responseSource = "deterministic";
			}
		} else if (!chatbotEnabled) {
			const disabledMsg =
				targetLanguage === "hi" && settings.availabilityMessageHi
					? settings.availabilityMessageHi
					: settings.availabilityMessage || copy.chatbotDisabledFallback;
			const topKb = kbItems.slice(0, 2);
			const faqHint =
				topKb.length > 0
					? `\n\n**${topKb[0].title}**\n${topKb[0].summary || topKb[0].content}`
					: "";
			responsePayload = {
				intent: deterministicMeta.intent,
				detectedLanguage: targetLanguage,
				confidence: 1,
				needsEscalation: true,
				escalationReason: "Chatbot disabled by administrator availability controls.",
				suggestedCategory: deterministicMeta.suggestedCategory,
				suggestedPriority: deterministicMeta.suggestedPriority,
				citedArticles: topKb.map((k) => ({
					articleId: k._id,
					slug: k.slug,
					title: k.title,
					policySourceUrl: k.policySourceUrl || "",
					isOfficialPolicy: Boolean(k.isOfficialPolicy),
				})),
				suggestedActions: buildSuggestedActions({
					navTargets: isAuthenticated ? ["/support#ticket-form", "/support/tickets"] : ["/login?next=%2Fsupport%23ticket-form"],
					citedArticles: topKb,
					needsEscalation: true,
					requiresAuth: !isAuthenticated,
					isAuthenticated,
					language: targetLanguage,
				}),
				followUpQuestions: [],
				collectFields: isAuthenticated ? ["issueSummary"] : [],
				reply:
					!isAuthenticated && copy.loginRequiredForTicketNote
						? `${disabledMsg}${faqHint}\n\n${copy.loginRequiredForTicketNote}`
						: `${disabledMsg}${faqHint}`,
			};
			responseSource = "system";
		} else {
			// 2. Enforce Private Booking / Account Security Boundary
			const looksLikePrivateBookingQuery =
				PRIVATE_BOOKING_PHRASE_RX.test(message) && !GENERAL_POLICY_HINT_RX.test(message);

			if (looksLikePrivateBookingQuery && !isAuthenticated) {
				responsePayload = {
					intent: deterministicMeta.intent === "general_faq" ? "booking_status" : deterministicMeta.intent,
					detectedLanguage: targetLanguage,
					confidence: 1,
					needsEscalation: false,
					escalationReason: "",
					suggestedCategory: deterministicMeta.suggestedCategory === "general_enquiry" ? "booking" : deterministicMeta.suggestedCategory,
					suggestedPriority: "medium",
					citedArticles: [],
					suggestedActions: buildSuggestedActions({
						requiresAuth: true,
						isAuthenticated: false,
						navTargets: ["/login"],
						language: targetLanguage,
					}),
					followUpQuestions: [],
					collectFields: [],
					reply: sensitiveWarning ? `${sensitiveWarning}\n\n${copy.authRequiredBooking}` : copy.authRequiredBooking,
					requiresAuth: true,
				};
				responseSource = "deterministic";
			} else if (looksLikePrivateBookingQuery && isAuthenticated) {
				const ownLookup = await this._lookupOwnBookingsSafely(activeUser, message);
				const resolvedIntent =
					deterministicMeta.intent === "general_faq" ? "booking_status" : deterministicMeta.intent;
				const bookingSummary = this._formatBookingSummaryReply({
					bookings: ownLookup.bookings,
					explicitMissing: ownLookup.explicitMissing,
					language: targetLanguage,
					intent: resolvedIntent,
				});

				let pendingConfirmMeta = null;
				if (resolvedIntent === "booking_cancel" && ownLookup.bookings.length > 0 && !ownLookup.explicitMissing) {
					const targetBooking = ownLookup.bookings[0];
					const elig = SupportBookingService.evaluateBookingEligibility(targetBooking);
					if (elig.eligibleForSelfCancel) {
						const idemKey = crypto.randomUUID();
						const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
						pendingActionUpdate = {
							actionType: "cancel_booking",
							bookingId: targetBooking._id,
							idempotencyKey: idemKey,
							expiresAt,
						};
						pendingConfirmMeta = {
							actionType: "cancel_booking",
							bookingId: String(targetBooking._id),
							confirmActionId: idemKey,
							listingTitle: (targetBooking.listing && targetBooking.listing.title) || "Manzenia Stay",
						};
						const shortId = String(targetBooking._id).slice(-6).toUpperCase();
						bookingSummary.reply +=
							targetLanguage === "hi"
								? `\n\nबुकिंग #${shortId} रद्द करने के लिए पात्र है। पुष्टि करने हेतु "Confirm cancel" लिखें या /support#booking-assistance का उपयोग करें।`
								: `\n\nBooking #${shortId} is eligible for cancellation. Reply "Confirm cancel" to confirm cancellation explicitly, or manage it at /support#booking-assistance.`;
					} else {
						bookingSummary.reply += `\n\n${elig.reason}`;
						bookingSummary.needsEscalation = elig.code !== "ALREADY_CANCELLED";
					}
				}

				responsePayload = {
					intent: resolvedIntent,
					detectedLanguage: targetLanguage,
					confidence: 0.95,
					needsEscalation: bookingSummary.needsEscalation,
					escalationReason: bookingSummary.needsEscalation ? deterministicMeta.escalationReason : "",
					suggestedCategory: deterministicMeta.suggestedCategory === "general_enquiry" ? "booking" : deterministicMeta.suggestedCategory,
					suggestedPriority: deterministicMeta.suggestedPriority,
					citedArticles: kbItems.slice(0, 1).map((k) => ({
						articleId: k._id,
						slug: k.slug,
						title: k.title,
						policySourceUrl: k.policySourceUrl || "",
						isOfficialPolicy: Boolean(k.isOfficialPolicy),
					})),
					suggestedActions: buildSuggestedActions({
						navTargets: bookingSummary.navTargets,
						needsEscalation: bookingSummary.needsEscalation,
						isAuthenticated: true,
						language: targetLanguage,
					}),
					followUpQuestions: [],
					collectFields: bookingSummary.needsEscalation
						? ["bookingReference", "preferredDates", "issueSummary"]
						: [],
					pendingConfirmation: pendingConfirmMeta,
					reply: sensitiveWarning ? `${sensitiveWarning}\n\n${bookingSummary.reply}` : bookingSummary.reply,
				};
				responseSource = "deterministic";
			} else {
				// 3. Knowledge-Grounded Gemini AI Support Turn (with PII-scrubbed query & history)
				const effectiveDailyCap = Math.min(
					env.SUPPORT_CHATBOT_DAILY_LIMIT || 200,
					settings.dailyChatRequestCap || 200,
				);
				const aiResult = await SupportGeminiService.generateSupportTurn(
					{
						scrubbedMessage: scrubbedUserMessage,
						targetLanguage,
						isMixedLanguage: langAnalysis.isMixedLanguage,
						history: conversation ? conversation.messages : [],
						knowledgeItems: kbItems,
						kbVersion: kbSearch.kbVersion || 1,
						isAuthenticated,
						confidenceThreshold: settings.escalationConfidenceThreshold ?? 0.6,
						userKey: sessionKey,
						enableFaqCache: true,
					},
					{
						enabled: chatbotEnabled,
						dailyLimit: effectiveDailyCap,
						...geminiOverrides,
					},
				);

				if (aiResult.ok && aiResult.data) {
					const ai = aiResult.data;
					const kbBySlug = new Map(kbItems.map((k) => [k.slug, k]));
					const citedArticles = (ai.citedSlugs || [])
						.map((slug) => kbBySlug.get(slug))
						.filter(Boolean)
						.map((k) => ({
							articleId: k._id,
							slug: k.slug,
							title: k.title,
							policySourceUrl: k.policySourceUrl || "",
							isOfficialPolicy: Boolean(k.isOfficialPolicy),
						}));

					const threshold = Number(settings.escalationConfidenceThreshold ?? 0.6);
					const forcedUrgentEscalation =
						Boolean(settings.autoEscalateUrgent) &&
						(ai.suggestedPriority === "urgent" || deterministicMeta.suggestedPriority === "urgent");
					const needsEscalation = Boolean(
						ai.needsEscalation ||
							deterministicMeta.needsEscalation ||
							forcedUrgentEscalation ||
							ai.confidence < threshold,
					);

					let finalReply = sensitiveWarning ? `${sensitiveWarning}\n\n${ai.reply}` : ai.reply;
					if (!isAuthenticated && needsEscalation && copy.loginRequiredForTicketNote && !finalReply.includes("/login")) {
						finalReply = `${finalReply}\n\n${copy.loginRequiredForTicketNote}`;
					}
					const finalNavTargets = Array.from(
						new Set([...(ai.navigationTargets || []), ...deterministicMeta.navTargets]),
					);

					responsePayload = {
						intent: ai.intent,
						detectedLanguage: SUPPORT_LANGUAGES.includes(ai.detectedLanguage)
							? ai.detectedLanguage
							: targetLanguage,
						confidence: ai.confidence,
						needsEscalation,
						escalationReason:
							ai.escalationReason ||
							deterministicMeta.escalationReason ||
							(needsEscalation ? "Escalated due to low confidence or administrator requirement." : ""),
						suggestedCategory: SUPPORT_TICKET_CATEGORIES.includes(ai.suggestedCategory)
							? ai.suggestedCategory
							: deterministicMeta.suggestedCategory,
						suggestedPriority:
							deterministicMeta.suggestedPriority === "urgent"
								? "urgent"
								: SUPPORT_TICKET_PRIORITIES.includes(ai.suggestedPriority)
									? ai.suggestedPriority
									: deterministicMeta.suggestedPriority,
						citedArticles,
						suggestedActions: buildSuggestedActions({
							navTargets: finalNavTargets,
							citedArticles,
							needsEscalation,
							requiresAuth: !isAuthenticated && needsEscalation,
							isAuthenticated,
							language: targetLanguage,
						}),
						followUpQuestions: ai.followUpQuestions || [],
						collectFields:
							isAuthenticated && needsEscalation
								? Array.from(
										new Set([
											...(ai.collectFields || []).filter((f) => f !== "fullName" && f !== "email"),
											"issueSummary",
										]),
									)
								: [],
						reply: finalReply,
					};
					responseSource = "gemini";
				} else {
					// 4. Safe KB + Rule Fallback when Gemini is unavailable / quota / timeout / invalid JSON
					const fallback = this._buildDeterministicFallback({
						scrubbedMessage: scrubbedUserMessage,
						language: targetLanguage,
						copy,
						kbItems,
						meta: deterministicMeta,
						isAuthenticated,
						isUnsupportedLang: !langAnalysis.reliablySupported,
					});
					const finalReply = sensitiveWarning
						? `${sensitiveWarning}\n\n${fallback.reply}`
						: fallback.reply;
					responsePayload = {
						intent: fallback.intent,
						detectedLanguage: fallback.detectedLanguage,
						confidence: fallback.confidence,
						needsEscalation: fallback.needsEscalation,
						escalationReason: fallback.escalationReason,
						suggestedCategory: fallback.suggestedCategory,
						suggestedPriority: fallback.suggestedPriority,
						citedArticles: fallback.citedArticles,
						suggestedActions: buildSuggestedActions({
							navTargets: fallback.navTargets,
							citedArticles: fallback.citedArticles,
							needsEscalation: fallback.needsEscalation,
							requiresAuth: !isAuthenticated && fallback.needsEscalation,
							isAuthenticated,
							language: targetLanguage,
						}),
						followUpQuestions: fallback.followUpQuestions,
						collectFields: fallback.collectFields,
						reply: finalReply,
						fallbackCode: aiResult.code || "KB_FALLBACK",
					};
					responseSource = kbItems.length > 0 ? "kb_fallback" : "deterministic";
				}
			}
		}

		// Persist bounded, scrubbed conversation history in MongoDB
		if (!conversation) {
			conversation = new SupportConversation({
				sessionKey,
				user: isAuthenticated ? activeUser._id : null,
				preferredLanguage: targetLanguage,
				messages: [],
			});
		} else {
			conversation.preferredLanguage = langAnalysis.preferredLanguage || targetLanguage;
			if (isAuthenticated && !conversation.user) {
				conversation.user = activeUser._id;
			}
		}

		conversation.messages.push(
			{
				role: "user",
				text: scrubbedUserMessage.slice(0, 1000),
				language: targetLanguage,
				intent: responsePayload.intent,
				source: "deterministic",
				timestamp: new Date(),
			},
			{
				role: "assistant",
				text: String(responsePayload.reply || "").slice(0, 3500),
				language: responsePayload.detectedLanguage,
				intent: responsePayload.intent,
				source: responseSource,
				citedArticles: (responsePayload.citedArticles || []).map((a) => ({
					articleId: a.articleId,
					slug: a.slug,
					title: a.title,
				})),
				suggestedActions: responsePayload.suggestedActions || [],
				followUpQuestions: responsePayload.followUpQuestions || [],
				timestamp: new Date(),
			},
		);

		if (conversation.messages.length > MAX_CONVERSATION_TURNS) {
			conversation.messages = conversation.messages.slice(-MAX_CONVERSATION_TURNS);
		}
		if (responsePayload.needsEscalation) {
			conversation.unresolvedFlag = true;
		}
		if (pendingActionUpdate !== undefined) {
			conversation.pendingAction = pendingActionUpdate;
		}
		conversation.lastActivityAt = new Date();
		await conversation.save();

		if (activeSession) {
			activeSession.supportConversationId = String(conversation._id);
		}

		return {
			conversationId: String(conversation._id),
			isAuthenticated,
			preferredLanguage: conversation.preferredLanguage,
			detectedLanguage: targetLanguage,
			isMixedLanguage: langAnalysis.isMixedLanguage,
			source: responseSource,
			chatbotEnabled,
			fallbackUsed: responseSource !== "gemini",
			hadSensitiveCredentials: privacyResult.hadSensitiveCredentials,
			sensitiveWarning,
			requiresAuth: Boolean(responsePayload.requiresAuth),
			...responsePayload,
			messages: conversation.messages,
		};
	}
}

module.exports = SupportChatService;

const crypto = require("crypto");
const env = require("../config/env");

const SUPPORT_LANGUAGES = Object.freeze(["en", "hi", "es", "fr", "de", "ar", "other"]);
const SUPPORT_CONVERSATION_STATUSES = Object.freeze(["active", "escalated", "closed"]);
const SUPPORT_MESSAGE_ROLES = Object.freeze(["user", "assistant", "system"]);
const SUPPORT_MESSAGE_SOURCES = Object.freeze(["welcome", "gemini", "kb_fallback", "deterministic", "system"]);

const SUPPORT_TICKET_CATEGORIES = Object.freeze([
	"general_enquiry",
	"account_login",
	"property_listing",
	"booking",
	"cancellation",
	"refund",
	"payment",
	"technical_problem",
	"complaint",
	"other",
]);

const SUPPORT_TICKET_PRIORITIES = Object.freeze(["low", "medium", "high", "urgent"]);

const SUPPORT_TICKET_STATUSES = Object.freeze([
	"open",
	"in_progress",
	"awaiting_host",
	"awaiting_customer",
	"awaiting_admin",
	"resolved",
	"closed",
]);

const SUPPORT_TICKET_SOURCES = Object.freeze(["chatbot", "support_page", "booking_assistance", "admin"]);

const SUPPORT_TICKET_MESSAGE_ROLES = Object.freeze(["customer", "guest", "host", "admin", "system", "ai"]);

const SUPPORT_TICKET_RESOLUTION_MODES = Object.freeze(["host_primary", "escalated_admin", "platform_admin"]);

const SUPPORT_INTERVENTION_REASONS = Object.freeze([
	"escalated_by_customer",
	"escalated_by_host",
	"host_unresponsive_timeout",
	"customer_host_dispute",
	"inappropriate_or_incomplete_host_response",
	"exceptional_resolution",
	"admin_reassignment",
	"unresolved_complaint",
	"other",
]);

const SUPPORT_INTERVENTION_ACTIONS = Object.freeze([
	"review_escalated_ticket",
	"admin_reply",
	"request_information",
	"status_override",
	"exceptional_resolve",
	"reassign_host",
	"reassign_admin",
	"escalate_sla_breach",
]);

const SUPPORT_KB_TYPES = Object.freeze(["faq", "article", "policy"]);

const SUPPORT_KB_CATEGORIES = Object.freeze([
	"general",
	"account",
	"listings",
	"hosting",
	"booking",
	"payment",
	"cancellation",
	"refund",
	"safety_legal",
	"technical",
]);

const SUPPORT_BOOKING_REQUEST_TYPES = Object.freeze([
	"cancellation",
	"refund",
	"reschedule",
	"payment_issue",
	"dispute",
]);

const SUPPORT_BOOKING_REQUEST_MODES = Object.freeze([
	"automated_eligible",
	"admin_approval_required",
	"manual_ticket_only",
]);

const SUPPORT_BOOKING_REQUEST_STATUSES = Object.freeze([
	"pending_confirmation",
	"pending_admin",
	"approved",
	"rejected",
	"executed",
	"failed",
]);

const SUPPORT_NOTIFICATION_EVENTS = Object.freeze([
	"ticket_created",
	"host_ticket_assigned",
	"urgent_ticket",
	"high_priority_ticket",
	"ticket_escalated",
	"host_sla_overdue",
	"customer_reply",
	"host_reply",
	"admin_reply",
	"admin_intervention",
	"status_changed",
	"ticket_resolved",
	"ticket_reopened",
	"booking_request_pending",
	"booking_request_updated",
	"payment_complaint",
]);

const SUPPORT_EMAIL_DELIVERY_STATUSES = Object.freeze(["pending", "sending", "sent", "failed", "skipped"]);

const SUPPORT_ALLOWED_STATUS_TRANSITIONS = Object.freeze({
	open: ["in_progress", "awaiting_host", "awaiting_customer", "awaiting_admin", "resolved", "closed"],
	in_progress: ["open", "awaiting_host", "awaiting_customer", "awaiting_admin", "resolved", "closed"],
	awaiting_host: ["open", "in_progress", "awaiting_customer", "awaiting_admin", "resolved", "closed"],
	awaiting_customer: ["in_progress", "awaiting_host", "awaiting_admin", "resolved", "closed"],
	awaiting_admin: ["open", "in_progress", "awaiting_host", "awaiting_customer", "resolved", "closed"],
	resolved: ["open", "awaiting_admin", "closed"],
	closed: ["open"],
});

/**
 * Generate a unique, human-readable support ticket identifier (TKT-YYYYMMDD-XXXXXX).
 */
function generateTicketId(date = new Date()) {
	const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
	const y = d.getUTCFullYear();
	const m = String(d.getUTCMonth() + 1).padStart(2, "0");
	const day = String(d.getUTCDate()).padStart(2, "0");
	const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
	return `TKT-${y}${m}${day}-${suffix}`;
}

/**
 * Generate a 256-bit CSPRNG guest access token for non-enumerable guest ticket access.
 */
function generateGuestAccessToken() {
	return crypto.randomBytes(32).toString("hex");
}

function getGuestTokenSecret() {
	const secret = env.SUPPORT_GUEST_TOKEN_SECRET;
	if (!secret || (env.isProduction && secret.length < 32)) {
		throw new Error(
			"SUPPORT_GUEST_TOKEN_SECRET is missing or insufficient for production guest token hashing.",
		);
	}
	return secret;
}

/**
 * Compute HMAC-SHA256 hash of a guest access token bound to its ticketId.
 */
function hashGuestAccessToken(token, ticketId) {
	const cleanToken = String(token || "").trim();
	const cleanTicketId = String(ticketId || "").trim().toUpperCase();
	if (!cleanToken || !cleanTicketId) {
		throw new Error("Both token and ticketId are required for guest token hashing.");
	}
	return crypto
		.createHmac("sha256", getGuestTokenSecret())
		.update(`${cleanTicketId}:${cleanToken}`)
		.digest("hex");
}

/**
 * Constant-time verification of a guest access token against its stored HMAC hash.
 */
function verifyGuestAccessToken(providedToken, expectedHash, ticketId) {
	if (
		typeof providedToken !== "string" ||
		typeof expectedHash !== "string" ||
		!providedToken.trim() ||
		!/^[a-f0-9]{64}$/i.test(expectedHash)
	) {
		return false;
	}
	try {
		const computedHash = hashGuestAccessToken(providedToken, ticketId);
		const bufA = Buffer.from(computedHash.toLowerCase(), "hex");
		const bufB = Buffer.from(expectedHash.toLowerCase(), "hex");
		if (bufA.length === 0 || bufA.length !== bufB.length) {
			return false;
		}
		return crypto.timingSafeEqual(bufA, bufB);
	} catch {
		return false;
	}
}

/**
 * One-way privacy-preserving IP hash for audit records.
 */
function hashIpAddress(ipAddress) {
	if (typeof ipAddress !== "string" || !ipAddress.trim()) {
		return "";
	}
	try {
		return crypto
			.createHmac("sha256", getGuestTokenSecret())
			.update(ipAddress.trim())
			.digest("hex")
			.slice(0, 16);
	} catch {
		return crypto.createHash("sha256").update(ipAddress.trim()).digest("hex").slice(0, 16);
	}
}

/**
 * Normalize a slug for knowledge base articles, FAQs, and policies.
 */
function sanitizeSupportSlug(input) {
	return String(input || "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 120);
}

const SENSITIVE_META_KEY_RX = /(?:pass|password|secret|token|pin|cvv|card|otp|api[-_]?key|auth|credential|aadhaar|pan)/i;

/**
 * Strip sensitive credentials or raw secrets from audit log metadata.
 */
function sanitizeAuditMetadata(input, depth = 0) {
	if (input === null || input === undefined) return {};
	if (depth > 4) return "[TRUNCATED]";
	if (typeof input === "string") {
		return input
			.replace(/AIza[0-9A-Za-z_-]{8,}/g, "[REDACTED_KEY]")
			.replace(/re_[0-9A-Za-z_]{8,}/g, "[REDACTED_KEY]")
			.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [REDACTED]")
			.slice(0, 500);
	}
	if (typeof input === "number" || typeof input === "boolean") {
		return input;
	}
	if (input instanceof Date) {
		return input.toISOString();
	}
	if (Array.isArray(input)) {
		return input.slice(0, 20).map((item) => sanitizeAuditMetadata(item, depth + 1));
	}
	if (typeof input === "object") {
		const out = {};
		for (const [k, v] of Object.entries(input)) {
			if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
			if (SENSITIVE_META_KEY_RX.test(k)) {
				out[k] = "[REDACTED]";
			} else {
				out[k] = sanitizeAuditMetadata(v, depth + 1);
			}
		}
		return out;
	}
	return String(input).slice(0, 200);
}

function isValidTicketTransition(fromStatus, toStatus) {
	if (!fromStatus || !toStatus || fromStatus === toStatus) return false;
	const allowed = SUPPORT_ALLOWED_STATUS_TRANSITIONS[fromStatus];
	return Array.isArray(allowed) && allowed.includes(toStatus);
}

module.exports = {
	SUPPORT_LANGUAGES,
	SUPPORT_CONVERSATION_STATUSES,
	SUPPORT_MESSAGE_ROLES,
	SUPPORT_MESSAGE_SOURCES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_SOURCES,
	SUPPORT_TICKET_MESSAGE_ROLES,
	SUPPORT_TICKET_RESOLUTION_MODES,
	SUPPORT_INTERVENTION_REASONS,
	SUPPORT_INTERVENTION_ACTIONS,
	SUPPORT_KB_TYPES,
	SUPPORT_KB_CATEGORIES,
	SUPPORT_BOOKING_REQUEST_TYPES,
	SUPPORT_BOOKING_REQUEST_MODES,
	SUPPORT_BOOKING_REQUEST_STATUSES,
	SUPPORT_NOTIFICATION_EVENTS,
	SUPPORT_EMAIL_DELIVERY_STATUSES,
	SUPPORT_ALLOWED_STATUS_TRANSITIONS,
	generateTicketId,
	generateGuestAccessToken,
	hashGuestAccessToken,
	verifyGuestAccessToken,
	hashIpAddress,
	sanitizeSupportSlug,
	sanitizeAuditMetadata,
	isValidTicketTransition,
};

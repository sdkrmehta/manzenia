const mongoose = require("mongoose");
const Booking = require("../models/booking");
const SupportTicket = require("../models/supportTicket");
const SupportMessage = require("../models/supportMessage");
const SupportAuditLog = require("../models/supportAuditLog");
const SupportSettings = require("../models/supportSettings");
const AppError = require("../utils/AppError");
const {
	supportTicketCreateSchema,
	supportSettingsSchema,
} = require("../validators/support.validator");
const {
	generateTicketId,
	generateGuestAccessToken,
	hashGuestAccessToken,
	verifyGuestAccessToken,
	hashIpAddress,
	sanitizeAuditMetadata,
	isValidTicketTransition,
} = require("../utils/supportHelpers");

const GUEST_TOKEN_TTL_DAYS = 30;

class SupportFoundationService {
	/**
	 * Persist an immutable, privacy-sanitized audit record for support actions.
	 */
	static async recordAuditLog({
		actorUser = null,
		actorRole = "system",
		action,
		targetType,
		targetId = "",
		metadata = {},
		ipAddress = "",
	} = {}) {
		if (!action || !targetType) {
			throw AppError.badRequest("Audit log action and targetType are required");
		}
		return await SupportAuditLog.create({
			actorUser: actorUser && mongoose.Types.ObjectId.isValid(actorUser) ? actorUser : null,
			actorRole,
			action: String(action).trim().slice(0, 120),
			targetType,
			targetId: String(targetId || "").trim().slice(0, 128),
			metadata: sanitizeAuditMetadata(metadata),
			ipHash: hashIpAddress(ipAddress),
		});
	}

	/**
	 * Retrieve global support chatbot and notification settings.
	 */
	static async getSettings() {
		return await SupportSettings.getGlobalSettings();
	}

	/**
	 * Validate and persist administrator updates to global support settings.
	 */
	static async updateSettings(updates = {}, adminUser = null, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to update support settings");
		}
		const { error, value } = supportSettingsSchema.validate(updates, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const settings = await SupportSettings.getGlobalSettings();
		Object.assign(settings, value, { updatedBy: adminUser._id });
		await settings.save();

		await this.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: "settings.updated",
			targetType: "settings",
			targetId: "global",
			metadata: { updatedKeys: Object.keys(value) },
			ipAddress,
		});

		return settings;
	}

	/**
	 * Validate, create, and audit a support ticket for an authenticated customer or guest.
	 * Returns `{ ticket, guestAccessToken }` where `guestAccessToken` is returned once for guests.
	 */
	static async createTicketRecord(
		payload = {},
		{ user = null, escalated = false, escalationReason = "", ipAddress = "" } = {},
	) {
		const { error, value } = supportTicketCreateSchema.validate(payload, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const isAuthenticated = Boolean(user && user._id && mongoose.Types.ObjectId.isValid(user._id));
		if (!isAuthenticated && (!value.guestContact || !value.guestContact.email)) {
			throw AppError.badRequest(
				"Please log in or provide verified guest contact details (name and email) to create a support ticket",
			);
		}

		let verifiedBookingId = null;
		if (value.bookingId) {
			if (!isAuthenticated) {
				throw AppError.forbidden("Authentication is required to link a booking to a support ticket");
			}
			const bookingFilter =
				user.role === "admin"
					? { _id: value.bookingId }
					: { _id: value.bookingId, user: user._id };
			const ownedBooking = await Booking.findOne(bookingFilter).select("_id").lean();
			if (!ownedBooking) {
				throw AppError.forbidden("You can only link your own booking to a support ticket");
			}
			verifiedBookingId = ownedBooking._id;
		}

		let guestAccessToken = null;
		let ticket = null;

		for (let attempt = 0; attempt < 3; attempt++) {
			const ticketId = generateTicketId();
			let guestAccessTokenHash = null;
			let guestAccessTokenExpiresAt = null;

			if (!isAuthenticated) {
				guestAccessToken = generateGuestAccessToken();
				guestAccessTokenHash = hashGuestAccessToken(guestAccessToken, ticketId);
				guestAccessTokenExpiresAt = new Date(
					Date.now() + GUEST_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
				);
			}

			try {
				ticket = await SupportTicket.create({
					ticketId,
					user: isAuthenticated ? user._id : null,
					isGuest: !isAuthenticated,
					guestContact: isAuthenticated
						? { fullName: "", email: "", phone: "" }
						: {
								fullName: value.guestContact.fullName,
								email: value.guestContact.email,
								phone: value.guestContact.phone || "",
							},
					guestAccessTokenHash,
					guestAccessTokenExpiresAt,
					subject: value.subject,
					description: value.description,
					category: value.category,
					priority: value.priority,
					status: escalated ? "awaiting_admin" : "open",
					source: value.source,
					language: value.language,
					escalated: Boolean(escalated),
					escalationReason: escalationReason || "",
					booking: verifiedBookingId,
					listing: value.listingId || null,
					conversation: value.conversationId || null,
					lastCustomerReplyAt: new Date(),
					statusHistory: [
						{
							fromStatus: "",
							toStatus: escalated ? "awaiting_admin" : "open",
							changedBy: isAuthenticated ? user._id : null,
							changedByRole: isAuthenticated ? "customer" : "guest",
							note: escalated ? "Ticket created via support escalation" : "Ticket submitted",
						},
					],
				});
				break;
			} catch (err) {
				if (err && err.code === 11000 && attempt < 2) {
					continue;
				}
				throw err;
			}
		}

		const senderName = isAuthenticated
			? user.fullName || user.username || "Customer"
			: value.guestContact.fullName;

		await SupportMessage.create({
			ticket: ticket._id,
			senderUser: isAuthenticated ? user._id : null,
			senderRole: isAuthenticated ? "customer" : "guest",
			senderName,
			body: value.description,
			isInternalNote: false,
		});

		await this.recordAuditLog({
			actorUser: isAuthenticated ? user._id : null,
			actorRole: isAuthenticated ? "customer" : "guest",
			action: "ticket.created",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: {
				category: ticket.category,
				priority: ticket.priority,
				source: ticket.source,
				isGuest: ticket.isGuest,
				escalated: ticket.escalated,
			},
			ipAddress,
		});

		const cleanTicket = await SupportTicket.findById(ticket._id);
		return {
			ticket: cleanTicket,
			guestAccessToken,
		};
	}

	/**
	 * Verify high-entropy guest ticket token in constant time without exposing ticket data on mismatch.
	 */
	static async verifyGuestTicketAccess(ticketId, providedToken) {
		const normalizedId = String(ticketId || "").trim().toUpperCase();
		if (!/^TKT-\d{8}-[A-Z0-9]{6,12}$/.test(normalizedId) || typeof providedToken !== "string") {
			return null;
		}
		const ticket = await SupportTicket.findOne({
			ticketId: normalizedId,
			isGuest: true,
		}).select("+guestAccessTokenHash");
		if (!ticket || !ticket.guestAccessTokenHash) {
			return null;
		}
		if (
			ticket.guestAccessTokenExpiresAt &&
			ticket.guestAccessTokenExpiresAt.getTime() <= Date.now()
		) {
			return null;
		}
		const valid = verifyGuestAccessToken(
			providedToken,
			ticket.guestAccessTokenHash,
			ticket.ticketId,
		);
		if (!valid) {
			return null;
		}
		return await SupportTicket.findById(ticket._id);
	}

	/**
	 * Enforce strict ownership or admin authorization before accessing any support ticket.
	 */
	static async assertTicketAccess(ticketId, { user = null, guestToken = "" } = {}) {
		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId });
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		if (user && user.role === "admin") {
			return { ticket, accessRole: "admin" };
		}

		if (user && user._id && ticket.user && String(ticket.user) === String(user._id)) {
			return { ticket, accessRole: "customer" };
		}

		if (ticket.isGuest && guestToken) {
			const verifiedGuestTicket = await this.verifyGuestTicketAccess(normalizedId, guestToken);
			if (verifiedGuestTicket) {
				return { ticket: verifiedGuestTicket, accessRole: "guest" };
			}
		}

		throw AppError.forbidden("You are not authorized to access this support ticket");
	}

	/**
	 * Enforce valid ticket status transitions (including reopening) and record history + audit log.
	 */
	static async transitionTicketStatus(
		ticketId,
		{ toStatus, actorUser = null, actorRole = "admin", note = "", ipAddress = "" } = {},
	) {
		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId });
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		if (!isValidTicketTransition(ticket.status, toStatus)) {
			throw AppError.badRequest(
				`Invalid ticket status transition from '${ticket.status}' to '${toStatus}'`,
			);
		}

		const fromStatus = ticket.status;
		const now = new Date();
		ticket.status = toStatus;
		if (toStatus === "resolved") {
			ticket.resolvedAt = now;
		} else if (toStatus === "closed") {
			ticket.closedAt = now;
		} else if (toStatus === "open" && (fromStatus === "resolved" || fromStatus === "closed")) {
			ticket.reopenCount = (ticket.reopenCount || 0) + 1;
			ticket.reopenedAt = now;
		}

		ticket.statusHistory.push({
			fromStatus,
			toStatus,
			changedBy: actorUser && actorUser._id ? actorUser._id : null,
			changedByRole: actorRole,
			note: String(note || "").trim().slice(0, 500),
			changedAt: now,
		});

		await ticket.save();

		await this.recordAuditLog({
			actorUser: actorUser && actorUser._id ? actorUser._id : null,
			actorRole,
			action: "ticket.status_changed",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: { fromStatus, toStatus, reopenCount: ticket.reopenCount },
			ipAddress,
		});

		return ticket;
	}
}

module.exports = SupportFoundationService;

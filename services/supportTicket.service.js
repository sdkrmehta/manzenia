const mongoose = require("mongoose");
const User = require("../models/user");
const Booking = require("../models/booking");
const SupportTicket = require("../models/supportTicket");
const SupportMessage = require("../models/supportMessage");
const SupportConversation = require("../models/supportConversation");
const SupportFoundationService = require("./supportFoundation.service");
const SupportLanguageService = require("./supportLanguage.service");
const SupportNotificationService = require("./supportNotification.service");
const AppError = require("../utils/AppError");
const env = require("../config/env");
const {
	supportTicketReplySchema,
	supportTicketUpdateSchema,
	supportTicketReopenSchema,
} = require("../validators/support.validator");
const {
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	isValidTicketTransition,
} = require("../utils/supportHelpers");

const MAX_TICKET_REOPENS = 5;
const CLOSED_REOPEN_WINDOW_DAYS = 30;

function escapeRegex(value) {
	return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getSafeActorName(user, guestContact = null) {
	if (user && user._id) {
		return user.fullName || user.username || "Customer";
	}
	if (guestContact && guestContact.fullName) {
		return guestContact.fullName;
	}
	return "Guest";
}

class SupportTicketService {
	/**
	 * Create a support ticket for an authenticated customer or guest, optionally linking an active conversation,
	 * and generate an admin notification record.
	 */
	static async createTicket(
		payload = {},
		{
			user = null,
			session = null,
			sessionKey = "",
			escalated = false,
			escalationReason = "",
			ipAddress = "",
		} = {},
	) {
		const isAuthenticated = Boolean(user && user._id && mongoose.Types.ObjectId.isValid(user._id));

		// Resolve active conversation ownership if linked explicitly or via session
		let linkedConversation = null;
		const candidateConvId =
			payload.conversationId ||
			(session && session.supportConversationId) ||
			"";

		if (candidateConvId && mongoose.Types.ObjectId.isValid(candidateConvId)) {
			const conv = await SupportConversation.findById(candidateConvId);
			if (conv) {
				const ownerMatches =
					(isAuthenticated && conv.user && String(conv.user) === String(user._id)) ||
					(!conv.user && sessionKey && conv.sessionKey === sessionKey);
				if (ownerMatches) {
					linkedConversation = conv;
				}
			}
		}

		// Clean flat guest fields when submitted from standard HTML/JSON form shapes
		const normalizedPayload = { ...payload };
		if (
			!normalizedPayload.guestContact &&
			(payload.guestName !== undefined || payload.guestEmail !== undefined || payload.guestPhone !== undefined)
		) {
			normalizedPayload.guestContact = {
				fullName: String(payload.guestName || "").trim(),
				email: String(payload.guestEmail || "").trim(),
				phone: String(payload.guestPhone || "").trim(),
			};
		}
		delete normalizedPayload.guestName;
		delete normalizedPayload.guestEmail;
		delete normalizedPayload.guestPhone;

		if (linkedConversation) {
			normalizedPayload.conversationId = String(linkedConversation._id);
			if (!normalizedPayload.language && linkedConversation.preferredLanguage) {
				normalizedPayload.language = linkedConversation.preferredLanguage;
			}
		} else {
			delete normalizedPayload.conversationId;
		}

		const isEscalated =
			Boolean(escalated) ||
			normalizedPayload.source === "chatbot" ||
			normalizedPayload.priority === "urgent";

		const { ticket, guestAccessToken } = await SupportFoundationService.createTicketRecord(
			normalizedPayload,
			{
				user,
				escalated: isEscalated,
				escalationReason:
					escalationReason ||
					(isEscalated ? "Escalated for administrator assistance." : ""),
				ipAddress,
			},
		);

		if (linkedConversation) {
			linkedConversation.linkedTicket = ticket._id;
			linkedConversation.status = isEscalated ? "escalated" : linkedConversation.status;
			linkedConversation.unresolvedFlag = true;
			await linkedConversation.save();
		}

		// Persist admin dashboard alert & dispatch configured Resend emails
		const eventType =
			ticket.priority === "urgent"
				? "urgent_ticket"
				: ticket.priority === "high"
					? "high_priority_ticket"
					: isEscalated
						? "ticket_escalated"
						: "ticket_created";
		const actorName = getSafeActorName(user, ticket.guestContact);

		await SupportNotificationService.dispatchNotification({
			recipientRole: "admin",
			eventType,
			priority: ticket.priority,
			title: `[${ticket.priority.toUpperCase()}] New Support Ticket ${ticket.ticketId}`,
			message: `${ticket.subject} (${ticket.category}) — ${actorName}`,
			link: `/admin/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: {
				ticketId: ticket.ticketId,
				category: ticket.category,
				isGuest: ticket.isGuest,
				actorName,
			},
			emailDetails: {
				ticketId: ticket.ticketId,
				subject: ticket.subject,
				category: ticket.category,
				actorName,
			},
		});

		await SupportNotificationService.dispatchNotification({
			recipientRole: ticket.isGuest ? "guest" : "customer",
			recipientUser: ticket.user || null,
			recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : user?.email || "",
			eventType: "ticket_created",
			priority: ticket.priority,
			title: `Support Ticket Received: ${ticket.ticketId}`,
			message: `Your support request "${ticket.subject}" has been logged with status "${ticket.status}". Keep your Ticket ID${ticket.isGuest ? " and private Access Token" : ""} to track updates.`,
			link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: {
				ticketId: ticket.ticketId,
				status: ticket.status,
				category: ticket.category,
			},
			emailDetails: {
				recipientName: actorName,
				ticketId: ticket.ticketId,
				status: ticket.status,
			},
		});

		return {
			ticket,
			guestAccessToken,
		};
	}

	/**
	 * Fetch verified guest or customer ticket after strict access authorization.
	 */
	static async getTicketDetails(ticketId, { user = null, guestToken = "" } = {}) {
		const { ticket: authTicket, accessRole } = await SupportFoundationService.assertTicketAccess(
			ticketId,
			{ user, guestToken },
		);

		const ticket = await SupportTicket.findById(authTicket._id)
			.populate("user", "username fullName email")
			.populate("assignedAdmin", "username fullName")
			.populate({
				path: "booking",
				select: "checkIn checkOut status paymentStatus totalPrice guests listing",
				populate: { path: "listing", select: "title location" },
			})
			.lean();

		const messageFilter =
			accessRole === "admin"
				? { ticket: authTicket._id }
				: { ticket: authTicket._id, isInternalNote: false };

		const messages = await SupportMessage.find(messageFilter)
			.sort({ createdAt: 1 })
			.populate("senderUser", "username fullName role")
			.lean();

		// Mark unread messages as read for respective viewer without failing the read query
		const now = new Date();
		if (accessRole === "admin") {
			await SupportMessage.updateMany(
				{ ticket: authTicket._id, senderRole: { $in: ["customer", "guest"] }, readByAdminAt: null },
				{ $set: { readByAdminAt: now } },
			).catch(() => {});
		} else {
			await SupportMessage.updateMany(
				{ ticket: authTicket._id, senderRole: "admin", isInternalNote: false, readByCustomerAt: null },
				{ $set: { readByCustomerAt: now } },
			).catch(() => {});
		}

		return {
			ticket,
			messages,
			accessRole,
		};
	}

	/**
	 * List authenticated customer's own support tickets strictly scoped to `user._id`.
	 */
	static async listCustomerTickets(user, { status = "all", category = "all", page = 1, limit = 15 } = {}) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			throw AppError.unauthorized("Please log in to view your support tickets");
		}

		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(40, Math.max(1, Number.parseInt(limit, 10) || 15));
		const skip = (parsedPage - 1) * parsedLimit;

		const baseOwnerFilter = { user: user._id };
		const filter = { ...baseOwnerFilter };
		if (SUPPORT_TICKET_STATUSES.includes(status)) filter.status = status;
		if (SUPPORT_TICKET_CATEGORIES.includes(category)) filter.category = category;

		const [tickets, total, totalAll, openCount, awaitingCount, resolvedCount] = await Promise.all([
			SupportTicket.find(filter)
				.sort({ updatedAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("assignedAdmin", "username fullName")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus listing",
					populate: { path: "listing", select: "title location" },
				})
				.lean(),
			SupportTicket.countDocuments(filter),
			SupportTicket.countDocuments(baseOwnerFilter),
			SupportTicket.countDocuments({ ...baseOwnerFilter, status: { $in: ["open", "in_progress", "awaiting_admin"] } }),
			SupportTicket.countDocuments({ ...baseOwnerFilter, status: "awaiting_customer" }),
			SupportTicket.countDocuments({ ...baseOwnerFilter, status: { $in: ["resolved", "closed"] } }),
		]);

		return {
			tickets,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			stats: {
				total: totalAll,
				active: openCount,
				awaitingCustomer: awaitingCount,
				resolved: resolvedCount,
			},
		};
	}

	/**
	 * Customer / Guest reply to a ticket thread (never allows internal notes).
	 */
	static async postCustomerReply(ticketId, payload = {}, { user = null, guestToken = "", ipAddress = "" } = {}) {
		const { error, value } = supportTicketReplySchema.validate(
			{ body: payload.body, isInternalNote: false },
			{ abortEarly: false, stripUnknown: true },
		);
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const { ticket, accessRole } = await SupportFoundationService.assertTicketAccess(
			ticketId,
			{ user, guestToken },
		);

		if (accessRole === "admin") {
			throw AppError.badRequest("Use administrator reply action for admin responses");
		}

		if (ticket.status === "resolved" || ticket.status === "closed") {
			throw AppError.badRequest(
				"This ticket is currently resolved/closed. Please reopen the ticket first before sending a new reply.",
			);
		}

		const senderName = getSafeActorName(user, ticket.guestContact);
		const msg = await SupportMessage.create({
			ticket: ticket._id,
			senderUser: user && user._id ? user._id : null,
			senderRole: accessRole,
			senderName,
			body: value.body,
			isInternalNote: false,
		});

		ticket.lastCustomerReplyAt = new Date();
		await ticket.save();

		if (ticket.status === "awaiting_customer" && isValidTicketTransition(ticket.status, "awaiting_admin")) {
			await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
				toStatus: "awaiting_admin",
				actorUser: user,
				actorRole: accessRole,
				note: "Customer replied to ticket",
				ipAddress,
			});
		}

		await SupportFoundationService.recordAuditLog({
			actorUser: user && user._id ? user._id : null,
			actorRole: accessRole,
			action: "ticket.customer_reply",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: { messageId: String(msg._id) },
			ipAddress,
		});

		await SupportNotificationService.dispatchNotification({
			recipientRole: "admin",
			eventType: "customer_reply",
			priority: ticket.priority,
			title: `Customer Reply on ${ticket.ticketId}`,
			message: `${senderName} replied: ${value.body.slice(0, 140)}`,
			link: `/admin/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: { ticketId: ticket.ticketId, category: ticket.category, actorName: senderName },
			emailDetails: {
				ticketId: ticket.ticketId,
				category: ticket.category,
				actorName: senderName,
			},
		});

		return msg;
	}

	/**
	 * Reopen an unresolved ticket by its authenticated owner, verified guest, or admin.
	 */
	static async reopenTicket(ticketId, payload = {}, { user = null, guestToken = "", ipAddress = "" } = {}) {
		const { error, value } = supportTicketReopenSchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const { ticket, accessRole } = await SupportFoundationService.assertTicketAccess(
			ticketId,
			{ user, guestToken },
		);

		if (ticket.status !== "resolved" && ticket.status !== "closed") {
			throw AppError.badRequest("Only resolved or closed tickets can be reopened");
		}

		if (accessRole !== "admin") {
			if ((ticket.reopenCount || 0) >= MAX_TICKET_REOPENS) {
				throw AppError.badRequest(
					"Maximum reopen limit reached for this ticket. Please submit a new support ticket referencing this Ticket ID.",
				);
			}
			if (ticket.status === "closed" && ticket.closedAt) {
				const ageDays = (Date.now() - ticket.closedAt.getTime()) / (24 * 60 * 60 * 1000);
				if (ageDays > CLOSED_REOPEN_WINDOW_DAYS) {
					throw AppError.badRequest(
						`Tickets closed more than ${CLOSED_REOPEN_WINDOW_DAYS} days ago cannot be reopened. Please create a new ticket.`,
					);
				}
			}
		}

		const note = value.reason || "Reopened because issue remains unresolved.";
		const updated = await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
			toStatus: "open",
			actorUser: user,
			actorRole: accessRole,
			note,
			ipAddress,
		});

		const senderName = getSafeActorName(user, ticket.guestContact);
		await SupportMessage.create({
			ticket: ticket._id,
			senderUser: user && user._id ? user._id : null,
			senderRole: accessRole === "admin" ? "admin" : accessRole,
			senderName,
			body: `[Ticket Reopened] ${note}`,
			isInternalNote: false,
		});

		if (accessRole !== "admin") {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "admin",
				eventType: "ticket_reopened",
				priority: ticket.priority,
				title: `Ticket Reopened: ${ticket.ticketId}`,
				message: `${senderName} reopened ticket ${ticket.ticketId}: ${note.slice(0, 140)}`,
				link: `/admin/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, category: ticket.category, actorName: senderName },
				emailDetails: {
					ticketId: ticket.ticketId,
					category: ticket.category,
					actorName: senderName,
				},
			});
		}

		return updated;
	}

	/**
	 * Fetch user's recent own bookings strictly scoped for optional ticket association in /support UI.
	 */
	static async getUserSelectableBookings(user) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			return [];
		}
		return await Booking.find({ user: user._id })
			.sort({ createdAt: -1 })
			.limit(10)
			.populate("listing", "title location")
			.select("checkIn checkOut status paymentStatus totalPrice listing")
			.lean();
	}

	/**
	 * Admin: searchable, filterable ticket queue + live metrics + assignable admin directory.
	 */
	static async listAdminTickets({
		search = "",
		status = "all",
		priority = "all",
		category = "all",
		assigned = "all",
		escalatedOnly = false,
		page = 1,
		limit = 20,
	} = {}) {
		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
		const skip = (parsedPage - 1) * parsedLimit;

		const filter = {};
		if (SUPPORT_TICKET_STATUSES.includes(status)) filter.status = status;
		if (SUPPORT_TICKET_PRIORITIES.includes(priority)) filter.priority = priority;
		if (SUPPORT_TICKET_CATEGORIES.includes(category)) filter.category = category;
		if (escalatedOnly) filter.escalated = true;

		if (assigned === "unassigned") {
			filter.assignedAdmin = null;
		} else if (mongoose.Types.ObjectId.isValid(assigned)) {
			filter.assignedAdmin = assigned;
		}

		if (typeof search === "string" && search.trim()) {
			const cleanSearch = search.trim();
			const rx = new RegExp(escapeRegex(cleanSearch), "i");
			filter.$or = [
				{ ticketId: rx },
				{ subject: rx },
				{ description: rx },
				{ "guestContact.email": rx },
				{ "guestContact.fullName": rx },
			];
		}

		const [tickets, total, totalAll, openCount, awaitingAdminCount, urgentCount, escalatedCount, admins] =
			await Promise.all([
				SupportTicket.find(filter)
					.sort({ updatedAt: -1 })
					.skip(skip)
					.limit(parsedLimit)
					.populate("user", "username fullName email")
					.populate("assignedAdmin", "username fullName")
					.lean(),
				SupportTicket.countDocuments(filter),
				SupportTicket.countDocuments(),
				SupportTicket.countDocuments({ status: { $in: ["open", "in_progress", "awaiting_admin"] } }),
				SupportTicket.countDocuments({ status: "awaiting_admin" }),
				SupportTicket.countDocuments({ priority: "urgent", status: { $nin: ["resolved", "closed"] } }),
				SupportTicket.countDocuments({ escalated: true, status: { $nin: ["resolved", "closed"] } }),
				User.find({ role: "admin" }).select("username fullName").sort({ username: 1 }).lean(),
			]);

		return {
			tickets,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			admins,
			stats: {
				total: totalAll,
				active: openCount,
				awaitingAdmin: awaitingAdminCount,
				urgentOpen: urgentCount,
				escalatedOpen: escalatedCount,
			},
		};
	}

	/**
	 * Admin: update ticket status, priority, or assigned administrator cleanly with full audit history.
	 */
	static async updateAdminTicket(ticketId, updates = {}, adminUser = null, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to manage tickets");
		}
		const { error, value } = supportTicketUpdateSchema.validate(updates || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const normalizedId = String(ticketId || "").trim().toUpperCase();
		let ticket = await SupportTicket.findOne({ ticketId: normalizedId });
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		const statusChanged = Boolean(value.status && value.status !== ticket.status);
		if (statusChanged) {
			ticket = await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
				toStatus: value.status,
				actorUser: adminUser,
				actorRole: "admin",
				note: value.note || `Status updated by ${adminUser.username}`,
				ipAddress,
			});
		}

		const metaChanges = {};
		if (value.priority && value.priority !== ticket.priority) {
			metaChanges.priority = { from: ticket.priority, to: value.priority };
			ticket.priority = value.priority;
		}
		if (value.assignedAdmin !== undefined) {
			if (!value.assignedAdmin) {
				metaChanges.assignedAdmin = null;
				ticket.assignedAdmin = null;
			} else {
				const targetAdmin = await User.findOne({ _id: value.assignedAdmin, role: "admin" })
					.select("_id username")
					.lean();
				if (!targetAdmin) {
					throw AppError.badRequest("Assigned user must be a valid Manzenia administrator");
				}
				metaChanges.assignedAdmin = String(targetAdmin._id);
				ticket.assignedAdmin = targetAdmin._id;
			}
		}

		if (Object.keys(metaChanges).length > 0) {
			await ticket.save();
			await SupportFoundationService.recordAuditLog({
				actorUser: adminUser._id,
				actorRole: "admin",
				action: "ticket.updated",
				targetType: "ticket",
				targetId: ticket.ticketId,
				metadata: metaChanges,
				ipAddress,
			});
		}

		if (statusChanged) {
			await SupportNotificationService.dispatchNotification({
				recipientRole: ticket.isGuest ? "guest" : "customer",
				recipientUser: ticket.user || null,
				recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
				eventType: ticket.status === "resolved" ? "ticket_resolved" : "status_changed",
				priority: ticket.priority,
				title: `Support Ticket ${ticket.ticketId} Status Updated`,
				message: `Your support ticket status is now "${ticket.status}".`,
				link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, status: ticket.status },
				emailDetails: {
					recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : "Customer",
					ticketId: ticket.ticketId,
					status: ticket.status,
				},
			});
		}

		return await SupportTicket.findById(ticket._id)
			.populate("user", "username fullName email")
			.populate("assignedAdmin", "username fullName")
			.lean();
	}

	/**
	 * Admin: send an official customer-visible reply or save an internal-only admin note.
	 */
	static async postAdminReply(ticketId, payload = {}, adminUser = null, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to reply to tickets");
		}
		const { error, value } = supportTicketReplySchema.validate(
			{ body: payload.body, isInternalNote: Boolean(payload.isInternalNote) },
			{ abortEarly: false, stripUnknown: true },
		);
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId });
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		const msg = await SupportMessage.create({
			ticket: ticket._id,
			senderUser: adminUser._id,
			senderRole: "admin",
			senderName: adminUser.fullName || adminUser.username || "Manzenia Support Team",
			body: value.body,
			isInternalNote: Boolean(value.isInternalNote),
			readByAdminAt: new Date(),
		});

		if (!value.isInternalNote) {
			ticket.lastAdminReplyAt = new Date();
			if (!ticket.assignedAdmin) {
				ticket.assignedAdmin = adminUser._id;
			}
			await ticket.save();

			const requestedNextStatus =
				payload.nextStatus && SUPPORT_TICKET_STATUSES.includes(payload.nextStatus)
					? payload.nextStatus
					: ticket.status === "open" || ticket.status === "awaiting_admin" || ticket.status === "in_progress"
						? "awaiting_customer"
						: "";

			if (
				requestedNextStatus &&
				requestedNextStatus !== ticket.status &&
				isValidTicketTransition(ticket.status, requestedNextStatus)
			) {
				await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
					toStatus: requestedNextStatus,
					actorUser: adminUser,
					actorRole: "admin",
					note: "Administrator replied to customer",
					ipAddress,
				});
			}

			await SupportNotificationService.dispatchNotification({
				recipientRole: ticket.isGuest ? "guest" : "customer",
				recipientUser: ticket.user || null,
				recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
				eventType: "admin_reply",
				priority: ticket.priority,
				title: `New Support Reply on ${ticket.ticketId}`,
				message: `Administrator replied: ${value.body.slice(0, 140)}`,
				link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, status: ticket.status },
				emailDetails: {
					recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : "Customer",
					ticketId: ticket.ticketId,
					status: ticket.status,
				},
			});
		}

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: value.isInternalNote ? "ticket.internal_note" : "ticket.admin_reply",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: { isInternalNote: Boolean(value.isInternalNote), messageId: String(msg._id) },
			ipAddress,
		});

		return msg;
	}
}

module.exports = SupportTicketService;

const mongoose = require("mongoose");
const User = require("../models/user");
const Booking = require("../models/booking");
const SupportTicket = require("../models/supportTicket");
const SupportMessage = require("../models/supportMessage");
const SupportConversation = require("../models/supportConversation");
const SupportInterventionAudit = require("../models/supportInterventionAudit");
const SupportFoundationService = require("./supportFoundation.service");
const SupportNotificationService = require("./supportNotification.service");
const AppError = require("../utils/AppError");
const env = require("../config/env");
const {
	supportTicketReplySchema,
	supportTicketUpdateSchema,
	supportTicketReopenSchema,
	supportHostReplySchema,
	supportHostStatusSchema,
	supportHostResolveSchema,
	supportTicketEscalateSchema,
	supportAdminInterventionSchema,
} = require("../validators/support.validator");
const {
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_RESOLUTION_MODES,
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

function buildCustomerLabel(ticket) {
	if (ticket.user && typeof ticket.user === "object" && ticket.user.username) {
		return ticket.user.fullName || ticket.user.username || String(ticket.user._id);
	}
	if (ticket.user) {
		return String(ticket.user);
	}
	if (ticket.isGuest && ticket.guestContact) {
		return ticket.guestContact.email || ticket.guestContact.fullName || "Guest";
	}
	return "Guest";
}

/**
 * Evaluate live SLA response deadline & breach state for property-host-assigned tickets.
 */
function computeTicketSlaState(ticket, settings = null, now = new Date()) {
	const slaHours = Math.max(
		0.01,
		Number(settings?.hostResponseSlaHours || env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24),
	);
	if (!ticket || !ticket.assignedHost) {
		return {
			applicable: false,
			isOverdue: false,
			breached: false,
			awaitingHostAction: false,
			slaHours,
			deadlineAt: null,
			remainingMs: null,
		};
	}

	const isClosedOrResolved = ticket.status === "resolved" || ticket.status === "closed";
	const lastCustMs = ticket.lastCustomerReplyAt ? new Date(ticket.lastCustomerReplyAt).getTime() : 0;
	const lastHostMs = ticket.lastHostReplyAt ? new Date(ticket.lastHostReplyAt).getTime() : 0;
	const awaitingHostAction =
		!isClosedOrResolved &&
		ticket.status !== "awaiting_customer" &&
		ticket.status !== "awaiting_admin" &&
		(lastHostMs === 0 || lastCustMs > lastHostMs);

	const baseTimestamp =
		lastCustMs > lastHostMs && lastCustMs > 0
			? lastCustMs
			: ticket.hostAssignedAt
				? new Date(ticket.hostAssignedAt).getTime()
				: ticket.createdAt
					? new Date(ticket.createdAt).getTime()
					: now.getTime();

	const configuredDeadlineMs = baseTimestamp + slaHours * 60 * 60 * 1000;
	const storedDeadlineMs = ticket.hostSlaDeadlineAt
		? new Date(ticket.hostSlaDeadlineAt).getTime()
		: null;
	const effectiveDeadlineMs = storedDeadlineMs
		? Math.min(storedDeadlineMs, configuredDeadlineMs)
		: configuredDeadlineMs;

	const isOverdue = Boolean(
		!isClosedOrResolved &&
			(ticket.hostSlaBreached || (awaitingHostAction && now.getTime() >= effectiveDeadlineMs)),
	);

	return {
		applicable: true,
		isOverdue,
		breached: Boolean(ticket.hostSlaBreached || isOverdue),
		awaitingHostAction,
		slaHours,
		deadlineAt: new Date(effectiveDeadlineMs),
		remainingMs: effectiveDeadlineMs - now.getTime(),
	};
}

class SupportTicketService {
	static computeTicketSlaState(ticket, settings = null, now = new Date()) {
		return computeTicketSlaState(ticket, settings, now);
	}

	/**
	 * Verify on the backend that the authenticated caller is BOTH the ticket's assignedHost
	 * AND the current verified owner of the booked property.
	 */
	static async assertHostTicketOwnership(ticketId, hostUser) {
		if (!hostUser || !hostUser._id || !mongoose.Types.ObjectId.isValid(hostUser._id)) {
			throw AppError.unauthorized("Please log in to manage property support tickets");
		}
		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId })
			.populate("listing", "_id owner title location")
			.populate({
				path: "booking",
				select: "listing user checkIn checkOut status paymentStatus totalPrice",
				populate: { path: "listing", select: "_id owner title location" },
			});

		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		// Customer cannot resolve or act as host on their own ticket even if they also host listings elsewhere
		if (ticket.user && String(ticket.user) === String(hostUser._id)) {
			throw AppError.forbidden(
				"Customers cannot act as the property host or resolve their own support tickets.",
			);
		}

		const bookingListingOwner =
			(ticket.booking && ticket.booking.listing && ticket.booking.listing.owner) ||
			(ticket.listing && ticket.listing.owner) ||
			null;

		const isAssignedHost =
			Boolean(ticket.assignedHost) && String(ticket.assignedHost) === String(hostUser._id);
		const isVerifiedPropertyOwner =
			Boolean(bookingListingOwner) && String(bookingListingOwner) === String(hostUser._id);
		const isExplicitlyReassignedHost = Boolean(ticket.hostReassignedByAdmin && isAssignedHost);

		if (!isAssignedHost || (!isVerifiedPropertyOwner && !isExplicitlyReassignedHost)) {
			throw AppError.forbidden(
				"Only the verified owner of the booked property can view or manage this support ticket.",
			);
		}

		return ticket;
	}

	/**
	 * Enforce Administrator Intervention Policy:
	 * Administrators CANNOT perform normal ticket resolution on host-assigned tickets,
	 * and may intervene ONLY on escalated cases, SLA-overdue cases, or documented exceptional host/dispute cases,
	 * ALWAYS with a mandatory intervention reason.
	 */
	static _assertAdminInterventionAuthorized(
		ticket,
		{
			interventionReasonCategory = "other",
			interventionReason = "",
			actionType = "update",
			settings = null,
			now = new Date(),
		} = {},
	) {
		const slaState = computeTicketSlaState(ticket, settings, now);

		// General/platform tickets with NO assigned property host remain under direct platform admin support
		if (!ticket.assignedHost && ticket.resolutionMode === "platform_admin") {
			return { isHostTicket: false, slaState };
		}

		const isEscalated = Boolean(ticket.escalated || ticket.resolutionMode === "escalated_admin");
		const isSlaOverdue = slaState.isOverdue;
		const isHostReplyQualityCase =
			actionType !== "reassign" &&
			interventionReasonCategory === "inappropriate_or_incomplete_host_response" &&
			Boolean(ticket.lastHostReplyAt);
		const isDisputeCase =
			actionType !== "reassign" &&
			interventionReasonCategory === "customer_host_dispute" &&
			(ticket.category === "complaint" || Boolean(ticket.lastHostReplyAt) || isEscalated);

		if (!isEscalated && !isSlaOverdue && !isHostReplyQualityCase && !isDisputeCase) {
			if (actionType === "reassign") {
				throw AppError.forbidden(
					"Only escalated or SLA-overdue support tickets can be reassigned by an administrator.",
				);
			}
			throw AppError.forbidden(
				"Property hosts are responsible for normal resolution of booking tickets. Administrator intervention is only allowed when escalated, after the configured host SLA timeframe expires, or for exceptional host/dispute issues.",
			);
		}

		const cleanReason = String(interventionReason || "").trim();
		if (cleanReason.length < 5) {
			throw AppError.badRequest(
				"Administrators must provide a reason (at least 5 characters) when intervening or overriding normal resolution.",
			);
		}

		return { isHostTicket: true, slaState, cleanReason };
	}

	/**
	 * Create a support ticket for an authenticated customer or guest.
	 * Booking-linked tickets automatically assign to the actual property host for normal resolution.
	 */
	static async createTicket(
		payload = {},
		{
			user = null,
			session = null,
			sessionKey = "",
			escalated = false,
			escalatedByRole = "",
			escalationReason = "",
			ipAddress = "",
		} = {},
	) {
		const isAuthenticated = Boolean(user && user._id && mongoose.Types.ObjectId.isValid(user._id));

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

		// Security Rule: Booking-linked tickets NEVER auto-escalate to admin solely due to chatbot source or Gemini recommendation;
		// they are assigned to the Property Host unless an explicit system/admin booking exception escalated them.
		const hasBookingLink = Boolean(normalizedPayload.bookingId);
		const isEscalated = hasBookingLink
			? Boolean(escalated)
			: Boolean(escalated) ||
				normalizedPayload.source === "chatbot" ||
				normalizedPayload.priority === "urgent";

		const { ticket, guestAccessToken } = await SupportFoundationService.createTicketRecord(
			normalizedPayload,
			{
				user,
				escalated: isEscalated,
				escalatedByRole,
				escalationReason:
					escalationReason ||
					(isEscalated ? "Escalated for administrator assistance." : ""),
				ipAddress,
			},
		);

		if (linkedConversation) {
			linkedConversation.linkedTicket = ticket._id;
			if (isEscalated) {
				linkedConversation.status = "escalated";
			}
			linkedConversation.unresolvedFlag = true;
			await linkedConversation.save();
		}

		const actorName = getSafeActorName(user, ticket.guestContact);
		const settings = await SupportFoundationService.getSettings();
		const slaHours = Number(settings.hostResponseSlaHours || env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24);

		// Route alerts based on resolution authority: Host receives email + dashboard notification for booking tickets;
		// Admin receives urgent alert only when escalated or when no property host exists (platform/guest ticket).
		if (ticket.assignedHost) {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "host",
				recipientUser: ticket.assignedHost,
				eventType: isEscalated ? "ticket_escalated" : "host_ticket_assigned",
				priority: ticket.priority,
				title: isEscalated
					? `[ESCALATED] Property Support Ticket ${ticket.ticketId}`
					: `New Guest Support Ticket Assigned: ${ticket.ticketId}`,
				message: `${actorName} opened "${ticket.subject}" (${ticket.category}). Please respond within ${slaHours}h.`,
				link: `/host/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: {
					ticketId: ticket.ticketId,
					category: ticket.category,
					bookingId: ticket.booking ? String(ticket.booking) : null,
					propertyId: ticket.listing ? String(ticket.listing) : null,
					actorName,
					slaHours,
				},
				emailDetails: {
					ticketId: ticket.ticketId,
					subject: ticket.subject,
					category: ticket.category,
					actorName,
					status: ticket.status,
				},
			});
		}

		if (!ticket.assignedHost || isEscalated) {
			const eventType =
				ticket.priority === "urgent"
					? "urgent_ticket"
					: ticket.priority === "high"
						? "high_priority_ticket"
						: isEscalated
							? "ticket_escalated"
							: "ticket_created";

			await SupportNotificationService.dispatchNotification({
				recipientRole: "admin",
				eventType,
				priority: isEscalated ? "urgent" : ticket.priority,
				title: `[${(isEscalated ? "urgent" : ticket.priority).toUpperCase()}] Support Ticket ${ticket.ticketId}`,
				message: `${ticket.subject} (${ticket.category}) — ${actorName}`,
				link: `/admin/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: {
					ticketId: ticket.ticketId,
					category: ticket.category,
					isGuest: ticket.isGuest,
					actorName,
					assignedHost: ticket.assignedHost ? String(ticket.assignedHost) : null,
				},
				emailDetails: {
					ticketId: ticket.ticketId,
					subject: ticket.subject,
					category: ticket.category,
					actorName,
				},
				forceEmail: isEscalated,
			});
		}

		await SupportNotificationService.dispatchNotification({
			recipientRole: ticket.isGuest ? "guest" : "customer",
			recipientUser: ticket.user || null,
			recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : user?.email || "",
			eventType: "ticket_created",
			priority: ticket.priority,
			title: `Support Ticket Received: ${ticket.ticketId}`,
			message: ticket.assignedHost && !isEscalated
				? `Your support request "${ticket.subject}" has been assigned to your property host for resolution (response timeframe: ${slaHours}h). You can track updates or request administrator escalation anytime.`
				: `Your support request "${ticket.subject}" has been logged with status "${ticket.status}". Keep your Ticket ID${ticket.isGuest ? " and private Access Token" : ""} to track updates.`,
			link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: {
				ticketId: ticket.ticketId,
				status: ticket.status,
				category: ticket.category,
				assignedHost: ticket.assignedHost ? String(ticket.assignedHost) : null,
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
	 * Fetch verified guest, customer, or admin ticket after strict access authorization.
	 */
	static async getTicketDetails(ticketId, { user = null, guestToken = "" } = {}) {
		const { ticket: authTicket, accessRole } = await SupportFoundationService.assertTicketAccess(
			ticketId,
			{ user, guestToken },
		);

		const [ticket, settings, interventions] = await Promise.all([
			SupportTicket.findById(authTicket._id)
				.populate("user", "username fullName email")
				.populate("assignedHost", "username fullName email")
				.populate("assignedAdmin", "username fullName")
				.populate("resolvedBy", "username fullName role")
				.populate("escalatedBy", "username fullName role")
				.populate("listing", "title location country owner")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus totalPrice guests listing",
					populate: { path: "listing", select: "title location country owner" },
				})
				.lean(),
			SupportFoundationService.getSettings(),
			SupportInterventionAudit.find({ ticket: authTicket._id })
				.sort({ intervenedAt: -1 })
				.populate("administrator", "username fullName")
				.populate("assignedHost", "username fullName")
				.lean(),
		]);

		const messageFilter =
			accessRole === "admin"
				? { ticket: authTicket._id }
				: { ticket: authTicket._id, isInternalNote: false };

		const messages = await SupportMessage.find(messageFilter)
			.sort({ createdAt: 1 })
			.populate("senderUser", "username fullName role")
			.lean();

		const now = new Date();
		if (accessRole === "admin") {
			await SupportMessage.updateMany(
				{ ticket: authTicket._id, senderRole: { $in: ["customer", "guest", "host"] }, readByAdminAt: null },
				{ $set: { readByAdminAt: now } },
			).catch(() => {});
		} else {
			await SupportMessage.updateMany(
				{
					ticket: authTicket._id,
					senderRole: { $in: ["admin", "host", "system"] },
					isInternalNote: false,
					readByCustomerAt: null,
				},
				{ $set: { readByCustomerAt: now } },
			).catch(() => {});
		}

		const slaState = computeTicketSlaState(ticket, settings, now);
		const sanitizedInterventions =
			accessRole === "admin"
				? interventions
				: interventions.map((ev) => ({
						_id: ev._id,
						ticketId: ev.ticketId,
						administratorName: ev.administratorName,
						actionPerformed: ev.actionPerformed,
						previousStatus: ev.previousStatus,
						newStatus: ev.newStatus,
						interventionReasonCategory: ev.interventionReasonCategory,
						reason: ev.reason,
						remarks: ev.remarks,
						intervenedAt: ev.intervenedAt || ev.createdAt,
					}));

		return {
			ticket,
			messages,
			accessRole,
			slaState,
			interventions: sanitizedInterventions,
		};
	}

	/**
	 * Property Host: list tickets assigned strictly to properties verified as owned by hostUser.
	 */
	static async listHostTickets(
		hostUser,
		{ search = "", status = "all", priority = "all", escalatedOnly = false, page = 1, limit = 15 } = {},
	) {
		if (!hostUser || !hostUser._id || !mongoose.Types.ObjectId.isValid(hostUser._id)) {
			throw AppError.unauthorized("Please log in to view property host tickets");
		}

		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(40, Math.max(1, Number.parseInt(limit, 10) || 15));
		const skip = (parsedPage - 1) * parsedLimit;

		const baseHostFilter = { assignedHost: hostUser._id };
		const filter = { ...baseHostFilter };
		if (SUPPORT_TICKET_STATUSES.includes(status)) filter.status = status;
		if (SUPPORT_TICKET_PRIORITIES.includes(priority)) filter.priority = priority;
		if (escalatedOnly) filter.escalated = true;

		if (typeof search === "string" && search.trim()) {
			const rx = new RegExp(escapeRegex(search.trim()), "i");
			filter.$or = [{ ticketId: rx }, { subject: rx }, { description: rx }];
		}

		const [
			rawTickets,
			total,
			totalAll,
			activeCount,
			awaitingCustomerCount,
			escalatedCount,
			resolvedCount,
			settings,
		] = await Promise.all([
			SupportTicket.find(filter)
				.sort({ updatedAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("user", "username fullName email")
				.populate("listing", "title location country owner")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus listing",
					populate: { path: "listing", select: "title location owner" },
				})
				.lean(),
			SupportTicket.countDocuments(filter),
			SupportTicket.countDocuments(baseHostFilter),
			SupportTicket.countDocuments({
				...baseHostFilter,
				status: { $in: ["open", "in_progress", "awaiting_host"] },
			}),
			SupportTicket.countDocuments({ ...baseHostFilter, status: "awaiting_customer" }),
			SupportTicket.countDocuments({ ...baseHostFilter, escalated: true }),
			SupportTicket.countDocuments({
				...baseHostFilter,
				status: { $in: ["resolved", "closed"] },
			}),
			SupportFoundationService.getSettings(),
		]);

		const now = new Date();
		const tickets = rawTickets
			.filter((t) => {
				const ownerId = (t.booking && t.booking.listing && t.booking.listing.owner) || (t.listing && t.listing.owner);
				return ownerId && String(ownerId) === String(hostUser._id);
			})
			.map((t) => ({
				...t,
				slaState: computeTicketSlaState(t, settings, now),
			}));

		const overdueCount = tickets.filter((t) => t.slaState.isOverdue).length;

		return {
			tickets,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			slaHours: settings.hostResponseSlaHours || 24,
			stats: {
				total: totalAll,
				active: activeCount,
				awaitingCustomer: awaitingCustomerCount,
				escalated: escalatedCount,
				resolved: resolvedCount,
				slaOverdue: overdueCount,
			},
		};
	}

	/**
	 * Property Host: fetch single assigned ticket details + relevant intervention history (no internal admin notes).
	 */
	static async getHostTicketDetails(ticketId, hostUser) {
		const authTicket = await this.assertHostTicketOwnership(ticketId, hostUser);

		const [ticket, messages, settings, interventions] = await Promise.all([
			SupportTicket.findById(authTicket._id)
				.populate("user", "username fullName email")
				.populate("assignedHost", "username fullName email")
				.populate("assignedAdmin", "username fullName")
				.populate("resolvedBy", "username fullName role")
				.populate("listing", "title location country owner")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus totalPrice guests listing",
					populate: { path: "listing", select: "title location country owner" },
				})
				.lean(),
			SupportMessage.find({ ticket: authTicket._id, isInternalNote: false })
				.sort({ createdAt: 1 })
				.populate("senderUser", "username fullName role")
				.lean(),
			SupportFoundationService.getSettings(),
			SupportInterventionAudit.find({
				ticket: authTicket._id,
				assignedHost: hostUser._id,
			})
				.sort({ intervenedAt: -1 })
				.populate("administrator", "username fullName")
				.lean(),
		]);

		await SupportMessage.updateMany(
			{ ticket: authTicket._id, senderRole: { $in: ["customer", "guest", "admin", "system"] }, isInternalNote: false, readByHostAt: null },
			{ $set: { readByHostAt: new Date() } },
		).catch(() => {});

		return {
			ticket,
			messages,
			accessRole: "host",
			slaState: computeTicketSlaState(ticket, settings, new Date()),
			interventions,
		};
	}

	/**
	 * Property Host: reply to customer or request additional information cleanly.
	 */
	static async postHostReply(ticketId, payload = {}, hostUser = null, { ipAddress = "" } = {}) {
		const ticket = await this.assertHostTicketOwnership(ticketId, hostUser);

		const { error, value } = supportHostReplySchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		if (ticket.status === "resolved" || ticket.status === "closed") {
			throw AppError.badRequest("Cannot post a host reply on an already resolved or closed ticket.");
		}

		const now = new Date();
		const hostName = hostUser.fullName || hostUser.username || "Property Host";
		const msg = await SupportMessage.create({
			ticket: ticket._id,
			senderUser: hostUser._id,
			senderRole: "host",
			senderName: hostName,
			body: value.body,
			isInternalNote: false,
			readByHostAt: now,
		});

		ticket.lastHostReplyAt = now;
		if (!ticket.hostFirstRespondedAt) {
			ticket.hostFirstRespondedAt = now;
		}
		await ticket.save();

		if (!ticket.escalated) {
			const targetStatus = value.requestAdditionalInfo
				? "awaiting_customer"
				: value.nextStatus ||
					(ticket.status === "open" || ticket.status === "awaiting_host" || ticket.status === "in_progress"
						? "awaiting_customer"
						: "");
			if (
				targetStatus &&
				targetStatus !== ticket.status &&
				isValidTicketTransition(ticket.status, targetStatus)
			) {
				await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
					toStatus: targetStatus,
					actorUser: hostUser,
					actorRole: "host",
					note: value.requestAdditionalInfo
						? "Property host requested additional information from customer"
						: "Property host responded to customer",
					ipAddress,
				});
			}
		}

		await SupportFoundationService.recordAuditLog({
			actorUser: hostUser._id,
			actorRole: "host",
			action: value.requestAdditionalInfo ? "ticket.host_requested_info" : "ticket.host_reply",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: {
				messageId: String(msg._id),
				requestAdditionalInfo: Boolean(value.requestAdditionalInfo),
				propertyId: ticket.listing ? String(ticket.listing._id || ticket.listing) : null,
			},
			ipAddress,
		});

		await SupportNotificationService.dispatchNotification({
			recipientRole: ticket.isGuest ? "guest" : "customer",
			recipientUser: ticket.user || null,
			recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
			eventType: "host_reply",
			priority: ticket.priority,
			title: value.requestAdditionalInfo
				? `Additional Information Requested on ${ticket.ticketId}`
				: `Property Host Replied on ${ticket.ticketId}`,
			message: `Property Host (${hostName}) wrote: ${value.body.slice(0, 160)}`,
			link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: { ticketId: ticket.ticketId, status: ticket.status, hostName },
			emailDetails: {
				recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : "Customer",
				ticketId: ticket.ticketId,
				status: ticket.status,
			},
		});

		return msg;
	}

	/**
	 * Property Host: update status or mark normal ticket resolved (strictly non-escalated).
	 */
	static async updateHostTicketStatus(ticketId, payload = {}, hostUser = null, { ipAddress = "" } = {}) {
		const ticket = await this.assertHostTicketOwnership(ticketId, hostUser);

		const { error, value } = supportHostStatusSchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		if (ticket.escalated && (value.status === "resolved" || value.status === "closed")) {
			throw AppError.forbidden(
				"This ticket is escalated for administrator review. Only an administrator can perform exceptional resolution.",
			);
		}

		if (ticket.status === value.status) {
			throw AppError.badRequest(`Ticket is already in status '${value.status}'.`);
		}

		const hostName = hostUser.fullName || hostUser.username || "Property Host";
		const updated = await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
			toStatus: value.status,
			actorUser: hostUser,
			actorRole: "host",
			note: value.note || `Status updated to ${value.status} by property host ${hostName}`,
			ipAddress,
		});

		if (value.status === "resolved") {
			await SupportFoundationService.recordAuditLog({
				actorUser: hostUser._id,
				actorRole: "host",
				action: "ticket.host_resolved",
				targetType: "ticket",
				targetId: updated.ticketId,
				metadata: { note: value.note || "" },
				ipAddress,
			});
		}

		await SupportNotificationService.dispatchNotification({
			recipientRole: updated.isGuest ? "guest" : "customer",
			recipientUser: updated.user || null,
			recipientEmail: updated.isGuest ? updated.guestContact?.email || "" : "",
			eventType: updated.status === "resolved" ? "ticket_resolved" : "status_changed",
			priority: updated.priority,
			title:
				updated.status === "resolved"
					? `Ticket ${updated.ticketId} Marked Resolved by Property Host`
					: `Ticket ${updated.ticketId} Status Updated`,
			message:
				updated.status === "resolved"
					? `Property Host (${hostName}) marked your ticket as resolved.${value.note ? ` Note: ${value.note}` : ""} If your issue remains unresolved, you may reopen or escalate it to an administrator.`
					: `Property Host (${hostName}) updated your ticket status to "${updated.status}".`,
			link: updated.isGuest ? "/support#ticket-tracking" : `/support/tickets/${updated.ticketId}`,
			ticket: updated._id,
			metadata: { ticketId: updated.ticketId, status: updated.status },
			emailDetails: {
				recipientName: updated.isGuest ? updated.guestContact?.fullName || "Guest" : "Customer",
				ticketId: updated.ticketId,
				status: updated.status,
			},
		});

		return await SupportTicket.findById(updated._id)
			.populate("user", "username fullName email")
			.populate("assignedHost", "username fullName")
			.lean();
	}

	/**
	 * Property Host: mark an active assigned ticket as resolved (normal resolution).
	 */
	static async resolveTicketByHost(ticketId, payload = {}, hostUser = null, { ipAddress = "" } = {}) {
		const { error, value } = supportHostResolveSchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}
		return await this.updateHostTicketStatus(
			ticketId,
			{
				status: "resolved",
				note: value.resolutionNote || value.note || "Issue addressed and resolved by property host.",
			},
			hostUser,
			{ ipAddress },
		);
	}

	/**
	 * Explicit escalation requested by the ticket's Customer/Guest OR verified Assigned Property Host.
	 */
	static async escalateTicket(
		ticketId,
		payload = {},
		{ user = null, guestToken = "", actorMode = "auto", ipAddress = "" } = {},
	) {
		const { error, value } = supportTicketEscalateSchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		let ticket = null;
		let actorRole = "";
		if (actorMode === "host") {
			ticket = await this.assertHostTicketOwnership(ticketId, user);
			actorRole = "host";
		} else {
			const normalizedId = String(ticketId || "").trim().toUpperCase();
			const candidate = await SupportTicket.findOne({ ticketId: normalizedId })
				.populate("listing", "_id owner title")
				.populate({
					path: "booking",
					select: "listing user",
					populate: { path: "listing", select: "_id owner title" },
				});
			if (!candidate) {
				throw AppError.notFound("Support ticket not found");
			}
			if (user && user._id && candidate.user && String(candidate.user) === String(user._id)) {
				ticket = candidate;
				actorRole = "customer";
			} else if (candidate.isGuest && guestToken) {
				const verified = await SupportFoundationService.verifyGuestTicketAccess(normalizedId, guestToken);
				if (verified) {
					ticket = await SupportTicket.findById(verified._id);
					actorRole = "guest";
				}
			} else if (
				actorMode === "auto" &&
				user &&
				user._id &&
				candidate.assignedHost &&
				String(candidate.assignedHost) === String(user._id)
			) {
				ticket = await this.assertHostTicketOwnership(ticketId, user);
				actorRole = "host";
			}
			if (!ticket) {
				throw AppError.forbidden("You are not authorized to escalate this support ticket.");
			}
		}

		if (ticket.status === "closed") {
			throw AppError.badRequest("Closed tickets cannot be escalated. Please reopen the ticket first.");
		}
		if (ticket.escalated && ticket.status === "awaiting_admin") {
			throw AppError.badRequest("This ticket is already escalated to an administrator.");
		}

		const now = new Date();
		const previousStatus = ticket.status;
		ticket.escalated = true;
		ticket.escalationReason = value.reason;
		ticket.escalatedBy = user && user._id ? user._id : null;
		ticket.escalatedByRole = actorRole;
		ticket.escalatedAt = now;
		ticket.resolutionMode = ticket.assignedHost ? "escalated_admin" : "platform_admin";
		if (ticket.priority === "low") {
			ticket.priority = "high";
		}
		if (previousStatus === "resolved") {
			ticket.reopenCount = (ticket.reopenCount || 0) + 1;
			ticket.reopenedAt = now;
		}
		ticket.status = "awaiting_admin";
		ticket.statusHistory.push({
			fromStatus: previousStatus,
			toStatus: "awaiting_admin",
			changedBy: user && user._id ? user._id : null,
			changedByRole: actorRole,
			note: `Escalated by ${actorRole}: ${value.reason}`.slice(0, 500),
			changedAt: now,
		});
		await ticket.save();

		const actorName =
			actorRole === "host"
				? `${user?.fullName || user?.username || "Property Host"} (Property Host)`
				: getSafeActorName(user, ticket.guestContact);

		await SupportMessage.create({
			ticket: ticket._id,
			senderUser: user && user._id ? user._id : null,
			senderRole: "system",
			senderName: "Manzenia Escalation Desk",
			body: `[Escalated to Administrator by ${actorRole === "host" ? "Property Host" : "Customer"}] Reason: ${value.reason}`,
			isInternalNote: false,
		});

		await SupportFoundationService.recordAuditLog({
			actorUser: user && user._id ? user._id : null,
			actorRole,
			action: "ticket.escalated",
			targetType: "ticket",
			targetId: ticket.ticketId,
			metadata: {
				previousStatus,
				newStatus: "awaiting_admin",
				reason: value.reason,
				assignedHost: ticket.assignedHost ? String(ticket.assignedHost) : null,
			},
			ipAddress,
		});

		// Urgent Administrator Notification + Email
		await SupportNotificationService.dispatchNotification({
			recipientRole: "admin",
			eventType: "ticket_escalated",
			priority: "urgent",
			title: `[URGENT ESCALATION] Support Ticket ${ticket.ticketId}`,
			message: `${actorName} escalated ticket "${ticket.subject}": ${value.reason}`,
			link: `/admin/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: {
				ticketId: ticket.ticketId,
				escalatedByRole: actorRole,
				reason: value.reason,
				assignedHost: ticket.assignedHost ? String(ticket.assignedHost) : null,
			},
			emailDetails: {
				ticketId: ticket.ticketId,
				subject: ticket.subject,
				category: ticket.category,
				actorName,
			},
			forceEmail: true,
		});

		if (ticket.assignedHost && actorRole !== "host") {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "host",
				recipientUser: ticket.assignedHost,
				eventType: "ticket_escalated",
				priority: "high",
				title: `Ticket ${ticket.ticketId} Escalated to Administrator`,
				message: `Customer requested administrator escalation: ${value.reason}`,
				link: `/host/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, reason: value.reason },
				emailDetails: {
					ticketId: ticket.ticketId,
					status: "awaiting_admin",
				},
			});
		}

		if (actorRole === "host") {
			await SupportNotificationService.dispatchNotification({
				recipientRole: ticket.isGuest ? "guest" : "customer",
				recipientUser: ticket.user || null,
				recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
				eventType: "ticket_escalated",
				priority: "high",
				title: `Your Ticket ${ticket.ticketId} Was Escalated for Administrator Review`,
				message: `Your property host escalated ticket ${ticket.ticketId} to a Manzenia administrator: ${value.reason}`,
				link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, status: "awaiting_admin" },
				emailDetails: {
					recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : "Customer",
					ticketId: ticket.ticketId,
					status: "awaiting_admin",
				},
			});
		}

		return await SupportTicket.findById(ticket._id)
			.populate("assignedHost", "username fullName")
			.populate("assignedAdmin", "username fullName")
			.lean();
	}

	/**
	 * Check host-assigned unescalated tickets whose configured SLA timeframe has elapsed
	 * and escalate them automatically for administrator intervention.
	 */
	static async checkAndEscalateOverdueHostTickets({ now = new Date(), ticketId = null, ipAddress = "" } = {}) {
		const settings = await SupportFoundationService.getSettings();
		if (settings.autoEscalateOnHostTimeout === false) {
			return { checked: 0, escalatedTicketIds: [] };
		}

		const query = {
			assignedHost: { $ne: null },
			escalated: false,
			status: { $in: ["open", "in_progress", "awaiting_host"] },
		};
		if (ticketId) {
			query.ticketId = String(ticketId).trim().toUpperCase();
		}

		const candidates = await SupportTicket.find(query).limit(100);
		const escalatedTicketIds = [];

		for (const ticket of candidates) {
			const sla = computeTicketSlaState(ticket, settings, now);
			if (!sla.isOverdue) {
				continue;
			}

			const previousStatus = ticket.status;
			const reasonText = `Property host did not respond within the configured ${sla.slaHours}-hour support timeframe.`;
			ticket.hostSlaBreached = true;
			ticket.hostSlaNotifiedAt = now;
			ticket.escalated = true;
			ticket.escalatedByRole = "system";
			ticket.escalatedAt = now;
			ticket.escalationReason = reasonText;
			ticket.resolutionMode = "escalated_admin";
			if (ticket.priority === "low") {
				ticket.priority = "high";
			}
			ticket.status = "awaiting_admin";
			ticket.statusHistory.push({
				fromStatus: previousStatus,
				toStatus: "awaiting_admin",
				changedBy: null,
				changedByRole: "system",
				note: reasonText,
				changedAt: now,
			});
			await ticket.save();

			await SupportMessage.create({
				ticket: ticket._id,
				senderUser: null,
				senderRole: "system",
				senderName: "Manzenia SLA Monitor",
				body: `[Automatic Escalation - Host Response Timeframe Exceeded] ${reasonText}`,
				isInternalNote: false,
			});

			await SupportFoundationService.recordAuditLog({
				actorUser: null,
				actorRole: "system",
				action: "ticket.host_sla_escalated",
				targetType: "ticket",
				targetId: ticket.ticketId,
				metadata: {
					previousStatus,
					newStatus: "awaiting_admin",
					slaHours: sla.slaHours,
					assignedHost: ticket.assignedHost ? String(ticket.assignedHost) : null,
				},
				ipAddress,
			});

			await SupportNotificationService.dispatchNotification({
				recipientRole: "admin",
				eventType: "host_sla_overdue",
				priority: "urgent",
				title: `[URGENT SLA BREACH] Host Unresponsive on ${ticket.ticketId}`,
				message: `${reasonText} Administrator intervention is now enabled for "${ticket.subject}".`,
				link: `/admin/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, slaHours: sla.slaHours },
				emailDetails: { ticketId: ticket.ticketId, subject: ticket.subject, category: ticket.category },
				forceEmail: true,
			});

			if (ticket.assignedHost) {
				await SupportNotificationService.dispatchNotification({
					recipientRole: "host",
					recipientUser: ticket.assignedHost,
					eventType: "host_sla_overdue",
					priority: "urgent",
					title: `SLA Timeframe Exceeded on ${ticket.ticketId}`,
					message: `${reasonText} This ticket has been escalated to Manzenia Administrators.`,
					link: `/host/support/tickets/${ticket.ticketId}`,
					ticket: ticket._id,
					metadata: { ticketId: ticket.ticketId, slaHours: sla.slaHours },
					emailDetails: { ticketId: ticket.ticketId, status: "awaiting_admin" },
				});
			}

			escalatedTicketIds.push(ticket.ticketId);
		}

		return { checked: candidates.length, escalatedTicketIds };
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
				.populate("assignedHost", "username fullName")
				.populate("assignedAdmin", "username fullName")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus listing",
					populate: { path: "listing", select: "title location" },
				})
				.lean(),
			SupportTicket.countDocuments(filter),
			SupportTicket.countDocuments(baseOwnerFilter),
			SupportTicket.countDocuments({
				...baseOwnerFilter,
				status: { $in: ["open", "in_progress", "awaiting_host", "awaiting_admin"] },
			}),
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
	 * Customer / Guest reply to a ticket thread (never allows internal notes or self-resolution).
	 */
	static async postCustomerReply(ticketId, payload = {}, { user = null, guestToken = "", ipAddress = "" } = {}) {
		if (payload && (payload.status === "resolved" || payload.status === "closed")) {
			throw AppError.forbidden("Customers cannot resolve their own support tickets.");
		}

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
			throw AppError.badRequest("Use administrator action for admin responses");
		}

		if (ticket.status === "resolved" || ticket.status === "closed") {
			throw AppError.badRequest(
				"This ticket is currently resolved/closed. Please reopen the ticket first before sending a new reply.",
			);
		}

		const now = new Date();
		const senderName = getSafeActorName(user, ticket.guestContact);
		const msg = await SupportMessage.create({
			ticket: ticket._id,
			senderUser: user && user._id ? user._id : null,
			senderRole: accessRole,
			senderName,
			body: value.body,
			isInternalNote: false,
		});

		const isHostHandled = Boolean(ticket.assignedHost && !ticket.escalated);
		ticket.lastCustomerReplyAt = now;
		if (isHostHandled) {
			const settings = await SupportFoundationService.getSettings();
			const slaHours = Math.max(
				0.01,
				Number(settings.hostResponseSlaHours || env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24),
			);
			ticket.hostSlaDeadlineAt = new Date(now.getTime() + slaHours * 60 * 60 * 1000);
		}
		await ticket.save();

		const targetStatus = isHostHandled ? "awaiting_host" : "awaiting_admin";
		if (ticket.status === "awaiting_customer" && isValidTicketTransition(ticket.status, targetStatus)) {
			await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
				toStatus: targetStatus,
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

		if (isHostHandled) {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "host",
				recipientUser: ticket.assignedHost,
				eventType: "customer_reply",
				priority: ticket.priority,
				title: `Customer Reply on ${ticket.ticketId}`,
				message: `${senderName} replied: ${value.body.slice(0, 140)}`,
				link: `/host/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, category: ticket.category, actorName: senderName },
				emailDetails: {
					ticketId: ticket.ticketId,
					category: ticket.category,
					actorName: senderName,
				},
			});
		} else {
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
		}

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

		const now = new Date();
		const isHostHandled = Boolean(updated.assignedHost && !updated.escalated);
		if (isHostHandled) {
			const settings = await SupportFoundationService.getSettings();
			const slaHours = Math.max(
				0.01,
				Number(settings.hostResponseSlaHours || env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24),
			);
			updated.lastCustomerReplyAt = now;
			updated.hostSlaDeadlineAt = new Date(now.getTime() + slaHours * 60 * 60 * 1000);
			await updated.save();
		}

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
			if (isHostHandled) {
				await SupportNotificationService.dispatchNotification({
					recipientRole: "host",
					recipientUser: updated.assignedHost,
					eventType: "ticket_reopened",
					priority: ticket.priority,
					title: `Ticket Reopened by Guest: ${ticket.ticketId}`,
					message: `${senderName} reopened ticket ${ticket.ticketId}: ${note.slice(0, 140)}`,
					link: `/host/support/tickets/${ticket.ticketId}`,
					ticket: ticket._id,
					metadata: { ticketId: ticket.ticketId, category: ticket.category, actorName: senderName },
					emailDetails: {
						ticketId: ticket.ticketId,
						category: ticket.category,
						actorName: senderName,
					},
				});
			} else {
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
	 * Admin: searchable, filterable ticket queue + live metrics + assignable admin/host directory + SLA monitoring.
	 */
	static async listAdminTickets({
		search = "",
		status = "all",
		priority = "all",
		category = "all",
		assigned = "all",
		resolutionMode = "all",
		escalatedOnly = false,
		slaOverdueOnly = false,
		page = 1,
		limit = 20,
	} = {}) {
		await this.checkAndEscalateOverdueHostTickets().catch(() => {});

		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
		const skip = (parsedPage - 1) * parsedLimit;

		const filter = {};
		if (SUPPORT_TICKET_STATUSES.includes(status)) filter.status = status;
		if (SUPPORT_TICKET_PRIORITIES.includes(priority)) filter.priority = priority;
		if (SUPPORT_TICKET_CATEGORIES.includes(category)) filter.category = category;
		if (SUPPORT_TICKET_RESOLUTION_MODES.includes(resolutionMode)) filter.resolutionMode = resolutionMode;
		if (escalatedOnly) filter.escalated = true;
		if (slaOverdueOnly) filter.hostSlaBreached = true;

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

		const [
			rawTickets,
			total,
			totalAll,
			openCount,
			awaitingAdminCount,
			urgentCount,
			escalatedCount,
			hostPrimaryCount,
			slaOverdueCount,
			admins,
			hosts,
			settings,
		] = await Promise.all([
			SupportTicket.find(filter)
				.sort({ updatedAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("user", "username fullName email")
				.populate("assignedHost", "username fullName email")
				.populate("assignedAdmin", "username fullName")
				.populate("listing", "title location")
				.lean(),
			SupportTicket.countDocuments(filter),
			SupportTicket.countDocuments(),
			SupportTicket.countDocuments({
				status: { $in: ["open", "in_progress", "awaiting_host", "awaiting_admin"] },
			}),
			SupportTicket.countDocuments({ status: "awaiting_admin" }),
			SupportTicket.countDocuments({ priority: "urgent", status: { $nin: ["resolved", "closed"] } }),
			SupportTicket.countDocuments({ escalated: true, status: { $nin: ["resolved", "closed"] } }),
			SupportTicket.countDocuments({
				resolutionMode: "host_primary",
				status: { $nin: ["resolved", "closed"] },
			}),
			SupportTicket.countDocuments({
				hostSlaBreached: true,
				status: { $nin: ["resolved", "closed"] },
			}),
			User.find({ role: "admin" }).select("username fullName").sort({ username: 1 }).lean(),
			User.find({ role: { $in: ["host", "traveler"] } })
				.select("username fullName role")
				.sort({ username: 1 })
				.limit(100)
				.lean(),
			SupportFoundationService.getSettings(),
		]);

		const now = new Date();
		const tickets = rawTickets.map((t) => ({
			...t,
			slaState: computeTicketSlaState(t, settings, now),
		}));

		return {
			tickets,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			admins,
			hosts,
			slaHours: settings.hostResponseSlaHours || 24,
			stats: {
				total: totalAll,
				active: openCount,
				awaitingAdmin: awaitingAdminCount,
				urgentOpen: urgentCount,
				escalatedOpen: escalatedCount,
				hostPrimaryOpen: hostPrimaryCount,
				slaOverdueOpen: slaOverdueCount,
			},
		};
	}

	/**
	 * Admin: exceptional intervention endpoint enforcing escalated/exceptional eligibility,
	 * mandatory intervention reason, immutable SupportInterventionAudit, and customer notification.
	 */
	static async interveneAdminTicket(
		ticketId,
		payload = {},
		adminUser = null,
		{ ipAddress = "" } = {},
	) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to perform interventions");
		}

		const { error, value } = supportAdminInterventionSchema.validate(payload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId }).populate(
			"user",
			"username fullName email",
		);
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		const settings = await SupportFoundationService.getSettings();
		const now = new Date();
		const actionGroup =
			value.actionPerformed === "reassign_host" || value.actionPerformed === "reassign_admin"
				? "reassign"
				: "intervene";

		const authResult = this._assertAdminInterventionAuthorized(ticket, {
			interventionReasonCategory: value.interventionReasonCategory,
			interventionReason: value.interventionReason,
			actionType: actionGroup,
			settings,
			now,
		});

		const previousStatus = ticket.status;
		const previousAssignedHost = ticket.assignedHost ? String(ticket.assignedHost) : null;
		const previousAssignedAdmin = ticket.assignedAdmin ? String(ticket.assignedAdmin) : null;

		// Ensure ticket enters escalated_admin state upon documented intervention
		if (!ticket.escalated) {
			ticket.escalated = true;
			ticket.escalatedBy = adminUser._id;
			ticket.escalatedByRole = "admin";
			ticket.escalatedAt = now;
			ticket.escalationReason = value.interventionReason;
		}
		if (authResult.slaState.isOverdue && !ticket.hostSlaBreached) {
			ticket.hostSlaBreached = true;
			ticket.hostSlaNotifiedAt = now;
		}
		if (ticket.assignedHost) {
			ticket.resolutionMode = "escalated_admin";
		}

		if (value.priority && value.priority !== ticket.priority) {
			ticket.priority = value.priority;
		}

		let reassignedNewHostUser = null;
		if (value.actionPerformed === "reassign_host") {
			if (!value.assignedHost || !mongoose.Types.ObjectId.isValid(value.assignedHost)) {
				throw AppError.badRequest("Valid target host user ID is required for host reassignment");
			}
			const targetHost = await User.findById(value.assignedHost).select("_id username fullName role").lean();
			if (!targetHost) {
				throw AppError.badRequest("Target assigned host user not found");
			}
			if (ticket.user && String(ticket.user._id || ticket.user) === String(targetHost._id)) {
				throw AppError.badRequest("Cannot assign ticket to the customer who opened it");
			}
			reassignedNewHostUser = targetHost;
			ticket.assignedHost = targetHost._id;
			ticket.hostReassignedByAdmin = true;
			ticket.hostAssignedAt = now;
			const slaHours = Math.max(0.01, Number(settings.hostResponseSlaHours || 24));
			ticket.hostSlaDeadlineAt = new Date(now.getTime() + slaHours * 60 * 60 * 1000);
		}

		if (value.assignedAdmin !== undefined && value.assignedAdmin !== "") {
			const targetAdmin = value.assignedAdmin
				? await User.findOne({ _id: value.assignedAdmin, role: "admin" }).select("_id username").lean()
				: null;
			if (value.assignedAdmin && !targetAdmin) {
				throw AppError.badRequest("Assigned user must be a valid Manzenia administrator");
			}
			ticket.assignedAdmin = targetAdmin ? targetAdmin._id : null;
		} else if (!ticket.assignedAdmin) {
			ticket.assignedAdmin = adminUser._id;
		}

		// Determine target status cleanly
		let targetStatus = value.status || "";
		if (value.actionPerformed === "exceptional_resolve") {
			targetStatus = "resolved";
		} else if (value.actionPerformed === "request_information" && !targetStatus) {
			targetStatus = "awaiting_customer";
		} else if (value.actionPerformed === "admin_reply" && !targetStatus) {
			targetStatus = "awaiting_customer";
		} else if (value.actionPerformed === "escalate_sla_breach" && !targetStatus) {
			targetStatus = "awaiting_admin";
		}

		if ((value.actionPerformed === "admin_reply" || value.actionPerformed === "request_information") && (!value.replyBody || !value.replyBody.trim())) {
			throw AppError.badRequest("Please provide replyBody text when replying or requesting customer information.");
		}

		if (value.replyBody && value.replyBody.trim()) {
			await SupportMessage.create({
				ticket: ticket._id,
				senderUser: adminUser._id,
				senderRole: "admin",
				senderName: adminUser.fullName || adminUser.username || "Manzenia Support Team",
				body: value.replyBody.trim(),
				isInternalNote: false,
				readByAdminAt: now,
			});
			ticket.lastAdminReplyAt = now;
		}

		if (targetStatus && targetStatus !== previousStatus) {
			if (!isValidTicketTransition(previousStatus, targetStatus)) {
				throw AppError.badRequest(`Invalid ticket status transition from '${previousStatus}' to '${targetStatus}'`);
			}
			ticket.status = targetStatus;
			if (targetStatus === "resolved") {
				ticket.resolvedAt = now;
				ticket.resolvedBy = adminUser._id;
				ticket.resolvedByRole = "admin";
				ticket.resolutionSummary = String(value.remarks || value.interventionReason).trim().slice(0, 1000);
			} else if (targetStatus === "closed") {
				ticket.closedAt = now;
			} else if (targetStatus === "open" && (previousStatus === "resolved" || previousStatus === "closed")) {
				ticket.reopenCount = (ticket.reopenCount || 0) + 1;
				ticket.reopenedAt = now;
			}
			ticket.statusHistory.push({
				fromStatus: previousStatus,
				toStatus: targetStatus,
				changedBy: adminUser._id,
				changedByRole: "admin",
				note: `[Admin Intervention: ${value.actionPerformed}] ${value.interventionReason}`.slice(0, 500),
				changedAt: now,
			});
		} else {
			ticket.statusHistory.push({
				fromStatus: previousStatus,
				toStatus: previousStatus,
				changedBy: adminUser._id,
				changedByRole: "admin",
				note: `[Admin Intervention Review: ${value.actionPerformed}] ${value.interventionReason}`.slice(0, 500),
				changedAt: now,
			});
		}

		await ticket.save();

		const auditRecord = await SupportFoundationService.recordInterventionAudit({
			ticket,
			customer: ticket.user ? ticket.user._id || ticket.user : null,
			customerLabel: buildCustomerLabel(ticket),
			property: ticket.listing || null,
			assignedHost: previousAssignedHost || ticket.assignedHost || null,
			administrator: adminUser,
			administratorName: adminUser.fullName || adminUser.username,
			previousStatus,
			newStatus: ticket.status,
			interventionReasonCategory: value.interventionReasonCategory,
			reason: value.interventionReason,
			remarks:
				value.remarks ||
				(value.replyBody ? value.replyBody.trim().slice(0, 400) : "") ||
				value.interventionReason,
			actionPerformed: value.actionPerformed,
			ipAddress,
		});

		// Notify customer about administrator intervention & resolution (Workflow Step 9)
		const customerUpdateMsg =
			ticket.status === "resolved"
				? `A Manzenia Administrator intervened on ticket ${ticket.ticketId} and marked it resolved. Remarks: ${value.remarks || value.interventionReason}`
				: `A Manzenia Administrator intervened on ticket ${ticket.ticketId} (${value.actionPerformed.replace(/_/g, " ")}).${value.remarks ? ` Remarks: ${value.remarks}` : ""}`;

		await SupportNotificationService.dispatchNotification({
			recipientRole: ticket.isGuest ? "guest" : "customer",
			recipientUser: ticket.user ? ticket.user._id || ticket.user : null,
			recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
			eventType: ticket.status === "resolved" ? "ticket_resolved" : "admin_intervention",
			priority: ticket.priority,
			title:
				ticket.status === "resolved"
					? `Ticket ${ticket.ticketId} Resolved After Administrator Intervention`
					: `Administrator Intervention Update on ${ticket.ticketId}`,
			message: customerUpdateMsg.slice(0, 900),
			link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
			ticket: ticket._id,
			metadata: {
				ticketId: ticket.ticketId,
				status: ticket.status,
				interventionAuditId: String(auditRecord._id),
				actionPerformed: value.actionPerformed,
			},
			emailDetails: {
				recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : buildCustomerLabel(ticket),
				ticketId: ticket.ticketId,
				status: ticket.status,
			},
		});

		const notifyHostId = previousAssignedHost || (ticket.assignedHost ? String(ticket.assignedHost) : null);
		if (notifyHostId) {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "host",
				recipientUser: notifyHostId,
				eventType: "admin_intervention",
				priority: ticket.priority,
				title: `Administrator Intervention Logged on ${ticket.ticketId}`,
				message: `Action: ${value.actionPerformed.replace(/_/g, " ")} | Reason: ${value.interventionReason}`,
				link: `/host/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: {
					ticketId: ticket.ticketId,
					status: ticket.status,
					interventionAuditId: String(auditRecord._id),
				},
				emailDetails: { ticketId: ticket.ticketId, status: ticket.status },
			});
		}

		if (reassignedNewHostUser && String(reassignedNewHostUser._id) !== String(previousAssignedHost || "")) {
			await SupportNotificationService.dispatchNotification({
				recipientRole: "host",
				recipientUser: reassignedNewHostUser._id,
				eventType: "host_ticket_assigned",
				priority: ticket.priority,
				title: `Escalated Ticket Reassigned to You: ${ticket.ticketId}`,
				message: `An administrator reassigned ticket ${ticket.ticketId} to you. Reason: ${value.interventionReason}`,
				link: `/host/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, previousAssignedAdmin },
				emailDetails: { ticketId: ticket.ticketId, status: ticket.status },
			});
		}

		const updatedTicket = await SupportTicket.findById(ticket._id)
			.populate("user", "username fullName email")
			.populate("assignedHost", "username fullName email")
			.populate("assignedAdmin", "username fullName")
			.populate("resolvedBy", "username fullName role")
			.lean();

		return {
			ticket: updatedTicket,
			interventionAudit: auditRecord.toObject(),
		};
	}

	/**
	 * Admin: update ticket status, priority, or assigned user — guarded by Host/Admin authority rules!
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
		let ticket = await SupportTicket.findOne({ ticketId: normalizedId }).populate(
			"user",
			"username fullName email",
		);
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		const isReassign =
			value.assignedAdmin !== undefined || value.assignedHost !== undefined;
		const isStatusChange = Boolean(value.status && value.status !== ticket.status);
		const settings = await SupportFoundationService.getSettings();
		const now = new Date();

		// Enforce strict Host/Admin authority rules whenever ticket belongs to a property host (or on host reassignment)
		const interventionReasonText = value.interventionReason || value.note || "";
		const authMeta = this._assertAdminInterventionAuthorized(ticket, {
			interventionReasonCategory: value.interventionReasonCategory || "other",
			interventionReason: interventionReasonText,
			actionType: isReassign ? "reassign" : "update",
			settings,
			now,
		});

		const previousStatus = ticket.status;
		const previousHost = ticket.assignedHost ? String(ticket.assignedHost) : null;

		if (authMeta.isHostTicket) {
			if (!ticket.escalated) {
				ticket.escalated = true;
				ticket.escalatedBy = adminUser._id;
				ticket.escalatedByRole = "admin";
				ticket.escalatedAt = now;
				ticket.escalationReason = String(interventionReasonText).trim().slice(0, 500);
			}
			if (authMeta.slaState.isOverdue && !ticket.hostSlaBreached) {
				ticket.hostSlaBreached = true;
			}
			ticket.resolutionMode = "escalated_admin";
			await ticket.save();
		}

		if (isStatusChange) {
			ticket = await SupportFoundationService.transitionTicketStatus(ticket.ticketId, {
				toStatus: value.status,
				actorUser: adminUser,
				actorRole: "admin",
				note: value.remarks || value.interventionReason || value.note || `Status updated by ${adminUser.username}`,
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
		if (value.assignedHost !== undefined) {
			if (!value.assignedHost) {
				throw AppError.badRequest("Cannot remove assigned host without providing a replacement host user");
			}
			const targetHost = await User.findById(value.assignedHost).select("_id username").lean();
			if (!targetHost) {
				throw AppError.badRequest("Assigned host user not found");
			}
			metaChanges.assignedHost = String(targetHost._id);
			ticket.assignedHost = targetHost._id;
			ticket.hostReassignedByAdmin = true;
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

		if (authMeta.isHostTicket) {
			const actionPerformed =
				ticket.status === "resolved"
					? "exceptional_resolve"
					: value.assignedHost
						? "reassign_host"
						: value.assignedAdmin
							? "reassign_admin"
							: "status_override";
			await SupportFoundationService.recordInterventionAudit({
				ticket,
				customer: ticket.user ? ticket.user._id || ticket.user : null,
				customerLabel: buildCustomerLabel(ticket),
				property: ticket.listing || null,
				assignedHost: previousHost || ticket.assignedHost || null,
				administrator: adminUser,
				administratorName: adminUser.fullName || adminUser.username,
				previousStatus,
				newStatus: ticket.status,
				interventionReasonCategory:
					value.interventionReasonCategory ||
					(ticket.status === "resolved" ? "exceptional_resolution" : isReassign ? "admin_reassignment" : "other"),
				reason: authMeta.cleanReason,
				remarks: value.remarks || value.note || authMeta.cleanReason,
				actionPerformed,
				ipAddress,
			});
		}

		if (isStatusChange) {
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
			.populate("assignedHost", "username fullName email")
			.populate("assignedAdmin", "username fullName")
			.populate("resolvedBy", "username fullName role")
			.lean();
	}

	/**
	 * Admin: send an official customer-visible reply (only for escalated/exceptional or platform tickets)
	 * or save an internal-only admin note cleanly.
	 */
	static async postAdminReply(ticketId, payload = {}, adminUser = null, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to reply to tickets");
		}
		const { error, value } = supportTicketReplySchema.validate(
			{
				body: payload.body,
				isInternalNote: Boolean(payload.isInternalNote),
				nextStatus: payload.nextStatus || undefined,
				interventionReasonCategory: payload.interventionReasonCategory || undefined,
				interventionReason: payload.interventionReason || undefined,
				remarks: payload.remarks || undefined,
			},
			{ abortEarly: false, stripUnknown: true },
		);
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const normalizedId = String(ticketId || "").trim().toUpperCase();
		const ticket = await SupportTicket.findOne({ ticketId: normalizedId }).populate(
			"user",
			"username fullName email",
		);
		if (!ticket) {
			throw AppError.notFound("Support ticket not found");
		}

		const settings = await SupportFoundationService.getSettings();
		const now = new Date();
		const previousStatus = ticket.status;
		let authMeta = { isHostTicket: false };

		// Customer-facing admin replies & status updates on host tickets must follow intervention authority rules
		if (!value.isInternalNote) {
			authMeta = this._assertAdminInterventionAuthorized(ticket, {
				interventionReasonCategory: value.interventionReasonCategory || "other",
				interventionReason: value.interventionReason || "",
				actionType: "reply",
				settings,
				now,
			});
		}

		const msg = await SupportMessage.create({
			ticket: ticket._id,
			senderUser: adminUser._id,
			senderRole: "admin",
			senderName: adminUser.fullName || adminUser.username || "Manzenia Support Team",
			body: value.body,
			isInternalNote: Boolean(value.isInternalNote),
			readByAdminAt: now,
		});

		if (!value.isInternalNote) {
			ticket.lastAdminReplyAt = now;
			if (!ticket.assignedAdmin) {
				ticket.assignedAdmin = adminUser._id;
			}
			if (authMeta.isHostTicket && !ticket.escalated) {
				ticket.escalated = true;
				ticket.escalatedBy = adminUser._id;
				ticket.escalatedByRole = "admin";
				ticket.escalatedAt = now;
				ticket.escalationReason = authMeta.cleanReason;
				ticket.resolutionMode = "escalated_admin";
			}
			await ticket.save();

			const requestedNextStatus =
				value.nextStatus && SUPPORT_TICKET_STATUSES.includes(value.nextStatus)
					? value.nextStatus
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
					note: authMeta.isHostTicket
						? `Administrator intervened & replied: ${authMeta.cleanReason}`
						: "Administrator replied to customer",
					ipAddress,
				});
			}

			const latest = await SupportTicket.findById(ticket._id).lean();
			if (authMeta.isHostTicket) {
				await SupportFoundationService.recordInterventionAudit({
					ticket,
					customer: ticket.user ? ticket.user._id || ticket.user : null,
					customerLabel: buildCustomerLabel(ticket),
					property: ticket.listing || null,
					assignedHost: ticket.assignedHost || null,
					administrator: adminUser,
					administratorName: adminUser.fullName || adminUser.username,
					previousStatus,
					newStatus: latest.status,
					interventionReasonCategory: value.interventionReasonCategory || "other",
					reason: authMeta.cleanReason,
					remarks: value.remarks || value.body.slice(0, 400),
					actionPerformed: latest.status === "resolved" ? "exceptional_resolve" : "admin_reply",
					ipAddress,
				});
			}

			await SupportNotificationService.dispatchNotification({
				recipientRole: ticket.isGuest ? "guest" : "customer",
				recipientUser: ticket.user ? ticket.user._id || ticket.user : null,
				recipientEmail: ticket.isGuest ? ticket.guestContact?.email || "" : "",
				eventType: authMeta.isHostTicket ? "admin_intervention" : "admin_reply",
				priority: ticket.priority,
				title: `New Support Reply on ${ticket.ticketId}`,
				message: `Administrator replied: ${value.body.slice(0, 140)}`,
				link: ticket.isGuest ? "/support#ticket-tracking" : `/support/tickets/${ticket.ticketId}`,
				ticket: ticket._id,
				metadata: { ticketId: ticket.ticketId, status: latest.status },
				emailDetails: {
					recipientName: ticket.isGuest ? ticket.guestContact?.fullName || "Guest" : "Customer",
					ticketId: ticket.ticketId,
					status: latest.status,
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

	/**
	 * Admin: list immutable administrator intervention audit trail records across all tickets.
	 */
	static async listInterventionAudits({
		ticketId = "",
		actionPerformed = "all",
		reasonCategory = "all",
		page = 1,
		limit = 25,
	} = {}) {
		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 25));
		const skip = (parsedPage - 1) * parsedLimit;

		const filter = {};
		if (typeof ticketId === "string" && ticketId.trim()) {
			filter.ticketId = new RegExp(escapeRegex(ticketId.trim()), "i");
		}
		if (actionPerformed && actionPerformed !== "all") {
			filter.actionPerformed = actionPerformed;
		}
		if (reasonCategory && reasonCategory !== "all") {
			filter.interventionReasonCategory = reasonCategory;
		}

		const [audits, total] = await Promise.all([
			SupportInterventionAudit.find(filter)
				.sort({ intervenedAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("customer", "username fullName email")
				.populate("property", "title location")
				.populate("assignedHost", "username fullName email")
				.populate("administrator", "username fullName email")
				.lean(),
			SupportInterventionAudit.countDocuments(filter),
		]);

		return {
			audits,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
		};
	}
}

module.exports = SupportTicketService;

const SupportChatService = require("../services/supportChat.service");
const SupportKnowledgeService = require("../services/supportKnowledge.service");
const SupportFoundationService = require("../services/supportFoundation.service");
const SupportTicketService = require("../services/supportTicket.service");
const SupportBookingService = require("../services/supportBooking.service");
const SupportNotificationService = require("../services/supportNotification.service");
const ApiResponse = require("../utils/apiResponse");
const env = require("../config/env");
const {
	SUPPORT_LANGUAGES,
	SUPPORT_KB_CATEGORIES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
} = require("../utils/supportHelpers");

function wantsJsonResponse(req) {
	if (req.originalUrl && (req.originalUrl.startsWith("/api/") || req.originalUrl.startsWith("/support/api/"))) {
		return true;
	}
	if (req.xhr) return true;
	const accept = String(req.headers.accept || "");
	return accept.includes("application/json") && !accept.includes("text/html");
}

function extractGuestToken(req, ticketId) {
	const headerTok = req.get("x-support-token");
	if (typeof headerTok === "string" && headerTok.trim()) {
		return headerTok.trim();
	}
	const queryTok = req.query && typeof req.query.token === "string" ? req.query.token.trim() : "";
	if (queryTok) return queryTok;
	const bodyTok = req.body && typeof req.body.guestToken === "string" ? req.body.guestToken.trim() : "";
	if (bodyTok) return bodyTok;

	const normalizedId = String(ticketId || "").trim().toUpperCase();
	const sessTokens = req.session && req.session.guestTicketTokens;
	if (sessTokens && typeof sessTokens === "object" && typeof sessTokens[normalizedId] === "string") {
		return sessTokens[normalizedId];
	}
	return "";
}

function storeGuestSessionToken(req, ticketId, token) {
	if (!req.session || !ticketId || !token) return;
	const normalizedId = String(ticketId).trim().toUpperCase();
	if (!req.session.guestTicketTokens || typeof req.session.guestTicketTokens !== "object") {
		req.session.guestTicketTokens = {};
	}
	const keys = Object.keys(req.session.guestTicketTokens);
	if (keys.length >= 10) {
		delete req.session.guestTicketTokens[keys[0]];
	}
	req.session.guestTicketTokens[normalizedId] = String(token).trim();
}

class SupportController {
	/**
	 * GET /support
	 * Render dedicated Customer Support Center (embedded chatbot, FAQs, categories, ticket creation & lookup, policies).
	 */
	static async renderSupportPage(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.query.language) && req.query.language === "hi"
			? "hi"
			: "en";
		const q = String(req.query.q || req.query.search || "").trim();
		const category = SUPPORT_KB_CATEGORIES.includes(req.query.category)
			? req.query.category
			: "all";

		const ticketPrefill = {
			subject: String(req.query.subject || "").trim().slice(0, 200),
			category: SUPPORT_TICKET_CATEGORIES.includes(req.query.category) ? req.query.category : "general_enquiry",
			priority: SUPPORT_TICKET_PRIORITIES.includes(req.query.priority) ? req.query.priority : "medium",
			bookingId: String(req.query.bookingId || "").trim(),
			fromChat: req.query.fromChat === "1",
		};

		const [knowledgeResult, categoriesSummary, initialChatState, bookingOverview] = await Promise.all([
			SupportKnowledgeService.searchKnowledge({
				query: q,
				category,
				language,
				publishedOnly: true,
				limit: 12,
				page: 1,
			}),
			SupportKnowledgeService.getPublishedCategoriesSummary(),
			SupportChatService.getConversationState({
				session: req.session || null,
				user: req.user || null,
				sessionKey: SupportChatService.buildSessionKey(req),
			}),
			req.user ? SupportBookingService.getCustomerBookingsWithEligibility(req.user) : Promise.resolve(null),
		]);

		const selectableBookings = bookingOverview ? bookingOverview.bookings : [];

		return res.render("support/index.ejs", {
			knowledgeResult,
			categoriesSummary,
			initialChatState,
			selectableBookings,
			bookingOverview,
			ticketPrefill,
			ticketCategories: SUPPORT_TICKET_CATEGORIES,
			ticketPriorities: SUPPORT_TICKET_PRIORITIES,
			supportFilters: { q, category, language },
			supportContactEmail: env.SUPPORT_ADMIN_NOTIFICATION_EMAIL || env.SUPPORT_EMAIL || "support@manzenia.com",
		});
	}
	/**
	 * GET /support/api/status & GET /api/v1/support/status
	 * Sanitized public availability, supported languages, and quota status.
	 */
	static async getStatus(req, res) {
		const status = await SupportChatService.getPublicStatus();
		return ApiResponse.success(res, status, "Customer support status retrieved.");
	}

	/**
	 * GET /support/api/knowledge & GET /api/v1/support/knowledge
	 * Public search across published FAQs, articles, and policies.
	 */
	static async searchPublicKnowledge(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.query.language)
			? req.query.language
			: "en";
		const query = String(req.query.q || req.query.search || "").trim();
		const category = String(req.query.category || "all").trim();
		const type = String(req.query.type || "all").trim();
		const limit = Math.min(25, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
		const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);

		const [result, categories] = await Promise.all([
			SupportKnowledgeService.searchKnowledge({
				query,
				type,
				category,
				language,
				publishedOnly: true,
				limit,
				page,
			}),
			SupportKnowledgeService.getPublishedCategoriesSummary(),
		]);

		return ApiResponse.success(
			res,
			{ ...result, categories },
			"Published customer support knowledge retrieved.",
		);
	}

	/**
	 * GET /support/api/chat & GET /api/v1/support/chat
	 * Restore session-scoped customer support conversation state.
	 */
	static async getChatState(req, res) {
		const state = await SupportChatService.getConversationState({
			session: req.session || null,
			user: req.user || null,
			sessionKey: SupportChatService.buildSessionKey(req),
		});
		return ApiResponse.success(res, state, "Customer support conversation retrieved.");
	}

	/**
	 * POST /support/api/chat & POST /api/v1/support/chat
	 * Process a customer support chatbot message (EN/HI/multilingual, PII firewall, KB grounding, Gemini + fallback).
	 */
	static async postChatMessage(req, res) {
		const result = await SupportChatService.processMessage({
			req,
			message: req.body.message || "",
			languageHint: req.body.language || "",
			action: req.body.action || "message",
			confirmActionId: req.body.confirmActionId || "",
			ipAddress: req.ip,
		});
		return ApiResponse.success(res, result, "Customer support response generated.");
	}

	/**
	 * POST /support/api/chat/reset & POST /api/v1/support/chat/reset
	 * Reset the active support chatbot conversation cleanly.
	 */
	static async postChatReset(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.body?.language)
			? req.body.language
			: "en";
		const state = await SupportChatService.resetConversation({
			session: req.session || null,
			user: req.user || null,
			sessionKey: SupportChatService.buildSessionKey(req),
			language,
		});
		return ApiResponse.success(res, state, "Customer support conversation restarted.");
	}

	/**
	 * POST /support/tickets & POST /support/api/tickets & POST /api/v1/support/tickets
	 * Create a support ticket strictly for an authenticated, verified customer.
	 */
	static async createTicket(req, res, next) {
		if (!req.isAuthenticated || !req.isAuthenticated() || !req.user) {
			if (wantsJsonResponse(req)) {
				return ApiResponse.error(res, "Please log in to create a support ticket.", 401);
			}
			if (req.session) {
				req.session.redirectUrl = "/support#ticket-form";
			}
			req.flash("error", "Please log in to create a support ticket.");
			return res.redirect("/login");
		}
		if (req.user.emailVerified === false) {
			const verifyMsg = "Please verify your email address before creating a support ticket.";
			if (wantsJsonResponse(req)) {
				return ApiResponse.error(res, verifyMsg, 403);
			}
			req.flash("error", verifyMsg);
			return res.redirect("/verify-email");
		}

		try {
			const { ticket } = await SupportTicketService.createTicket(req.body || {}, {
				user: req.user,
				session: req.session || null,
				sessionKey: SupportChatService.buildSessionKey(req),
				ipAddress: req.ip,
			});

			if (wantsJsonResponse(req)) {
				return ApiResponse.created(
					res,
					{
						ticket,
						guestAccessToken: null,
						trackingUrl: `/support/tickets/${ticket.ticketId}`,
					},
					`Support ticket ${ticket.ticketId} created successfully.`,
				);
			}

			req.flash("success", `Support ticket ${ticket.ticketId} submitted cleanly.`);
			return res.redirect(`/support/tickets/${ticket.ticketId}`);
		} catch (err) {
			if (!wantsJsonResponse(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/support#ticket-form");
			}
			return next(err);
		}
	}

	/**
	 * GET /support/tickets
	 * Customer ticket dashboard (for signed-in users) + secure guest token lookup portal.
	 */
	static async renderTicketDashboard(req, res) {
		const filters = {
			status: SUPPORT_TICKET_STATUSES.includes(req.query.status) ? req.query.status : "all",
			category: SUPPORT_TICKET_CATEGORIES.includes(req.query.category) ? req.query.category : "all",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
		};

		let customerResult = null;
		let customerNotifications = null;
		if (req.user && req.user._id) {
			[customerResult, customerNotifications] = await Promise.all([
				SupportTicketService.listCustomerTickets(req.user, filters),
				SupportNotificationService.listCustomerNotifications(req.user, { limit: 8 }),
			]);
		}

		return res.render("support/tickets.ejs", {
			customerResult,
			customerNotifications,
			filters,
			ticketStatuses: SUPPORT_TICKET_STATUSES,
			ticketCategories: SUPPORT_TICKET_CATEGORIES,
		});
	}

	/**
	 * POST /support/tickets/lookup
	 * Verify Guest Ticket ID + CSPRNG Access Token and open the ticket view cleanly.
	 */
	static async lookupGuestTicket(req, res) {
		const ticketId = String(req.body?.ticketId || "").trim().toUpperCase();
		const token = String(req.body?.token || "").trim();

		const verified = await SupportFoundationService.verifyGuestTicketAccess(ticketId, token);
		if (!verified) {
			req.flash("error", "Invalid Ticket ID or Guest Access Token. Please verify both credentials.");
			return res.redirect("/support/tickets");
		}

		storeGuestSessionToken(req, verified.ticketId, token);
		return res.redirect(`/support/tickets/${verified.ticketId}`);
	}

	/**
	 * GET /support/api/tickets & GET /api/v1/support/tickets
	 * List authenticated user's own support tickets.
	 */
	static async listTicketsApi(req, res) {
		const filters = {
			status: String(req.query.status || "all").trim(),
			category: String(req.query.category || "all").trim(),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(40, Math.max(1, Number.parseInt(req.query.limit, 10) || 15)),
		};
		const result = await SupportTicketService.listCustomerTickets(req.user, filters);
		return ApiResponse.success(res, result, "Customer support tickets retrieved.");
	}

	/**
	 * GET /support/tickets/:ticketId
	 * Render individual ticket timeline, replies, and reopen action (authenticated owner, verified guest token, or admin).
	 */
	static async renderTicketDetail(req, res) {
		const guestToken = extractGuestToken(req, req.params.ticketId);
		const detail = await SupportTicketService.getTicketDetails(req.params.ticketId, {
			user: req.user || null,
			guestToken,
		});

		if (detail.accessRole === "guest" && guestToken) {
			storeGuestSessionToken(req, detail.ticket.ticketId, guestToken);
		}

		let oneTimeGuestToken = "";
		if (
			req.session &&
			req.session.oneTimeGuestTokens &&
			req.session.oneTimeGuestTokens[detail.ticket.ticketId]
		) {
			oneTimeGuestToken = req.session.oneTimeGuestTokens[detail.ticket.ticketId];
			delete req.session.oneTimeGuestTokens[detail.ticket.ticketId];
		}

		return res.render("support/ticket-detail.ejs", {
			detail,
			oneTimeGuestToken,
		});
	}

	/**
	 * GET /support/api/tickets/:ticketId & GET /api/v1/support/tickets/:ticketId
	 */
	static async getTicketDetailApi(req, res) {
		const guestToken = extractGuestToken(req, req.params.ticketId);
		const detail = await SupportTicketService.getTicketDetails(req.params.ticketId, {
			user: req.user || null,
			guestToken,
		});
		return ApiResponse.success(res, detail, "Support ticket retrieved.");
	}

	/**
	 * POST /support/tickets/:ticketId/reply & POST /support/api/tickets/:ticketId/messages
	 */
	static async replyToTicket(req, res, next) {
		const guestToken = extractGuestToken(req, req.params.ticketId);
		try {
			const msg = await SupportTicketService.postCustomerReply(
				req.params.ticketId,
				{
					body: req.body?.body,
					status: req.body?.status,
				},
				{ user: req.user || null, guestToken, ipAddress: req.ip },
			);

			if (wantsJsonResponse(req)) {
				return ApiResponse.created(res, { message: msg }, "Reply posted to support ticket.");
			}

			req.flash("success", "Your reply has been added to the ticket.");
			return res.redirect(`/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
		} catch (err) {
			if (!wantsJsonResponse(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * POST /support/tickets/:ticketId/reopen & POST /support/api/tickets/:ticketId/reopen
	 */
	static async reopenTicket(req, res, next) {
		const guestToken = extractGuestToken(req, req.params.ticketId);
		try {
			const updated = await SupportTicketService.reopenTicket(
				req.params.ticketId,
				{ reason: req.body?.reason },
				{ user: req.user || null, guestToken, ipAddress: req.ip },
			);

			if (wantsJsonResponse(req)) {
				return ApiResponse.success(res, { ticket: updated }, `Ticket ${updated.ticketId} reopened.`);
			}

			req.flash("success", `Ticket ${updated.ticketId} has been reopened.`);
			return res.redirect(`/support/tickets/${updated.ticketId}`);
		} catch (err) {
			if (!wantsJsonResponse(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * POST /support/tickets/:ticketId/escalate & POST /support/api/tickets/:ticketId/escalate
	 */
	static async escalateTicket(req, res, next) {
		const guestToken = extractGuestToken(req, req.params.ticketId);
		try {
			const updated = await SupportTicketService.escalateTicket(
				req.params.ticketId,
				{ reason: req.body?.reason },
				{ user: req.user || null, guestToken, actorMode: "customer", ipAddress: req.ip },
			);

			if (wantsJsonResponse(req)) {
				return ApiResponse.success(
					res,
					{ ticket: updated },
					`Ticket ${updated.ticketId} escalated for administrator review.`,
				);
			}

			req.flash("success", `Ticket ${updated.ticketId} escalated to Manzenia Administrators.`);
			return res.redirect(`/support/tickets/${updated.ticketId}`);
		} catch (err) {
			if (!wantsJsonResponse(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Reject any customer attempt to directly mark or resolve their own support ticket.
	 */
	static async resolveTicketForbidden(req, res) {
		const message = "Customers cannot resolve or close their own support tickets.";
		if (wantsJsonResponse(req)) {
			return ApiResponse.error(res, message, 403);
		}
		req.flash("error", message);
		return res.status(403).redirect(`/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
	}

	/**
	 * GET /support/api/booking-assistance/bookings & GET /api/v1/support/booking-assistance/bookings
	 * Return signed-in customer's own bookings with live cancellation eligibility and request history.
	 */
	static async getBookingAssistanceList(req, res) {
		const data = await SupportBookingService.getCustomerBookingsWithEligibility(req.user);
		return ApiResponse.success(res, data, "Booking support details retrieved.");
	}

	/**
	 * GET /support/api/booking-assistance/bookings/:bookingId & GET /api/v1/support/booking-assistance/bookings/:bookingId
	 */
	static async inspectBookingStatusApi(req, res) {
		const data = await SupportBookingService.inspectBookingStatus(req.params.bookingId, req.user);
		return ApiResponse.success(res, data, "Booking status and eligibility retrieved.");
	}

	/**
	 * POST /support/booking-assistance/cancel & POST /support/api/booking-assistance/cancel & /api/v1/...
	 * Execute confirmed eligible self-cancellation (or escalate ineligible cancellation cleanly).
	 */
	static async postCancelBookingAssistance(req, res, next) {
		const confirmed =
			req.body?.confirmed === true ||
			req.body?.confirmed === "true" ||
			req.body?.confirmed === "on" ||
			req.body?.confirmed === "1";

		try {
			const result = await SupportBookingService.executeCancellation(
				{
					bookingId: req.body?.bookingId,
					reason: req.body?.reason,
					confirmed,
					idempotencyKey: req.body?.idempotencyKey,
				},
				req.user,
				{
					ipAddress: req.ip,
					conversationId: req.session?.supportConversationId || null,
				},
			);

			if (wantsJsonResponse(req)) {
				const msg = result.requiresConfirmation
					? "Explicit confirmation required before cancelling booking."
					: result.escalatedToAdmin
						? `Automated cancellation is unavailable; admin review ticket ${result.ticket?.ticketId || ""} created.`
						: "Booking cancelled successfully via support assistance.";
				return ApiResponse.success(res, result, msg);
			}

			if (result.requiresConfirmation) {
				req.flash("error", "Please confirm cancellation explicitly before submitting.");
				return res.redirect("/support#booking-assistance");
			}
			if (result.escalatedToAdmin && result.ticket) {
				req.flash("success", `Escalation ticket ${result.ticket.ticketId} submitted for administrator cancellation review.`);
				return res.redirect(`/support/tickets/${result.ticket.ticketId}`);
			}
			req.flash("success", "Your booking has been cancelled and eligible refund processed cleanly.");
			return res.redirect("/bookings");
		} catch (err) {
			if (!wantsJsonResponse(req) && err && (err.statusCode === 400 || err.statusCode === 502)) {
				req.flash("error", err.message);
				return res.redirect("/support#booking-assistance");
			}
			return next(err);
		}
	}

	/**
	 * POST /support/booking-assistance/request & POST /support/api/booking-assistance/request & /api/v1/...
	 * Submit admin-reviewed reschedule, refund dispute, payment issue, or dispute request with linked ticket.
	 */
	static async postRequestBookingAssistance(req, res, next) {
		const body = req.body || {};
		const requestedDetails =
			body.requestedDetails && typeof body.requestedDetails === "object"
				? body.requestedDetails
				: {
						...(body.newCheckIn ? { newCheckIn: body.newCheckIn } : {}),
						...(body.newCheckOut ? { newCheckOut: body.newCheckOut } : {}),
						...(body.notes ? { notes: body.notes } : {}),
					};

		try {
			const result = await SupportBookingService.submitAdminAssistanceRequest(
				{
					bookingId: body.bookingId,
					requestType: body.requestType,
					reason: body.reason,
					idempotencyKey: body.idempotencyKey,
					...(Object.keys(requestedDetails).length > 0 ? { requestedDetails } : {}),
				},
				req.user,
				{
					ipAddress: req.ip,
					conversationId: req.session?.supportConversationId || null,
				},
			);

			if (wantsJsonResponse(req)) {
				return ApiResponse.created(
					res,
					result,
					`Booking ${body.requestType} request submitted with ticket ${result.ticket?.ticketId || ""}.`,
				);
			}

			req.flash(
				"success",
				`Booking assistance request submitted (Ticket ${result.ticket?.ticketId || ""}). Track administrator updates below.`,
			);
			return res.redirect(
				result.ticket ? `/support/tickets/${result.ticket.ticketId}` : "/support#booking-assistance",
			);
		} catch (err) {
			if (!wantsJsonResponse(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/support#booking-assistance");
			}
			return next(err);
		}
	}

	/**
	 * GET /support/api/notifications & GET /api/v1/support/notifications
	 * Signed-in customer's own support notification feed and unread count.
	 */
	static async listNotificationsApi(req, res) {
		const data = await SupportNotificationService.listCustomerNotifications(req.user, {
			limit: 20,
		});
		return ApiResponse.success(res, data, "Customer support notifications retrieved.");
	}

	/**
	 * POST /support/notifications/:id/read & POST /support/api/notifications/:id/read
	 */
	static async markNotificationRead(req, res) {
		const notification = await SupportNotificationService.markNotificationRead(
			req.params.id,
			req.user,
			{ expectedRole: "customer" },
		);
		if (wantsJsonResponse(req)) {
			return ApiResponse.success(res, { notification }, "Support notification marked as read.");
		}
		req.flash("success", "Notification marked as read.");
		return res.redirect("/support/tickets");
	}

	/**
	 * POST /support/notifications/read-all & POST /support/api/notifications/read-all
	 */
	static async markAllNotificationsRead(req, res) {
		const result = await SupportNotificationService.markAllNotificationsRead({
			role: "customer",
			user: req.user,
		});
		if (wantsJsonResponse(req)) {
			return ApiResponse.success(res, result, "All support notifications marked as read.");
		}
		req.flash("success", `${result.modifiedCount} notification(s) marked as read.`);
		return res.redirect("/support/tickets");
	}
}

module.exports = SupportController;

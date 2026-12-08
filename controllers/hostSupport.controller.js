const SupportTicketService = require("../services/supportTicket.service");
const SupportNotificationService = require("../services/supportNotification.service");
const ApiResponse = require("../utils/apiResponse");
const {
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_PRIORITIES,
} = require("../utils/supportHelpers");

function wantsJson(req) {
	if (req.originalUrl && req.originalUrl.startsWith("/api/")) {
		return true;
	}
	if (req.xhr) {
		return true;
	}
	const accept = String(req.headers.accept || "");
	return accept.includes("application/json") && !accept.includes("text/html");
}

function parseBoolCheckbox(raw) {
	if (Array.isArray(raw)) {
		return raw.some((v) => v === true || v === "true" || v === "on" || v === "1");
	}
	return raw === true || raw === "true" || raw === "on" || raw === "1";
}

class HostSupportController {
	/**
	 * Web UI: Host Support Ticket Queue (/host/support/tickets)
	 */
	static async renderHostTickets(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			status: String(req.query.status || "all").trim(),
			priority: String(req.query.priority || "all").trim(),
			escalatedOnly: req.query.escalated === "true",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: 15,
		};

		const [ticketResult, hostNotifications] = await Promise.all([
			SupportTicketService.listHostTickets(req.user, filters),
			SupportNotificationService.listHostNotifications(req.user, { limit: 10 }),
		]);

		return res.render("host/support-tickets.ejs", {
			ticketResult,
			hostNotifications,
			filters,
			ticketStatuses: SUPPORT_TICKET_STATUSES,
			ticketPriorities: SUPPORT_TICKET_PRIORITIES,
		});
	}

	/**
	 * API: List tickets assigned to verified properties owned by caller (/api/v1/host/support/tickets)
	 */
	static async apiListHostTickets(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			status: String(req.query.status || "all").trim(),
			priority: String(req.query.priority || "all").trim(),
			escalatedOnly: req.query.escalated === "true",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(40, Math.max(1, Number.parseInt(req.query.limit, 10) || 15)),
		};

		const result = await SupportTicketService.listHostTickets(req.user, filters);
		return ApiResponse.success(res, result, "Property host support tickets retrieved.");
	}

	/**
	 * Web UI: Single Host Ticket View (/host/support/tickets/:ticketId)
	 */
	static async renderHostTicketDetail(req, res) {
		const detail = await SupportTicketService.getHostTicketDetails(req.params.ticketId, req.user);
		return res.render("host/support-ticket-detail.ejs", {
			detail,
			ticketStatuses: ["open", "in_progress", "awaiting_customer", "resolved"],
		});
	}

	/**
	 * API: Single Host Ticket Details (/api/v1/host/support/tickets/:ticketId)
	 */
	static async apiGetHostTicket(req, res) {
		const detail = await SupportTicketService.getHostTicketDetails(req.params.ticketId, req.user);
		return ApiResponse.success(res, detail, "Property host support ticket retrieved.");
	}

	/**
	 * Web UI + API: Property Host reply or request additional information.
	 */
	static async replyHostTicket(req, res, next) {
		const requestAdditionalInfo = parseBoolCheckbox(req.body?.requestAdditionalInfo);
		try {
			const msg = await SupportTicketService.postHostReply(
				req.params.ticketId,
				{
					body: req.body?.body,
					requestAdditionalInfo,
					nextStatus: req.body?.nextStatus,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (wantsJson(req)) {
				return ApiResponse.created(
					res,
					{ message: msg },
					requestAdditionalInfo
						? "Additional information requested from customer."
						: "Host reply posted to ticket.",
				);
			}

			req.flash(
				"success",
				requestAdditionalInfo
					? "Information request sent to customer cleanly."
					: "Your response has been sent to the customer.",
			);
			return res.redirect(`/host/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
		} catch (err) {
			if (!wantsJson(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/host/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Property Host status update.
	 */
	static async updateHostTicketStatus(req, res, next) {
		try {
			const ticket = await SupportTicketService.updateHostTicketStatus(
				req.params.ticketId,
				{
					status: req.body?.status,
					note: req.body?.note,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (wantsJson(req)) {
				return ApiResponse.success(res, { ticket }, `Ticket status updated to '${ticket.status}'.`);
			}

			req.flash("success", `Ticket status updated to '${ticket.status}'.`);
			return res.redirect(`/host/support/tickets/${ticket.ticketId}`);
		} catch (err) {
			if (!wantsJson(req) && err && (err.statusCode === 400 || err.statusCode === 403)) {
				req.flash("error", err.message);
				return res.redirect(`/host/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Property Host normal resolution.
	 */
	static async resolveHostTicket(req, res, next) {
		try {
			const ticket = await SupportTicketService.resolveTicketByHost(
				req.params.ticketId,
				{
					resolutionNote: req.body?.resolutionNote || req.body?.note,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (wantsJson(req)) {
				return ApiResponse.success(
					res,
					{ ticket },
					`Ticket ${ticket.ticketId} marked as resolved by property host.`,
				);
			}

			req.flash("success", `Ticket ${ticket.ticketId} marked as resolved.`);
			return res.redirect(`/host/support/tickets/${ticket.ticketId}`);
		} catch (err) {
			if (!wantsJson(req) && err && (err.statusCode === 400 || err.statusCode === 403)) {
				req.flash("error", err.message);
				return res.redirect(`/host/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Property Host requests administrator escalation for unresolved/disputed tickets.
	 */
	static async escalateHostTicket(req, res, next) {
		try {
			const ticket = await SupportTicketService.escalateTicket(
				req.params.ticketId,
				{ reason: req.body?.reason },
				{ user: req.user, actorMode: "host", ipAddress: req.ip },
			);

			if (wantsJson(req)) {
				return ApiResponse.success(
					res,
					{ ticket },
					`Ticket ${ticket.ticketId} escalated to Manzenia Administrators.`,
				);
			}

			req.flash("success", `Ticket ${ticket.ticketId} escalated to Administrator review.`);
			return res.redirect(`/host/support/tickets/${ticket.ticketId}`);
		} catch (err) {
			if (!wantsJson(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/host/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Mark host support notification read.
	 */
	static async markHostNotificationRead(req, res) {
		const notification = await SupportNotificationService.markNotificationRead(
			req.params.id,
			req.user,
			{ expectedRole: "host" },
		);
		if (wantsJson(req)) {
			return ApiResponse.success(res, { notification }, "Host support notification marked as read.");
		}
		req.flash("success", "Notification marked as read.");
		return res.redirect("/host/support/tickets");
	}

	/**
	 * Web UI + API: Mark all host support notifications read.
	 */
	static async markAllHostNotificationsRead(req, res) {
		const result = await SupportNotificationService.markAllNotificationsRead({
			role: "host",
			user: req.user,
		});
		if (wantsJson(req)) {
			return ApiResponse.success(res, result, "All host support notifications marked as read.");
		}
		req.flash("success", `${result.modifiedCount} host notification(s) marked as read.`);
		return res.redirect("/host/support/tickets");
	}
}

module.exports = HostSupportController;

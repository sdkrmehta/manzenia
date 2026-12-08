const mongoose = require("mongoose");
const User = require("../models/user");
const SupportNotification = require("../models/supportNotification");
const SupportTicket = require("../models/supportTicket");
const SupportConversation = require("../models/supportConversation");
const SupportKnowledgeItem = require("../models/supportKnowledgeItem");
const SupportBookingRequest = require("../models/supportBookingRequest");
const SupportFoundationService = require("./supportFoundation.service");
const NotificationService = require("./notification.service");
const EmailService = require("./email.service");
const AppError = require("../utils/AppError");
const env = require("../config/env");

function buildAbsoluteSupportUrl(relativePath = "") {
	const cleanPath = typeof relativePath === "string" && relativePath.startsWith("/") ? relativePath : "/support";
	const base = String(env.APP_BASE_URL || "http://localhost:8080").replace(/\/+$/, "");
	return `${base}${cleanPath}`;
}

function resolveSkipReason(settings, recipientEmail, eventType, recipientRole, forceEmail = false) {
	if (env.SUPPORT_EMAIL_NOTIFICATIONS_ENABLED === false) {
		return "Support email notifications disabled via SUPPORT_EMAIL_NOTIFICATIONS_ENABLED.";
	}
	if (!settings || settings.emailNotificationsEnabled === false) {
		return "Support email alerts disabled in admin settings.";
	}
	if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
		return "Resend email credentials (RESEND_API_KEY / RESEND_FROM_EMAIL) not configured.";
	}
	if (!recipientEmail || !/^\S+@\S+\.\S+$/.test(recipientEmail)) {
		return "No valid recipient email address available.";
	}
	if (
		recipientRole === "admin" &&
		!forceEmail &&
		Array.isArray(settings.notifyOnEvents) &&
		!settings.notifyOnEvents.includes(eventType)
	) {
		return `Admin email alerts skipped for event '${eventType}' per notifyOnEvents settings.`;
	}
	return null;
}

class SupportNotificationService {
	/**
	 * Persist a SupportNotification record and safely dispatch Resend email alerts
	 * with retry-aware tracking (without throwing and breaking primary ticket/booking flows).
	 */
	static async dispatchNotification({
		recipientRole = "admin",
		recipientUser = null,
		recipientEmail = "",
		eventType,
		priority = "medium",
		title,
		message,
		link = "",
		ticket = null,
		metadata = {},
		emailDetails = {},
		forceEmail = false,
	} = {}) {
		const settings = await SupportFoundationService.getSettings();

		let resolvedEmail = String(recipientEmail || "").trim().toLowerCase();
		let resolvedRecipientName = String(emailDetails.recipientName || "").trim();

		if (recipientRole === "admin") {
			if (!resolvedEmail) {
				resolvedEmail = String(
					settings.adminNotificationEmail ||
						env.SUPPORT_ADMIN_NOTIFICATION_EMAIL ||
						env.SUPPORT_EMAIL ||
						"",
				)
					.trim()
					.toLowerCase();
			}
		} else if (!resolvedEmail && recipientUser && mongoose.Types.ObjectId.isValid(recipientUser)) {
			const account = await User.findById(recipientUser).select("email fullName username").lean();
			if (account) {
				if (account.email) {
					resolvedEmail = String(account.email).trim().toLowerCase();
				}
				if (!resolvedRecipientName) {
					resolvedRecipientName = account.fullName || account.username || "Customer";
				}
			}
		}

		const skipReason = resolveSkipReason(settings, resolvedEmail, eventType, recipientRole, forceEmail);

		const notification = await SupportNotification.create({
			recipientRole,
			recipientUser: recipientUser || null,
			recipientEmail: resolvedEmail,
			eventType,
			priority,
			title: String(title || "Manzenia Support Notification").slice(0, 200),
			message: String(message || "").slice(0, 1000),
			link: String(link || "").slice(0, 300),
			ticket: ticket || null,
			emailDelivery: {
				enabled: !skipReason,
				status: skipReason ? "skipped" : "pending",
				attempts: 0,
				lastError: skipReason ? skipReason.slice(0, 300) : "",
			},
			metadata: {
				...(metadata || {}),
				...(resolvedRecipientName ? { recipientName: resolvedRecipientName } : {}),
			},
		});

		if (!skipReason) {
			const mailMode =
				recipientRole === "admin"
					? "admin"
					: recipientRole === "host"
						? "host"
						: "customer";
			await this._executeEmailAttempt(notification, {
				mode: mailMode,
				recipientName:
					resolvedRecipientName ||
					emailDetails.recipientName ||
					emailDetails.actorName ||
					(recipientRole === "host" ? "Property Host" : "Customer"),
				ticketId: emailDetails.ticketId || metadata?.ticketId || "",
				subject: emailDetails.subject || "",
				category: emailDetails.category || metadata?.category || "general_enquiry",
				actorName: emailDetails.actorName || "Customer",
				status: emailDetails.status || metadata?.status || "",
			});
		}

		// Also mirror a dashboard notification bell alert in main Notification center for hosts
		if (recipientRole === "host" && recipientUser && mongoose.Types.ObjectId.isValid(recipientUser)) {
			await NotificationService.createNotification({
				recipient: recipientUser,
				sender: null,
				type: "support_ticket",
				title: String(title || "Property Support Ticket Alert").slice(0, 140),
				message: String(message || "").slice(0, 400),
				link: String(link || "/host/support/tickets"),
				metadata: {
					...(metadata || {}),
					eventType,
					priority,
					supportNotificationId: String(notification._id),
				},
			}).catch(() => {});
		}

		return await SupportNotification.findById(notification._id).lean();
	}

	/**
	 * Execute outbound Resend delivery attempt for a notification and update delivery state cleanly.
	 */
	static async _executeEmailAttempt(notificationDoc, details = {}) {
		notificationDoc.emailDelivery.status = "sending";
		notificationDoc.emailDelivery.lastAttemptAt = new Date();
		await notificationDoc.save();

		const mode =
			details.mode ||
			(notificationDoc.recipientRole === "admin"
				? "admin"
				: notificationDoc.recipientRole === "host"
					? "host"
					: "customer");
		const actionUrl = notificationDoc.link ? buildAbsoluteSupportUrl(notificationDoc.link) : "";

		try {
			const res = await EmailService.sendSupportNotificationEmail({
				to: notificationDoc.recipientEmail,
				mode,
				eventType: notificationDoc.eventType,
				priority: notificationDoc.priority,
				ticketId: details.ticketId || notificationDoc.metadata?.ticketId || "",
				title: notificationDoc.title,
				summary: notificationDoc.message,
				message: notificationDoc.message,
				category: details.category || notificationDoc.metadata?.category || "general_enquiry",
				actorName: details.actorName || notificationDoc.metadata?.actorName || "Customer",
				recipientName: details.recipientName || notificationDoc.metadata?.recipientName || "Customer",
				status: details.status || notificationDoc.metadata?.status || "",
				actionUrl,
			});

			notificationDoc.emailDelivery.enabled = true;
			notificationDoc.emailDelivery.status = "sent";
			notificationDoc.emailDelivery.attempts =
				(notificationDoc.emailDelivery.attempts || 0) + (res.attempts || 1);
			notificationDoc.emailDelivery.messageId = res.id || null;
			notificationDoc.emailDelivery.sentAt = new Date();
			notificationDoc.emailDelivery.lastError = "";
			await notificationDoc.save();
			return notificationDoc;
		} catch (err) {
			const attemptsUsed = Number(err?.attempts) || 1;
			notificationDoc.emailDelivery.attempts =
				(notificationDoc.emailDelivery.attempts || 0) + attemptsUsed;
			notificationDoc.emailDelivery.status = err?.statusCode === 503 ? "skipped" : "failed";
			notificationDoc.emailDelivery.lastError = String(
				err?.message || "Email delivery failed",
			).slice(0, 300);
			await notificationDoc.save();
			return notificationDoc;
		}
	}

	/**
	 * Retry sending email for a failed/skipped/pending notification from the Admin Alerts Console.
	 */
	static async retryNotificationEmail(notificationId, adminUser, { ipAddress = "" } = {}) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to retry email alerts");
		}
		if (!mongoose.Types.ObjectId.isValid(notificationId)) {
			throw AppError.notFound("Invalid notification ID");
		}

		const notif = await SupportNotification.findById(notificationId);
		if (!notif) {
			throw AppError.notFound("Support notification not found");
		}
		if (notif.emailDelivery?.status === "sent") {
			throw AppError.badRequest("This notification email was already delivered successfully");
		}

		const settings = await SupportFoundationService.getSettings();
		let targetEmail = notif.recipientEmail;
		if (!targetEmail && notif.recipientRole === "admin") {
			targetEmail = String(
				settings.adminNotificationEmail ||
					env.SUPPORT_ADMIN_NOTIFICATION_EMAIL ||
					env.SUPPORT_EMAIL ||
					"",
			)
				.trim()
				.toLowerCase();
			notif.recipientEmail = targetEmail;
		} else if (!targetEmail && notif.recipientUser) {
			const acct = await User.findById(notif.recipientUser).select("email").lean();
			if (acct && acct.email) {
				targetEmail = String(acct.email).trim().toLowerCase();
				notif.recipientEmail = targetEmail;
			}
		}

		if (!targetEmail || !/^\S+@\S+\.\S+$/.test(targetEmail)) {
			throw AppError.badRequest("Cannot retry: notification lacks a valid recipient email address");
		}
		if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
			throw AppError.badRequest("Resend API credentials are not configured");
		}

		await this._executeEmailAttempt(notif, {
			mode:
				notif.recipientRole === "admin"
					? "admin"
					: notif.recipientRole === "host"
						? "host"
						: "customer",
		});

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: "notification.email_retried",
			targetType: "notification",
			targetId: String(notif._id),
			metadata: {
				status: notif.emailDelivery.status,
				attempts: notif.emailDelivery.attempts,
				messageId: notif.emailDelivery.messageId,
			},
			ipAddress,
		});

		return await SupportNotification.findById(notif._id)
			.populate("ticket", "ticketId status priority")
			.lean();
	}

	/**
	 * Admin: list dashboard notifications & email delivery history with unread/failure KPIs.
	 */
	static async listAdminNotifications({ filter = "all", page = 1, limit = 25 } = {}) {
		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 25));
		const skip = (parsedPage - 1) * parsedLimit;

		const query = { recipientRole: "admin" };
		if (filter === "unread") {
			query.isRead = false;
		} else if (filter === "failed_emails") {
			query["emailDelivery.status"] = "failed";
		} else if (filter === "sent_emails") {
			query["emailDelivery.status"] = "sent";
		}

		const [
			notifications,
			total,
			totalAll,
			unreadCount,
			urgentUnread,
			emailSent,
			emailFailed,
			emailSkipped,
		] = await Promise.all([
			SupportNotification.find(query)
				.sort({ createdAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("ticket", "ticketId status priority")
				.lean(),
			SupportNotification.countDocuments(query),
			SupportNotification.countDocuments({ recipientRole: "admin" }),
			SupportNotification.countDocuments({ recipientRole: "admin", isRead: false }),
			SupportNotification.countDocuments({
				recipientRole: "admin",
				isRead: false,
				priority: { $in: ["urgent", "high"] },
			}),
			SupportNotification.countDocuments({ "emailDelivery.status": "sent" }),
			SupportNotification.countDocuments({ "emailDelivery.status": "failed" }),
			SupportNotification.countDocuments({ "emailDelivery.status": "skipped" }),
		]);

		return {
			notifications,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			stats: {
				total: totalAll,
				unread: unreadCount,
				urgentUnread,
				emailSent,
				emailFailed,
				emailSkipped,
			},
		};
	}

	/**
	 * Customer: list notifications strictly scoped to the signed-in customer account.
	 */
	static async listCustomerNotifications(user, { limit = 12 } = {}) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			return { notifications: [], unreadCount: 0 };
		}
		const [notifications, unreadCount] = await Promise.all([
			SupportNotification.find({
				recipientRole: "customer",
				recipientUser: user._id,
			})
				.sort({ createdAt: -1 })
				.limit(limit)
				.populate("ticket", "ticketId status priority")
				.lean(),
			SupportNotification.countDocuments({
				recipientRole: "customer",
				recipientUser: user._id,
				isRead: false,
			}),
		]);
		return { notifications, unreadCount };
	}

	/**
	 * Property Host: list notifications strictly scoped to the verified host account.
	 */
	static async listHostNotifications(user, { limit = 12 } = {}) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			return { notifications: [], unreadCount: 0 };
		}
		const [notifications, unreadCount] = await Promise.all([
			SupportNotification.find({
				recipientRole: "host",
				recipientUser: user._id,
			})
				.sort({ createdAt: -1 })
				.limit(limit)
				.populate("ticket", "ticketId status priority escalated")
				.lean(),
			SupportNotification.countDocuments({
				recipientRole: "host",
				recipientUser: user._id,
				isRead: false,
			}),
		]);
		return { notifications, unreadCount };
	}

	/**
	 * Mark a single notification as read with strict admin/host/customer ownership check.
	 */
	static async markNotificationRead(notificationId, user, { expectedRole = "" } = {}) {
		if (!user || !user._id) {
			throw AppError.unauthorized("Authentication required");
		}
		if (!mongoose.Types.ObjectId.isValid(notificationId)) {
			throw AppError.notFound("Invalid notification ID");
		}

		const notif = await SupportNotification.findById(notificationId);
		if (!notif) {
			throw AppError.notFound("Notification not found");
		}

		if (expectedRole && notif.recipientRole !== expectedRole) {
			throw AppError.forbidden("You are not authorized to update this notification");
		}

		const isAdminAction = user.role === "admin" && notif.recipientRole === "admin";
		const isHostOwner =
			notif.recipientRole === "host" &&
			notif.recipientUser &&
			String(notif.recipientUser) === String(user._id);
		const isCustomerOwner =
			notif.recipientRole === "customer" &&
			notif.recipientUser &&
			String(notif.recipientUser) === String(user._id);

		if (!isAdminAction && !isHostOwner && !isCustomerOwner) {
			throw AppError.forbidden("You are not authorized to update this notification");
		}

		if (!notif.isRead) {
			notif.isRead = true;
			notif.readAt = new Date();
			await notif.save();
		}
		return notif.toObject();
	}

	/**
	 * Mark all notifications read for admin feed, a specific host, or a specific customer.
	 */
	static async markAllNotificationsRead({ role = "admin", user = null } = {}) {
		if (!user || !user._id) {
			throw AppError.unauthorized("Authentication required");
		}
		if (role === "admin" && user.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required");
		}
		const filter =
			role === "admin"
				? { recipientRole: "admin", isRead: false }
				: role === "host"
					? { recipientRole: "host", recipientUser: user._id, isRead: false }
					: { recipientRole: "customer", recipientUser: user._id, isRead: false };

		const result = await SupportNotification.updateMany(filter, {
			$set: { isRead: true, readAt: new Date() },
		});
		return { modifiedCount: result.modifiedCount || 0 };
	}

	/**
	 * Admin: aggregate chatbot usage, unresolved questions, ticket turnaround, KB & email delivery analytics.
	 */
	static async getSupportAnalytics({ days = 30 } = {}) {
		const windowDays = Math.min(365, Math.max(1, Number.parseInt(days, 10) || 30));
		const sinceDate = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);

		const [
			convStats,
			languageBreakdown,
			assistantSourceBreakdown,
			topIntents,
			unresolvedConversations,
			ticketCategoryBreakdown,
			ticketPriorityBreakdown,
			ticketTotals,
			knowledgeTotals,
			bookingRequestBreakdown,
			emailHealthBreakdown,
		] = await Promise.all([
			SupportConversation.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{
					$group: {
						_id: null,
						totalConversations: { $sum: 1 },
						escalatedConversations: {
							$sum: {
								$cond: [
									{ $or: [{ $eq: ["$status", "escalated"] }, { $eq: ["$unresolvedFlag", true] }] },
									1,
									0,
								],
							},
						},
						totalTurns: { $sum: { $size: { $ifNull: ["$messages", []] } } },
					},
				},
			]),
			SupportConversation.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $group: { _id: "$preferredLanguage", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
			]),
			SupportConversation.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $unwind: "$messages" },
				{ $match: { "messages.role": "assistant" } },
				{ $group: { _id: "$messages.source", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
			]),
			SupportConversation.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $unwind: "$messages" },
				{ $match: { "messages.role": "assistant", "messages.intent": { $ne: "" } } },
				{ $group: { _id: "$messages.intent", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
				{ $limit: 10 },
			]),
			SupportConversation.find({
				createdAt: { $gte: sinceDate },
				$or: [{ unresolvedFlag: true }, { status: "escalated" }],
			})
				.sort({ lastActivityAt: -1 })
				.limit(15)
				.populate("linkedTicket", "ticketId status priority")
				.lean(),
			SupportTicket.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $group: { _id: "$category", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
			]),
			SupportTicket.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $group: { _id: "$priority", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
			]),
			SupportTicket.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{
					$group: {
						_id: null,
						totalTickets: { $sum: 1 },
						escalatedTickets: { $sum: { $cond: ["$escalated", 1, 0] } },
						resolvedTickets: {
							$sum: { $cond: [{ $in: ["$status", ["resolved", "closed"]] }, 1, 0] },
						},
						reopenedTickets: { $sum: { $cond: [{ $gt: ["$reopenCount", 0] }, 1, 0] } },
						avgFirstResponseMs: {
							$avg: {
								$cond: [
									{ $ne: ["$lastAdminReplyAt", null] },
									{ $subtract: ["$lastAdminReplyAt", "$createdAt"] },
									null,
								],
							},
						},
					},
				},
			]),
			SupportKnowledgeItem.aggregate([
				{
					$group: {
						_id: null,
						totalEntries: { $sum: 1 },
						publishedEntries: { $sum: { $cond: ["$isPublished", 1, 0] } },
						officialPolicies: { $sum: { $cond: ["$isOfficialPolicy", 1, 0] } },
						totalHelpful: { $sum: "$helpfulCount" },
					},
				},
			]),
			SupportBookingRequest.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $group: { _id: "$requestType", count: { $sum: 1 } } },
				{ $sort: { count: -1 } },
			]),
			SupportNotification.aggregate([
				{ $match: { createdAt: { $gte: sinceDate } } },
				{ $group: { _id: "$emailDelivery.status", count: { $sum: 1 } } },
			]),
		]);

		const convRow = convStats[0] || {
			totalConversations: 0,
			escalatedConversations: 0,
			totalTurns: 0,
		};
		const ticketRow = ticketTotals[0] || {
			totalTickets: 0,
			escalatedTickets: 0,
			resolvedTickets: 0,
			reopenedTickets: 0,
			avgFirstResponseMs: null,
		};
		const kbRow = knowledgeTotals[0] || {
			totalEntries: 0,
			publishedEntries: 0,
			officialPolicies: 0,
			totalHelpful: 0,
		};

		const assistantTotal = assistantSourceBreakdown.reduce((acc, row) => acc + row.count, 0);
		const fallbackCount = assistantSourceBreakdown
			.filter((row) => row._id === "kb_fallback" || row._id === "system")
			.reduce((acc, row) => acc + row.count, 0);

		// Extract scrubbed last user question from each unresolved/escalated conversation
		const unresolvedQuestions = unresolvedConversations.map((c) => {
			const userMsgs = Array.isArray(c.messages)
				? c.messages.filter((m) => m.role === "user")
				: [];
			const lastUserMsg = userMsgs.length ? userMsgs[userMsgs.length - 1] : null;
			const lastAssistantMsg = Array.isArray(c.messages)
				? [...c.messages].reverse().find((m) => m.role === "assistant")
				: null;
			return {
				conversationId: String(c._id),
				language: c.preferredLanguage || "en",
				status: c.status,
				question: lastUserMsg ? String(lastUserMsg.text || "").slice(0, 260) : "(No text captured)",
				intent: (lastAssistantMsg && lastAssistantMsg.intent) || (lastUserMsg && lastUserMsg.intent) || "unknown",
				linkedTicket: c.linkedTicket || null,
				lastActivityAt: c.lastActivityAt || c.updatedAt,
			};
		});

		const emailHealth = { sent: 0, failed: 0, pending: 0, skipped: 0 };
		for (const row of emailHealthBreakdown) {
			if (row._id && Object.prototype.hasOwnProperty.call(emailHealth, row._id)) {
				emailHealth[row._id] = row.count;
			}
		}

		return {
			windowDays,
			conversations: {
				total: convRow.totalConversations,
				escalated: convRow.escalatedConversations,
				totalTurns: convRow.totalTurns,
				assistantResponses: assistantTotal,
				fallbackResponses: fallbackCount,
				fallbackRatePercent:
					assistantTotal > 0 ? Math.round((fallbackCount / assistantTotal) * 100) : 0,
				escalationRatePercent:
					convRow.totalConversations > 0
						? Math.round((convRow.escalatedConversations / convRow.totalConversations) * 100)
						: 0,
				byLanguage: languageBreakdown.map((r) => ({ language: r._id || "en", count: r.count })),
				bySource: assistantSourceBreakdown.map((r) => ({ source: r._id || "unknown", count: r.count })),
				topIntents: topIntents.map((r) => ({ intent: r._id || "unknown", count: r.count })),
			},
			unresolvedQuestions,
			tickets: {
				total: ticketRow.totalTickets,
				escalated: ticketRow.escalatedTickets,
				resolved: ticketRow.resolvedTickets,
				reopened: ticketRow.reopenedTickets,
				avgFirstResponseMinutes:
					ticketRow.avgFirstResponseMs !== null && ticketRow.avgFirstResponseMs !== undefined
						? Math.max(0, Math.round(ticketRow.avgFirstResponseMs / 60000))
						: null,
				byCategory: ticketCategoryBreakdown.map((r) => ({ category: r._id || "other", count: r.count })),
				byPriority: ticketPriorityBreakdown.map((r) => ({ priority: r._id || "medium", count: r.count })),
			},
			knowledge: kbRow,
			bookingRequestsByType: bookingRequestBreakdown.map((r) => ({
				requestType: r._id || "other",
				count: r.count,
			})),
			emailHealth,
		};
	}
}

module.exports = SupportNotificationService;

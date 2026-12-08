const SupportKnowledgeService = require("../services/supportKnowledge.service");
const SupportFoundationService = require("../services/supportFoundation.service");
const SupportTicketService = require("../services/supportTicket.service");
const SupportBookingService = require("../services/supportBooking.service");
const SupportNotificationService = require("../services/supportNotification.service");
const ApiResponse = require("../utils/apiResponse");
const {
	SUPPORT_KB_TYPES,
	SUPPORT_KB_CATEGORIES,
	SUPPORT_LANGUAGES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_RESOLUTION_MODES,
	SUPPORT_INTERVENTION_REASONS,
	SUPPORT_INTERVENTION_ACTIONS,
	SUPPORT_BOOKING_REQUEST_TYPES,
	SUPPORT_BOOKING_REQUEST_STATUSES,
	SUPPORT_NOTIFICATION_EVENTS,
} = require("../utils/supportHelpers");

/**
 * Determine whether the incoming request expects a JSON API response.
 */
function isApiRequest(req) {
	if (req.originalUrl && req.originalUrl.startsWith("/api/")) {
		return true;
	}
	if (req.xhr) {
		return true;
	}
	const accept = String(req.headers.accept || "");
	return accept.includes("application/json") && !accept.includes("text/html");
}

/**
 * Parse checkbox inputs submitted from HTML forms (including hidden false + checkbox true pairs)
 * without altering omitted fields on partial JSON PATCH requests.
 */
function parseCheckboxValue(raw) {
	if (raw === undefined) {
		return undefined;
	}
	if (Array.isArray(raw)) {
		return raw.some((entry) => entry === true || entry === "true" || entry === "on" || entry === "1");
	}
	return raw === true || raw === "true" || raw === "on" || raw === "1";
}

/**
 * Normalize single-value or multi-value checkbox arrays from Express urlencoded forms.
 */
function normalizeCheckboxArray(raw, { formSubmitted = false } = {}) {
	if (raw === undefined) {
		return formSubmitted ? [] : undefined;
	}
	if (Array.isArray(raw)) {
		return raw.map((item) => String(item).trim()).filter(Boolean);
	}
	const trimmed = String(raw).trim();
	return trimmed ? [trimmed] : [];
}

/**
 * Build a sanitized knowledge payload from HTML form or JSON body.
 */
function buildKnowledgePayload(body = {}) {
	const payload = {};
	const directFields = ["slug", "type", "category", "title", "summary", "content", "policySourceUrl", "displayOrder"];

	for (const field of directFields) {
		if (body[field] !== undefined) {
			payload[field] = body[field];
		}
	}

	if (body.keywords !== undefined) {
		payload.keywords = body.keywords;
	}

	const isPublished = parseCheckboxValue(body.isPublished);
	if (isPublished !== undefined) {
		payload.isPublished = isPublished;
	}

	const isOfficialPolicy = parseCheckboxValue(body.isOfficialPolicy);
	if (isOfficialPolicy !== undefined) {
		payload.isOfficialPolicy = isOfficialPolicy;
	}

	if (body.translations !== undefined) {
		payload.translations = body.translations;
	}

	for (const langField of ["hiTitle", "hiSummary", "hiContent", "hiKeywords"]) {
		if (body[langField] !== undefined) {
			payload[langField] = body[langField];
		}
	}

	return payload;
}

/**
 * Build a sanitized SupportSettings update payload from HTML form or JSON body.
 */
function buildSettingsPayload(body = {}) {
	const formSubmitted = body._settingsForm === "1";
	const payload = {};

	const chatbotEnabled = parseCheckboxValue(body.chatbotEnabled);
	if (chatbotEnabled !== undefined) {
		payload.chatbotEnabled = chatbotEnabled;
	}

	const autoEscalateUrgent = parseCheckboxValue(body.autoEscalateUrgent);
	if (autoEscalateUrgent !== undefined) {
		payload.autoEscalateUrgent = autoEscalateUrgent;
	}

	const autoEscalateOnHostTimeout = parseCheckboxValue(body.autoEscalateOnHostTimeout);
	if (autoEscalateOnHostTimeout !== undefined) {
		payload.autoEscalateOnHostTimeout = autoEscalateOnHostTimeout;
	}

	const emailNotificationsEnabled = parseCheckboxValue(body.emailNotificationsEnabled);
	if (emailNotificationsEnabled !== undefined) {
		payload.emailNotificationsEnabled = emailNotificationsEnabled;
	}

	for (const textField of ["availabilityMessage", "availabilityMessageHi", "adminNotificationEmail"]) {
		if (body[textField] !== undefined) {
			payload[textField] = body[textField];
		}
	}

	if (body.escalationConfidenceThreshold !== undefined && body.escalationConfidenceThreshold !== "") {
		payload.escalationConfidenceThreshold = Number(body.escalationConfidenceThreshold);
	}

	if (body.hostResponseSlaHours !== undefined && body.hostResponseSlaHours !== "") {
		payload.hostResponseSlaHours = Number(body.hostResponseSlaHours);
	}

	if (body.dailyChatRequestCap !== undefined && body.dailyChatRequestCap !== "") {
		payload.dailyChatRequestCap = Number(body.dailyChatRequestCap);
	}

	const enabledCategories = normalizeCheckboxArray(body.enabledCategories, { formSubmitted });
	if (enabledCategories !== undefined) {
		payload.enabledCategories = enabledCategories;
	}

	const notifyOnEvents = normalizeCheckboxArray(body.notifyOnEvents, { formSubmitted });
	if (notifyOnEvents !== undefined) {
		payload.notifyOnEvents = notifyOnEvents;
	}

	return payload;
}

function getMetadataOptions() {
	return {
		types: SUPPORT_KB_TYPES,
		categories: SUPPORT_KB_CATEGORIES,
		languages: SUPPORT_LANGUAGES,
		ticketCategories: SUPPORT_TICKET_CATEGORIES,
		ticketPriorities: SUPPORT_TICKET_PRIORITIES,
		ticketStatuses: SUPPORT_TICKET_STATUSES,
		resolutionModes: SUPPORT_TICKET_RESOLUTION_MODES,
		interventionReasons: SUPPORT_INTERVENTION_REASONS,
		interventionActions: SUPPORT_INTERVENTION_ACTIONS,
		bookingRequestTypes: SUPPORT_BOOKING_REQUEST_TYPES,
		bookingRequestStatuses: SUPPORT_BOOKING_REQUEST_STATUSES,
		notificationEvents: SUPPORT_NOTIFICATION_EVENTS,
	};
}

class SupportAdminController {
	/**
	 * Web UI: Admin Knowledge Base & FAQ management dashboard.
	 */
	static async renderKnowledgeList(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			type: String(req.query.type || "all").trim(),
			category: String(req.query.category || "all").trim(),
			status: String(req.query.status || "all").trim(),
			language: SUPPORT_LANGUAGES.includes(req.query.language) ? req.query.language : "en",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: 20,
		};

		const [result, supportSettings] = await Promise.all([
			SupportKnowledgeService.listKnowledgeAdmin(filters),
			SupportFoundationService.getSettings(),
		]);

		return res.render("admin/support/knowledge.ejs", {
			knowledgeResult: result,
			filters,
			supportSettings,
			options: getMetadataOptions(),
		});
	}

	/**
	 * Web UI: Render create form for a new FAQ, article, policy, or troubleshooting entry.
	 */
	static async renderNewKnowledgeForm(req, res) {
		return res.render("admin/support/knowledge-form.ejs", {
			mode: "create",
			item: {
				type: SUPPORT_KB_TYPES.includes(req.query.type) ? req.query.type : "faq",
				category: SUPPORT_KB_CATEGORIES.includes(req.query.category) ? req.query.category : "general",
				title: "",
				summary: "",
				content: "",
				keywords: [],
				slug: "",
				policySourceUrl: "",
				isOfficialPolicy: false,
				isPublished: true,
				displayOrder: 100,
				translations: { hi: { title: "", summary: "", content: "", keywords: [] } },
			},
			options: getMetadataOptions(),
		});
	}

	/**
	 * Web UI: Render edit form for an existing knowledge item.
	 */
	static async renderEditKnowledgeForm(req, res) {
		const item = await SupportKnowledgeService.getKnowledgeItem(req.params.id, {
			includeUnpublished: true,
			language: "en",
		});

		return res.render("admin/support/knowledge-form.ejs", {
			mode: "edit",
			item,
			options: getMetadataOptions(),
		});
	}

	/**
	 * Web UI: Live bilingual preview of a knowledge item (published or draft).
	 */
	static async renderKnowledgePreview(req, res) {
		const [itemEn, itemHi, supportSettings] = await Promise.all([
			SupportKnowledgeService.getKnowledgeItem(req.params.id, { includeUnpublished: true, language: "en" }),
			SupportKnowledgeService.getKnowledgeItem(req.params.id, { includeUnpublished: true, language: "hi" }),
			SupportFoundationService.getSettings(),
		]);

		const previewLang = SUPPORT_LANGUAGES.includes(req.query.lang) ? req.query.lang : "en";

		return res.render("admin/support/knowledge-preview.ejs", {
			itemEn,
			itemHi,
			previewLang,
			supportSettings,
			options: getMetadataOptions(),
		});
	}

	/**
	 * Web UI + API: Create a knowledge item.
	 */
	static async createKnowledge(req, res, next) {
		const payload = buildKnowledgePayload(req.body);
		try {
			const created = await SupportKnowledgeService.createKnowledgeItem(payload, req.user, {
				ipAddress: req.ip,
			});

			if (isApiRequest(req)) {
				return ApiResponse.created(res, { item: created }, "Knowledge item created successfully.");
			}

			req.flash("success", `Knowledge entry "${created.title}" created successfully.`);
			return res.redirect(`/admin/support/knowledge/${created._id}/preview`);
		} catch (err) {
			if (!isApiRequest(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/admin/support/knowledge/new");
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Update an existing knowledge item.
	 */
	static async updateKnowledge(req, res, next) {
		const payload = buildKnowledgePayload(req.body);
		try {
			const updated = await SupportKnowledgeService.updateKnowledgeItem(req.params.id, payload, req.user, {
				ipAddress: req.ip,
			});

			if (isApiRequest(req)) {
				return ApiResponse.success(res, { item: updated }, "Knowledge item updated successfully.");
			}

			req.flash("success", `Knowledge entry "${updated.title}" updated successfully.`);
			return res.redirect(`/admin/support/knowledge/${updated._id}/preview`);
		} catch (err) {
			if (!isApiRequest(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect(`/admin/support/knowledge/${req.params.id}/edit`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Toggle publish / unpublish state of a knowledge item.
	 */
	static async toggleKnowledgePublish(req, res) {
		const updated = await SupportKnowledgeService.toggleKnowledgePublish(req.params.id, req.user, {
			ipAddress: req.ip,
		});

		const statusWord = updated.isPublished ? "published" : "unpublished (draft)";
		if (isApiRequest(req)) {
			return ApiResponse.success(res, { item: updated }, `Knowledge item ${statusWord}.`);
		}

		req.flash("success", `"${updated.title}" is now ${statusWord}.`);
		return res.redirect("/admin/support/knowledge");
	}

	/**
	 * Web UI + API: Delete a knowledge item.
	 */
	static async deleteKnowledge(req, res) {
		const result = await SupportKnowledgeService.deleteKnowledgeItem(req.params.id, req.user, {
			ipAddress: req.ip,
		});

		if (isApiRequest(req)) {
			return ApiResponse.success(res, result, "Knowledge item deleted successfully.");
		}

		req.flash("success", `Knowledge entry "${result.title}" deleted.`);
		return res.redirect("/admin/support/knowledge");
	}

	/**
	 * Web UI + API: Restore any missing verified Manzenia default FAQs & policies without overwriting existing edits.
	 */
	static async restoreDefaultKnowledge(req, res) {
		const result = await SupportKnowledgeService.restoreMissingDefaults(req.user, {
			ipAddress: req.ip,
		});

		const message =
			result.inserted > 0
				? `Restored ${result.inserted} missing verified default knowledge entr${result.inserted === 1 ? "y" : "ies"}.`
				: "All verified default knowledge entries are already present.";

		if (isApiRequest(req)) {
			return ApiResponse.success(res, result, message);
		}

		req.flash("success", message);
		return res.redirect("/admin/support/knowledge");
	}

	/**
	 * API: List/search knowledge base entries (including drafts) for admin management.
	 */
	static async apiListKnowledge(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			type: String(req.query.type || "all").trim(),
			category: String(req.query.category || "all").trim(),
			status: String(req.query.status || "all").trim(),
			language: SUPPORT_LANGUAGES.includes(req.query.language) ? req.query.language : "en",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20)),
		};

		const result = await SupportKnowledgeService.listKnowledgeAdmin(filters);
		return ApiResponse.success(res, result, "Knowledge base entries retrieved.");
	}

	/**
	 * API: Search knowledge base using runtime search service (tests live retrieval & localization).
	 */
	static async apiSearchKnowledge(req, res) {
		const result = await SupportKnowledgeService.searchKnowledge({
			query: String(req.query.q || req.query.search || "").trim(),
			type: String(req.query.type || "all").trim(),
			category: String(req.query.category || "all").trim(),
			language: SUPPORT_LANGUAGES.includes(req.query.language) ? req.query.language : "en",
			publishedOnly: req.query.includeUnpublished === "true" ? false : true,
			limit: Math.min(20, Math.max(1, Number.parseInt(req.query.limit, 10) || 6)),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
		});
		return ApiResponse.success(res, result, "Knowledge search completed.");
	}

	/**
	 * API: Get a single knowledge item (including full translations) for editing/previewing.
	 */
	static async apiGetKnowledgeItem(req, res) {
		const language = SUPPORT_LANGUAGES.includes(req.query.language) ? req.query.language : "en";
		const item = await SupportKnowledgeService.getKnowledgeItem(req.params.id, {
			includeUnpublished: true,
			language,
		});
		return ApiResponse.success(res, { item }, "Knowledge item retrieved.");
	}

	/**
	 * Web UI: Render Customer Support & Chatbot Availability Settings page.
	 */
	static async renderSettings(req, res) {
		const supportSettings = await SupportFoundationService.getSettings();
		return res.render("admin/support/settings.ejs", {
			supportSettings,
			options: getMetadataOptions(),
		});
	}

	/**
	 * API: Retrieve current SupportSettings document.
	 */
	static async apiGetSettings(req, res) {
		const settings = await SupportFoundationService.getSettings();
		return ApiResponse.success(res, { settings }, "Support settings retrieved.");
	}

	/**
	 * Web UI + API: Update chatbot enable/disable state, availability banners, categories, and escalation thresholds.
	 */
	static async updateSettings(req, res, next) {
		const payload = buildSettingsPayload(req.body);
		try {
			const updated = await SupportFoundationService.updateSettings(payload, req.user, {
				ipAddress: req.ip,
			});

			if (isApiRequest(req)) {
				return ApiResponse.success(res, { settings: updated }, "Customer support settings updated.");
			}

			req.flash(
				"success",
				`Support settings saved. AI Chatbot is currently ${updated.chatbotEnabled ? "ENABLED" : "DISABLED"}.`
			);
			return res.redirect("/admin/support/settings");
		} catch (err) {
			if (!isApiRequest(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/admin/support/settings");
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: 1-click toggle for chatbot availability.
	 */
	static async toggleChatbotEnabled(req, res) {
		const current = await SupportFoundationService.getSettings();
		const updated = await SupportFoundationService.updateSettings(
			{ chatbotEnabled: !current.chatbotEnabled },
			req.user,
			{ ipAddress: req.ip }
		);

		const stateLabel = updated.chatbotEnabled ? "enabled" : "disabled";
		if (isApiRequest(req)) {
			return ApiResponse.success(res, { settings: updated }, `Customer support chatbot ${stateLabel}.`);
		}

		req.flash("success", `Customer support chatbot is now ${stateLabel}.`);
		const returnTo = req.body.returnTo === "settings" ? "/admin/support/settings" : "/admin/support/knowledge";
		return res.redirect(returnTo);
	}

	/**
	 * Web UI: Admin Ticket Queue & Search Console (/admin/support/tickets).
	 */
	static async renderTicketList(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			status: String(req.query.status || "all").trim(),
			priority: String(req.query.priority || "all").trim(),
			category: String(req.query.category || "all").trim(),
			assigned: String(req.query.assigned || "all").trim(),
			resolutionMode: String(req.query.resolutionMode || "all").trim(),
			escalatedOnly: req.query.escalated === "true",
			slaOverdueOnly: req.query.slaOverdue === "true",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: 20,
		};
		const ticketResult = await SupportTicketService.listAdminTickets(filters);
		return res.render("admin/support/tickets.ejs", {
			ticketResult,
			filters,
			options: getMetadataOptions(),
		});
	}

	/**
	 * Web UI: Admin Single Ticket Detail, Reply & Internal Notes (/admin/support/tickets/:ticketId).
	 */
	static async renderTicketDetail(req, res) {
		const [detail, adminQueueMeta] = await Promise.all([
			SupportTicketService.getTicketDetails(req.params.ticketId, { user: req.user }),
			SupportTicketService.listAdminTickets({ limit: 1 }),
		]);
		return res.render("admin/support/ticket-detail.ejs", {
			detail,
			admins: adminQueueMeta.admins || [],
			hosts: adminQueueMeta.hosts || [],
			options: getMetadataOptions(),
		});
	}

	/**
	 * API: Admin ticket queue listing.
	 */
	static async apiListTickets(req, res) {
		const filters = {
			search: String(req.query.search || "").trim(),
			status: String(req.query.status || "all").trim(),
			priority: String(req.query.priority || "all").trim(),
			category: String(req.query.category || "all").trim(),
			assigned: String(req.query.assigned || "all").trim(),
			resolutionMode: String(req.query.resolutionMode || "all").trim(),
			escalatedOnly: req.query.escalated === "true",
			slaOverdueOnly: req.query.slaOverdue === "true",
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20)),
		};
		const result = await SupportTicketService.listAdminTickets(filters);
		return ApiResponse.success(res, result, "Admin support tickets retrieved.");
	}

	/**
	 * API: Admin single ticket detail (including internal notes & full intervention history).
	 */
	static async apiGetTicket(req, res) {
		const detail = await SupportTicketService.getTicketDetails(req.params.ticketId, {
			user: req.user,
		});
		return ApiResponse.success(res, detail, "Support ticket details retrieved.");
	}

	/**
	 * Web UI + API: Admin update status, priority, or assigned user (strictly guarded on host tickets).
	 */
	static async updateTicket(req, res, next) {
		const updates = {};
		if (req.body.status !== undefined && String(req.body.status).trim()) {
			updates.status = req.body.status;
		}
		if (req.body.priority !== undefined && String(req.body.priority).trim()) {
			updates.priority = req.body.priority;
		}
		if (req.body.assignedAdmin !== undefined) {
			updates.assignedAdmin = req.body.assignedAdmin || null;
		}
		if (req.body.assignedHost !== undefined && String(req.body.assignedHost).trim()) {
			updates.assignedHost = req.body.assignedHost;
		}
		if (req.body.note !== undefined) {
			updates.note = req.body.note;
		}
		if (req.body.interventionReasonCategory !== undefined && String(req.body.interventionReasonCategory).trim()) {
			updates.interventionReasonCategory = req.body.interventionReasonCategory;
		}
		if (req.body.interventionReason !== undefined && String(req.body.interventionReason).trim()) {
			updates.interventionReason = req.body.interventionReason;
		}
		if (req.body.remarks !== undefined && String(req.body.remarks).trim()) {
			updates.remarks = req.body.remarks;
		}

		try {
			const ticket = await SupportTicketService.updateAdminTicket(
				req.params.ticketId,
				updates,
				req.user,
				{ ipAddress: req.ip },
			);

			if (isApiRequest(req)) {
				return ApiResponse.success(res, { ticket }, `Ticket ${ticket.ticketId} updated.`);
			}

			req.flash("success", `Ticket ${ticket.ticketId} updated successfully.`);
			return res.redirect(`/admin/support/tickets/${ticket.ticketId}`);
		} catch (err) {
			if (!isApiRequest(req) && err && (err.statusCode === 400 || err.statusCode === 403)) {
				req.flash("error", err.message);
				return res.status(err.statusCode).redirect(`/admin/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Admin post public reply (escalated/exceptional/platform only) or internal note.
	 */
	static async replyToTicket(req, res, next) {
		const isInternalNote = parseCheckboxValue(req.body.isInternalNote) === true;
		try {
			const msg = await SupportTicketService.postAdminReply(
				req.params.ticketId,
				{
					body: req.body?.body,
					isInternalNote,
					nextStatus: req.body?.nextStatus,
					interventionReasonCategory: req.body?.interventionReasonCategory,
					interventionReason: req.body?.interventionReason,
					remarks: req.body?.remarks,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (isApiRequest(req)) {
				return ApiResponse.created(
					res,
					{ message: msg },
					isInternalNote ? "Internal admin note added." : "Reply sent to customer.",
				);
			}

			req.flash("success", isInternalNote ? "Internal admin note saved." : "Reply sent to customer.");
			return res.redirect(`/admin/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
		} catch (err) {
			if (!isApiRequest(req) && err && (err.statusCode === 400 || err.statusCode === 403)) {
				req.flash("error", err.message);
				return res.status(err.statusCode).redirect(`/admin/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Explicit Administrator Exceptional Intervention with Mandatory Reason & Audit Trail.
	 */
	static async interveneTicket(req, res, next) {
		try {
			const result = await SupportTicketService.interveneAdminTicket(
				req.params.ticketId,
				{
					actionPerformed: req.body?.actionPerformed,
					interventionReasonCategory: req.body?.interventionReasonCategory,
					interventionReason: req.body?.interventionReason,
					remarks: req.body?.remarks,
					status: req.body?.status,
					priority: req.body?.priority,
					replyBody: req.body?.replyBody,
					assignedAdmin: req.body?.assignedAdmin,
					assignedHost: req.body?.assignedHost,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (isApiRequest(req)) {
				return ApiResponse.success(
					res,
					result,
					`Administrator intervention '${result.interventionAudit?.actionPerformed || "recorded"}' completed cleanly.`,
				);
			}

			req.flash("success", `Administrator intervention recorded cleanly in the immutable audit trail.`);
			return res.redirect(`/admin/support/tickets/${result.ticket.ticketId}`);
		} catch (err) {
			if (!isApiRequest(req) && err && (err.statusCode === 400 || err.statusCode === 403)) {
				req.flash("error", err.message);
				return res.status(err.statusCode).redirect(`/admin/support/tickets/${String(req.params.ticketId).trim().toUpperCase()}`);
			}
			return next(err);
		}
	}

	/**
	 * Web UI + API: Run configured SLA timeframe check across host-assigned tickets.
	 */
	static async runSlaEscalationCheck(req, res) {
		const result = await SupportTicketService.checkAndEscalateOverdueHostTickets({
			ipAddress: req.ip,
		});
		const message =
			result.escalatedTicketIds.length > 0
				? `Escalated ${result.escalatedTicketIds.length} SLA-overdue host ticket(s): ${result.escalatedTicketIds.join(", ")}.`
				: "All host-assigned tickets are within configured response SLA timeframes.";
		if (isApiRequest(req)) {
			return ApiResponse.success(res, result, message);
		}
		req.flash("success", message);
		return res.redirect("/admin/support/tickets");
	}

	/**
	 * Web UI: Admin Immutable Intervention Audit Trail Ledger (/admin/support/interventions).
	 */
	static async renderInterventions(req, res) {
		const filters = {
			ticketId: String(req.query.ticketId || "").trim(),
			actionPerformed: String(req.query.actionPerformed || "all").trim(),
			reasonCategory: String(req.query.reasonCategory || "all").trim(),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: 25,
		};
		const auditResult = await SupportTicketService.listInterventionAudits(filters);
		return res.render("admin/support/interventions.ejs", {
			auditResult,
			filters,
			options: getMetadataOptions(),
		});
	}

	/**
	 * API: Admin Immutable Intervention Audit Trail Ledger.
	 */
	static async apiListInterventions(req, res) {
		const filters = {
			ticketId: String(req.query.ticketId || "").trim(),
			actionPerformed: String(req.query.actionPerformed || "all").trim(),
			reasonCategory: String(req.query.reasonCategory || "all").trim(),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 25)),
		};
		const result = await SupportTicketService.listInterventionAudits(filters);
		return ApiResponse.success(res, result, "Administrator intervention audit records retrieved.");
	}

	/**
	 * Web UI: Admin Booking Requests Review Queue (/admin/support/requests).
	 */
	static async renderBookingRequests(req, res) {
		const filters = {
			status: String(req.query.status || "all").trim(),
			requestType: String(req.query.requestType || "all").trim(),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: 20,
		};
		const requestResult = await SupportBookingService.listAdminRequests(filters);
		return res.render("admin/support/requests.ejs", {
			requestResult,
			filters,
			options: getMetadataOptions(),
		});
	}

	/**
	 * API: Admin booking support requests queue.
	 */
	static async apiListBookingRequests(req, res) {
		const filters = {
			status: String(req.query.status || "all").trim(),
			requestType: String(req.query.requestType || "all").trim(),
			page: Math.max(1, Number.parseInt(req.query.page, 10) || 1),
			limit: Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20)),
		};
		const result = await SupportBookingService.listAdminRequests(filters);
		return ApiResponse.success(res, result, "Booking support requests retrieved.");
	}

	/**
	 * Web UI + API: Admin approve or reject a pending booking cancellation/reschedule/refund/dispute request.
	 */
	static async decideBookingRequest(req, res, next) {
		const executeCancellation = parseCheckboxValue(req.body?.executeCancellation) === true;
		try {
			const updated = await SupportBookingService.decideAdminRequest(
				req.params.id,
				{
					decision: req.body?.decision,
					adminNote: req.body?.adminNote,
					executeCancellation,
				},
				req.user,
				{ ipAddress: req.ip },
			);

			if (isApiRequest(req)) {
				return ApiResponse.success(res, { bookingRequest: updated }, `Booking request marked '${updated.status}'.`);
			}

			req.flash("success", `Booking support request updated to '${updated.status}'.`);
			return res.redirect("/admin/support/requests");
		} catch (err) {
			if (!isApiRequest(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/admin/support/requests");
			}
			return next(err);
		}
	}

	/**
	 * Web UI: Admin Support Notifications & Email Delivery History Console (/admin/support/notifications).
	 */
	static async renderNotifications(req, res) {
		const filter = String(req.query.filter || "all").trim();
		const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
		const notificationResult = await SupportNotificationService.listAdminNotifications({
			filter,
			page,
			limit: 25,
		});
		return res.render("admin/support/notifications.ejs", {
			notificationResult,
			filter,
		});
	}

	/**
	 * API: Admin Support Notifications & Email Delivery History.
	 */
	static async apiListNotifications(req, res) {
		const filter = String(req.query.filter || "all").trim();
		const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
		const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
		const result = await SupportNotificationService.listAdminNotifications({ filter, page, limit });
		return ApiResponse.success(res, result, "Admin support notifications retrieved.");
	}

	/**
	 * Web UI + API: Mark a single admin notification read.
	 */
	static async markNotificationRead(req, res) {
		const notification = await SupportNotificationService.markNotificationRead(
			req.params.id,
			req.user,
		);
		if (isApiRequest(req)) {
			return ApiResponse.success(res, { notification }, "Notification marked as read.");
		}
		req.flash("success", "Notification marked as read.");
		return res.redirect("/admin/support/notifications");
	}

	/**
	 * Web UI + API: Mark all admin support notifications read.
	 */
	static async markAllNotificationsRead(req, res) {
		const result = await SupportNotificationService.markAllNotificationsRead({
			role: "admin",
			user: req.user,
		});
		if (isApiRequest(req)) {
			return ApiResponse.success(res, result, "All admin support notifications marked as read.");
		}
		req.flash("success", `${result.modifiedCount} notification(s) marked as read.`);
		return res.redirect("/admin/support/notifications");
	}

	/**
	 * Web UI + API: Retry failed/skipped outbound support email delivery.
	 */
	static async retryNotificationEmail(req, res, next) {
		try {
			const notification = await SupportNotificationService.retryNotificationEmail(
				req.params.id,
				req.user,
				{ ipAddress: req.ip },
			);
			if (isApiRequest(req)) {
				return ApiResponse.success(
					res,
					{ notification },
					`Email retry completed with status '${notification.emailDelivery?.status}'.`,
				);
			}
			const deliveryStatus = notification.emailDelivery?.status || "unknown";
			req.flash(
				deliveryStatus === "sent" ? "success" : "error",
				deliveryStatus === "sent"
					? "Email delivery retry succeeded."
					: `Email retry finished with status '${deliveryStatus}': ${notification.emailDelivery?.lastError || "Check Resend configuration."}`,
			);
			return res.redirect("/admin/support/notifications");
		} catch (err) {
			if (!isApiRequest(req) && err && err.statusCode === 400) {
				req.flash("error", err.message);
				return res.redirect("/admin/support/notifications");
			}
			return next(err);
		}
	}

	/**
	 * Web UI: Admin Customer Support & Unresolved Questions Analytics (/admin/support/analytics).
	 */
	static async renderAnalytics(req, res) {
		const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
		const analytics = await SupportNotificationService.getSupportAnalytics({ days });
		return res.render("admin/support/analytics.ejs", {
			analytics,
			days,
		});
	}

	/**
	 * API: Admin Customer Support & Unresolved Questions Analytics.
	 */
	static async apiGetAnalytics(req, res) {
		const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
		const analytics = await SupportNotificationService.getSupportAnalytics({ days });
		return ApiResponse.success(res, analytics, "Customer support analytics retrieved.");
	}
}

module.exports = SupportAdminController;

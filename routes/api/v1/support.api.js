const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const supportController = require("../../../controllers/support.controller");
const { supportChatLimiter, supportTicketLimiter } = require("../../../config/security");
const { validateSupportChatMessage } = require("../../../middleware/validation.middleware");
const ApiResponse = require("../../../utils/apiResponse");

function requireSupportAuthJson(req, res, next) {
	if (req.isAuthenticated && req.isAuthenticated() && req.user) {
		return next();
	}
	return ApiResponse.error(res, "Please log in to list your support tickets.", 401);
}

/**
 * Customer Support Public API Routes (/api/v1/support/* & /support/api/*)
 * Completely independent from /api/v1/ai/* travel recommendations.
 */
router.get("/status", wrapAsync(supportController.getStatus));
router.get("/knowledge", wrapAsync(supportController.searchPublicKnowledge));
router.get("/chat", wrapAsync(supportController.getChatState));
router.post(
	"/chat",
	supportChatLimiter,
	validateSupportChatMessage,
	wrapAsync(supportController.postChatMessage),
);
router.post("/chat/reset", wrapAsync(supportController.postChatReset));

// Support Ticket Lifecycle APIs (Customer + Guest CSPRNG Access Token)
router.post("/tickets", supportTicketLimiter, wrapAsync(supportController.createTicket));
router.get("/tickets", requireSupportAuthJson, wrapAsync(supportController.listTicketsApi));
router.get("/tickets/:ticketId", wrapAsync(supportController.getTicketDetailApi));
router.post(
	"/tickets/:ticketId/messages",
	supportTicketLimiter,
	wrapAsync(supportController.replyToTicket),
);
router.post(
	"/tickets/:ticketId/reopen",
	supportTicketLimiter,
	wrapAsync(supportController.reopenTicket),
);
router.post(
	"/tickets/:ticketId/escalate",
	supportTicketLimiter,
	wrapAsync(supportController.escalateTicket),
);
router.post("/tickets/:ticketId/resolve", wrapAsync(supportController.resolveTicketForbidden));

// Authenticated Booking Support, Cancellation & Dispute APIs (Phase 7)
router.get(
	"/booking-assistance/bookings",
	requireSupportAuthJson,
	wrapAsync(supportController.getBookingAssistanceList),
);
router.get(
	"/booking-assistance/bookings/:bookingId",
	requireSupportAuthJson,
	wrapAsync(supportController.inspectBookingStatusApi),
);
router.post(
	"/booking-assistance/cancel",
	requireSupportAuthJson,
	supportTicketLimiter,
	wrapAsync(supportController.postCancelBookingAssistance),
);
router.post(
	"/booking-assistance/request",
	requireSupportAuthJson,
	supportTicketLimiter,
	wrapAsync(supportController.postRequestBookingAssistance),
);

// Customer Support Notification APIs (Phase 8)
router.get(
	"/notifications",
	requireSupportAuthJson,
	wrapAsync(supportController.listNotificationsApi),
);
router.post(
	"/notifications/read-all",
	requireSupportAuthJson,
	wrapAsync(supportController.markAllNotificationsRead),
);
router.post(
	"/notifications/:id/read",
	requireSupportAuthJson,
	wrapAsync(supportController.markNotificationRead),
);

module.exports = router;

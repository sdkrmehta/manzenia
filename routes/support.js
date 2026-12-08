const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const supportController = require("../controllers/support.controller");
const supportApiRouter = require("./api/v1/support.api");
const { isLoggedIn } = require("../middleware");
const { supportTicketLimiter } = require("../config/security");
const ApiResponse = require("../utils/apiResponse");
const env = require("../config/env");

function saveSupportTicketRedirect(req, _res, next) {
	if ((!req.isAuthenticated || !req.isAuthenticated()) && req.session) {
		req.session.redirectUrl = "/support#ticket-form";
	}
	return next();
}

// Dedicated Customer Support Center SSR Page (/support)
router.get("/", wrapAsync(supportController.renderSupportPage));

// Authenticated Ticket Creation + Customer Ticket Dashboard (/support/tickets*)
router.get("/tickets", wrapAsync(supportController.renderTicketDashboard));
router.post("/tickets/lookup", wrapAsync(supportController.lookupGuestTicket));
router.post(
	"/tickets",
	saveSupportTicketRedirect,
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(supportController.createTicket),
);
router.get("/tickets/:ticketId", wrapAsync(supportController.renderTicketDetail));
router.post("/tickets/:ticketId/reply", supportTicketLimiter, wrapAsync(supportController.replyToTicket));
router.post("/tickets/:ticketId/reopen", supportTicketLimiter, wrapAsync(supportController.reopenTicket));
router.post("/tickets/:ticketId/escalate", supportTicketLimiter, wrapAsync(supportController.escalateTicket));
router.post("/tickets/:ticketId/resolve", wrapAsync(supportController.resolveTicketForbidden));

// Authenticated Booking Assistance SSR Form Handlers (/support/booking-assistance/*)
router.post(
	"/booking-assistance/cancel",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(supportController.postCancelBookingAssistance),
);
router.post(
	"/booking-assistance/request",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(supportController.postRequestBookingAssistance),
);

// Authenticated Customer Support Notifications (/support/notifications/*)
router.post(
	"/notifications/read-all",
	isLoggedIn,
	wrapAsync(supportController.markAllNotificationsRead),
);
router.post(
	"/notifications/:id/read",
	isLoggedIn,
	wrapAsync(supportController.markNotificationRead),
);

// Public Support Chatbot & Knowledge JSON endpoints (/support/api/*)
router.use("/api", supportApiRouter);

// Dedicated JSON error boundary for /support/api/* so validation/rate-limit errors always return JSON
router.use("/api", (err, req, res, _next) => {
	const statusCode = Number(err?.statusCode || err?.status) || 500;
	const message =
		statusCode >= 500 && env.isProduction
			? "Internal server error. Please try again later."
			: err?.message || "Customer support request failed.";
	return ApiResponse.error(
		res,
		message,
		statusCode,
		statusCode >= 500 && env.isProduction ? null : err?.errors || null,
	);
});

module.exports = router;

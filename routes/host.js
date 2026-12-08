const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const { isLoggedIn } = require("../middleware");
const { supportTicketLimiter } = require("../config/security");
const hostController = require("../controllers/host");
const hostSupportController = require("../controllers/hostSupport.controller");

// Host Analytics Dashboard
router.get("/dashboard", isLoggedIn, wrapAsync(hostController.renderDashboard));

// Host Listings Management
router.get("/listings", isLoggedIn, wrapAsync(hostController.renderListings));

// Host Property Support Ticket Portal
router.get("/support/tickets", isLoggedIn, wrapAsync(hostSupportController.renderHostTickets));
router.get("/support/tickets/:ticketId", isLoggedIn, wrapAsync(hostSupportController.renderHostTicketDetail));
router.post(
	"/support/tickets/:ticketId/reply",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(hostSupportController.replyHostTicket),
);
router.post(
	"/support/tickets/:ticketId/status",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(hostSupportController.updateHostTicketStatus),
);
router.post(
	"/support/tickets/:ticketId/resolve",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(hostSupportController.resolveHostTicket),
);
router.post(
	"/support/tickets/:ticketId/escalate",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(hostSupportController.escalateHostTicket),
);
router.post(
	"/support/notifications/read-all",
	isLoggedIn,
	wrapAsync(hostSupportController.markAllHostNotificationsRead),
);
router.post(
	"/support/notifications/:id/read",
	isLoggedIn,
	wrapAsync(hostSupportController.markHostNotificationRead),
);

module.exports = router;

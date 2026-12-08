const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const ApiResponse = require("../../../utils/apiResponse");
const HostService = require("../../../services/host.service");
const hostSupportController = require("../../../controllers/hostSupport.controller");
const { isLoggedIn } = require("../../../middleware");
const { supportTicketLimiter } = require("../../../config/security");

// GET /api/v1/host/metrics - Comprehensive host analytics
router.get(
	"/metrics",
	isLoggedIn,
	wrapAsync(async (req, res) => {
		const metricsData = await HostService.getHostDashboardMetrics(req.user._id);
		return ApiResponse.success(res, metricsData);
	}),
);

// GET /api/v1/host/reservations - Host reservations
router.get(
	"/reservations",
	isLoggedIn,
	wrapAsync(async (req, res) => {
		const data = await HostService.getHostDashboardMetrics(req.user._id);
		return ApiResponse.success(res, data.recentBookings);
	}),
);

// Property Host Support Ticket API Routes (strictly verified owner only)
router.get("/support/tickets", isLoggedIn, wrapAsync(hostSupportController.apiListHostTickets));
router.get("/support/tickets/:ticketId", isLoggedIn, wrapAsync(hostSupportController.apiGetHostTicket));
router.post(
	"/support/tickets/:ticketId/reply",
	isLoggedIn,
	supportTicketLimiter,
	wrapAsync(hostSupportController.replyHostTicket),
);
router.patch(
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

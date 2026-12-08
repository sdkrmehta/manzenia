const express = require("express");
const router = express.Router();
const wrapAsync = require("../../../utils/wrapAsync");
const { isLoggedIn, isAdmin } = require("../../../middleware");
const adminController = require("../../../controllers/admin.controller");
const supportAdminController = require("../../../controllers/supportAdmin.controller");

// Admin API endpoints require authentication & admin role
router.use(isLoggedIn);
router.use(isAdmin);

// Platform Overview Metrics
router.get("/overview", wrapAsync(adminController.apiOverview));

// User Governance
router.get("/users", wrapAsync(adminController.apiUsers));
router.patch("/users/:id/role", wrapAsync(adminController.updateUserRole));
router.patch("/users/:id/superhost", wrapAsync(adminController.toggleSuperhost));

// Listings Governance
router.get("/listings", wrapAsync(adminController.apiListings));
router.patch("/listings/:id/status", wrapAsync(adminController.toggleListingStatus));
router.delete("/listings/:id", wrapAsync(adminController.deleteListing));

// Content Moderation
router.get("/moderation/reviews", wrapAsync(adminController.apiFlaggedReviews));
router.patch("/moderation/reviews/:id/dismiss", wrapAsync(adminController.dismissReviewFlag));
router.delete("/moderation/reviews/:id", wrapAsync(adminController.deleteReview));

// Customer Support Knowledge Base & Chatbot Availability API (Isolated Phase 3)
router.get("/support/knowledge/search", wrapAsync(supportAdminController.apiSearchKnowledge));
router.post("/support/knowledge/restore-defaults", wrapAsync(supportAdminController.restoreDefaultKnowledge));
router.get("/support/knowledge", wrapAsync(supportAdminController.apiListKnowledge));
router.post("/support/knowledge", wrapAsync(supportAdminController.createKnowledge));
router.get("/support/knowledge/:id", wrapAsync(supportAdminController.apiGetKnowledgeItem));
router.patch("/support/knowledge/:id", wrapAsync(supportAdminController.updateKnowledge));
router.put("/support/knowledge/:id", wrapAsync(supportAdminController.updateKnowledge));
router.patch("/support/knowledge/:id/toggle-publish", wrapAsync(supportAdminController.toggleKnowledgePublish));
router.delete("/support/knowledge/:id", wrapAsync(supportAdminController.deleteKnowledge));

router.get("/support/settings", wrapAsync(supportAdminController.apiGetSettings));
router.patch("/support/settings", wrapAsync(supportAdminController.updateSettings));
router.patch("/support/settings/toggle-chatbot", wrapAsync(supportAdminController.toggleChatbotEnabled));

// Customer Support Ticket Management API (Phase 6 & Host/Admin Authority)
router.get("/support/tickets", wrapAsync(supportAdminController.apiListTickets));
router.post("/support/tickets/check-sla", wrapAsync(supportAdminController.runSlaEscalationCheck));
router.get("/support/tickets/:ticketId", wrapAsync(supportAdminController.apiGetTicket));
router.patch("/support/tickets/:ticketId", wrapAsync(supportAdminController.updateTicket));
router.post("/support/tickets/:ticketId/reply", wrapAsync(supportAdminController.replyToTicket));
router.post("/support/tickets/:ticketId/intervene", wrapAsync(supportAdminController.interveneTicket));

// Immutable Administrator Intervention Audit Trail API (Read-Only)
router.get("/support/interventions", wrapAsync(supportAdminController.apiListInterventions));

// Customer Support Booking Requests Review API (Phase 7)
router.get("/support/requests", wrapAsync(supportAdminController.apiListBookingRequests));
router.post("/support/requests/:id/decide", wrapAsync(supportAdminController.decideBookingRequest));

// Customer Support Notifications & Analytics API (Phase 8)
router.get("/support/notifications", wrapAsync(supportAdminController.apiListNotifications));
router.post("/support/notifications/read-all", wrapAsync(supportAdminController.markAllNotificationsRead));
router.post("/support/notifications/:id/read", wrapAsync(supportAdminController.markNotificationRead));
router.post("/support/notifications/:id/retry-email", wrapAsync(supportAdminController.retryNotificationEmail));
router.get("/support/analytics", wrapAsync(supportAdminController.apiGetAnalytics));

module.exports = router;

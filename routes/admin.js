const express = require("express");
const router = express.Router();
const wrapAsync = require("../utils/wrapAsync");
const { isLoggedIn, isAdmin } = require("../middleware");
const adminController = require("../controllers/admin.controller");
const supportAdminController = require("../controllers/supportAdmin.controller");

// Require authentication and Administrator privilege for all admin routes
router.use(isLoggedIn);
router.use(isAdmin);

// Platform Overview Dashboard
router.get("/", wrapAsync(adminController.renderDashboard));

// User Directory & Role Management
router.get("/users", wrapAsync(adminController.renderUsers));
router.post("/users/:id/role", wrapAsync(adminController.updateUserRole));
router.post("/users/:id/superhost", wrapAsync(adminController.toggleSuperhost));

// Listings Governance
router.get("/listings", wrapAsync(adminController.renderListings));
router.post("/listings/:id/toggle-status", wrapAsync(adminController.toggleListingStatus));
router.post("/listings/:id/delete", wrapAsync(adminController.deleteListing));
router.delete("/listings/:id", wrapAsync(adminController.deleteListing));

// Content Moderation Queue (Reviews)
router.get("/moderation", wrapAsync(adminController.renderModeration));
router.post("/moderation/reviews/:id/dismiss", wrapAsync(adminController.dismissReviewFlag));
router.post("/moderation/reviews/:id/delete", wrapAsync(adminController.deleteReview));
router.delete("/moderation/reviews/:id", wrapAsync(adminController.deleteReview));

// Customer Support Knowledge Base & Chatbot Availability Management (Isolated Phase 3)
router.get("/support/knowledge", wrapAsync(supportAdminController.renderKnowledgeList));
router.get("/support/knowledge/new", wrapAsync(supportAdminController.renderNewKnowledgeForm));
router.post("/support/knowledge/restore-defaults", wrapAsync(supportAdminController.restoreDefaultKnowledge));
router.post("/support/knowledge", wrapAsync(supportAdminController.createKnowledge));
router.get("/support/knowledge/:id/edit", wrapAsync(supportAdminController.renderEditKnowledgeForm));
router.get("/support/knowledge/:id/preview", wrapAsync(supportAdminController.renderKnowledgePreview));
router.post("/support/knowledge/:id/toggle-publish", wrapAsync(supportAdminController.toggleKnowledgePublish));
router.post("/support/knowledge/:id/delete", wrapAsync(supportAdminController.deleteKnowledge));
router.post("/support/knowledge/:id", wrapAsync(supportAdminController.updateKnowledge));
router.put("/support/knowledge/:id", wrapAsync(supportAdminController.updateKnowledge));
router.delete("/support/knowledge/:id", wrapAsync(supportAdminController.deleteKnowledge));

router.get("/support/settings", wrapAsync(supportAdminController.renderSettings));
router.post("/support/settings/toggle-chatbot", wrapAsync(supportAdminController.toggleChatbotEnabled));
router.post("/support/settings", wrapAsync(supportAdminController.updateSettings));

// Customer Support Ticket Management Console (Phase 6 & Host/Admin Authority)
router.get("/support/tickets", wrapAsync(supportAdminController.renderTicketList));
router.post("/support/tickets/check-sla", wrapAsync(supportAdminController.runSlaEscalationCheck));
router.get("/support/tickets/:ticketId", wrapAsync(supportAdminController.renderTicketDetail));
router.post("/support/tickets/:ticketId/update", wrapAsync(supportAdminController.updateTicket));
router.post("/support/tickets/:ticketId/reply", wrapAsync(supportAdminController.replyToTicket));
router.post("/support/tickets/:ticketId/intervene", wrapAsync(supportAdminController.interveneTicket));

// Immutable Administrator Intervention Audit Trail Ledger
router.get("/support/interventions", wrapAsync(supportAdminController.renderInterventions));

// Customer Support Booking Requests Review Console (Phase 7)
router.get("/support/requests", wrapAsync(supportAdminController.renderBookingRequests));
router.post("/support/requests/:id/decide", wrapAsync(supportAdminController.decideBookingRequest));

// Customer Support Notifications, Email Retry & Analytics (Phase 8)
router.get("/support/notifications", wrapAsync(supportAdminController.renderNotifications));
router.post("/support/notifications/read-all", wrapAsync(supportAdminController.markAllNotificationsRead));
router.post("/support/notifications/:id/read", wrapAsync(supportAdminController.markNotificationRead));
router.post("/support/notifications/:id/retry-email", wrapAsync(supportAdminController.retryNotificationEmail));
router.get("/support/analytics", wrapAsync(supportAdminController.renderAnalytics));

module.exports = router;

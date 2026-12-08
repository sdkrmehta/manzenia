const { listingSchema } = require("./listing.validator");
const {
	reviewSchema,
	hostReplySchema,
	flagReviewSchema,
} = require("./review.validator");
const { bookingSchema } = require("./booking.validator");
const {
	billingDetailsSchema,
	paymentSchema,
	checkoutPaymentLinkSchema,
	razorpayVerifySchema,
	razorpayPaymentLinkCallbackSchema,
} = require("./payment.validator");
const {
	signupSchema,
	verifyEmailOtpSchema,
	resendOtpSchema,
	profileUpdateSchema,
	passwordChangeSchema,
} = require("./user.validator");

const {
	sendMessageSchema,
	inquirySchema,
} = require("./message.validator");

const {
	recommendationRequestSchema,
	preprocessRecommendationInput,
	chatMessageSchema,
	wishlistToggleSchema,
} = require("./ai.validator");

const {
	supportChatMessageSchema,
	guestContactSchema,
	supportTicketCreateSchema,
	supportTicketReplySchema,
	supportTicketUpdateSchema,
	supportTicketReopenSchema,
	supportHostReplySchema,
	supportHostStatusSchema,
	supportHostResolveSchema,
	supportTicketEscalateSchema,
	supportAdminInterventionSchema,
	supportKnowledgeItemSchema,
	supportBookingActionSchema,
	supportSettingsSchema,
} = require("./support.validator");

module.exports = {
	listingSchema,
	reviewSchema,
	hostReplySchema,
	flagReviewSchema,
	bookingSchema,
	billingDetailsSchema,
	paymentSchema,
	checkoutPaymentLinkSchema,
	razorpayVerifySchema,
	razorpayPaymentLinkCallbackSchema,
	signupSchema,
	verifyEmailOtpSchema,
	resendOtpSchema,
	profileUpdateSchema,
	passwordChangeSchema,
	sendMessageSchema,
	inquirySchema,
	recommendationRequestSchema,
	preprocessRecommendationInput,
	chatMessageSchema,
	wishlistToggleSchema,
	supportChatMessageSchema,
	guestContactSchema,
	supportTicketCreateSchema,
	supportTicketReplySchema,
	supportTicketUpdateSchema,
	supportTicketReopenSchema,
	supportHostReplySchema,
	supportHostStatusSchema,
	supportHostResolveSchema,
	supportTicketEscalateSchema,
	supportAdminInterventionSchema,
	supportKnowledgeItemSchema,
	supportBookingActionSchema,
	supportSettingsSchema,
};

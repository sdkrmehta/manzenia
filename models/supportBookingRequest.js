const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
	SUPPORT_BOOKING_REQUEST_TYPES,
	SUPPORT_BOOKING_REQUEST_MODES,
	SUPPORT_BOOKING_REQUEST_STATUSES,
} = require("../utils/supportHelpers");

const supportBookingRequestSchema = new Schema(
	{
		requestType: {
			type: String,
			enum: SUPPORT_BOOKING_REQUEST_TYPES,
			required: true,
		},
		executionMode: {
			type: String,
			enum: SUPPORT_BOOKING_REQUEST_MODES,
			required: true,
		},
		status: {
			type: String,
			enum: SUPPORT_BOOKING_REQUEST_STATUSES,
			default: "pending_admin",
		},
		user: {
			type: Schema.Types.ObjectId,
			ref: "User",
			required: [true, "Customer user reference is required"],
		},
		booking: {
			type: Schema.Types.ObjectId,
			ref: "Booking",
			required: [true, "Booking reference is required"],
		},
		payment: {
			type: Schema.Types.ObjectId,
			ref: "Payment",
			default: null,
		},
		ticket: {
			type: Schema.Types.ObjectId,
			ref: "SupportTicket",
			default: null,
		},
		idempotencyKey: {
			type: String,
			trim: true,
			default: undefined,
			maxlength: 128,
		},
		reason: {
			type: String,
			trim: true,
			default: "",
			maxlength: 2000,
		},
		requestedDetails: {
			type: Schema.Types.Mixed,
			default: {},
		},
		eligibilitySnapshot: {
			type: Schema.Types.Mixed,
			default: {},
		},
		reviewedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		reviewedAt: {
			type: Date,
			default: null,
		},
		adminNote: {
			type: String,
			trim: true,
			default: "",
			maxlength: 2000,
		},
		executedAt: {
			type: Date,
			default: null,
		},
		executionResult: {
			type: Schema.Types.Mixed,
			default: null,
		},
	},
	{
		timestamps: true,
		collection: "support_booking_requests",
	},
);

supportBookingRequestSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
supportBookingRequestSchema.index({ booking: 1, requestType: 1, status: 1 });
supportBookingRequestSchema.index({ user: 1, createdAt: -1 });
supportBookingRequestSchema.index({ status: 1, createdAt: -1 });

supportBookingRequestSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportBookingRequest", supportBookingRequestSchema);

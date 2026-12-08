const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
	SUPPORT_LANGUAGES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_SOURCES,
	SUPPORT_TICKET_RESOLUTION_MODES,
} = require("../utils/supportHelpers");

const statusHistoryEntrySchema = new Schema(
	{
		fromStatus: {
			type: String,
			enum: [...SUPPORT_TICKET_STATUSES, ""],
			default: "",
		},
		toStatus: {
			type: String,
			enum: SUPPORT_TICKET_STATUSES,
			required: true,
		},
		changedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		changedByRole: {
			type: String,
			enum: ["customer", "guest", "host", "admin", "system", "ai"],
			default: "system",
		},
		note: {
			type: String,
			trim: true,
			default: "",
			maxlength: 500,
		},
		changedAt: {
			type: Date,
			default: Date.now,
		},
	},
	{ _id: false },
);

const supportTicketSchema = new Schema(
	{
		ticketId: {
			type: String,
			required: [true, "Ticket ID is required"],
			unique: true,
			uppercase: true,
			trim: true,
			match: [/^TKT-\d{8}-[A-Z0-9]{6,12}$/, "Invalid ticket ID format"],
		},
		user: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		isGuest: {
			type: Boolean,
			default: false,
		},
		guestContact: {
			fullName: { type: String, trim: true, default: "", maxlength: 120 },
			email: {
				type: String,
				trim: true,
				lowercase: true,
				default: "",
				validate: {
					validator: (v) => !v || /^\S+@\S+\.\S+$/.test(v),
					message: "Please provide a valid guest email address",
				},
			},
			phone: { type: String, trim: true, default: "", maxlength: 30 },
		},
		guestAccessTokenHash: {
			type: String,
			default: null,
			select: false,
		},
		guestAccessTokenExpiresAt: {
			type: Date,
			default: null,
		},
		subject: {
			type: String,
			required: [true, "Ticket subject is required"],
			trim: true,
			minlength: [3, "Subject must be at least 3 characters"],
			maxlength: [200, "Subject cannot exceed 200 characters"],
		},
		description: {
			type: String,
			required: [true, "Ticket description is required"],
			trim: true,
			minlength: [5, "Description must be at least 5 characters"],
			maxlength: [4000, "Description cannot exceed 4000 characters"],
		},
		category: {
			type: String,
			enum: SUPPORT_TICKET_CATEGORIES,
			default: "general_enquiry",
		},
		priority: {
			type: String,
			enum: SUPPORT_TICKET_PRIORITIES,
			default: "medium",
		},
		status: {
			type: String,
			enum: SUPPORT_TICKET_STATUSES,
			default: "open",
		},
		source: {
			type: String,
			enum: SUPPORT_TICKET_SOURCES,
			default: "support_page",
		},
		language: {
			type: String,
			enum: SUPPORT_LANGUAGES,
			default: "en",
		},
		escalated: {
			type: Boolean,
			default: false,
		},
		escalationReason: {
			type: String,
			trim: true,
			default: "",
			maxlength: 500,
		},
		escalatedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		escalatedByRole: {
			type: String,
			enum: ["customer", "guest", "host", "admin", "system", ""],
			default: "",
		},
		escalatedAt: {
			type: Date,
			default: null,
		},
		resolutionMode: {
			type: String,
			enum: SUPPORT_TICKET_RESOLUTION_MODES,
			default: "platform_admin",
		},
		assignedHost: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		hostReassignedByAdmin: {
			type: Boolean,
			default: false,
		},
		hostAssignedAt: {
			type: Date,
			default: null,
		},
		hostFirstRespondedAt: {
			type: Date,
			default: null,
		},
		lastHostReplyAt: {
			type: Date,
			default: null,
		},
		hostSlaDeadlineAt: {
			type: Date,
			default: null,
		},
		hostSlaBreached: {
			type: Boolean,
			default: false,
		},
		hostSlaNotifiedAt: {
			type: Date,
			default: null,
		},
		assignedAdmin: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		resolvedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		resolvedByRole: {
			type: String,
			enum: ["host", "admin", "system", ""],
			default: "",
		},
		resolutionSummary: {
			type: String,
			trim: true,
			default: "",
			maxlength: 1000,
		},
		booking: {
			type: Schema.Types.ObjectId,
			ref: "Booking",
			default: null,
		},
		listing: {
			type: Schema.Types.ObjectId,
			ref: "Listing",
			default: null,
		},
		payment: {
			type: Schema.Types.ObjectId,
			ref: "Payment",
			default: null,
		},
		conversation: {
			type: Schema.Types.ObjectId,
			ref: "SupportConversation",
			default: null,
		},
		reopenCount: {
			type: Number,
			default: 0,
			min: 0,
		},
		reopenedAt: {
			type: Date,
			default: null,
		},
		resolvedAt: {
			type: Date,
			default: null,
		},
		closedAt: {
			type: Date,
			default: null,
		},
		lastCustomerReplyAt: {
			type: Date,
			default: null,
		},
		lastAdminReplyAt: {
			type: Date,
			default: null,
		},
		statusHistory: {
			type: [statusHistoryEntrySchema],
			default: [],
		},
	},
	{
		timestamps: true,
		collection: "support_tickets",
	},
);

supportTicketSchema.pre("validate", function (next) {
	if (!this.user && !this.isGuest) {
		this.invalidate(
			"user",
			"A support ticket must belong to an authenticated user or be marked as a guest ticket",
		);
	}
	if (this.isGuest) {
		if (!this.guestContact || !this.guestContact.email) {
			this.invalidate("guestContact.email", "Verified guest email is required for guest tickets");
		}
		if (!this.guestAccessTokenHash && this.isNew) {
			this.invalidate(
				"guestAccessTokenHash",
				"High-entropy guest access token hash is required for guest tickets",
			);
		}
	}
	next();
});

function stripSensitiveTicketFields(_doc, ret) {
	delete ret.guestAccessTokenHash;
	delete ret.__v;
	return ret;
}

supportTicketSchema.set("toJSON", { transform: stripSensitiveTicketFields });
supportTicketSchema.set("toObject", { transform: stripSensitiveTicketFields });

supportTicketSchema.index({ user: 1, updatedAt: -1 });
supportTicketSchema.index({ "guestContact.email": 1, createdAt: -1 });
supportTicketSchema.index({ status: 1, priority: -1, updatedAt: -1 });
supportTicketSchema.index({ category: 1, status: 1 });
supportTicketSchema.index({ assignedAdmin: 1, status: 1 });
supportTicketSchema.index({ assignedHost: 1, status: 1, updatedAt: -1 });
supportTicketSchema.index({ assignedHost: 1, hostSlaDeadlineAt: 1 });
supportTicketSchema.index({ resolutionMode: 1, escalated: 1, status: 1 });
supportTicketSchema.index({ escalated: 1, status: 1 });
supportTicketSchema.index({ booking: 1 });
supportTicketSchema.index({ createdAt: -1 });

module.exports = mongoose.model("SupportTicket", supportTicketSchema);

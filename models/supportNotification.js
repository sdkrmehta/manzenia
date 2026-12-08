const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
	SUPPORT_NOTIFICATION_EVENTS,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_EMAIL_DELIVERY_STATUSES,
} = require("../utils/supportHelpers");

const supportNotificationSchema = new Schema(
	{
		recipientRole: {
			type: String,
			enum: ["admin", "host", "customer", "guest"],
			required: true,
		},
		recipientUser: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		recipientEmail: {
			type: String,
			trim: true,
			lowercase: true,
			default: "",
		},
		eventType: {
			type: String,
			enum: SUPPORT_NOTIFICATION_EVENTS,
			required: true,
		},
		priority: {
			type: String,
			enum: SUPPORT_TICKET_PRIORITIES,
			default: "medium",
		},
		title: {
			type: String,
			required: [true, "Notification title is required"],
			trim: true,
			maxlength: 200,
		},
		message: {
			type: String,
			required: [true, "Notification message is required"],
			trim: true,
			maxlength: 1000,
		},
		link: {
			type: String,
			trim: true,
			default: "",
			maxlength: 300,
		},
		ticket: {
			type: Schema.Types.ObjectId,
			ref: "SupportTicket",
			default: null,
		},
		isRead: {
			type: Boolean,
			default: false,
		},
		readAt: {
			type: Date,
			default: null,
		},
		emailDelivery: {
			enabled: { type: Boolean, default: false },
			status: {
				type: String,
				enum: SUPPORT_EMAIL_DELIVERY_STATUSES,
				default: "pending",
			},
			attempts: { type: Number, default: 0, min: 0 },
			messageId: { type: String, default: null },
			lastError: { type: String, default: "", maxlength: 300 },
			lastAttemptAt: { type: Date, default: null },
			sentAt: { type: Date, default: null },
		},
		metadata: {
			type: Schema.Types.Mixed,
			default: {},
		},
	},
	{
		timestamps: true,
		collection: "support_notifications",
	},
);

supportNotificationSchema.index({ recipientRole: 1, isRead: 1, createdAt: -1 });
supportNotificationSchema.index({ recipientUser: 1, isRead: 1, createdAt: -1 });
supportNotificationSchema.index({ ticket: 1, createdAt: -1 });
supportNotificationSchema.index({ "emailDelivery.status": 1, createdAt: 1 });

supportNotificationSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportNotification", supportNotificationSchema);

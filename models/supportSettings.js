const mongoose = require("mongoose");
const { Schema } = mongoose;
const env = require("../config/env");
const {
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_NOTIFICATION_EVENTS,
} = require("../utils/supportHelpers");

const supportSettingsSchema = new Schema(
	{
		key: {
			type: String,
			default: "global",
			unique: true,
			immutable: true,
		},
		chatbotEnabled: {
			type: Boolean,
			default: true,
		},
		availabilityMessage: {
			type: String,
			trim: true,
			default:
				"Manzenia AI Support is available 24/7 for FAQs, navigation, and ticket assistance. Administrator responses depend on support team availability.",
			maxlength: 500,
		},
		availabilityMessageHi: {
			type: String,
			trim: true,
			default:
				"Manzenia AI सहायता 24/7 उपलब्ध है। जटिल मामलों के लिए हमारी सहायता टीम टिकट के माध्यम से उत्तर देती है।",
			maxlength: 500,
		},
		enabledCategories: {
			type: [String],
			enum: SUPPORT_TICKET_CATEGORIES,
			default: [...SUPPORT_TICKET_CATEGORIES],
		},
		escalationConfidenceThreshold: {
			type: Number,
			default: 0.45,
			min: 0,
			max: 1,
		},
		autoEscalateUrgent: {
			type: Boolean,
			default: true,
		},
		hostResponseSlaHours: {
			type: Number,
			default: env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24,
			min: 0.01,
			max: 720,
		},
		autoEscalateOnHostTimeout: {
			type: Boolean,
			default: true,
		},
		emailNotificationsEnabled: {
			type: Boolean,
			default: true,
		},
		adminNotificationEmail: {
			type: String,
			trim: true,
			lowercase: true,
			default: "",
			validate: {
				validator: (v) => !v || /^\S+@\S+\.\S+$/.test(v),
				message: "Please provide a valid admin notification email",
			},
		},
		notifyOnEvents: {
			type: [String],
			enum: SUPPORT_NOTIFICATION_EVENTS,
			default: [
				"urgent_ticket",
				"high_priority_ticket",
				"ticket_escalated",
				"host_sla_overdue",
				"customer_reply",
				"booking_request_pending",
				"payment_complaint",
			],
		},
		dailyChatRequestCap: {
			type: Number,
			default: 200,
			min: 1,
			max: 50000,
		},
		updatedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
	},
	{
		timestamps: true,
		collection: "support_settings",
	},
);

supportSettingsSchema.statics.getGlobalSettings = async function () {
	const existing = await this.findOne({ key: "global" });
	if (existing) {
		return existing;
	}
	try {
		return await this.create({
			key: "global",
			chatbotEnabled: env.SUPPORT_CHATBOT_ENABLED !== false,
			emailNotificationsEnabled: env.SUPPORT_EMAIL_NOTIFICATIONS_ENABLED !== false,
			adminNotificationEmail: env.SUPPORT_ADMIN_NOTIFICATION_EMAIL || "",
			dailyChatRequestCap: env.SUPPORT_CHATBOT_DAILY_LIMIT || 200,
			hostResponseSlaHours: env.SUPPORT_HOST_RESPONSE_SLA_HOURS || 24,
			autoEscalateOnHostTimeout: true,
		});
	} catch (err) {
		if (err && err.code === 11000) {
			return await this.findOne({ key: "global" });
		}
		throw err;
	}
};

supportSettingsSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportSettings", supportSettingsSchema);

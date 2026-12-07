const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
	SUPPORT_LANGUAGES,
	SUPPORT_CONVERSATION_STATUSES,
	SUPPORT_MESSAGE_ROLES,
	SUPPORT_MESSAGE_SOURCES,
} = require("../utils/supportHelpers");

const conversationTurnSchema = new Schema(
	{
		role: {
			type: String,
			enum: SUPPORT_MESSAGE_ROLES,
			required: true,
		},
		text: {
			type: String,
			required: [true, "Message text is required"],
			trim: true,
			maxlength: 4000,
		},
		language: {
			type: String,
			enum: SUPPORT_LANGUAGES,
			default: "en",
		},
		intent: {
			type: String,
			trim: true,
			default: "",
			maxlength: 64,
		},
		source: {
			type: String,
			enum: SUPPORT_MESSAGE_SOURCES,
			default: "deterministic",
		},
		citedArticles: {
			type: [
				{
					articleId: { type: Schema.Types.ObjectId, ref: "SupportKnowledgeItem" },
					slug: { type: String, trim: true, default: "" },
					title: { type: String, trim: true, default: "" },
				},
			],
			default: [],
		},
		suggestedActions: {
			type: [
				{
					type: { type: String, trim: true, default: "" },
					label: { type: String, trim: true, default: "" },
					target: { type: String, trim: true, default: "" },
				},
			],
			default: [],
		},
		followUpQuestions: {
			type: [String],
			default: [],
		},
		timestamp: {
			type: Date,
			default: Date.now,
		},
	},
	{ _id: false },
);

const supportConversationSchema = new Schema(
	{
		sessionKey: {
			type: String,
			required: [true, "Session key is required"],
			trim: true,
			maxlength: 128,
		},
		user: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		preferredLanguage: {
			type: String,
			enum: SUPPORT_LANGUAGES,
			default: "en",
		},
		status: {
			type: String,
			enum: SUPPORT_CONVERSATION_STATUSES,
			default: "active",
		},
		linkedTicket: {
			type: Schema.Types.ObjectId,
			ref: "SupportTicket",
			default: null,
		},
		pendingAction: {
			type: new Schema(
				{
					actionType: { type: String, trim: true, default: "" },
					bookingId: { type: Schema.Types.ObjectId, ref: "Booking", default: null },
					idempotencyKey: { type: String, trim: true, default: "" },
					expiresAt: { type: Date, default: null },
				},
				{ _id: false },
			),
			default: null,
		},
		messages: {
			type: [conversationTurnSchema],
			default: [],
		},
		unresolvedFlag: {
			type: Boolean,
			default: false,
		},
		lastActivityAt: {
			type: Date,
			default: Date.now,
		},
	},
	{
		timestamps: true,
		collection: "support_conversations",
	},
);

supportConversationSchema.index({ sessionKey: 1, updatedAt: -1 });
supportConversationSchema.index({ user: 1, updatedAt: -1 });
supportConversationSchema.index({ createdAt: -1 });
supportConversationSchema.index({ preferredLanguage: 1, createdAt: -1 });
supportConversationSchema.index({ status: 1, lastActivityAt: -1 });
supportConversationSchema.index({ unresolvedFlag: 1, createdAt: -1 });

supportConversationSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportConversation", supportConversationSchema);

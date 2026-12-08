const mongoose = require("mongoose");
const { Schema } = mongoose;
const { SUPPORT_TICKET_MESSAGE_ROLES } = require("../utils/supportHelpers");

const supportMessageSchema = new Schema(
	{
		ticket: {
			type: Schema.Types.ObjectId,
			ref: "SupportTicket",
			required: [true, "Support ticket reference is required"],
		},
		senderUser: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		senderRole: {
			type: String,
			enum: SUPPORT_TICKET_MESSAGE_ROLES,
			required: true,
		},
		senderName: {
			type: String,
			trim: true,
			default: "Manzenia Support",
			maxlength: 120,
		},
		body: {
			type: String,
			required: [true, "Message body cannot be empty"],
			trim: true,
			minlength: [1, "Message body cannot be empty"],
			maxlength: [4000, "Message body cannot exceed 4000 characters"],
		},
		isInternalNote: {
			type: Boolean,
			default: false,
		},
		readByCustomerAt: {
			type: Date,
			default: null,
		},
		readByHostAt: {
			type: Date,
			default: null,
		},
		readByAdminAt: {
			type: Date,
			default: null,
		},
	},
	{
		timestamps: true,
		collection: "support_messages",
	},
);

supportMessageSchema.index({ ticket: 1, createdAt: 1 });
supportMessageSchema.index({ ticket: 1, isInternalNote: 1, createdAt: 1 });

supportMessageSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportMessage", supportMessageSchema);

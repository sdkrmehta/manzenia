const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
	SUPPORT_KB_TYPES,
	SUPPORT_KB_CATEGORIES,
} = require("../utils/supportHelpers");

const localizedKnowledgeEntrySchema = new Schema(
	{
		title: { type: String, trim: true, default: "", maxlength: 220 },
		summary: { type: String, trim: true, default: "", maxlength: 600 },
		content: { type: String, trim: true, default: "", maxlength: 12000 },
		keywords: { type: [String], default: [] },
	},
	{ _id: false },
);

const supportKnowledgeItemSchema = new Schema(
	{
		slug: {
			type: String,
			required: [true, "Knowledge slug is required"],
			unique: true,
			lowercase: true,
			trim: true,
			match: [/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must contain lowercase letters, numbers, and hyphens only"],
		},
		type: {
			type: String,
			enum: SUPPORT_KB_TYPES,
			default: "faq",
		},
		category: {
			type: String,
			enum: SUPPORT_KB_CATEGORIES,
			default: "general",
		},
		title: {
			type: String,
			required: [true, "Title is required"],
			trim: true,
			minlength: [3, "Title must be at least 3 characters"],
			maxlength: [220, "Title cannot exceed 220 characters"],
		},
		summary: {
			type: String,
			trim: true,
			default: "",
			maxlength: [600, "Summary cannot exceed 600 characters"],
		},
		content: {
			type: String,
			required: [true, "Content is required"],
			trim: true,
			minlength: [5, "Content must be at least 5 characters"],
			maxlength: [12000, "Content cannot exceed 12000 characters"],
		},
		keywords: {
			type: [String],
			default: [],
		},
		translations: {
			type: Map,
			of: localizedKnowledgeEntrySchema,
			default: {},
		},
		isOfficialPolicy: {
			type: Boolean,
			default: false,
		},
		policySourceUrl: {
			type: String,
			trim: true,
			default: "",
			maxlength: 250,
		},
		isPublished: {
			type: Boolean,
			default: true,
		},
		displayOrder: {
			type: Number,
			default: 0,
			min: 0,
		},
		helpfulCount: {
			type: Number,
			default: 0,
			min: 0,
		},
		createdBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		updatedBy: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
	},
	{
		timestamps: true,
		collection: "support_knowledge_items",
	},
);

supportKnowledgeItemSchema.index({ isPublished: 1, type: 1, category: 1, displayOrder: 1 });
supportKnowledgeItemSchema.index({ isOfficialPolicy: 1, isPublished: 1 });
supportKnowledgeItemSchema.index({ updatedAt: -1 });
supportKnowledgeItemSchema.index(
	{
		title: "text",
		keywords: "text",
		summary: "text",
		content: "text",
	},
	{
		weights: {
			title: 10,
			keywords: 8,
			summary: 6,
			content: 3,
		},
		name: "SupportKnowledgeTextIndex",
		default_language: "english",
		language_override: "textSearchLanguage",
	},
);

supportKnowledgeItemSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportKnowledgeItem", supportKnowledgeItemSchema);

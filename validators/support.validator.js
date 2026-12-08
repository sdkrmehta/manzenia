const Joi = require("joi");
const env = require("../config/env");
const {
	SUPPORT_LANGUAGES,
	SUPPORT_TICKET_CATEGORIES,
	SUPPORT_TICKET_PRIORITIES,
	SUPPORT_TICKET_STATUSES,
	SUPPORT_TICKET_SOURCES,
	SUPPORT_INTERVENTION_REASONS,
	SUPPORT_INTERVENTION_ACTIONS,
	SUPPORT_KB_TYPES,
	SUPPORT_KB_CATEGORIES,
	SUPPORT_BOOKING_REQUEST_TYPES,
	SUPPORT_NOTIFICATION_EVENTS,
} = require("../utils/supportHelpers");

const objectIdPattern = /^[a-fA-F0-9]{24}$/;

const localizedKnowledgeEntryJoi = Joi.object({
	title: Joi.string().trim().max(220).allow("").default(""),
	summary: Joi.string().trim().max(600).allow("").default(""),
	content: Joi.string().trim().max(12000).allow("").default(""),
	keywords: Joi.array().items(Joi.string().trim().max(60)).max(25).default([]),
});

const supportChatMessageSchema = Joi.object({
	message: Joi.string()
		.trim()
		.max(env.SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH || 1000)
		.allow("", null)
		.optional()
		.messages({
			"string.max": `Message cannot exceed ${env.SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH || 1000} characters`,
		}),
	language: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_LANGUAGES)
		.optional(),
	action: Joi.string().trim().lowercase().valid("message", "reset").default("message"),
	confirmActionId: Joi.string().trim().max(128).allow("", null).optional(),
}).custom((obj, helpers) => {
	const msg = typeof obj.message === "string" ? obj.message.trim() : "";
	if (!msg && obj.action !== "reset") {
		return helpers.message("Please enter a support message");
	}
	return {
		...obj,
		message: msg,
	};
});

const guestContactSchema = Joi.object({
	fullName: Joi.string().trim().min(2).max(120).required().messages({
		"string.empty": "Your name is required for guest support requests",
		"any.required": "Your name is required for guest support requests",
	}),
	email: Joi.string().trim().lowercase().email().max(180).required().messages({
		"string.email": "Please provide a valid email address",
		"any.required": "Email address is required for guest support requests",
	}),
	phone: Joi.string()
		.trim()
		.max(30)
		.pattern(/^[0-9+\-()\s]*$/)
		.allow("", null)
		.optional()
		.messages({
			"string.pattern.base": "Phone number contains invalid characters",
		}),
});

const supportTicketCreateSchema = Joi.object({
	subject: Joi.string().trim().min(3).max(200).required().messages({
		"string.min": "Subject must be at least 3 characters",
		"string.max": "Subject cannot exceed 200 characters",
		"any.required": "Ticket subject is required",
	}),
	description: Joi.string().trim().min(5).max(4000).required().messages({
		"string.min": "Please describe your issue in at least 5 characters",
		"string.max": "Description cannot exceed 4000 characters",
		"any.required": "Ticket description is required",
	}),
	category: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_CATEGORIES)
		.default("general_enquiry"),
	priority: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_PRIORITIES)
		.default("medium"),
	source: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_SOURCES)
		.default("support_page"),
	language: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_LANGUAGES)
		.default("en"),
	bookingId: Joi.string().trim().pattern(objectIdPattern).allow("", null).optional().messages({
		"string.pattern.base": "Invalid booking ID format",
	}),
	listingId: Joi.string().trim().pattern(objectIdPattern).allow("", null).optional().messages({
		"string.pattern.base": "Invalid listing ID format",
	}),
	conversationId: Joi.string().trim().pattern(objectIdPattern).allow("", null).optional(),
	guestContact: guestContactSchema.optional(),
});

const supportTicketReplySchema = Joi.object({
	body: Joi.string().trim().min(1).max(4000).required().messages({
		"string.empty": "Reply message cannot be empty",
		"string.max": "Reply cannot exceed 4000 characters",
		"any.required": "Reply message is required",
	}),
	isInternalNote: Joi.boolean().default(false),
	nextStatus: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_STATUSES)
		.allow("", null)
		.optional(),
	interventionReasonCategory: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_INTERVENTION_REASONS)
		.allow("", null)
		.optional(),
	interventionReason: Joi.string().trim().max(500).allow("", null).optional(),
	remarks: Joi.string().trim().max(2000).allow("", null).optional(),
});

const supportTicketUpdateSchema = Joi.object({
	status: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_STATUSES)
		.optional(),
	priority: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_PRIORITIES)
		.optional(),
	assignedAdmin: Joi.string().trim().pattern(objectIdPattern).allow(null, "").optional(),
	assignedHost: Joi.string().trim().pattern(objectIdPattern).allow(null, "").optional(),
	note: Joi.string().trim().max(500).allow("", null).optional(),
	interventionReasonCategory: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_INTERVENTION_REASONS)
		.allow("", null)
		.optional(),
	interventionReason: Joi.string().trim().max(500).allow("", null).optional(),
	remarks: Joi.string().trim().max(2000).allow("", null).optional(),
}).min(1);

const supportHostReplySchema = Joi.object({
	body: Joi.string().trim().min(1).max(4000).required().messages({
		"string.empty": "Host reply message cannot be empty",
		"string.max": "Reply cannot exceed 4000 characters",
		"any.required": "Host reply message is required",
	}),
	requestAdditionalInfo: Joi.boolean().default(false),
	nextStatus: Joi.string()
		.trim()
		.lowercase()
		.valid("in_progress", "awaiting_customer")
		.allow("", null)
		.optional(),
});

const supportHostStatusSchema = Joi.object({
	status: Joi.string()
		.trim()
		.lowercase()
		.valid("open", "in_progress", "awaiting_customer", "resolved", "closed")
		.required()
		.messages({
			"any.only": "Property hosts can set status to open, in_progress, awaiting_customer, resolved, or closed",
			"any.required": "Target ticket status is required",
		}),
	note: Joi.string().trim().max(500).allow("", null).optional(),
});

const supportHostResolveSchema = Joi.object({
	resolutionNote: Joi.string().trim().max(500).allow("", null).optional(),
	note: Joi.string().trim().max(500).allow("", null).optional(),
});

const supportTicketEscalateSchema = Joi.object({
	reason: Joi.string().trim().min(5).max(500).required().messages({
		"string.empty": "Please provide a clear reason for escalating this ticket to an administrator",
		"string.min": "Escalation reason must be at least 5 characters",
		"string.max": "Escalation reason cannot exceed 500 characters",
		"any.required": "Escalation reason is required",
	}),
});

const supportAdminInterventionSchema = Joi.object({
	actionPerformed: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_INTERVENTION_ACTIONS)
		.required()
		.messages({
			"any.required": "Intervention actionPerformed is required",
		}),
	interventionReasonCategory: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_INTERVENTION_REASONS)
		.default("other"),
	interventionReason: Joi.string().trim().min(5).max(500).required().messages({
		"string.empty": "Administrators must provide a reason when intervening on a ticket",
		"string.min": "Intervention reason must be at least 5 characters",
		"string.max": "Intervention reason cannot exceed 500 characters",
		"any.required": "Intervention reason is required",
	}),
	remarks: Joi.string().trim().max(2000).allow("", null).default(""),
	status: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_STATUSES)
		.allow("", null)
		.optional(),
	priority: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_TICKET_PRIORITIES)
		.allow("", null)
		.optional(),
	replyBody: Joi.string().trim().max(4000).allow("", null).optional(),
	assignedAdmin: Joi.string().trim().pattern(objectIdPattern).allow(null, "").optional(),
	assignedHost: Joi.string().trim().pattern(objectIdPattern).allow(null, "").optional(),
});

const supportTicketReopenSchema = Joi.object({
	reason: Joi.string().trim().min(3).max(1000).optional().messages({
		"string.min": "Reopen reason must be at least 3 characters",
	}),
});

const supportKnowledgeItemSchema = Joi.object({
	slug: Joi.string()
		.trim()
		.lowercase()
		.pattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
		.max(120)
		.optional(),
	type: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_KB_TYPES)
		.default("faq"),
	category: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_KB_CATEGORIES)
		.default("general"),
	title: Joi.string().trim().min(3).max(220).required(),
	summary: Joi.string().trim().max(600).allow("", null).default(""),
	content: Joi.string().trim().min(5).max(12000).required(),
	keywords: Joi.array().items(Joi.string().trim().max(60)).max(30).default([]),
	translations: Joi.object()
		.pattern(Joi.string().valid(...SUPPORT_LANGUAGES), localizedKnowledgeEntryJoi)
		.default({}),
	isOfficialPolicy: Joi.boolean().default(false),
	policySourceUrl: Joi.string()
		.trim()
		.max(250)
		.allow("", null)
		.custom((val, helpers) => {
			if (!val) return "";
			if (val.startsWith("/") && !val.startsWith("//") && !val.startsWith("/\\")) {
				return val;
			}
			return helpers.message("Policy source URL must be a safe internal path starting with '/'");
		})
		.default(""),
	isPublished: Joi.boolean().default(true),
	displayOrder: Joi.number().integer().min(0).max(10000).default(0),
});

const supportBookingActionSchema = Joi.object({
	bookingId: Joi.string().trim().pattern(objectIdPattern).required().messages({
		"string.pattern.base": "Invalid booking ID format",
		"any.required": "Booking ID is required",
	}),
	requestType: Joi.string()
		.trim()
		.lowercase()
		.valid(...SUPPORT_BOOKING_REQUEST_TYPES)
		.required(),
	reason: Joi.string().trim().min(3).max(2000).required().messages({
		"string.min": "Please provide a brief reason (at least 3 characters)",
		"any.required": "Reason is required",
	}),
	confirmed: Joi.boolean().default(false),
	idempotencyKey: Joi.string().trim().min(8).max(128).optional(),
	requestedDetails: Joi.object({
		newCheckIn: Joi.date().iso().optional(),
		newCheckOut: Joi.date().iso().optional(),
		notes: Joi.string().trim().max(1000).allow("").optional(),
	}).optional(),
});

const supportSettingsSchema = Joi.object({
	chatbotEnabled: Joi.boolean().optional(),
	availabilityMessage: Joi.string().trim().min(5).max(500).optional(),
	availabilityMessageHi: Joi.string().trim().min(5).max(500).optional(),
	enabledCategories: Joi.array()
		.items(Joi.string().valid(...SUPPORT_TICKET_CATEGORIES))
		.min(1)
		.optional(),
	escalationConfidenceThreshold: Joi.number().min(0).max(1).optional(),
	autoEscalateUrgent: Joi.boolean().optional(),
	hostResponseSlaHours: Joi.number().min(0.01).max(720).optional(),
	autoEscalateOnHostTimeout: Joi.boolean().optional(),
	emailNotificationsEnabled: Joi.boolean().optional(),
	adminNotificationEmail: Joi.string().trim().lowercase().email().allow("").optional(),
	notifyOnEvents: Joi.array()
		.items(Joi.string().valid(...SUPPORT_NOTIFICATION_EVENTS))
		.optional(),
	dailyChatRequestCap: Joi.number().integer().min(1).max(50000).optional(),
}).min(1);

module.exports = {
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

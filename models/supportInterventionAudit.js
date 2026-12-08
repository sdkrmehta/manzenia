const mongoose = require("mongoose");
const { Schema } = mongoose;
const AppError = require("../utils/AppError");
const {
	SUPPORT_TICKET_STATUSES,
	SUPPORT_INTERVENTION_REASONS,
	SUPPORT_INTERVENTION_ACTIONS,
} = require("../utils/supportHelpers");

const supportInterventionAuditSchema = new Schema(
	{
		ticket: {
			type: Schema.Types.ObjectId,
			ref: "SupportTicket",
			required: [true, "Support ticket ObjectId is required"],
		},
		ticketId: {
			type: String,
			required: [true, "Ticket ID is required"],
			uppercase: true,
			trim: true,
			match: [/^TKT-\d{8}-[A-Z0-9]{6,12}$/, "Invalid ticket ID format"],
		},
		customer: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		customerLabel: {
			type: String,
			trim: true,
			default: "",
			maxlength: 180,
		},
		property: {
			type: Schema.Types.ObjectId,
			ref: "Listing",
			default: null,
		},
		assignedHost: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		administrator: {
			type: Schema.Types.ObjectId,
			ref: "User",
			required: [true, "Intervening administrator ID is required"],
		},
		administratorName: {
			type: String,
			required: [true, "Intervening administrator name is required"],
			trim: true,
			maxlength: 120,
		},
		previousStatus: {
			type: String,
			enum: SUPPORT_TICKET_STATUSES,
			required: [true, "Previous ticket status is required"],
		},
		newStatus: {
			type: String,
			enum: SUPPORT_TICKET_STATUSES,
			required: [true, "New ticket status is required"],
		},
		interventionReasonCategory: {
			type: String,
			enum: SUPPORT_INTERVENTION_REASONS,
			default: "other",
		},
		reason: {
			type: String,
			required: [true, "Reason for administrator intervention is required"],
			trim: true,
			minlength: [5, "Intervention reason must be at least 5 characters"],
			maxlength: [500, "Intervention reason cannot exceed 500 characters"],
		},
		remarks: {
			type: String,
			trim: true,
			default: "",
			maxlength: [2000, "Administrator remarks cannot exceed 2000 characters"],
		},
		actionPerformed: {
			type: String,
			enum: SUPPORT_INTERVENTION_ACTIONS,
			required: [true, "Action performed is required"],
		},
		intervenedAt: {
			type: Date,
			default: Date.now,
			immutable: true,
		},
		ipHash: {
			type: String,
			trim: true,
			default: "",
			maxlength: 64,
		},
	},
	{
		timestamps: { createdAt: true, updatedAt: false },
		collection: "support_intervention_audits",
	},
);

// Prevent modification or deletion of intervention audit records through ordinary Mongoose/app calls
const IMMUTABLE_MUTATION_OPS = [
	"updateOne",
	"updateMany",
	"findOneAndUpdate",
	"findByIdAndUpdate",
	"replaceOne",
	"findOneAndReplace",
	"deleteOne",
	"deleteMany",
	"findOneAndDelete",
	"findByIdAndDelete",
];

for (const op of IMMUTABLE_MUTATION_OPS) {
	supportInterventionAuditSchema.pre(op, function () {
		throw AppError.forbidden(
			"Administrator intervention audit records are immutable and cannot be modified or deleted.",
		);
	});
}

supportInterventionAuditSchema.pre("save", function (next) {
	if (!this.isNew) {
		return next(
			AppError.forbidden(
				"Administrator intervention audit records are immutable and cannot be modified after creation.",
			),
		);
	}
	return next();
});

supportInterventionAuditSchema.index({ ticket: 1, intervenedAt: -1 });
supportInterventionAuditSchema.index({ ticketId: 1, intervenedAt: -1 });
supportInterventionAuditSchema.index({ assignedHost: 1, intervenedAt: -1 });
supportInterventionAuditSchema.index({ administrator: 1, intervenedAt: -1 });
supportInterventionAuditSchema.index({ property: 1, intervenedAt: -1 });
supportInterventionAuditSchema.index({ createdAt: -1 });

supportInterventionAuditSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportInterventionAudit", supportInterventionAuditSchema);

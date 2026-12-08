const mongoose = require("mongoose");
const { Schema } = mongoose;
const AppError = require("../utils/AppError");

const supportAuditLogSchema = new Schema(
	{
		actorUser: {
			type: Schema.Types.ObjectId,
			ref: "User",
			default: null,
		},
		actorRole: {
			type: String,
			enum: ["customer", "guest", "host", "admin", "system", "ai"],
			required: true,
		},
		action: {
			type: String,
			required: [true, "Audit action name is required"],
			trim: true,
			maxlength: 120,
		},
		targetType: {
			type: String,
			enum: ["ticket", "conversation", "knowledge", "booking_request", "booking", "settings", "notification"],
			required: true,
		},
		targetId: {
			type: String,
			trim: true,
			default: "",
			maxlength: 128,
		},
		metadata: {
			type: Schema.Types.Mixed,
			default: {},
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
		collection: "support_audit_logs",
	},
);

supportAuditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
supportAuditLogSchema.index({ action: 1, createdAt: -1 });
supportAuditLogSchema.index({ actorUser: 1, createdAt: -1 });
supportAuditLogSchema.index({ createdAt: -1 });

const IMMUTABLE_AUDIT_OPS = [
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

for (const op of IMMUTABLE_AUDIT_OPS) {
	supportAuditLogSchema.pre(op, function () {
		throw AppError.forbidden(
			"Support audit trail records are immutable and cannot be modified or deleted.",
		);
	});
}

supportAuditLogSchema.pre("save", function (next) {
	if (!this.isNew) {
		return next(
			AppError.forbidden(
				"Support audit trail records are immutable and cannot be modified after creation.",
			),
		);
	}
	return next();
});

supportAuditLogSchema.set("toJSON", {
	transform: (_doc, ret) => {
		delete ret.__v;
		return ret;
	},
});

module.exports = mongoose.model("SupportAuditLog", supportAuditLogSchema);

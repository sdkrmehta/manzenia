const crypto = require("crypto");
const mongoose = require("mongoose");
const Booking = require("../models/booking");
const Payment = require("../models/payment");
const User = require("../models/user");
const SupportBookingRequest = require("../models/supportBookingRequest");
const SupportMessage = require("../models/supportMessage");
const BookingService = require("./booking.service");
const SupportFoundationService = require("./supportFoundation.service");
const SupportTicketService = require("./supportTicket.service");
const SupportNotificationService = require("./supportNotification.service");
const AppError = require("../utils/AppError");
const { supportBookingActionSchema } = require("../validators/support.validator");
const {
	SUPPORT_BOOKING_REQUEST_TYPES,
	SUPPORT_BOOKING_REQUEST_STATUSES,
} = require("../utils/supportHelpers");

function sanitizeIdempotencyKey(rawKey) {
	if (typeof rawKey !== "string" || !rawKey.trim()) {
		return "";
	}
	return rawKey.trim().slice(0, 128);
}

/**
 * Evaluate server-side eligibility for self-service booking cancellation & automated refund.
 */
function evaluateBookingEligibility(booking, now = new Date()) {
	if (!booking) {
		return {
			eligibleForSelfCancel: false,
			reason: "Booking not found.",
			code: "NOT_FOUND",
		};
	}

	if (booking.status === "cancelled") {
		return {
			eligibleForSelfCancel: false,
			reason: "This booking has already been cancelled.",
			code: "ALREADY_CANCELLED",
			paymentStatus: booking.paymentStatus,
		};
	}

	if (booking.status === "completed") {
		return {
			eligibleForSelfCancel: false,
			reason: "Completed stays cannot be cancelled online. Submit an administrator dispute/refund request if needed.",
			code: "STAY_COMPLETED",
			paymentStatus: booking.paymentStatus,
		};
	}

	const checkInDate = booking.checkIn ? new Date(booking.checkIn) : null;
	if (!checkInDate || checkInDate.getTime() <= now.getTime()) {
		return {
			eligibleForSelfCancel: false,
			reason: "Check-in date has arrived or passed; cancellation requires administrator review.",
			code: "CHECKIN_PASSED",
			paymentStatus: booking.paymentStatus,
		};
	}

	return {
		eligibleForSelfCancel: true,
		reason: "Booking is prior to check-in and eligible for cancellation (and full refund if paid).",
		code: "ELIGIBLE",
		paymentStatus: booking.paymentStatus,
		bookingStatus: booking.status,
		checkIn: checkInDate.toISOString(),
		checkOut: booking.checkOut ? new Date(booking.checkOut).toISOString() : null,
		totalPrice: booking.totalPrice,
	};
}

class SupportBookingService {
	/**
	 * Load a booking strictly scoped to its owning traveler (or admin if explicitly permitted).
	 */
	static async _loadOwnedBookingOrThrow(bookingId, user, { allowAdmin = false } = {}) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			throw AppError.unauthorized("Please log in to access booking support");
		}
		if (!mongoose.Types.ObjectId.isValid(bookingId)) {
			throw AppError.notFound("Invalid booking ID");
		}

		const booking = await Booking.findById(bookingId)
			.populate("listing", "title location country owner")
			.populate("payment");

		if (!booking) {
			throw AppError.notFound("Booking not found");
		}

		const isOwner = String(booking.user) === String(user._id);
		const isAdminOverride = allowAdmin && user.role === "admin";
		if (!isOwner && !isAdminOverride) {
			throw AppError.forbidden("You are only authorized to access your own bookings");
		}

		return booking;
	}

	/**
	 * Return customer's own bookings with live server-computed eligibility & open support request summary.
	 */
	static async getCustomerBookingsWithEligibility(user) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			throw AppError.unauthorized("Please log in to view booking support details");
		}

		const [bookings, requests] = await Promise.all([
			Booking.find({ user: user._id })
				.sort({ createdAt: -1 })
				.limit(15)
				.populate("listing", "title location country propertyType")
				.populate("payment", "status amount refundId refundAmount refundedAt gateway")
				.lean(),
			SupportBookingRequest.find({ user: user._id })
				.sort({ createdAt: -1 })
				.limit(20)
				.populate("ticket", "ticketId status priority")
				.lean(),
		]);

		const now = new Date();
		const enrichedBookings = bookings.map((b) => ({
			...b,
			eligibility: evaluateBookingEligibility(b, now),
		}));

		return {
			bookings: enrichedBookings,
			requests,
		};
	}

	/**
	 * Check live booking status, payment status, and eligibility for a single owned booking.
	 */
	static async inspectBookingStatus(bookingId, user) {
		const booking = await this._loadOwnedBookingOrThrow(bookingId, user);
		const eligibility = evaluateBookingEligibility(booking, new Date());
		return {
			booking: {
				_id: booking._id,
				status: booking.status,
				paymentStatus: booking.paymentStatus,
				checkIn: booking.checkIn,
				checkOut: booking.checkOut,
				totalNights: booking.totalNights,
				guests: booking.guests,
				totalPrice: booking.totalPrice,
				listing: booking.listing
					? {
							_id: booking.listing._id,
							title: booking.listing.title,
							location: booking.listing.location,
						}
					: null,
				payment: booking.payment
					? {
							_id: booking.payment._id,
							status: booking.payment.status,
							amount: booking.payment.amount,
							refundId: booking.payment.refundId || null,
							refundAmount: booking.payment.refundAmount || 0,
						}
					: null,
			},
			eligibility,
		};
	}

	/**
	 * Execute a confirmed self-service cancellation (delegating safely to BookingService.cancelBooking)
	 * with strict ownership, confirmation, and idempotency-key deduplication.
	 * Ineligible requests route cleanly to admin approval + escalated support ticket instead.
	 */
	static async executeCancellation(
		rawPayload = {},
		user,
		{ ipAddress = "", conversationId = null } = {},
	) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			throw AppError.unauthorized("Please log in to cancel a booking");
		}

		const { error, value } = supportBookingActionSchema.validate(
			{ ...rawPayload, requestType: "cancellation" },
			{ abortEarly: false, stripUnknown: true },
		);
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const cleanIdemKey = sanitizeIdempotencyKey(value.idempotencyKey);
		if (cleanIdemKey) {
			const existingReq = await SupportBookingRequest.findOne({
				idempotencyKey: cleanIdemKey,
				user: user._id,
			})
				.populate("ticket", "ticketId status priority")
				.lean();

			if (existingReq) {
				const latestBooking = await Booking.findById(existingReq.booking)
					.populate("listing", "title location")
					.lean();
				return {
					idempotentReplay: true,
					requiresConfirmation: existingReq.status === "pending_confirmation",
					escalatedToAdmin: existingReq.executionMode !== "automated_eligible",
					bookingRequest: existingReq,
					booking: latestBooking,
					ticket: existingReq.ticket || null,
				};
			}
		}

		const booking = await this._loadOwnedBookingOrThrow(value.bookingId, user);
		const eligibility = evaluateBookingEligibility(booking, new Date());

		// If not eligible for automated cancellation, route into admin approval workflow (unless already cancelled)
		if (!eligibility.eligibleForSelfCancel) {
			if (eligibility.code === "ALREADY_CANCELLED") {
				throw AppError.badRequest("This booking is already cancelled.");
			}
			return this.submitAdminAssistanceRequest(
				{
					bookingId: String(booking._id),
					requestType: "cancellation",
					reason: value.reason,
					idempotencyKey: cleanIdemKey || undefined,
				},
				user,
				{
					ipAddress,
					conversationId,
					eligibilityOverride: eligibility,
				},
			);
		}

		// Require explicit user confirmation before mutating real booking or payment state
		if (!value.confirmed) {
			return {
				idempotentReplay: false,
				requiresConfirmation: true,
				escalatedToAdmin: false,
				eligibility,
				suggestedIdempotencyKey: cleanIdemKey || crypto.randomUUID(),
				booking: {
					_id: booking._id,
					status: booking.status,
					paymentStatus: booking.paymentStatus,
					checkIn: booking.checkIn,
					checkOut: booking.checkOut,
					totalPrice: booking.totalPrice,
					listingTitle: booking.listing ? booking.listing.title : "Manzenia Stay",
				},
			};
		}

		const finalIdemKey = cleanIdemKey || crypto.randomUUID();
		const bookingReq = await SupportBookingRequest.create({
			requestType: "cancellation",
			executionMode: "automated_eligible",
			status: "pending_confirmation",
			user: user._id,
			booking: booking._id,
			payment: booking.payment ? booking.payment._id : null,
			idempotencyKey: finalIdemKey,
			reason: value.reason,
			eligibilitySnapshot: eligibility,
		});

		try {
			const cancelled = await BookingService.cancelBooking(String(booking._id), user);
			await Booking.findByIdAndUpdate(booking._id, {
				cancellationReason: String(value.reason || "").slice(0, 500),
			});

			const refreshedPayment = cancelled.payment
				? await Payment.findById(cancelled.payment._id || cancelled.payment)
						.select("status refundId refundAmount refundedAt")
						.lean()
				: null;

			bookingReq.status = "executed";
			bookingReq.executedAt = new Date();
			bookingReq.executionResult = {
				bookingStatus: cancelled.status,
				paymentStatus: cancelled.paymentStatus,
				refundId: refreshedPayment ? refreshedPayment.refundId : null,
				refundAmount: refreshedPayment ? refreshedPayment.refundAmount : 0,
			};
			await bookingReq.save();

			await SupportFoundationService.recordAuditLog({
				actorUser: user._id,
				actorRole: "customer",
				action: "booking.cancelled_via_support",
				targetType: "booking",
				targetId: String(booking._id),
				metadata: {
					requestId: String(bookingReq._id),
					paymentStatus: cancelled.paymentStatus,
					refundId: refreshedPayment ? refreshedPayment.refundId : null,
				},
				ipAddress,
			});

			return {
				idempotentReplay: false,
				requiresConfirmation: false,
				escalatedToAdmin: false,
				bookingRequest: bookingReq.toObject(),
				booking: {
					_id: cancelled._id,
					status: cancelled.status,
					paymentStatus: cancelled.paymentStatus,
					totalPrice: cancelled.totalPrice,
					listingTitle: booking.listing ? booking.listing.title : "Manzenia Stay",
				},
				refund: refreshedPayment,
			};
		} catch (cancelErr) {
			bookingReq.status = "failed";
			bookingReq.executionResult = {
				error: cancelErr.message || "Cancellation execution failed",
			};

			// Automatically escalate gateway/refund failure cleanly to an admin ticket without pretending refund succeeded
			const { ticket } = await SupportTicketService.createTicket(
				{
					subject: `Cancellation / Refund Failure on Booking ${String(booking._id).slice(-6).toUpperCase()}`,
					description: `Automated cancellation/refund could not complete: ${cancelErr.message}. Customer reason: ${value.reason}`,
					category: "refund",
					priority: "urgent",
					source: "booking_assistance",
					bookingId: String(booking._id),
					conversationId: conversationId ? String(conversationId) : undefined,
				},
				{
					user,
					escalated: true,
					escalationReason: cancelErr.message,
					ipAddress,
				},
			);

			bookingReq.ticket = ticket._id;
			await bookingReq.save();

			throw new AppError(
				cancelErr.statusCode || 502,
				`Cancellation could not complete automatically (${cancelErr.message}). Escalation ticket ${ticket.ticketId} has been created for administrator resolution.`,
			);
		}
	}

	/**
	 * Submit an admin-reviewed request for unsupported booking operations or disputes
	 * (reschedule, refund dispute, payment issue, ineligible cancellation), automatically creating a linked ticket.
	 */
	static async submitAdminAssistanceRequest(
		rawPayload = {},
		user,
		{ ipAddress = "", conversationId = null, eligibilityOverride = null } = {},
	) {
		if (!user || !user._id || !mongoose.Types.ObjectId.isValid(user._id)) {
			throw AppError.unauthorized("Please log in to submit a booking support request");
		}

		const { error, value } = supportBookingActionSchema.validate(rawPayload || {}, {
			abortEarly: false,
			stripUnknown: true,
		});
		if (error) {
			throw AppError.badRequest(error.details.map((d) => d.message).join("; "));
		}

		const cleanIdemKey = sanitizeIdempotencyKey(value.idempotencyKey);
		if (cleanIdemKey) {
			const existing = await SupportBookingRequest.findOne({
				idempotencyKey: cleanIdemKey,
				user: user._id,
			})
				.populate("ticket", "ticketId status priority")
				.lean();
			if (existing) {
				return {
					idempotentReplay: true,
					escalatedToAdmin: true,
					bookingRequest: existing,
					ticket: existing.ticket || null,
				};
			}
		}

		const booking = await this._loadOwnedBookingOrThrow(value.bookingId, user);
		const eligibility = eligibilityOverride || evaluateBookingEligibility(booking, new Date());

		const categoryByType = {
			cancellation: "cancellation",
			refund: "refund",
			reschedule: "booking",
			payment_issue: "payment",
			dispute: "complaint",
		};
		const priorityByType = {
			payment_issue: "high",
			dispute: "high",
			refund: "medium",
			cancellation: "medium",
			reschedule: "medium",
		};

		const requestedDetails = value.requestedDetails || {};
		const dateText =
			requestedDetails.newCheckIn && requestedDetails.newCheckOut
				? ` Requested dates: ${new Date(requestedDetails.newCheckIn).toISOString().slice(0, 10)} to ${new Date(requestedDetails.newCheckOut).toISOString().slice(0, 10)}.`
				: "";

		const shortBookingId = String(booking._id).slice(-6).toUpperCase();
		const stayTitle = booking.listing ? booking.listing.title : "Manzenia Stay";

		const { ticket } = await SupportTicketService.createTicket(
			{
				subject: `[Booking #${shortBookingId}] ${value.requestType.replace("_", " ")} request (${stayTitle})`.slice(0, 200),
				description: `${value.reason}${dateText}`.slice(0, 4000),
				category: categoryByType[value.requestType] || "booking",
				priority: priorityByType[value.requestType] || "medium",
				source: "booking_assistance",
				bookingId: String(booking._id),
				listingId: booking.listing ? String(booking.listing._id) : undefined,
				conversationId: conversationId ? String(conversationId) : undefined,
			},
			{
				user,
				escalated: true,
				escalationReason: `Customer submitted ${value.requestType} request requiring administrator approval/review.`,
				ipAddress,
			},
		);

		const bookingReq = await SupportBookingRequest.create({
			requestType: value.requestType,
			executionMode: "admin_approval_required",
			status: "pending_admin",
			user: user._id,
			booking: booking._id,
			payment: booking.payment ? booking.payment._id : null,
			ticket: ticket._id,
			...(cleanIdemKey ? { idempotencyKey: cleanIdemKey } : {}),
			reason: value.reason,
			requestedDetails,
			eligibilitySnapshot: eligibility,
		});

		await SupportNotificationService.dispatchNotification({
			recipientRole: "admin",
			eventType: "booking_request_pending",
			priority: ticket.priority,
			title: `Pending Booking ${value.requestType} Review (${ticket.ticketId})`,
			message: `${user.username || "Customer"} requested ${value.requestType} for ${stayTitle} (#${shortBookingId}).`,
			link: `/admin/support/requests`,
			ticket: ticket._id,
			metadata: {
				requestId: String(bookingReq._id),
				bookingId: String(booking._id),
				requestType: value.requestType,
				ticketId: ticket.ticketId,
			},
			emailDetails: {
				ticketId: ticket.ticketId,
				category: ticket.category,
				actorName: user.fullName || user.username || "Customer",
			},
		});

		await SupportFoundationService.recordAuditLog({
			actorUser: user._id,
			actorRole: "customer",
			action: "booking_request.created",
			targetType: "booking_request",
			targetId: String(bookingReq._id),
			metadata: {
				bookingId: String(booking._id),
				requestType: value.requestType,
				ticketId: ticket.ticketId,
			},
			ipAddress,
		});

		return {
			idempotentReplay: false,
			requiresConfirmation: false,
			escalatedToAdmin: true,
			bookingRequest: bookingReq.toObject(),
			ticket,
		};
	}

	/**
	 * Admin: list booking cancellation/reschedule/refund/dispute requests with live date-conflict hints.
	 */
	static async listAdminRequests({ status = "all", requestType = "all", page = 1, limit = 20 } = {}) {
		const parsedPage = Math.max(1, Number.parseInt(page, 10) || 1);
		const parsedLimit = Math.min(50, Math.max(1, Number.parseInt(limit, 10) || 20));
		const skip = (parsedPage - 1) * parsedLimit;

		const filter = {};
		if (SUPPORT_BOOKING_REQUEST_STATUSES.includes(status)) filter.status = status;
		if (SUPPORT_BOOKING_REQUEST_TYPES.includes(requestType)) filter.requestType = requestType;

		const [requests, total, totalAll, pendingAdmin, approved, rejected, executed] = await Promise.all([
			SupportBookingRequest.find(filter)
				.sort({ createdAt: -1 })
				.skip(skip)
				.limit(parsedLimit)
				.populate("user", "username fullName email")
				.populate("reviewedBy", "username fullName")
				.populate("ticket", "ticketId status priority")
				.populate({
					path: "booking",
					select: "checkIn checkOut status paymentStatus totalPrice listing",
					populate: { path: "listing", select: "title location" },
				})
				.lean(),
			SupportBookingRequest.countDocuments(filter),
			SupportBookingRequest.countDocuments(),
			SupportBookingRequest.countDocuments({ status: "pending_admin" }),
			SupportBookingRequest.countDocuments({ status: "approved" }),
			SupportBookingRequest.countDocuments({ status: "rejected" }),
			SupportBookingRequest.countDocuments({ status: "executed" }),
		]);

		// Enrich pending reschedule requests with read-only BookingNightLock/Booking conflict status
		const enrichedRequests = await Promise.all(
			requests.map(async (r) => {
				let rescheduleConflict = null;
				if (
					r.requestType === "reschedule" &&
					r.booking &&
					r.booking.listing &&
					r.requestedDetails?.newCheckIn &&
					r.requestedDetails?.newCheckOut
				) {
					rescheduleConflict = await BookingService.hasDateConflict(
						r.booking.listing._id,
						r.requestedDetails.newCheckIn,
						r.requestedDetails.newCheckOut,
						r.booking._id,
					).catch(() => null);
				}
				return { ...r, rescheduleConflict };
			}),
		);

		return {
			requests: enrichedRequests,
			total,
			page: parsedPage,
			totalPages: Math.ceil(total / parsedLimit) || 1,
			stats: {
				total: totalAll,
				pendingAdmin,
				approved,
				rejected,
				executed,
			},
		};
	}

	/**
	 * Admin: approve or reject a pending booking support request (and optionally execute cancellation).
	 */
	static async decideAdminRequest(
		requestId,
		{ decision = "", adminNote = "", executeCancellation = false } = {},
		adminUser,
		{ ipAddress = "" } = {},
	) {
		if (!adminUser || adminUser.role !== "admin") {
			throw AppError.forbidden("Administrator privileges required to review booking requests");
		}
		if (!mongoose.Types.ObjectId.isValid(requestId)) {
			throw AppError.notFound("Invalid booking request ID");
		}

		const normalizedDecision = String(decision || "").trim().toLowerCase();
		if (normalizedDecision !== "approve" && normalizedDecision !== "reject") {
			throw AppError.badRequest("Decision must be 'approve' or 'reject'");
		}

		const bookingReq = await SupportBookingRequest.findById(requestId)
			.populate("ticket", "ticketId status user listing assignedHost")
			.populate("booking");
		if (!bookingReq) {
			throw AppError.notFound("Booking support request not found");
		}

		if (bookingReq.status !== "pending_admin") {
			throw AppError.badRequest(
				`Cannot ${normalizedDecision} request with current status '${bookingReq.status}'`,
			);
		}

		const cleanNote = String(adminNote || "").trim().slice(0, 1500);
		bookingReq.reviewedBy = adminUser._id;
		bookingReq.reviewedAt = new Date();
		bookingReq.adminNote = cleanNote;

		if (normalizedDecision === "reject") {
			bookingReq.status = "rejected";
			await bookingReq.save();
		} else {
			bookingReq.status = "approved";

			if (
				executeCancellation &&
				bookingReq.requestType === "cancellation" &&
				bookingReq.booking &&
				bookingReq.booking.status !== "cancelled"
			) {
				const bookingOwner = await User.findById(bookingReq.user).select("_id username fullName");
				if (bookingOwner) {
					const cancelled = await BookingService.cancelBooking(
						String(bookingReq.booking._id),
						bookingOwner,
					);
					bookingReq.status = "executed";
					bookingReq.executedAt = new Date();
					bookingReq.executionResult = {
						bookingStatus: cancelled.status,
						paymentStatus: cancelled.paymentStatus,
						executedByAdmin: String(adminUser._id),
					};
				}
			}
			await bookingReq.save();
		}

		// Sync public message onto linked ticket if present
		if (bookingReq.ticket) {
			const ticketDoc = bookingReq.ticket;
			const statusLabel = bookingReq.status === "executed"
				? "Approved & Cancellation Executed"
				: bookingReq.status === "approved"
					? "Approved by Administrator"
					: "Rejected by Administrator";

			await SupportMessage.create({
				ticket: ticketDoc._id,
				senderUser: adminUser._id,
				senderRole: "admin",
				senderName: adminUser.fullName || adminUser.username || "Manzenia Support Team",
				body: `[Booking Request Decision: ${statusLabel}]${cleanNote ? ` Note: ${cleanNote}` : ""}`,
				isInternalNote: false,
				readByAdminAt: new Date(),
			});

			await SupportFoundationService.recordInterventionAudit({
				ticket: ticketDoc,
				customer: ticketDoc.user || bookingReq.user,
				customerLabel: String(bookingReq.user),
				property: ticketDoc.listing || (bookingReq.booking && bookingReq.booking.listing) || null,
				assignedHost: ticketDoc.assignedHost || null,
				administrator: adminUser,
				administratorName: adminUser.fullName || adminUser.username,
				previousStatus: ticketDoc.status || "awaiting_admin",
				newStatus: ticketDoc.status || "awaiting_admin",
				interventionReasonCategory: "exceptional_resolution",
				reason: `Booking ${bookingReq.requestType} exception ${normalizedDecision} by administrator`,
				remarks: cleanNote || `Reviewed booking request (${statusLabel})`,
				actionPerformed: bookingReq.status === "executed" ? "exceptional_resolve" : "status_override",
				ipAddress,
			}).catch(() => {});
		}

		await SupportNotificationService.dispatchNotification({
			recipientRole: "customer",
			recipientUser: bookingReq.user,
			eventType: "booking_request_updated",
			priority: "medium",
			title: `Booking Support Request ${bookingReq.status.toUpperCase()}`,
			message: `Your ${bookingReq.requestType} request was updated to '${bookingReq.status}'.${cleanNote ? ` Admin note: ${cleanNote}` : ""}`,
			link: bookingReq.ticket ? `/support/tickets/${bookingReq.ticket.ticketId}` : "/bookings",
			ticket: bookingReq.ticket ? bookingReq.ticket._id : null,
			metadata: {
				requestId: String(bookingReq._id),
				status: bookingReq.status,
				...(bookingReq.ticket ? { ticketId: bookingReq.ticket.ticketId } : {}),
			},
			emailDetails: {
				ticketId: bookingReq.ticket ? bookingReq.ticket.ticketId : "",
				status: bookingReq.status,
			},
		});

		await SupportFoundationService.recordAuditLog({
			actorUser: adminUser._id,
			actorRole: "admin",
			action: normalizedDecision === "approve" ? "booking_request.approved" : "booking_request.rejected",
			targetType: "booking_request",
			targetId: String(bookingReq._id),
			metadata: {
				decision: normalizedDecision,
				finalStatus: bookingReq.status,
				bookingId: String(bookingReq.booking?._id || bookingReq.booking),
			},
			ipAddress,
		});

		return await SupportBookingRequest.findById(bookingReq._id)
			.populate("user", "username fullName email")
			.populate("reviewedBy", "username fullName")
			.populate("ticket", "ticketId status priority")
			.populate({
				path: "booking",
				select: "checkIn checkOut status paymentStatus totalPrice listing",
				populate: { path: "listing", select: "title location" },
			})
			.lean();
	}
}

module.exports = SupportBookingService;
module.exports.evaluateBookingEligibility = evaluateBookingEligibility;

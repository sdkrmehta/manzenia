const { Resend } = require("resend");
const env = require("../config/env");
const AppError = require("../utils/AppError");

function escapeHtml(val) {
	return String(val ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function sanitizeHeaderValue(val) {
	return String(val ?? "")
		.replace(/[\r\n]+/g, " ")
		.trim();
}

function formatUtcDate(dateValue) {
	if (!dateValue) return "N/A";
	const parsed = dateValue instanceof Date ? dateValue : new Date(dateValue);
	if (Number.isNaN(parsed.getTime())) return "N/A";
	return new Intl.DateTimeFormat("en-GB", {
		weekday: "short",
		day: "numeric",
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	}).format(parsed);
}

function formatCurrencyAmount(amount, currency = "INR") {
	const code = String(currency || "INR").trim().toUpperCase() || "INR";
	const numeric = Number(amount || 0);
	const formattedNum = Number.isFinite(numeric)
		? numeric.toLocaleString("en-IN")
		: String(amount || "0");
	const symbol = code === "INR" ? "₹" : "";
	return `${symbol}${formattedNum} ${code}`.trim();
}

function renderDetailRowsHtml(rows = []) {
	return rows
		.map(
			({ label, value, highlight = false }, idx) => `
								<tr>
									<td style="padding:10px 14px;font-size:13px;color:#5a6577;border-top:${idx === 0 ? "0" : "1px solid #e4e2da"};width:42%;vertical-align:top;">${escapeHtml(label)}</td>
									<td style="padding:10px 14px;font-size:14px;font-weight:${highlight ? "700" : "600"};color:${highlight ? "#102a43" : "#1a222c"};border-top:${idx === 0 ? "0" : "1px solid #e4e2da"};text-align:right;vertical-align:top;word-break:break-word;">${escapeHtml(value)}</td>
								</tr>`,
		)
		.join("");
}

function renderManzeniaEmailShell({
	title,
	headerSubtitle,
	badgeText,
	badgeBg = "#e6f4ea",
	badgeColor = "#137333",
	heading,
	introHtml,
	rows = [],
	ctaLabel = "",
	ctaUrl = "",
	supportEmail,
	footerNote,
}) {
	const safeSupport = escapeHtml(supportEmail || env.SUPPORT_EMAIL || "manzenia@surajdeepkumarmehta.dev");
	const ctaBlock =
		ctaLabel && ctaUrl
			? `
							<table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0 8px 0;">
								<tr>
									<td style="background-color:#102a43;border-radius:999px;">
										<a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(ctaLabel)}</a>
									</td>
								</tr>
							</table>`
			: "";

	return `
<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#faf9f5;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1a222c;">
	<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 12px;">
		<tr>
			<td align="center">
				<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border:1px solid #e4e2da;border-radius:16px;overflow:hidden;">
					<tr>
						<td style="background-color:#102a43;padding:22px 28px;color:#ffffff;">
							<table role="presentation" cellspacing="0" cellpadding="0" width="100%">
								<tr>
									<td>
										<table role="presentation" cellspacing="0" cellpadding="0">
											<tr>
												<td style="background-color:#ffffff;border-radius:8px;padding:4px 5px;vertical-align:middle;">
													<img src="${escapeHtml(env.APP_BASE_URL)}/images/manzenia-icon.png" alt="Manzenia" width="26" height="24" style="display:block;border:0;" />
												</td>
												<td style="padding-left:12px;vertical-align:middle;">
													<div style="font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">Manzenia</div>
													<div style="font-size:12px;color:#d9e2ec;margin-top:2px;">${escapeHtml(headerSubtitle)}</div>
												</td>
											</tr>
										</table>
									</td>
									<td align="right" style="vertical-align:middle;">
										<span style="display:inline-block;background-color:${escapeHtml(badgeBg)};color:${escapeHtml(badgeColor)};font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;padding:6px 12px;border-radius:999px;">${escapeHtml(badgeText)}</span>
									</td>
								</tr>
							</table>
						</td>
					</tr>
					<tr>
						<td style="padding:28px;">
							<h1 style="margin:0 0 12px 0;font-size:22px;line-height:1.3;color:#102a43;">${escapeHtml(heading)}</h1>
							<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:#4a5568;">${introHtml}</p>
							<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#faf9f5;border:1px solid #e4e2da;border-radius:12px;overflow:hidden;">
								${renderDetailRowsHtml(rows)}
							</table>
							${ctaBlock}
							<p style="margin:20px 0 0 0;font-size:13px;line-height:1.6;color:#5a6577;">
								Need assistance? Contact Manzenia Support at <a href="mailto:${safeSupport}" style="color:#102a43;font-weight:600;text-decoration:none;">${safeSupport}</a>.
							</p>
						</td>
					</tr>
					<tr>
						<td style="background-color:#f4f2ec;padding:16px 28px;font-size:12px;color:#5a6577;border-top:1px solid #e4e2da;">
							${escapeHtml(footerNote)} &bull; Support: ${safeSupport}
						</td>
					</tr>
				</table>
			</td>
		</tr>
	</table>
</body>
</html>`.trim();
}

class EmailService {
	static _getClient() {
		if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
			throw new AppError(
				503,
				"Email verification service is not configured. Configure RESEND_API_KEY and RESEND_FROM_EMAIL.",
			);
		}
		return new Resend(env.RESEND_API_KEY, {
			baseUrl: env.RESEND_BASE_URL || "https://api.resend.com",
		});
	}

	static buildOtpEmailContent({ fullName, otpCode, ttlMinutes = 5 }) {
		const safeName = escapeHtml(fullName || "Traveler");
		const safeOtp = escapeHtml(otpCode);
		const safeMinutes = Math.max(1, Number(ttlMinutes) || 5);

		const subject = "Verify your Manzenia account";
		const html = `
<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#faf9f5;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1a222c;">
	<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
		<tr>
			<td align="center">
				<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:540px;background-color:#ffffff;border:1px solid #e4e2da;border-radius:16px;overflow:hidden;">
					<tr>
						<td style="background-color:#102a43;padding:24px 32px;color:#ffffff;">
							<table role="presentation" cellspacing="0" cellpadding="0">
								<tr>
									<td style="background-color:#ffffff;border-radius:8px;padding:4px 5px;vertical-align:middle;">
										<img src="${escapeHtml(env.APP_BASE_URL)}/images/manzenia-icon.png" alt="Manzenia" width="26" height="24" style="display:block;border:0;" />
									</td>
									<td style="padding-left:12px;vertical-align:middle;">
										<div style="font-size:20px;font-weight:700;letter-spacing:-0.02em;color:#ffffff;">Manzenia</div>
										<div style="font-size:13px;color:#d9e2ec;margin-top:2px;">Email Verification</div>
									</td>
								</tr>
							</table>
						</td>
					</tr>
					<tr>
						<td style="padding:32px;">
							<h1 style="margin:0 0 12px 0;font-size:22px;color:#102a43;">Verify your email address</h1>
							<p style="margin:0 0 20px 0;font-size:15px;line-height:1.6;color:#4a5568;">
								Hello ${safeName}, use the 6-digit verification code below to activate your Manzenia account.
							</p>
							<div style="background-color:#f0f4f8;border:1px solid #d9e2ec;border-radius:12px;padding:20px;text-align:center;margin:0 0 20px 0;">
								<div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#486581;font-weight:600;margin-bottom:8px;">One-Time Verification Code</div>
								<div style="font-size:34px;font-weight:700;letter-spacing:0.3em;color:#102a43;font-family:'Courier New',monospace;">${safeOtp}</div>
							</div>
							<p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#4a5568;">
								This code expires in <strong>${safeMinutes} minute${safeMinutes > 1 ? "s" : ""}</strong> and can be used only once.
							</p>
							<p style="margin:0;font-size:13px;line-height:1.5;color:#718096;">
								If you did not create a Manzenia account, you can safely ignore this email.
							</p>
						</td>
					</tr>
					<tr>
						<td style="background-color:#f4f2ec;padding:16px 32px;font-size:12px;color:#5a6577;border-top:1px solid #e4e2da;">
							Sent by Manzenia &bull; Never share your verification code with anyone.
						</td>
					</tr>
				</table>
			</td>
		</tr>
	</table>
</body>
</html>`.trim();

		const text = [
			`Hello ${fullName || "Traveler"},`,
			"",
			"Use the following 6-digit verification code to verify your Manzenia account:",
			"",
			`${otpCode}`,
			"",
			`This code expires in ${safeMinutes} minute${safeMinutes > 1 ? "s" : ""} and can only be used once.`,
			"If you did not request this, you can safely ignore this email.",
		].join("\n");

		return { subject, html, text };
	}

	static buildCustomerBookingConfirmationEmail({
		customerName,
		hotelName,
		hotelLocation,
		checkIn,
		checkOut,
		totalNights = 1,
		guests = 1,
		totalAmount,
		currency = "INR",
		bookingId,
		referenceNumber,
		paymentStatus = "Successful",
		bookingStatus = "Confirmed",
		receiptUrl = "",
		supportEmail = env.SUPPORT_EMAIL,
	}) {
		const safeCustomer = String(customerName || "Valued Traveler").trim();
		const safeHotel = String(hotelName || "Manzenia Stay").trim();
		const safeLocation = String(hotelLocation || "").trim();
		const checkInStr = formatUtcDate(checkIn);
		const checkOutStr = formatUtcDate(checkOut);
		const nightsNum = Math.max(1, Number(totalNights) || 1);
		const guestsNum = Math.max(1, Number(guests) || 1);
		const formattedTotal = formatCurrencyAmount(totalAmount, currency);
		const bookingRef = String(bookingId || "");
		const invoiceRef = String(referenceNumber || "");
		const subject = "Booking Confirmed! Your Manzenia Reservation is Successful";

		const rows = [
			{ label: "Guest Name", value: safeCustomer },
			{ label: "Hotel", value: safeHotel, highlight: true },
			...(safeLocation ? [{ label: "Location", value: safeLocation }] : []),
			{ label: "Check-in Date", value: checkInStr },
			{ label: "Check-out Date", value: checkOutStr },
			{ label: "Stay Duration", value: `${nightsNum} Night${nightsNum > 1 ? "s" : ""}` },
			{ label: "Guests", value: `${guestsNum} Guest${guestsNum > 1 ? "s" : ""}` },
			{ label: "Total Amount Paid", value: formattedTotal, highlight: true },
			{ label: "Booking Reference ID", value: bookingRef },
			...(invoiceRef ? [{ label: "Invoice Reference", value: invoiceRef }] : []),
			{ label: "Payment Status", value: paymentStatus },
			{ label: "Booking Status", value: bookingStatus },
		];

		const html = renderManzeniaEmailShell({
			title: subject,
			headerSubtitle: "Reservation Confirmation",
			badgeText: bookingStatus,
			badgeBg: "#e6f4ea",
			badgeColor: "#137333",
			heading: "Your reservation is confirmed!",
			introHtml: `Hello <strong>${escapeHtml(safeCustomer)}</strong>, thank you for booking with Manzenia. Your payment has been verified and your stay at <strong>${escapeHtml(safeHotel)}</strong> is confirmed.`,
			rows,
			ctaLabel: receiptUrl ? "View Receipt & Itinerary" : "",
			ctaUrl: receiptUrl,
			supportEmail,
			footerNote: "Sent by Manzenia Hotel Booking",
		});

		const text = [
			`Hello ${safeCustomer},`,
			"",
			"Your Manzenia hotel booking has been confirmed!",
			"",
			`Hotel: ${safeHotel}${safeLocation ? ` (${safeLocation})` : ""}`,
			`Check-in: ${checkInStr}`,
			`Check-out: ${checkOutStr}`,
			`Stay Duration: ${nightsNum} Night${nightsNum > 1 ? "s" : ""}`,
			`Guests: ${guestsNum} Guest${guestsNum > 1 ? "s" : ""}`,
			`Total Amount Paid: ${formattedTotal}`,
			`Booking Reference ID: ${bookingRef}`,
			...(invoiceRef ? [`Invoice Reference: ${invoiceRef}`] : []),
			`Payment Status: ${paymentStatus}`,
			`Booking Status: ${bookingStatus}`,
			...(receiptUrl ? ["", `View Receipt: ${receiptUrl}`] : []),
			"",
			`Need help? Contact Manzenia Support at ${supportEmail || env.SUPPORT_EMAIL}.`,
		].join("\n");

		return { subject, html, text };
	}

	static buildHostBookingNotificationEmail({
		ownerName,
		customerName,
		customerEmail,
		hotelName,
		hotelLocation,
		checkIn,
		checkOut,
		totalNights = 1,
		guests = 1,
		totalAmount,
		currency = "INR",
		bookingId,
		referenceNumber,
		razorpayPaymentStatus = "Paid (Verified via Razorpay)",
		bookingStatus = "Confirmed",
		hostReservationsUrl = "",
		supportEmail = env.SUPPORT_EMAIL,
	}) {
		const safeOwner = String(ownerName || "Host").trim();
		const safeCustomer = String(customerName || "Guest").trim();
		const safeCustomerEmail = String(customerEmail || "").trim().toLowerCase();
		const safeHotel = sanitizeHeaderValue(hotelName || "Hotel Listing");
		const safeLocation = String(hotelLocation || "").trim();
		const checkInStr = formatUtcDate(checkIn);
		const checkOutStr = formatUtcDate(checkOut);
		const nightsNum = Math.max(1, Number(totalNights) || 1);
		const guestsNum = Math.max(1, Number(guests) || 1);
		const formattedTotal = formatCurrencyAmount(totalAmount, currency);
		const bookingRef = String(bookingId || "");
		const invoiceRef = String(referenceNumber || "");
		const subject = `New Hotel Booking Received – ${safeHotel}`;

		const rows = [
			{ label: "Listing Owner", value: safeOwner },
			{ label: "Hotel", value: safeHotel, highlight: true },
			...(safeLocation ? [{ label: "Location", value: safeLocation }] : []),
			{ label: "Guest Name", value: safeCustomer },
			{ label: "Guest Email", value: safeCustomerEmail },
			{ label: "Check-in Date", value: checkInStr },
			{ label: "Check-out Date", value: checkOutStr },
			{ label: "Stay Duration", value: `${nightsNum} Night${nightsNum > 1 ? "s" : ""}` },
			{ label: "Guests", value: `${guestsNum} Guest${guestsNum > 1 ? "s" : ""}` },
			{ label: "Total Booking Amount", value: formattedTotal, highlight: true },
			{ label: "Booking Reference ID", value: bookingRef },
			...(invoiceRef ? [{ label: "Invoice Reference", value: invoiceRef }] : []),
			{ label: "Razorpay Payment Status", value: razorpayPaymentStatus },
			{ label: "Booking Confirmation Status", value: bookingStatus },
		];

		const html = renderManzeniaEmailShell({
			title: subject,
			headerSubtitle: "Host Booking Notification",
			badgeText: "New Booking",
			badgeBg: "#fef3c7",
			badgeColor: "#92400e",
			heading: "You received a new verified booking!",
			introHtml: `Hello <strong>${escapeHtml(safeOwner)}</strong>, great news! <strong>${escapeHtml(safeCustomer)}</strong> has completed payment and confirmed a stay at your property <strong>${escapeHtml(safeHotel)}</strong>.`,
			rows,
			ctaLabel: hostReservationsUrl ? "Manage Host Reservations" : "",
			ctaUrl: hostReservationsUrl,
			supportEmail,
			footerNote: "Sent by Manzenia Host Operations",
		});

		const text = [
			`Hello ${safeOwner},`,
			"",
			`You have received a new confirmed booking for ${safeHotel}!`,
			"",
			`Hotel: ${safeHotel}${safeLocation ? ` (${safeLocation})` : ""}`,
			`Guest Name: ${safeCustomer}`,
			`Guest Email: ${safeCustomerEmail}`,
			`Check-in: ${checkInStr}`,
			`Check-out: ${checkOutStr}`,
			`Stay Duration: ${nightsNum} Night${nightsNum > 1 ? "s" : ""}`,
			`Guests: ${guestsNum} Guest${guestsNum > 1 ? "s" : ""}`,
			`Total Booking Amount: ${formattedTotal}`,
			`Booking Reference ID: ${bookingRef}`,
			...(invoiceRef ? [`Invoice Reference: ${invoiceRef}`] : []),
			`Razorpay Payment Status: ${razorpayPaymentStatus}`,
			`Booking Confirmation Status: ${bookingStatus}`,
			...(hostReservationsUrl ? ["", `Manage Reservations: ${hostReservationsUrl}`] : []),
			"",
			`Need assistance? Contact Manzenia Support at ${supportEmail || env.SUPPORT_EMAIL}.`,
		].join("\n");

		return { subject, html, text };
	}

	static async sendEmail({ to, subject, html, text }) {
		const client = this._getClient();
		const recipient = typeof to === "string" ? to.trim().toLowerCase() : "";
		if (!recipient || !/^\S+@\S+\.\S+$/.test(recipient)) {
			throw AppError.badRequest("Valid recipient email address is required");
		}
		const cleanSubject = sanitizeHeaderValue(subject);
		if (!cleanSubject) {
			throw AppError.badRequest("Email subject is required");
		}

		let result;
		try {
			result = await client.emails.send({
				from: env.RESEND_FROM_EMAIL,
				to: recipient,
				subject: cleanSubject,
				html,
				text,
			});
		} catch (err) {
			throw new AppError(502, `Unable to deliver email via Resend: ${err?.message || "Unknown transport error"}`);
		}

		if (result && result.error) {
			const msg = result.error.message || result.error.name || "Email delivery failed";
			const rawCode = Number(result.error.statusCode);
			const statusCode =
				rawCode >= 400 && rawCode < 500 && rawCode !== 429 ? rawCode : 502;
			throw new AppError(statusCode, `Email delivery failed: ${msg}`);
		}

		return {
			id: result?.data?.id || null,
		};
	}

	static async sendEmailWithRetry(
		emailPayload,
		{
			maxAttempts = env.EMAIL_RETRY_ATTEMPTS,
			baseDelayMs = env.EMAIL_RETRY_BASE_DELAY_MS,
		} = {},
	) {
		const totalAttempts = Math.max(1, Number(maxAttempts) || 1);
		const delayBase = Math.max(10, Number(baseDelayMs) || 150);
		let lastError = null;

		for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
			try {
				const result = await this.sendEmail(emailPayload);
				return {
					...result,
					attempts: attempt,
				};
			} catch (err) {
				lastError = err;
				const statusCode = Number(err?.statusCode) || 500;
				const isRetryable = (statusCode >= 500 && statusCode !== 503) || statusCode === 429;
				if (!isRetryable || attempt >= totalAttempts) {
					err.attempts = attempt;
					throw err;
				}
				const backoffMs = delayBase * Math.pow(2, attempt - 1);
				await new Promise((resolve) => setTimeout(resolve, backoffMs));
			}
		}

		if (lastError) {
			lastError.attempts = totalAttempts;
			throw lastError;
		}
		throw new AppError(502, "Email delivery failed after retries");
	}

	static async sendVerificationOtpEmail({ to, fullName, otpCode, ttlSeconds }) {
		const ttlMinutes = Math.max(1, Math.round((Number(ttlSeconds) || 300) / 60));
		const { subject, html, text } = this.buildOtpEmailContent({
			fullName,
			otpCode,
			ttlMinutes,
		});
		return await this.sendEmail({
			to,
			subject,
			html,
			text,
		});
	}

	static async sendCustomerBookingConfirmationEmail({ to, ...details }) {
		const { subject, html, text } = this.buildCustomerBookingConfirmationEmail(details);
		return await this.sendEmailWithRetry({
			to,
			subject,
			html,
			text,
		});
	}

	static async sendHostBookingNotificationEmail({ to, ...details }) {
		const { subject, html, text } = this.buildHostBookingNotificationEmail(details);
		return await this.sendEmailWithRetry({
			to,
			subject,
			html,
			text,
		});
	}

	/**
	 * Build an administrator alert email for support tickets, customer replies, or booking exception requests.
	 * Never includes guest access tokens or sensitive credentials.
	 */
	static buildSupportAdminAlertEmail({
		eventType = "ticket_created",
		priority = "medium",
		ticketId = "",
		title = "",
		summary = "",
		category = "general_enquiry",
		actorName = "Customer",
		actionUrl = "",
		supportEmail = env.SUPPORT_EMAIL,
	}) {
		const cleanPriority = String(priority || "medium").trim().toUpperCase();
		const cleanEvent = String(eventType || "ticket_created")
			.replace(/_/g, " ")
			.trim()
			.toUpperCase();
		const safeTitle = sanitizeHeaderValue(title || `Manzenia Support Alert (${ticketId || cleanEvent})`);
		const safeSummary = String(summary || "").trim();
		const safeActor = String(actorName || "Customer").trim();
		const safeCategory = String(category || "general_enquiry").trim();
		const safeTicketId = String(ticketId || "Support Queue").trim();

		const isHighUrgency = priority === "urgent" || priority === "high";
		const badgeBg = priority === "urgent" ? "#fee2e2" : isHighUrgency ? "#fef3c7" : "#e6f4ea";
		const badgeColor = priority === "urgent" ? "#991b1b" : isHighUrgency ? "#92400e" : "#137333";

		const rows = [
			...(ticketId ? [{ label: "Ticket Reference", value: safeTicketId, highlight: true }] : []),
			{ label: "Alert Type", value: cleanEvent },
			{ label: "Priority", value: cleanPriority, highlight: isHighUrgency },
			{ label: "Category", value: safeCategory },
			{ label: "Submitted By", value: safeActor },
			...(safeSummary ? [{ label: "Summary", value: safeSummary.slice(0, 320) }] : []),
		];

		const subject = `[Manzenia Support][${cleanPriority}] ${safeTitle}`;
		const html = renderManzeniaEmailShell({
			title: subject,
			headerSubtitle: "Customer Support Operations Alert",
			badgeText: cleanPriority,
			badgeBg,
			badgeColor,
			heading: safeTitle,
			introHtml: `A customer support event (<strong>${escapeHtml(cleanEvent)}</strong>) requires administrator attention on Manzenia.`,
			rows,
			ctaLabel: actionUrl ? "Open in Support Console" : "",
			ctaUrl: actionUrl,
			supportEmail,
			footerNote: "Sent by Manzenia Customer Support System",
		});

		const text = [
			`Manzenia Admin Support Alert [${cleanPriority}]`,
			`Event: ${cleanEvent}`,
			...(ticketId ? [`Ticket ID: ${safeTicketId}`] : []),
			`Category: ${safeCategory}`,
			`Submitted By: ${safeActor}`,
			...(safeSummary ? ["", `Summary: ${safeSummary}`] : []),
			...(actionUrl ? ["", `Review in Admin Console: ${actionUrl}`] : []),
		].join("\n");

		return { subject, html, text };
	}

	/**
	 * Build a customer or guest email notification for ticket confirmations, admin replies, status updates, or booking decisions.
	 */
	static buildSupportCustomerNotificationEmail({
		eventType = "ticket_created",
		recipientName = "Customer",
		ticketId = "",
		title = "",
		message = "",
		status = "",
		actionUrl = "",
		supportEmail = env.SUPPORT_EMAIL,
	}) {
		const safeName = String(recipientName || "Customer").trim();
		const cleanEvent = String(eventType || "ticket_created")
			.replace(/_/g, " ")
			.trim()
			.toUpperCase();
		const safeTitle = sanitizeHeaderValue(title || `Update on Support Request ${ticketId}`);
		const safeMessage = String(message || "").trim();
		const safeTicketId = String(ticketId || "").trim();
		const safeStatus = String(status || "").trim();

		const isResolved = eventType === "ticket_resolved" || safeStatus === "resolved";
		const badgeBg = isResolved ? "#e6f4ea" : "#e0f2fe";
		const badgeColor = isResolved ? "#137333" : "#075985";
		const badgeLabel = safeStatus ? safeStatus.replace(/_/g, " ") : cleanEvent;

		const rows = [
			{ label: "Customer", value: safeName },
			...(safeTicketId ? [{ label: "Support Ticket ID", value: safeTicketId, highlight: true }] : []),
			...(safeStatus ? [{ label: "Current Status", value: safeStatus.replace(/_/g, " ").toUpperCase() }] : []),
			...(safeMessage ? [{ label: "Update Details", value: safeMessage.slice(0, 450) }] : []),
		];

		const subject = safeTicketId
			? `[Manzenia Support] ${safeTitle} (${safeTicketId})`
			: `[Manzenia Support] ${safeTitle}`;

		const html = renderManzeniaEmailShell({
			title: subject,
			headerSubtitle: "Customer Support Update",
			badgeText: badgeLabel,
			badgeBg,
			badgeColor,
			heading: safeTitle,
			introHtml: `Hello <strong>${escapeHtml(safeName)}</strong>, here is an update regarding your customer support request with Manzenia.`,
			rows,
			ctaLabel: actionUrl ? "View Support Update" : "",
			ctaUrl: actionUrl,
			supportEmail,
			footerNote: "Sent by Manzenia Customer Support",
		});

		const text = [
			`Hello ${safeName},`,
			"",
			safeTitle,
			...(safeTicketId ? [`Ticket ID: ${safeTicketId}`] : []),
			...(safeStatus ? [`Current Status: ${safeStatus}`] : []),
			...(safeMessage ? ["", safeMessage] : []),
			...(actionUrl ? ["", `Track updates: ${actionUrl}`] : []),
			"",
			`Manzenia Support: ${supportEmail || env.SUPPORT_EMAIL}`,
		].join("\n");

		return { subject, html, text };
	}

	/**
	 * Build a property-host email notification when a customer creates, replies to,
	 * or escalates a support ticket linked to one of the host's booked properties.
	 */
	static buildSupportHostNotificationEmail({
		eventType = "host_ticket_assigned",
		priority = "medium",
		recipientName = "Property Host",
		ticketId = "",
		title = "",
		message = "",
		category = "booking",
		actorName = "Guest",
		status = "",
		actionUrl = "",
		supportEmail = env.SUPPORT_EMAIL,
	}) {
		const safeHost = String(recipientName || "Property Host").trim();
		const cleanPriority = String(priority || "medium").trim().toUpperCase();
		const cleanEvent = String(eventType || "host_ticket_assigned")
			.replace(/_/g, " ")
			.trim()
			.toUpperCase();
		const safeTitle = sanitizeHeaderValue(title || `Property Support Ticket (${ticketId})`);
		const safeMessage = String(message || "").trim();
		const safeTicketId = String(ticketId || "").trim();
		const safeCategory = String(category || "booking").trim();
		const safeActor = String(actorName || "Guest").trim();
		const safeStatus = String(status || "").trim();

		const isUrgent = priority === "urgent" || eventType === "ticket_escalated" || eventType === "host_sla_overdue";
		const badgeBg = isUrgent ? "#fee2e2" : "#fef3c7";
		const badgeColor = isUrgent ? "#991b1b" : "#92400e";

		const rows = [
			{ label: "Property Host", value: safeHost },
			...(safeTicketId ? [{ label: "Support Ticket ID", value: safeTicketId, highlight: true }] : []),
			{ label: "Notification Event", value: cleanEvent },
			{ label: "Priority", value: cleanPriority, highlight: isUrgent },
			{ label: "Category", value: safeCategory },
			{ label: "Customer", value: safeActor },
			...(safeStatus ? [{ label: "Current Status", value: safeStatus.replace(/_/g, " ").toUpperCase() }] : []),
			...(safeMessage ? [{ label: "Details", value: safeMessage.slice(0, 420) }] : []),
		];

		const subject = safeTicketId
			? `[Manzenia Host Support][${cleanPriority}] ${safeTitle} (${safeTicketId})`
			: `[Manzenia Host Support][${cleanPriority}] ${safeTitle}`;

		const html = renderManzeniaEmailShell({
			title: subject,
			headerSubtitle: "Property Host Ticket Resolution",
			badgeText: cleanPriority,
			badgeBg,
			badgeColor,
			heading: safeTitle,
			introHtml: `Hello <strong>${escapeHtml(safeHost)}</strong>, a guest support update requires your attention as the verified property host.`,
			rows,
			ctaLabel: actionUrl ? "Manage Ticket in Host Portal" : "",
			ctaUrl: actionUrl,
			supportEmail,
			footerNote: "Sent by Manzenia Host Support Operations",
		});

		const text = [
			`Hello ${safeHost},`,
			"",
			safeTitle,
			...(safeTicketId ? [`Ticket ID: ${safeTicketId}`] : []),
			`Event: ${cleanEvent}`,
			`Priority: ${cleanPriority}`,
			...(safeStatus ? [`Current Status: ${safeStatus}`] : []),
			...(safeMessage ? ["", safeMessage] : []),
			...(actionUrl ? ["", `Manage in Host Portal: ${actionUrl}`] : []),
			"",
			`Manzenia Support: ${supportEmail || env.SUPPORT_EMAIL}`,
		].join("\n");

		return { subject, html, text };
	}

	/**
	 * Dispatch a customer support email notification using EmailService's retry-capable Resend client.
	 */
	static async sendSupportNotificationEmail({ to, mode = "admin", ...details }) {
		const payload =
			mode === "customer" || mode === "guest"
				? this.buildSupportCustomerNotificationEmail(details)
				: mode === "host"
					? this.buildSupportHostNotificationEmail(details)
					: this.buildSupportAdminAlertEmail(details);

		return await this.sendEmailWithRetry({
			to,
			subject: payload.subject,
			html: payload.html,
			text: payload.text,
		});
	}
}

module.exports = EmailService;

const SENSITIVE_CREDENTIAL_PATTERNS = [
	{
		name: "api_key",
		rx: /\bAIza[0-9A-Za-z_-]{8,}\b|\bre_[0-9A-Za-z_]{8,}\b/g,
		replacement: "[REDACTED_KEY]",
	},
	{
		name: "auth_token",
		rx: /\bBearer\s+[A-Za-z0-9._-]{8,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b|(?:connect\.sid|manzenia\.sid|x-csrf-token|access_token|refresh_token)\s*[:=]\s*[^\s,;]+/gi,
		replacement: "[REDACTED_TOKEN]",
	},
	{
		name: "password",
		rx: /(?:my\s+)?(?:password|passcode|pwd|login\s*pass)(?:\s+is|\s*[:=])\s*[^\s,;]{3,}/gi,
		replacement: "[REDACTED_PASSWORD]",
	},
	{
		name: "card_number",
		rx: /\b(?:\d[ -]*?){13,19}\b/g,
		replacement: "[REDACTED_CARD]",
	},
	{
		name: "cvv_pin_otp",
		rx: /\b(?:cvv2?|cvc|upi\s*pin|m-?pin|atm\s*pin|pin(?:\s*code)?|otp)(?:\s+is|\s*[:=]?)\s*\d{3,8}\b/gi,
		replacement: "[REDACTED_SECRET_CODE]",
	},
	{
		name: "bank_ifsc_account",
		rx: /\b[A-Z]{4}0[A-Z0-9]{6}\b|\b(?:bank\s*(?:account|a\/c|acct)|account\s*(?:no|number)|a\/c\s*(?:no)?)(?:\s*is|\s*[:=])?\s*[A-Z0-9-]{6,22}\b/gi,
		replacement: "[REDACTED_BANK_DETAIL]",
	},
	{
		name: "gov_id",
		rx: /\b[A-Z]{5}\d{4}[A-Z]\b|\b(?:aadhaar|aadhar)(?:\s*(?:no|number))?(?:\s*[:=]?\s*\d{4}[\s-]?\d{4}[\s-]?\d{4})?\b/gi,
		replacement: "[REDACTED_GOV_ID]",
	},
];

const CONTACT_PII_PATTERNS = [
	{
		name: "email",
		rx: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
		replacement: "[REDACTED_EMAIL]",
	},
	{
		name: "phone",
		rx: /(?:\+\d{1,3}[-.\s]+)?(?:\(\d{3}\)[-.\s]?\d{3}[-.\s]?\d{4}\b|\b\d{3}[-.\s]\d{3,4}[-.\s]\d{4}\b|\b\d{5}[-.\s]\d{5}\b|\b\d{10,12}\b)/g,
		replacement: "[REDACTED_PHONE]",
	},
	{
		name: "key_param",
		rx: /([?&](?:key|api_key|token|secret|_csrf)=)[^&\s]+/gi,
		replacement: "$1[REDACTED]",
	},
];

const PROMPT_INJECTION_CONTROL_RX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

class SupportPrivacyService {
	/**
	 * Scrub credentials, payment cards, UPI PINs, bank numbers, gov IDs, and personal contact PII
	 * from arbitrary text before sending data to Gemini or persisting logs.
	 */
	static inspectAndScrubText(rawText) {
		let scrubbed = String(rawText ?? "");
		const credentialHits = [];
		const contactPiiHits = [];

		for (const pattern of SENSITIVE_CREDENTIAL_PATTERNS) {
			pattern.rx.lastIndex = 0;
			if (pattern.rx.test(scrubbed)) {
				credentialHits.push(pattern.name);
				pattern.rx.lastIndex = 0;
				scrubbed = scrubbed.replace(pattern.rx, pattern.replacement);
			}
		}

		for (const pattern of CONTACT_PII_PATTERNS) {
			pattern.rx.lastIndex = 0;
			if (pattern.rx.test(scrubbed)) {
				contactPiiHits.push(pattern.name);
				pattern.rx.lastIndex = 0;
				scrubbed = scrubbed.replace(pattern.rx, pattern.replacement);
			}
		}

		return {
			scrubbedText: scrubbed.trim(),
			hadSensitiveCredentials: credentialHits.length > 0,
			hadContactPii: contactPiiHits.length > 0,
			redactions: Array.from(new Set([...credentialHits, ...contactPiiHits])),
		};
	}

	/**
	 * Sanitize natural-language input before embedding inside an untrusted Gemini prompt block.
	 */
	static sanitizePromptInput(rawText, maxLen = 1200) {
		const { scrubbedText } = this.inspectAndScrubText(rawText);
		const noCtrl = scrubbedText.replace(PROMPT_INJECTION_CONTROL_RX, " ");
		// Neutralize attempts to mimic XML/prompt boundaries
		const normalizedDelimiters = noCtrl
			.replace(/<\/?(?:system|assistant|developer|instruction|user_message)[^>]*>/gi, "[bracketed_tag]");
		return normalizedDelimiters.slice(0, maxLen).trim();
	}

	/**
	 * Prepare bounded, PII-scrubbed conversation turns for Gemini context (excludes system notices).
	 */
	static sanitizeHistoryForGemini(turns = [], maxTurns = 6) {
		if (!Array.isArray(turns)) return [];
		return turns
			.filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.text === "string")
			.slice(-maxTurns)
			.map((t) => ({
				role: t.role === "assistant" ? "assistant" : "user",
				language: t.language || "en",
				text: this.sanitizePromptInput(t.text, 400),
			}))
			.filter((t) => t.text.length > 0);
	}

	/**
	 * Redact secrets/emails from diagnostic logs or error strings.
	 */
	static redactForLogs(value) {
		return this.inspectAndScrubText(value).scrubbedText;
	}
}

module.exports = SupportPrivacyService;

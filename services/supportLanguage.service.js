const { SUPPORT_LANGUAGES } = require("../utils/supportHelpers");

const DEVANAGARI_RX = /[\u0900-\u097F]/g;
const ARABIC_RX = /[\u0600-\u06FF]/g;
const NON_LATIN_OTHER_RX = /[\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0980-\u0CFF]/g;
const LATIN_WORD_RX = /[a-zA-Z]{2,}/g;

// High-signal Romanized Hindi / Hinglish terms (2+ matches or unambiguous single phrase triggers Hindi)
const STRONG_HINGLISH_WORDS = new Set([
	"namaste",
	"sahayata",
	"dhanyawad",
	"dhanyavad",
	"shukriya",
	"bhugtan",
	"raseed",
	"rasid",
	"samasya",
	"krpiya",
	"kripaya",
	"kripya",
	"buking",
]);

const HINGLISH_WORDS = new Set([
	"namaste",
	"sahayata",
	"dhanyawad",
	"dhanyavad",
	"shukriya",
	"bhugtan",
	"raseed",
	"rasid",
	"samasya",
	"kripaya",
	"kripya",
	"madad",
	"mera",
	"meri",
	"mere",
	"aap",
	"aapka",
	"kya",
	"kaise",
	"kab",
	"kyun",
	"kyu",
	"kahan",
	"paisa",
	"paise",
	"wapas",
	"wapsi",
	"radd",
	"nahi",
	"nhi",
	"chahiye",
	"hoga",
	"hogi",
	"hua",
	"hui",
	"gaya",
	"gayi",
	"karna",
	"karo",
	"karen",
	"karein",
	"batao",
	"bataiye",
	"dikkat",
	"khata",
	"jaankari",
	"jankari",
	"milega",
	"milegi",
	"hai",
	"hain",
	"ho",
	"ruk",
	"kat",
	"buking",
	"puchna",
]);

const SPANISH_HINTS = /\b(hola|ayuda|reserva|cancelar|reembolso|pago|gracias|puedo|tengo|cuenta|problema)\b|[áéíóúñ¿¡]/i;
const FRENCH_HINTS = /\b(bonjour|aide|réservation|reservation|annuler|remboursement|paiement|merci|compte|problème)\b/i;
const GERMAN_HINTS = /\b(hallo|hilfe|buchung|stornieren|stornierung|rückerstattung|zahlung|danke|konto)\b|[äöüß]/i;

const ENGLISH_SUPPORT_STOPWORDS = new Set([
	"how",
	"what",
	"when",
	"where",
	"why",
	"which",
	"can",
	"could",
	"please",
	"help",
	"my",
	"booking",
	"cancel",
	"cancellation",
	"refund",
	"payment",
	"account",
	"login",
	"password",
	"listing",
	"property",
	"price",
	"policy",
	"ticket",
	"support",
	"human",
	"admin",
	"need",
	"want",
	"issue",
	"status",
]);

const PRIMARY_SUPPORTED_LANGUAGES = new Set(["en", "hi"]);

class SupportLanguageService {
	/**
	 * Detect message language (prioritizing English & Hindi, handling mixed-language text,
	 * preserving session preference on ambiguous utterances, and allowing extensible language hints).
	 */
	static detectLanguage(text = "", { preferredLanguage = "en", explicitLanguage = "" } = {}) {
		const normalizedPref = SUPPORT_LANGUAGES.includes(preferredLanguage)
			? preferredLanguage
			: "en";
		const normalizedExplicit = SUPPORT_LANGUAGES.includes(explicitLanguage)
			? explicitLanguage
			: "";

		const input = String(text || "").trim();
		if (!input) {
			const lang = normalizedExplicit || normalizedPref;
			return {
				detectedLanguage: lang,
				preferredLanguage: lang,
				isMixedLanguage: false,
				script: "none",
				confidence: 0.6,
				reliablySupported: PRIMARY_SUPPORTED_LANGUAGES.has(lang),
			};
		}

		const devanagariMatches = input.match(DEVANAGARI_RX) || [];
		const arabicMatches = input.match(ARABIC_RX) || [];
		const otherScriptMatches = input.match(NON_LATIN_OTHER_RX) || [];
		const latinWords = input.match(LATIN_WORD_RX) || [];

		// 1. Hindi Devanagari script (with optional English mixed terms)
		if (devanagariMatches.length >= 2 || (devanagariMatches.length === 1 && latinWords.length === 0)) {
			const englishWordCount = latinWords.filter((w) =>
				ENGLISH_SUPPORT_STOPWORDS.has(w.toLowerCase()),
			).length;
			return {
				detectedLanguage: "hi",
				preferredLanguage: "hi",
				isMixedLanguage: englishWordCount > 0 || latinWords.length >= 2,
				script: latinWords.length > 0 ? "devanagari_mixed" : "devanagari",
				confidence: 0.98,
				reliablySupported: true,
			};
		}

		// 2. Non-Latin unsupported scripts -> graceful extensible fallback
		if (arabicMatches.length >= 2) {
			return {
				detectedLanguage: "ar",
				preferredLanguage: "ar",
				isMixedLanguage: latinWords.length > 0,
				script: "arabic",
				confidence: 0.9,
				reliablySupported: false,
			};
		}

		if (otherScriptMatches.length >= 2) {
			return {
				detectedLanguage: "other",
				preferredLanguage: "other",
				isMixedLanguage: latinWords.length > 0,
				script: "other",
				confidence: 0.85,
				reliablySupported: false,
			};
		}

		// 3. Romanized Hindi / Hinglish detection
		const lowerTokens = latinWords.map((w) => w.toLowerCase());
		const hinglishHits = lowerTokens.filter((w) => HINGLISH_WORDS.has(w));
		const strongHits = lowerTokens.filter((w) => STRONG_HINGLISH_WORDS.has(w));
		const englishHits = lowerTokens.filter((w) => ENGLISH_SUPPORT_STOPWORDS.has(w));

		if (hinglishHits.length >= 2 || strongHits.length >= 1) {
			return {
				detectedLanguage: "hi",
				preferredLanguage: "hi",
				isMixedLanguage: true,
				script: "latin_hinglish",
				confidence: 0.88,
				reliablySupported: true,
			};
		}

		// 4. Optional European languages (allow expansion gracefully)
		if (SPANISH_HINTS.test(input) && englishHits.length <= 1) {
			return {
				detectedLanguage: "es",
				preferredLanguage: "es",
				isMixedLanguage: englishHits.length > 0,
				script: "latin",
				confidence: 0.78,
				reliablySupported: false,
			};
		}
		if (FRENCH_HINTS.test(input) && englishHits.length <= 1) {
			return {
				detectedLanguage: "fr",
				preferredLanguage: "fr",
				isMixedLanguage: englishHits.length > 0,
				script: "latin",
				confidence: 0.78,
				reliablySupported: false,
			};
		}
		if (GERMAN_HINTS.test(input) && englishHits.length <= 1) {
			return {
				detectedLanguage: "de",
				preferredLanguage: "de",
				isMixedLanguage: englishHits.length > 0,
				script: "latin",
				confidence: 0.78,
				reliablySupported: false,
			};
		}

		// 5. English text (even if conversation was previously another language, clear English switches cleanly)
		if (latinWords.length >= 2 || englishHits.length >= 1) {
			const useExplicitHi = normalizedExplicit === "hi" && latinWords.length <= 2 && englishHits.length === 0;
			const finalLang = useExplicitHi ? "hi" : "en";
			return {
				detectedLanguage: finalLang,
				preferredLanguage: finalLang,
				isMixedLanguage: false,
				script: "latin",
				confidence: 0.9,
				reliablySupported: true,
			};
		}

		// 6. Ambiguous / short numeric / punctuation-only message: preserve explicit or conversation language
		const preserved = normalizedExplicit || normalizedPref || "en";
		return {
			detectedLanguage: preserved,
			preferredLanguage: preserved,
			isMixedLanguage: false,
			script: "ambiguous",
			confidence: 0.55,
			reliablySupported: PRIMARY_SUPPORTED_LANGUAGES.has(preserved),
		};
	}

	/**
	 * Localized UI, security warnings, auth prompts, and fallback copy (EN + HI + extensible fallback).
	 */
	static getCopy(language = "en") {
		const isHi = language === "hi";
		if (isHi) {
			return {
				language: "hi",
				welcome:
					"नमस्ते! मैं मंज़ेनिया (Manzenia) का AI कस्टमर सपोर्ट असिस्टेंट हूँ। मैं बुकिंग, भुगतान, रद्दीकरण, रिफंड, लॉगिन और वेबसाइट नेविगेशन में आपकी 24/7 मदद कर सकता हूँ।",
				suggestedPrompts: [
					"मेरी बुकिंग रद्द करने पर रिफंड नियम क्या हैं?",
					"Razorpay या UPI से भुगतान कैसे करें?",
					"मेरा ईमेल सत्यापन OTP नहीं आया",
					"मेरी बुकिंग की स्थिति जाँचें",
				],
				sensitiveWarning:
					"सुरक्षा के लिए कृपया चैट में पासवर्ड, OTP, कार्ड नंबर, CVV, UPI PIN या बैंक विवरण कभी साझा न करें। हमने आपकी संवेदनशील जानकारी सुरक्षित रूप से छिपा दी है।",
				chatbotDisabledFallback:
					"AI चैटबॉट अभी अस्थायी रूप से बंद है। आप नीचे दिए गए सत्यापित FAQ देख सकते हैं या लॉगिन करने के बाद सहायता टीम के लिए सपोर्ट टिकट बना सकते हैं।",
				authRequiredBooking:
					"आपकी गोपनीयता और सुरक्षा के लिए, निजी बुकिंग विवरण, रद्दीकरण, रिफंड की स्थिति देखने या नया सपोर्ट टिकट बनाने हेतु कृपया अपने मंज़ेनिया खाते में लॉगिन (/login) करें।",
				adminRequiredNotice:
					"इस समस्या के लिए हमारे सहायता प्रशासक (Administrator) की समीक्षा आवश्यक है। कृपया लॉगिन करने के बाद एक सपोर्ट टिकट बनाएं ताकि एडमिन टीम आपकी सहायता कर सके। ध्यान दें: स्वचालित AI सहायक 24/7 उपलब्ध है, जबकि मानव एडमिन उत्तर वास्तविक उपलब्धता पर निर्भर करता है।",
				loginRequiredForTicketNote:
					"सपोर्ट टिकट केवल खाते में लॉगिन (/login) करने के बाद ही बनाया जा सकता है।",
				noKbMatchFallback:
					"क्षमा करें, इस विषय पर मेरे पास पर्याप्त सत्यापित जानकारी नहीं है। कृपया अधिक स्पष्ट विवरण दें या एडमिनिस्ट्रेटर सहायता के लिए लॉगिन करके सपोर्ट टिकट बनाएं।",
				unsupportedLanguageNotice:
					"मैं मुख्य रूप से अंग्रेज़ी (English) और हिंदी (Hindi) में सबसे विश्वसनीय सहायता प्रदान करता हूँ। मुख्य नीतिगत शर्तों के सटीक अर्थ के लिए कृपया अंग्रेज़ी या हिंदी में पूछें।",
			};
		}

		const isOther = !PRIMARY_SUPPORTED_LANGUAGES.has(language);
		return {
			language: isOther ? "en" : "en",
			welcome:
				"Hello! I am Manzenia's AI Customer Support Assistant. Ask me about bookings, payments, cancellations, refunds, login/OTP help, hosting listings, or website navigation — 24/7.",
			suggestedPrompts: [
				"What is Manzenia's cancellation and refund policy?",
				"How do I complete payment via Razorpay or UPI?",
				"I need help logging in or verifying OTP",
				"Check the status of my booking",
			],
			sensitiveWarning:
				"For your security, please never share passwords, OTP codes, payment card numbers, CVV, UPI PINs, or bank account credentials in chat. Sensitive details have been redacted before processing.",
			chatbotDisabledFallback:
				"The live AI customer support assistant is currently paused by administrators. You can browse verified FAQs below or log in to submit a support ticket.",
			authRequiredBooking:
				"For your privacy and security, viewing private booking details, payment records, cancellations, refund status, or creating a support ticket requires signing in to your Manzenia account (/login).",
			adminRequiredNotice:
				"Administrator assistance is recommended for this issue. Please log in and submit a support ticket so our team can review it (AI support is automated 24/7; human administrator response times depend on availability).",
			loginRequiredForTicketNote:
				"Support tickets can only be generated after logging in to your Manzenia account (/login).",
			noKbMatchFallback:
				"I do not have enough verified knowledge-base details to answer that reliably yet. Would you like to rephrase your question or log in to create a support ticket for administrator assistance?",
			unsupportedLanguageNotice: isOther
				? "Note: Manzenia support currently guarantees verified accuracy primarily in English and Hindi. Here is verified guidance in English (with key policy terms preserved):"
				: "",
		};
	}
}

module.exports = SupportLanguageService;

const env = require("../config/env");

/**
 * Verified Manzenia public website knowledge items (FAQs, Guides, and Official Policies)
 * sourced strictly from existing Manzenia templates, pricing rules, auth flows, and booking behavior.
 * Supports English (canonical) and Hindi translations out of the box.
 */
function buildDefaultSupportKnowledgeSeed() {
	const supportEmail = env.SUPPORT_EMAIL || "manzenia@surajdeepkumarmehta.dev";

	return [
		{
			slug: "how-manzenia-works",
			type: "article",
			category: "general",
			title: "How Manzenia Works & Exploring Verified Stays",
			summary: "Learn how to browse vacation rentals, compare transparent pricing, and book stays on Manzenia.",
			content:
				"Manzenia is a curated vacation rental and boutique accommodation marketplace connecting travelers with independent hosts. You can browse properties on /listings, filter by destination, dates, guests, bedrooms, price range, property type, category, and amenities, view property locations on interactive maps, read 6-dimensional guest reviews, and reserve stays online with instant availability checks.",
			keywords: ["manzenia", "how it works", "about", "browse", "stays", "hotels", "villas", "explore"],
			isOfficialPolicy: false,
			policySourceUrl: "/home",
			isPublished: true,
			displayOrder: 1,
			translations: {
				hi: {
					title: "Manzenia कैसे काम करता है और प्रॉपर्टी कैसे खोजें",
					summary: "Manzenia पर वेकेशन रेंटल खोजने, पारदर्शी कीमत देखने और बुकिंग करने की पूरी जानकारी।",
					content:
						"Manzenia एक वेकेशन रेंटल और बुटीक स्टे मार्केटप्लेस है जो यात्रियों को प्रॉपर्टी होस्ट से जोड़ता है। आप /listings पर शहर, तारीख, मेहमानों की संख्या, बेडरूम, बजट, प्रॉपर्टी प्रकार और सुविधाओं के अनुसार स्टे खोज सकते हैं, रिव्यू पढ़ सकते हैं और ऑनलाइन बुकिंग कर सकते हैं।",
					keywords: ["manzenia", "कैसे काम करता है", "खोजें", "होटल", "विला", "बुकिंग"],
				},
			},
		},
		{
			slug: "website-navigation-guide",
			type: "faq",
			category: "general",
			title: "How Do I Navigate Key Pages on Manzenia?",
			summary: "Quick directory of Manzenia pages for listings, trips, profile, hosting, and legal policies.",
			content:
				"Use the top navigation bar or footer links to access: Homepage (/home), All Stays & Search (/listings), My Bookings & Trips (/bookings), Profile & Saved Address (/profile), Messages Inbox (/messages), Notifications (/notifications), Host Dashboard (/host/dashboard), Host Your Home (/listings/new), Privacy Policy (/privacy), Terms of Service (/terms), and Customer Support (/support).",
			keywords: ["navigate", "navigation", "pages", "links", "where to find", "menu", "url", "routes"],
			isOfficialPolicy: false,
			policySourceUrl: "/listings",
			isPublished: true,
			displayOrder: 2,
			translations: {
				hi: {
					title: "Manzenia वेबसाइट पर मुख्य पेज कहाँ मिलेंगे?",
					summary: "लिस्टिंग, बुकिंग, प्रोफ़ाइल, होस्ट डैशबोर्ड और सहायता पेजों की त्वरित मार्गदर्शिका।",
					content:
						"ऊपरी नेविगेशन बार या फ़ुटर से आप इन पेजों पर जा सकते हैं: होमपेज (/home), सभी होटल व स्टे (/listings), मेरी बुकिंग (/bookings), प्रोफ़ाइल (/profile), संदेश (/messages), सूचनाएं (/notifications), होस्ट डैशबोर्ड (/host/dashboard), नई प्रॉपर्टी जोड़ें (/listings/new), गोपनीयता नीति (/privacy), सेवा की शर्तें (/terms), और ग्राहक सहायता (/support)।",
					keywords: ["पेज", "नेविगेशन", "कहाँ", "लिंक", "मेनू"],
				},
			},
		},
		{
			slug: "signup-and-email-otp-verification",
			type: "faq",
			category: "account",
			title: "How Do Registration and Email OTP Verification Work?",
			summary: "Requirements for creating a Manzenia account and verifying your 6-digit email OTP code.",
			content:
				"To sign up at /signup, provide your full name, valid email address, a strong password (at least 8 characters including uppercase, lowercase, and a number), residential/billing address, and accept the Terms of Service and Privacy Policy. Manzenia sends a 6-digit one-time verification code (OTP) to your email. The OTP expires in 5 minutes, allows up to 5 verification attempts, and can be resent at /verify-email after a 60-second cooldown. Email verification is required before signing in.",
			keywords: ["signup", "register", "account", "otp", "verify email", "login", "password", "code"],
			isOfficialPolicy: false,
			policySourceUrl: "/signup",
			isPublished: true,
			displayOrder: 3,
			translations: {
				hi: {
					title: "रजिस्ट्रेशन और ईमेल OTP वेरिफिकेशन कैसे होता है?",
					summary: "नया Manzenia अकाउंट बनाने और 6-अंकीय ईमेल OTP सत्यापित करने की प्रक्रिया।",
					content:
						"/signup पर अकाउंट बनाने के लिए पूरा नाम, ईमेल, मजबूत पासवर्ड (कम से कम 8 अक्षर, बड़ा अक्षर, छोटा अक्षर और एक अंक), पता और नियम व शर्तों की स्वीकृति आवश्यक है। इसके बाद आपके ईमेल पर 6-अंकीय OTP भेजा जाता है जो 5 मिनट तक मान्य रहता है (अधिकतम 5 प्रयास, 60 सेकंड बाद पुनः भेजने का विकल्प)। लॉगिन से पहले ईमेल सत्यापन अनिवार्य है।",
					keywords: ["रजिस्टर", "साइनअप", "अकाउंट", "ओटीपी", "ईमेल", "लॉगिन", "पासवर्ड"],
				},
			},
		},
		{
			slug: "login-and-password-troubleshooting",
			type: "article",
			category: "account",
			title: "Troubleshooting Login, Account Lockout, and Password Updates",
			summary: "Steps to resolve login errors, temporary lockouts, unverified email redirects, and password changes.",
			content:
				"You can log in at /login using your username or registered email address. If your email is not verified yet, you will be redirected to /verify-email to enter or resend your 6-digit OTP. After 10 consecutive failed login attempts, accounts lock temporarily for 15 minutes for security. Signed-in users can update their profile details or change their password anytime at /profile/edit (changing your password automatically invalidates older active sessions). Login email cannot be changed directly without verification; contact support if you lose email access.",
			keywords: ["login", "locked", "password", "forgot", "access", "troubleshoot", "session", "profile"],
			isOfficialPolicy: false,
			policySourceUrl: "/login",
			isPublished: true,
			displayOrder: 4,
			translations: {
				hi: {
					title: "लॉगिन समस्याएं, अकाउंट लॉक और पासवर्ड बदलने का तरीका",
					summary: "लॉगिन त्रुटि, अस्थायी लॉक, ईमेल सत्यापन और पासवर्ड अपडेट की सहायता।",
					content:
						"आप /login पर यूज़रनेम या पंजीकृत ईमेल से साइन इन कर सकते हैं। यदि आपका ईमेल सत्यापित नहीं है तो आपको /verify-email पर भेजा जाएगा। सुरक्षा के लिए लगातार 10 गलत प्रयासों के बाद अकाउंट 15 मिनट के लिए अस्थायी रूप से लॉक हो जाता है। लॉगिन करने के बाद आप /profile/edit से प्रोफ़ाइल या पासवर्ड बदल सकते हैं।",
					keywords: ["लॉगिन", "पासवर्ड", "लॉक", "समस्या", "प्रोफ़ाइल"],
				},
			},
		},
		{
			slug: "property-search-and-filtering",
			type: "faq",
			category: "listings",
			title: "How Do I Search and Filter Properties on Manzenia?",
			summary: "Guide to keyword search, date availability, price ranges, categories, and amenities filters.",
			content:
				"On /listings (or the homepage search bar), search by city, country, or property name with autocomplete suggestions, and filter by check-in/check-out dates, guest count, minimum bedrooms/bathrooms, nightly price range, category (Mountains, Castles, Amazing Pools, Camping, Farms, Arctic, Domes, Boats, Rooms, Iconic Cities, Trending, General), property type, amenities, and minimum rating. You can also toggle 18% GST display and view properties on an interactive map.",
			keywords: ["search", "filter", "listings", "amenities", "price", "guests", "dates", "map"],
			isOfficialPolicy: false,
			policySourceUrl: "/listings",
			isPublished: true,
			displayOrder: 5,
			translations: {
				hi: {
					title: "Manzenia पर प्रॉपर्टी सर्च और फ़िल्टर कैसे करें?",
					summary: "शहर, तारीख, बजट, श्रेणी और सुविधाओं के आधार पर सही स्टे खोजने की जानकारी।",
					content:
						"/listings पर आप शहर, देश या प्रॉपर्टी के नाम से खोज सकते हैं और चेक-इन/चेक-आउट तारीख, मेहमानों की संख्या, कमरे, बजट सीमा, श्रेणी, प्रॉपर्टी प्रकार, सुविधाएं (Wifi, Pool, AC, Parking आदि) और रेटिंग के आधार पर फ़िल्टर कर सकते हैं।",
					keywords: ["सर्च", "फ़िल्टर", "खोजें", "प्रॉपर्टी", "बजट", "सुविधाएं"],
				},
			},
		},
		{
			slug: "hosting-and-listing-properties",
			type: "article",
			category: "hosting",
			title: "How to List and Manage Your Property as a Host",
			summary: "Publishing listings, uploading photos, managing host reservations, and platform fees.",
			content:
				"Signed-in users can publish a property at /listings/new by providing a title, description, location, country, nightly price, category, property type, guest capacity, bedrooms/bathrooms, amenities, and gallery photos (up to 5MB per image). Hosts can manage listings at /host/listings, view financial earnings and occupancy in /host/dashboard (Manzenia applies a 10% platform fee on host payouts), and track incoming guest reservations at /bookings/host. Note that property owners cannot book their own listings.",
			keywords: ["host", "list property", "listing", "photos", "earnings", "payout", "superhost", "dashboard"],
			isOfficialPolicy: false,
			policySourceUrl: "/listings/new",
			isPublished: true,
			displayOrder: 6,
			translations: {
				hi: {
					title: "अपनी प्रॉपर्टी होस्ट के रूप में कैसे लिस्ट और मैनेज करें",
					summary: "नई प्रॉपर्टी जोड़ने, फ़ोटो अपलोड करने और होस्ट डैशबोर्ड उपयोग करने की जानकारी।",
					content:
						"लॉगिन किए हुए उपयोगकर्ता /listings/new पर शीर्षक, विवरण, स्थान, प्रति रात किराया, मेहमान क्षमता, सुविधाएं और फ़ोटो जोड़कर प्रॉपर्टी लिस्ट कर सकते हैं। आप /host/listings से प्रॉपर्टी संपादित कर सकते हैं, /host/dashboard पर आय देख सकते हैं (10% प्लेटफॉर्म शुल्क), और /bookings/host पर बुकिंग प्रबंधित कर सकते हैं। होस्ट अपनी ही प्रॉपर्टी बुक नहीं कर सकते।",
					keywords: ["होस्ट", "प्रॉपर्टी", "लिस्टिंग", "कमाई", "डैशबोर्ड"],
				},
			},
		},
		{
			slug: "booking-procedure-and-pricing-gst",
			type: "policy",
			category: "booking",
			title: "Official Booking Procedure, Hold Window & GST Pricing Policy",
			summary: "How reservations are held, itemized with cleaning fees and 18% GST, and confirmed upon payment.",
			content:
				"Official Manzenia Booking Policy: When you select available dates on a listing, Manzenia validates date conflicts atomically per night. Every booking total includes: (Nightly Price × Total Nights) + Standard Cleaning Fee (₹500) + 18% GST (9% CGST + 9% SGST under SAC/HSN code 996311). Unpaid pending reservation holds remain valid for a limited window (default 15 minutes) before automatically expiring and releasing the dates. Bookings transition to Confirmed once payment is verified, and official tax invoices are downloadable at /payments/receipt/:id.",
			keywords: ["booking", "reserve", "gst", "tax", "cleaning fee", "invoice", "pending", "hold", "price"],
			isOfficialPolicy: true,
			policySourceUrl: "/terms",
			isPublished: true,
			displayOrder: 7,
			translations: {
				hi: {
					title: "आधिकारिक बुकिंग प्रक्रिया, होल्ड समय और 18% GST मूल्य नीति",
					summary: "बुकिंग कैसे कन्फर्म होती है, सफाई शुल्क और 18% GST का विवरण।",
					content:
						"आधिकारिक Manzenia बुकिंग नीति: तारीखें चुनने पर सिस्टम हर रात की उपलब्धता की जांच करता है। कुल राशि में (प्रति रात किराया × रातें) + ₹500 सफाई शुल्क + 18% GST (9% CGST + 9% SGST, SAC कोड 996311) शामिल होता है। बिना भुगतान वाली पेंडिंग बुकिंग लगभग 15 मिनट बाद स्वतः रद्द हो जाती है और तारीखें मुक्त हो जाती हैं। सफल भुगतान के बाद बुकिंग कन्फर्म होती है और टैक्स इनवॉइस /payments/receipt पर उपलब्ध होता है।",
					keywords: ["बुकिंग", "जीएसटी", "टैक्स", "इनवॉइस", "कीमत", "कन्फर्म"],
				},
			},
		},
		{
			slug: "payment-methods-and-checkout-security",
			type: "faq",
			category: "payment",
			title: "Payment Methods, Checkout Flow & Payment Security",
			summary: "Accepted payment methods via Razorpay Hosted Payment Links and how Manzenia protects payment data.",
			content:
				"On /payments/checkout/:bookingId, review or update your billing address (saved independently per booking) and proceed to Razorpay's hosted payment page supporting UPI, Credit/Debit Cards, NetBanking, and Wallets. Final payable amounts are recalculated and verified server-side. Manzenia never collects or stores card numbers, CVV codes, or UPI/banking PINs on its servers—never share payment credentials in chat.",
			keywords: ["payment", "razorpay", "upi", "card", "netbanking", "checkout", "failed", "receipt"],
			isOfficialPolicy: true,
			policySourceUrl: "/privacy",
			isPublished: true,
			displayOrder: 8,
			translations: {
				hi: {
					title: "भुगतान के तरीके, चेकआउट प्रक्रिया और भुगतान सुरक्षा",
					summary: "UPI, कार्ड, नेटबैंकिंग भुगतान और Manzenia की सुरक्षा नीति।",
					content:
						"/payments/checkout पर बिलिंग पता जांचने के बाद आप Razorpay के सुरक्षित पेज पर UPI, क्रेडिट/डेबिट कार्ड, नेटबैंकिंग या वॉलेट से भुगतान कर सकते हैं। राशि की गणना सर्वर पर सत्यापित होती है। Manzenia कभी भी आपका कार्ड नंबर, CVV या UPI पिन सेव नहीं करता—कृपया चैट में कभी भी भुगतान विवरण साझा न करें।",
					keywords: ["भुगतान", "पेमेंट", "यूपीआई", "कार्ड", "सुरक्षा"],
				},
			},
		},
		{
			slug: "official-cancellation-and-refund-policy",
			type: "policy",
			category: "cancellation",
			title: "Official Cancellation & Refund Policy",
			summary: "How to cancel eligible bookings, refund timelines to original payment instruments, and exceptions.",
			content:
				"Official Manzenia Cancellation & Refund Policy: Authenticated guests can view and cancel eligible upcoming reservations directly from My Bookings & Trips (/bookings or /bookings/:id). As displayed at checkout, eligible cancellations before check-in release the reserved nights and trigger a full refund for paid bookings back to the original payment source instrument (Razorpay payments are refunded through the payment gateway). Completed stays, past-check-in reservations, disputed refunds, or payment discrepancies require administrator review through a Customer Support ticket.",
			keywords: ["cancel", "cancellation", "refund", "money back", "policy", "dispute", "reschedule"],
			isOfficialPolicy: true,
			policySourceUrl: "/terms",
			isPublished: true,
			displayOrder: 9,
			translations: {
				hi: {
					title: "आधिकारिक रद्दीकरण (कैंसिलेशन) और रिफंड नीति",
					summary: "पात्र बुकिंग रद्द करने, मूल भुगतान स्रोत पर रिफंड और अपवादों के नियम।",
					content:
						"आधिकारिक Manzenia कैंसिलेशन व रिफंड नीति: लॉगिन किए हुए ग्राहक /bookings से अपनी आगामी पात्र बुकिंग रद्द कर सकते हैं। चेक-इन से पहले पात्र रद्दीकरण पर तारीखें मुक्त हो जाती हैं और भुगतान की गई राशि मूल भुगतान माध्यम में वापस (रिफंड) कर दी जाती है। चेक-इन के बाद की बुकिंग, पूर्ण हो चुके स्टे, रिफंड विवाद या असफल लेनदेन के लिए सहायता टिकट और एडमिन समीक्षा आवश्यक होती है।",
					keywords: ["रद्द", "कैंसिल", "रिफंड", "वापसी", "पैसे", "नीति"],
				},
			},
		},
		{
			slug: "booking-rescheduling-guidance",
			type: "faq",
			category: "booking",
			title: "Can I Reschedule or Modify My Booking Dates?",
			summary: "Guidance on changing check-in/check-out dates or guest counts on an existing reservation.",
			content:
				"Manzenia does not currently support automatic self-service date modification on an already created booking. To request a date change or rescheduling, submit a support ticket with your booking reference ID and preferred new dates so an administrator can review availability and assist you, or—if eligible before check-in—cancel the existing reservation and create a new booking for the desired dates.",
			keywords: ["reschedule", "modify", "change dates", "postpone", "edit booking"],
			isOfficialPolicy: false,
			policySourceUrl: "/bookings",
			isPublished: true,
			displayOrder: 10,
			translations: {
				hi: {
					title: "क्या मैं अपनी बुकिंग की तारीखें बदल (रीशेड्यूल) सकता हूँ?",
					summary: "मौजूदा बुकिंग की तारीखों में बदलाव करने की प्रक्रिया।",
					content:
						"वर्तमान में Manzenia पर स्वचालित रूप से बुकिंग की तारीखें बदलने की सुविधा उपलब्ध नहीं है। तारीख बदलने के लिए अपनी बुकिंग आईडी और नई तारीखों के साथ सपोर्ट टिकट बनाएं ताकि एडमिन आपकी सहायता कर सकें, या यदि चेक-इन से पहले पात्र हो तो वर्तमान बुकिंग रद्द करके नई तारीखों के लिए बुकिंग करें।",
					keywords: ["तारीख बदलें", "रीशेड्यूल", "बदलाव", "बुकिंग"],
				},
			},
		},
		{
			slug: "terms-privacy-and-support-contact",
			type: "policy",
			category: "safety_legal",
			title: "Terms of Service, Privacy Policy & Official Support Contact",
			summary: "Links to Manzenia legal agreements, data protection commitments, and support channels.",
			content:
				`Manzenia's complete Terms of Service are published at /terms and Privacy Policy at /privacy. Passwords are salted and hashed with PBKDF2-HMAC-SHA256 (600,000 iterations), web sessions use HttpOnly cookies with CSRF protection, and payment credentials are never stored locally. For official support escalation, use the Customer Support page (/support) or email ${supportEmail}.`,
			keywords: ["terms", "privacy", "legal", "security", "contact", "email", "support"],
			isOfficialPolicy: true,
			policySourceUrl: "/privacy",
			isPublished: true,
			displayOrder: 11,
			translations: {
				hi: {
					title: "सेवा की शर्तें, गोपनीयता नीति और आधिकारिक सहायता संपर्क",
					summary: "कानूनी शर्तें, डेटा सुरक्षा और ग्राहक सहायता संपर्क जानकारी।",
					content:
						`Manzenia की सेवा की शर्तें /terms पर और गोपनीयता नीति /privacy पर उपलब्ध हैं। पासवर्ड सुरक्षित रूप से एन्क्रिप्ट किए जाते हैं और भुगतान कार्ड/पिन विवरण कभी संग्रहीत नहीं होते। आधिकारिक सहायता के लिए /support पेज का उपयोग करें या ${supportEmail} पर संपर्क करें।`,
					keywords: ["शर्तें", "गोपनीयता", "संपर्क", "सहायता", "सुरक्षा"],
				},
			},
		},
	];
}

module.exports = {
	buildDefaultSupportKnowledgeSeed,
};

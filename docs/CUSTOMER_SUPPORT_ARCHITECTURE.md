# Manzenia – AI-Powered Customer Support System: Repository Audit & Architecture Plan

**Document Status:** Phase 1 Deliverable (Architecture & Integration Audit)  
**Repository:** `https://github.com/sdkrmehta/manzenia` (Branch: `v2`)  
**Target Stack:** Node.js + Express.js + MongoDB Atlas (Mongoose) + EJS + Bootstrap 5 + Passport.js + Resend + `@google/genai`  
**Constraint:** Complete isolation from the existing AI Property Recommendation & Travel Assistant system.

---

## 1. Executive Summary

This document presents the complete Phase 1 audit of the existing **Manzenia** codebase and establishes the production architecture for integrating an independent, 24/7, multilingual **AI-Powered Customer Support Chatbot, Knowledge Management System, Support Ticket Engine, Hybrid Booking Assistance, and Admin Operations Suite**.

All findings in this audit were verified directly against the repository source files (`app.js`, `server.js`, `config/*`, `models/*`, `services/*`, `controllers/*`, `routes/*`, `middleware/*`, `validators/*`, `views/*`, `public/*`, `tests/*`, and `.env.example`).

---

## 2. Existing Repository Audit

### 2.1 Core Application & Technology Stack

| Layer | Verified Implementation in Repository | Key Files |
| :--- | :--- | :--- |
| **Runtime** | Node.js `>=20.0.0` (verified `v24.21.0` locally) | `package.json`, `Dockerfile` |
| **Web Framework** | Express.js `^4.22.3` with `ejs-mate` `^4.0.0` & EJS `^3.1.10` | `app.js`, `server.js` |
| **Database & ODM** | MongoDB / Atlas via Mongoose `^8.24.11` | `config/database.js`, `models/*.js` |
| **Session Store** | `express-session` (`manzenia.sid`) backed by `connect-mongo` | `config/session.js` |
| **Authentication** | Passport.js (`passport-local`, `passport-local-mongoose`) with PBKDF2-HMAC-SHA256 (600k iterations v2, lazy upgrade from 25k v1), Email OTP gating, `sessionVersion` invalidation | `models/user.js`, `services/user.service.js`, `services/otp.service.js`, `middleware/auth.middleware.js` |
| **Authorization** | `isLoggedIn`, `isAdmin` (`req.user.role === "admin"`), `isOwner`, `isReviewAuthor` | `middleware/auth.middleware.js`, `middleware/authorization.middleware.js` |
| **Security & Edge** | `helmet` (per-request nonce CSP, `scriptSrcAttr: ['none']`), `cors`, `compression`, `express-rate-limit` (Memory / Mongo `RateLimitHit` / Redis), `sanitizeInput` (`cleanNoSql` + `cleanXss`), custom Origin + session-token `csrfProtection` | `config/security.js`, `config/rateLimitStore.js`, `middleware/csrf.middleware.js`, `middleware/sanitize.middleware.js` |
| **Validation** | Joi `^17.13.9` schemas & middleware | `validators/*.js`, `middleware/validation.middleware.js` |
| **Media Storage** | Multer + local `/uploads` or Cloudinary (`UPLOAD_STORAGE=auto|local|cloudinary`) | `config/storage.js`, `cloudConfig.js` |
| **Payments** | Razorpay Hosted Payment Links (`razorpay` `^2.9.8`) + internal/sandbox modes, HMAC webhook verification + `WebhookEvent` deduplication | `services/payment.service.js`, `models/payment.js`, `models/webhookEvent.js` |
| **Email Service** | Resend (`resend` `^6.41.0`) with exponential backoff retries (`EmailService.sendEmailWithRetry`) | `services/email.service.js` |
| **Existing AI Features** | `@google/genai` `^3.7.0` powering AI Stay Finder (`/recommendations`) and AI Travel Assistant (`/assistant`) | `services/gemini.service.js`, `services/recommendation.service.js`, `services/assistant.service.js`, `services/personalization.service.js` |
| **Deployment** | Render-ready (`server.js` + `/health` + `/ready`), Docker (`Dockerfile`, `docker-compose.yml`), PM2 (`ecosystem.config.js`), Nginx (`nginx.conf.example`) | Root DevOps configs |

### 2.2 Existing Mongoose Models & Database Indexes

`config/database.js -> syncAllIndexes()` currently manages **12 Mongoose models**:

1. **`User` (`models/user.js`)**: `email` (unique), `username`, `fullName`, `avatar`, `bio`, `phone`, structured address fields (`addressLine1`, `addressLine2`, `landmark`, `city`, `state`, `postalCode`, `country`), `emailVerified`, `role` (`traveler`, `host`, `admin`), `isSuperhost`, `sessionVersion`, and `aiActivity` (`select: false`).
2. **`Listing` (`models/listing.js`)**: `title`, `description`, `image`, `images[]`, `price`, `location`, `country`, `geometry` (`2dsphere`), `category` (12 enums), `propertyType` (10 enums), `status` (`published`, `draft`, `archived`), `views`, `bedrooms`, `bathrooms`, `guests`, `amenities[]`, `avgRating`, `ratingBreakdown`, `reviews[]`, `owner`, `ListingTextIndex`.
3. **`Booking` (`models/booking.js`)**: `listing`, `user` (required), `checkIn`, `checkOut`, `guests`, `totalNights`, `nightlyPrice`, `cleaningFee`, `taxAmount`, `totalPrice`, `status` (`pending`, `confirmed`, `cancelled`, `completed`), `paymentStatus` (`unpaid`, `paid`, `refunded`), `payment`, `expiresAt`, `cancellationReason`, `billingAddress`.
4. **`BookingNightLock` (`models/bookingNightLock.js`)**: Unique `{ listing, night }` lock enforcing race-free double-booking prevention.
5. **`Payment` (`models/payment.js`)**: `booking`, `user`, `transactionId` (unique), `orderId` (unique), `receiptNumber` (unique `INV-YYYY-XXXXXX`), `amount`, `currency`, `paymentMethod`, `status` (`pending`, `created`, `paid`, `succeeded`, `failed`, `cancelled`, `expired`, `refunded`), `gateway`, `paymentLinkId`, `paymentLinkReferenceId`, `refundId`, `refundAmount`, `refundReason`, `refundedAt`, `emailNotifications.{customer,host}`.
6. **`WebhookEvent` (`models/webhookEvent.js`)**: `eventId` deduplication in `webhook_events`.
7. **`Review` (`models/review.js`)**: 6D ratings, `isVerifiedStay`, `hostReply`, `helpfulVotes`, `isFlagged`, `flagReason`.
8. **`Notification` (`models/notification.js`)**: `recipient`, `sender`, `type` (8 enums: `booking_confirmed`, `booking_cancelled`, `payment_succeeded`, `payment_refunded`, `new_message`, `new_review`, `host_reply`, `system_alert`), `title`, `message`, `link`, `metadata`, `isRead`, `readAt`.
9. **`Conversation` (`models/conversation.js`) & `Message` (`models/message.js`)**: Traveler–Host direct messaging threads (`/messages`, `/api/v1/conversations`). *Note: Strictly coupled to user-to-user listing inquiries; should NOT be overloaded for customer support tickets or AI support chats.*
10. **`EmailOtp` (`models/emailOtp.js`)**: `email_otps` collection with HMAC-SHA256 hashes and 10-minute post-expiry TTL cleanup.
11. **`RateLimitHit` (`models/rateLimitHit.js`)**: `rate_limit_hits` collection for `MongoRateLimitStore` with TTL reaper.

### 2.3 Security, CSP & CSRF Mechanics Affecting Frontend & APIs

1. **Strict Nonce-Based CSP (`config/security.js`)**:
   - `scriptSrcAttr: ["'none'"]` **blocks all inline `onclick=` / `onsubmit=` HTML attributes**.
   - Inline `<script>` tags fail unless stamped with `nonce="<%= cspNonce || '' %>"`.
   - `connectSrc` permits `'self'` plus Razorpay and map tile origins.
   - **Design implication:** All customer support JS/CSS must live in dedicated external static files (`/css/support-widget.css`, `/js/support-widget.js`, `/js/support-page.js`, `/js/admin-support.js`) using delegated event listeners (`addEventListener`) and zero inline handlers.
2. **CSRF Protection (`middleware/csrf.middleware.js`)**:
   - Enforces same-origin (`Origin`/`Referer`/`sec-fetch-site`) AND session `csrfToken` match (`X-CSRF-Token` / `X-XSRF-Token` header or `_csrf` body/query param) on all mutating browser requests.
   - Note: `GET /api/*` routes skip generating `req.session.csrfToken`, whereas SSR HTML pages generate `req.session.csrfToken` and render `<meta name="csrf-token" content="<%= csrfToken || '' %>">` in `views/layouts/boilerplate.ejs` (exposed via `window.getCsrfToken()` in `public/js/script.js`).
   - **Design implication:** Any widget loaded on SSR pages has `<meta name="csrf-token">` available; a lightweight `GET /support/api/status` (under `/support/*`, non-`/api/*`) also initializes session CSRF cleanly when needed.
3. **Input Sanitization (`middleware/sanitize.middleware.js`)**:
   - Globally strips `$`-prefixed keys, dotted keys, `__proto__`/`constructor`/`prototype`, and dangerous HTML tags/attributes (`<script>`, `<iframe>`, `on*=`, `javascript:`) on `req.body`, `req.query`, `req.params`.
   - **Design implication:** EJS templates must still escape all dynamic text using `<%= ... %>` (never `<%- ... %>` for user/AI/KB body text) and JSON serialization into DOM must use `app.locals.safeJson` or `textContent`.

### 2.4 Booking, Cancellation, Refund & Payment Capability Audit

#### Currently Supported Capabilities
- **Reservation Creation (`BookingService.createBooking`)**: Atomic date conflict verification + `BookingNightLock` per-night exclusion, transparent server-side pricing (`nights * nightlyPrice + ₹500 cleaningFee + 18% GST`), pending hold TTL (`PENDING_BOOKING_TTL_MINUTES`), host self-booking prevention.
- **Authorized Booking Lookup (`BookingService.getUserBookings`, `BookingService.getBookingById`)**: Enforces `isGuest || isHost` authorization when `user` is supplied.
- **Payment Checkout & Verification (`PaymentService`)**: Server-side total recalculation, Razorpay Payment Link creation/verification, webhook idempotency (`WebhookEvent`), GST tax receipt generation (`/payments/receipt/:id`), and `PaymentService.getPaymentById` (authorizes `isGuest || isHost || isAdmin`).
- **Full Cancellation & Full Refund (`BookingService.cancelBooking` -> `PaymentService.processRefund`)**:
  - Transitions `booking.status` to `"cancelled"`, clears `expiresAt`, deletes `BookingNightLock` docs.
  - If an active paid `Payment` exists, calls Razorpay `rpClient.payments.refund(payment.gatewayPaymentId, { amount: Math.round(payment.amount * 100) })` (for `razorpay`/`razorpay_payment_link`) or executes local refund state update (for sandbox/internal), sets `booking.paymentStatus = "refunded"`, and emits in-app notifications.

#### Missing Capabilities & Constraints Affecting Automation
1. **No Rescheduling / Date Modification Engine**: `BookingService` has no `rescheduleBooking` method, no atomic `BookingNightLock` swap across date ranges, and no differential fare collection or partial refund flow. **Mitigation:** Rescheduling queries MUST NOT claim automated modification; they must look up the verified booking, explain availability/constraints, and create a tracked Support Ticket (`category: "booking"`) routed to admin/host handling.
2. **No Partial Refunds or Notice-Period Fee Calculation**: `PaymentService.processRefund()` always executes a 100% refund. Meanwhile, `views/payments/checkout.ejs` states *"Cancel anytime before check-in for a full refund"*, whereas `views/pages/terms.ejs` mentions notice-period-based refund eligibility. **Mitigation:** Automated cancellation via support must check real server-side eligibility (booking exists, belongs to authenticated customer, status is `pending` or `confirmed`, `checkIn > now`, no active dispute) and require explicit customer confirmation before invoking `BookingService.cancelBooking()`. Any exceptional cancellation (e.g., past check-in, partial refund request, disputed refund, failed gateway transaction) MUST route to a **Support Ticket + Admin Approval Request** rather than calling `cancelBooking()`.
3. **No Completed-Stay Transition Job & No Past-Check-In Cancellation Guard**: `BookingService.cancelBooking()` does not block cancelling a booking whose `checkIn` has already passed or whose status is `"completed"`. **Mitigation:** Support booking-assistance logic must explicitly inspect `booking.status` and `booking.checkIn` and block automated cancellation when `status === "completed"`, `status === "cancelled"`, or `new Date(booking.checkIn) <= new Date()` (escalating to Admin Approval ticket instead).
4. **`BookingService.getBookingById()` Does Not Authorize Admins**: Currently `BookingService.getBookingById(bookingId, user)` throws `403` unless `isGuest || isHost` (ignoring `user.role === "admin"`). **Mitigation:** Keep existing `BookingService.getBookingById` untouched; support admin services perform explicit admin-authorized `Booking.findById` / `Payment.findOne` queries behind `isAdmin` and never pass raw `Booking` PII to Gemini.
5. **Cancellation Reason Parameter Missing**: `BookingService.cancelBooking(bookingId, user)` does not accept a `reason` parameter to persist `booking.cancellationReason`. **Mitigation:** Support cancellation wrapper persists the verified reason on the support audit log, support request record, and ticket (and may update `cancellationReason` safely after `cancelBooking` succeeds without altering existing callers).
6. **No Guest Booking Lookup**: `Booking.user` is required and bookings have no guest email+PIN lookup endpoint. **Mitigation:** Private booking details remain strictly gated behind Passport authentication (`req.isAuthenticated()`).

### 2.5 Existing Admin Dashboard & Email Infrastructure

- **Admin Console (`routes/admin.js`, `routes/api/v1/admin.api.js`, `controllers/admin.controller.js`, `services/admin.service.js`, `views/admin/*.ejs`)**:
  - Mounts `/admin` (dashboard), `/admin/users`, `/admin/listings`, `/admin/moderation` behind `router.use(isLoggedIn); router.use(isAdmin);`.
  - Uses clean Bootstrap 5 editorial cards (`--forest-*`, `--paper-*`, `--terracotta`, `--gold`).
  - Safe to extend via `/admin/support*` sub-routes and dashboard quick-action cards + unread alert badge without modifying existing `/admin/users`, `/admin/listings`, or `/admin/moderation` logic.
- **Email Infrastructure (`services/email.service.js`)**:
  - Uses **Resend** (`RESEND_API_KEY`, `RESEND_SENDER_NAME`, `RESEND_FROM_EMAIL`, `SUPPORT_EMAIL`, `EMAIL_RETRY_ATTEMPTS`, `EMAIL_RETRY_BASE_DELAY_MS`, `RESEND_BASE_URL`).
  - Already provides `renderManzeniaEmailShell`, `escapeHtml`, `sanitizeHeaderValue`, and `sendEmailWithRetry`.
  - In local `.env`, `RESEND_API_KEY` is currently empty, while `RESEND_FROM_EMAIL` and `SUPPORT_EMAIL` are configured.
  - **Design implication:** Reuse `EmailService` directly (adding support email template builders + send helpers). Never fail ticket creation or status transitions if `RESEND_API_KEY` is missing or Resend fails; log failure status and `attempts` in persistent notification records for safe retries.

### 2.6 Existing AI Recommendation & Travel Assistant Audit

The specification references an independent AI recommendation feature planned at `/ai-recommendations`. In the current repository, that feature is already implemented and active across:

- **Web Routes**: `GET /recommendations` (`routes/ai.js`) and `GET /assistant` (`routes/assistant.js`) — *`/ai-recommendations` is not mounted*.
- **API Routes**: `/api/v1/ai/*` (`routes/api/v1/ai.api.js`).
- **Services**: `services/gemini.service.js`, `services/recommendation.service.js`, `services/assistant.service.js`, `services/personalization.service.js`.
- **Views & Client Scripts**: `views/ai/recommend.ejs`, `views/ai/assistant.ejs`, `views/includes/ai-floating-dock.ejs`, `public/js/ai-recommend.js`, `public/js/ai-assistant.js`.
- **Existing Bottom-Right Floating UI (`views/includes/ai-floating-dock.ejs` & `public/css/style.css`)**:
  - Included in `views/layouts/boilerplate.ejs` (line 75) across all pages.
  - Fixed at bottom-right (`right: 1.5rem; bottom: 1.5rem; z-index: 1030`), stacking 2 circular `52px` buttons (`AI Stay Finder` -> `/recommendations`, `AI Travel Assistant` -> `/assistant`).
  - Shifts upward on mobile (`<= 767.98px`) above `.mobile-bottom-nav` (`bottom: calc(78px + env(safe-area-inset-bottom))`) and on PDP pages (`<= 991.98px`) above `.mobile-pdp-sticky-bar` (`bottom: calc(88px + env(safe-area-inset-bottom))`).
  - Verified by `tests/ai-phase7-verification.test.js`, which explicitly asserts the presence of `.ai-floating-dock`, its links, tooltips, and CSS rules.

**Baseline Verification (Observed Before Any Changes):**
- `npm run test:ai:phase2` — **11/11 PASSED**
- `npm run test:ai:phase3` — **11/11 PASSED**
- `npm run test:ai:phase4` — **15/15 PASSED**
- `npm run test:ai:phase5` — **14/14 PASSED**
- `npm run test:ai:phase6` — **8/8 PASSED**
- `npm run test:ai:phase7` — **4/4 suites PASSED**
- `npm test` (`tests/runAllTests.js`, 18 suites) — Uses `.env` `ATLASDB_URL` (`cluster0.ktynzuv.mongodb.net`), which cannot resolve DNS inside an offline/sandboxed environment (`querySrv ECONNREFUSED`). Live Atlas or local URI override is required for full non-AI suite execution.

---

## 3. Existing System Protection Report

### 3.1 Strictly Protected Components (Zero Modification Policy)

The following modules must remain **completely untouched**:
- `services/gemini.service.js`, `services/recommendation.service.js`, `services/assistant.service.js`, `services/personalization.service.js`
- `controllers/ai.controller.js`, `validators/ai.validator.js`
- `routes/ai.js`, `routes/assistant.js`, `routes/api/v1/ai.api.js`
- `views/ai/recommend.ejs`, `views/ai/assistant.ejs`, `views/includes/ai-floating-dock.ejs`
- `public/js/ai-recommend.js`, `public/js/ai-assistant.js`
- Core auth, listing, review, messaging, checkout, and payment business logic (`models/user.js`, `models/listing.js`, `models/booking.js`, `models/payment.js`, `models/review.js`, `models/conversation.js`, `models/message.js`, `services/user.service.js`, `services/listing.service.js`, `services/booking.service.js`, `services/payment.service.js`, `services/review.service.js`, `services/messaging.service.js`, `services/otp.service.js`)

> **Note on Phase 7 Booking/Refund Operations:** If a future phase requires an enhancement to `BookingService` or `PaymentService`, existing signatures and behaviors will remain untouched unless explicit user permission is requested first.

### 3.2 Allowed Minimal Integration Points (Future Phases Only)

| File | Minimal Additive Change | Target Phase | Risk / Isolation Control |
| :--- | :--- | :--- | :--- |
| `config/env.js` & `.env.example` | Append `SUPPORT_*` config block without altering existing keys | Phase 2 | Purely additive `SUPPORT_*` keys |
| `config/database.js` | Register new `Support*` models in `syncAllIndexes()` | Phase 2 | Existing 12 models untouched |
| `config/security.js` | Add isolated `supportChatLimiter` & `supportTicketLimiter` | Phase 4 | Independent Redis/Mongo prefixes (`rl:support-chat:`, `rl:support-ticket:`) |
| `app.js` | Mount `/support` router, `/api/v1/admin/support` (inside admin router), and register `public/css/support-widget.css` & `public/js/support-widget.js` in `assetHash` | Phase 5 / 6 | Zero changes to `/recommendations`, `/assistant`, `/api/v1/ai` |
| `views/layouts/boilerplate.ejs` | Include `<%- include("../includes/support-widget.ejs") %>` and isolated `/css/support-widget.css` + `/js/support-widget.js` | Phase 5 | Namespaced `.mz-support-*` CSS; positioned cleanly without overlapping `.ai-floating-dock` |
| `views/includes/navbar.ejs` & `footer.ejs` | Add "Help & Support" (`/support`) link | Phase 5 | Does not alter `userDropdownMenu` AI exclusions tested by `ai-phase7` |
| `views/admin/dashboard.ejs` | Add Customer Support quick-nav button, KPI summary card, and unread support badge | Phase 6 / 8 | Existing admin KPIs and routes untouched |
| `services/email.service.js` | Add additive static support email template & send methods reusing `renderManzeniaEmailShell` + `sendEmailWithRetry` | Phase 8 | Existing OTP and booking confirmation email methods untouched |

### 3.3 Floating Widget Coexistence Architecture (Desktop, Tablet & Mobile)

Because `views/includes/ai-floating-dock.ejs` already occupies `right: 1.5rem; bottom: 1.5rem; z-index: 1030` with two stacked `52px` buttons (`116px` total height on desktop, `98px` on mobile), the Customer Support Floating Widget will:
1. Render inside an isolated root `<div id="mzSupportWidgetRoot" class="mz-support-root no-print">` in `views/includes/support-widget.ejs` (completely separate from `<nav class="ai-floating-dock">`).
2. Position its circular launcher button cleanly **beside** `.ai-floating-dock` on desktop/tablet (`right: calc(1.5rem + 68px); bottom: 1.5rem; z-index: 1035`) and **directly above** `.ai-floating-dock` on narrow mobile screens (`<= 767.98px`, `right: 0.9rem; bottom: calc(188px + env(safe-area-inset-bottom, 0px))`) and PDP pages (`body:has(.mobile-pdp-sticky-bar)`), ensuring zero overlap with `.ai-floating-dock`, `.mobile-bottom-nav`, or `.mobile-pdp-sticky-bar`.
3. Open its chat panel above the launcher (`z-index: 1055`, max-height `min(580px, calc(100vh - 110px))`, responsive full-width drawer on small viewports) with isolated `.mz-support-*` CSS variables and classes so zero existing styles bleed or collide.

---

## 4. Proposed System Architecture

### 4.1 High-Level Component Architecture

```mermaid
flowchart TD
    Visitor["Anonymous Visitor / Authenticated Traveler / Host"]
    Admin["Administrator (role=admin)"]

    subgraph Frontend ["Isolated Customer Support UI (EJS + Vanilla JS)"]
        Widget["Floating Support Widget (.mz-support-root)"]
        SupportPage["Dedicated Support Hub (/support)"]
        TicketPortal["Customer Ticket Dashboard (/support/tickets)"]
        AdminUI["Admin Support Console (/admin/support/*)"]
    end

    subgraph Edge ["Existing Security Edge (Preserved)"]
        Helmet["Helmet Nonce CSP"]
        CSRF["CSRF + Origin Guard"]
        Sanitizer["NoSQL & XSS Sanitizer"]
        SupportRate["supportChatLimiter / supportTicketLimiter"]
    end

    subgraph SupportServices ["Isolated Support Services Namespace"]
        ChatOrch["SupportChatService (Orchestrator & Context)"]
        LangSvc["SupportLanguageService (EN/HI/Multi Detection)"]
        GeminiSvc["SupportGeminiService (@google/genai, PII Firewall)"]
        KBSvc["SupportKnowledgeService (Website + MongoDB KB + Cache)"]
        BookingAssist["SupportBookingService (Auth + Eligibility + Idempotency)"]
        TicketSvc["SupportTicketService (Tickets, Guest HMAC Token, Escalation)"]
        NotifySvc["SupportNotificationService (Admin Alerts + Resend Email)"]
        AnalyticsSvc["SupportAnalyticsService (Privacy-Safe Metrics)"]
    end

    subgraph Persistence ["MongoDB Atlas (New Isolated Collections)"]
        SConv["SupportConversation"]
        STicket["SupportTicket"]
        SMsg["SupportMessage"]
        SKB["SupportKnowledgeItem"]
        SBReq["SupportBookingRequest"]
        SNotif["SupportNotification"]
        SAudit["SupportAuditLog"]
        SSetting["SupportSettings"]
    end

    subgraph ExistingCore ["Existing Manzenia Core (Read / Delegated Safely)"]
        BookingCore["Booking / Payment / Listing Models"]
        EmailCore["EmailService (Resend)"]
    end

    Visitor --> Widget & SupportPage & TicketPortal
    Admin --> AdminUI
    Widget & SupportPage & TicketPortal & AdminUI --> Helmet --> CSRF --> Sanitizer --> SupportRate
    SupportRate --> ChatOrch & TicketSvc & KBSvc & BookingAssist
    ChatOrch --> LangSvc & GeminiSvc & KBSvc & BookingAssist & TicketSvc
    ChatOrch --> SConv
    KBSvc --> SKB
    TicketSvc --> STicket & SMsg & SAudit & NotifySvc
    BookingAssist --> BookingCore & SBReq & TicketSvc & SAudit
    NotifySvc --> SNotif & EmailCore
    AdminUI --> TicketSvc & KBSvc & BookingAssist & NotifySvc & AnalyticsSvc & SSetting
```

### 4.2 Escalation & Hybrid Booking Action Lifecycle

```mermaid
stateDiagram-v2
    [*] --> IncomingQuery: Customer sends message
    IncomingQuery --> LanguageDetect: Detect EN / HI / Other + Mixed
    LanguageDetect --> SensitiveCheck: Check Auth & Intent

    SensitiveCheck --> DeterministicPrivateFlow: Booking/Account Action (Auth Required)
    SensitiveCheck --> KnowledgeGroundedAI: General / Policy / FAQ / Troubleshooting

    DeterministicPrivateFlow --> AuthPrompt: Anonymous Visitor -> Ask to Log In
    DeterministicPrivateFlow --> BookingLookup: Verified Owner -> Read-Only Summary
    DeterministicPrivateFlow --> ConfirmationStep: Eligible Cancel Request -> Require Explicit Confirmation
    ConfirmationStep --> ExecuteBookingCancel: Confirmed + Idempotency Key -> BookingService.cancelBooking()
    DeterministicPrivateFlow --> EscalationTicket: Reschedule / Dispute / Past Check-in / Payment Failure

    KnowledgeGroundedAI --> GeminiCall: Scoped KB Snippets (No PII)
    GeminiCall --> ValidatedReply: Schema Valid + Grounded in KB
    GeminiCall --> RuleBasedFallback: Quota / Timeout / Disabled / Error
    ValidatedReply --> EscalationTicket: Unresolved / Low Confidence / User Requests Human
    RuleBasedFallback --> EscalationTicket: No Verified KB Match

    EscalationTicket --> CreateTicket: Save SupportTicket + SupportMessage + Guest Token (if guest)
    CreateTicket --> DispatchAlerts: Dashboard SupportNotification + Resend Email (Non-blocking)
    DispatchAlerts --> [*]: Return Unique Ticket ID
```

### 4.3 Gemini AI Integration Strategy (`@google/genai`)

- **SDK Verification:** Repository uses official `@google/genai` `^3.7.0`. Active Google AI Studio free-tier compatible Flash models include `gemini-3.8-flash` (already set as repository default), `gemini-3.6-flash`, `gemini-3.5-flash-lite`, and `gemini-3.1-flash-lite` (while older `gemini-2.5-flash` is deprecated).
- **Dedicated `SupportGeminiService`:** Completely separate from `services/gemini.service.js` so recommendation quotas, prompts, and cooldown state never interfere with customer support (and vice versa).
  - Resolves `SUPPORT_GEMINI_API_KEY` (falling back to `GEMINI_API_KEY` only if `SUPPORT_GEMINI_API_KEY` is blank), `SUPPORT_GEMINI_MODEL` (default `gemini-3.8-flash`), `SUPPORT_CHATBOT_TIMEOUT_MS`, `SUPPORT_CHATBOT_REQUEST_LIMIT`, and `SUPPORT_CHATBOT_DAILY_LIMIT`.
  - Uses `responseMimeType: "application/json"` + `responseSchema` + Joi strict output validation.
  - Structured output fields: `detectedLanguage`, `intent`, `confidence` (`high|medium|low`), `needsEscalation`, `suggestedCategory`, `suggestedPriority`, `citedArticleIds[]`, `reply`, `followUpQuestions[]`, `collectFields[]`.
- **Zero-PII Outbound Firewall & Prompt-Injection Defense:**
  - Strip/redact emails, phone numbers, card numbers, PAN/Aadhaar/passport patterns, UPI PINs, passwords, and Bearer/API tokens before sending any user utterance to Gemini.
  - Never send private `Booking`, `Payment`, `User`, or `SupportTicket` records to Gemini.
  - Treat all Gemini JSON outputs as untrusted: verify `citedArticleIds` against fetched MongoDB `SupportKnowledgeItem` IDs, strip unknown fields, escape rendered text, and never let Gemini output invoke DB writes or privileged routes directly.
- **Free-Tier Cost & Quota Optimization:**
  - In-memory TTL cache for sanitized public FAQ/KB responses (keyed by normalized query + detected language + KB version timestamp).
  - Per-IP, per-session, and per-user rolling window rate limits + configurable daily cap.
  - Immediate rule-based + MongoDB KB text-search fallback when Gemini is disabled, unconfigured, timed out, or in 429 cooldown—guaranteeing 24/7 FAQ answering and ticket creation.

### 4.4 Multilingual Support Design (English, Hindi & Expandable Locales)

1. **Detection (`SupportLanguageService`)**:
   - Script + lexical detection distinguishing Devanagari (`\u0900-\u097F`) Hindi, Romanized Hindi/Hinglish common support terms, English, and extensible ISO-639-1 hints (with conversation-level `preferredLanguage` persistence and explicit override support).
2. **Knowledge Retrieval**:
   - Each `SupportKnowledgeItem` stores canonical `en` content plus structured `translations` entries (e.g., `hi`) and `localizedKeywords`.
   - Official policies (`isOfficialPolicy: true`) display exact verified wording (or admin-approved verified translations) and clearly distinguish official Manzenia policy from general guidance.
3. **Fallback Templates**:
   - Localized deterministic welcome messages, sensitive-data warnings, quota/outage notices, and escalation prompts in both English (`en`) and Hindi (`hi`).

---

## 5. Data Model & Index Design (Phase 2 Blueprint)

All new models live in `models/` with `support_*` MongoDB collections and zero modifications to existing collections:

### 5.1 `SupportConversation` (`support_conversations`)
- `sessionKey` (String, indexed) — scoped to `user:<id>` or `guest:<sessionID>`
- `user` (ObjectId ref `User`, nullable, indexed)
- `preferredLanguage` (String, default `"en"`, e.g., `"en"`, `"hi"`)
- `status` (`"active"`, `"escalated"`, `"closed"`)
- `linkedTicket` (ObjectId ref `SupportTicket`, nullable)
- `pendingAction` (Object, nullable) — server-stored state for multi-turn confirmation (e.g., awaiting explicit confirmation to cancel a specific `bookingId` with `idempotencyKey`, expires after 10 min)
- `messages` (Bounded array of last 30 turns: `role` [`user|assistant|system`], `text`, `language`, `intent`, `source` [`gemini|kb_fallback|deterministic|system`], `citedArticles[]`, `suggestedActions[]`, `followUpQuestions[]`, `timestamp`)
- `lastActivityAt` (Date)
- **Indexes:** `{ sessionKey: 1, updatedAt: -1 }`, `{ user: 1, updatedAt: -1 }`, `{ createdAt: -1 }`, `{ preferredLanguage: 1, createdAt: -1 }`.

### 5.2 `SupportTicket` (`support_tickets`)
- `ticketId` (String, unique, immutable human-readable ID: `TKT-YYYYMMDD-XXXXXX`)
- `user` (ObjectId ref `User`, nullable — present for authenticated customers)
- `isGuest` (Boolean, default `false`)
- `guestContact` (`{ fullName, email, phone }` — normalized & validated; verified email required for guest tickets)
- `guestAccessTokenHash` (String, `select: false`) — HMAC-SHA256 hash of a 32-byte CSPRNG access token issued once upon guest ticket creation (used via `?token=...` or secure header for guest ticket tracking—never trusting `ticketId` alone)
- `guestAccessTokenExpiresAt` (Date, nullable)
- `subject` (String, trimmed, max 200)
- `description` (String, trimmed, max 4000)
- `category` (Enum: `general_enquiry`, `account_login`, `property_listing`, `booking`, `cancellation`, `refund`, `payment`, `technical_problem`, `complaint`, `other`)
- `priority` (Enum: `low`, `medium`, `high`, `urgent`, default `medium`)
- `status` (Enum: `open`, `in_progress`, `awaiting_customer`, `awaiting_admin`, `resolved`, `closed`, default `open`)
- `source` (Enum: `chatbot`, `support_page`, `booking_assistance`, `admin`)
- `language` (String, default `"en"`)
- `escalated` (Boolean, default `false`), `escalationReason` (String)
- `assignedAdmin` (ObjectId ref `User`, nullable)
- `booking` (ObjectId ref `Booking`, nullable), `listing` (ObjectId ref `Listing`, nullable), `payment` (ObjectId ref `Payment`, nullable), `conversation` (ObjectId ref `SupportConversation`, nullable)
- `reopenCount` (Number, default `0`), `reopenedAt` (Date), `resolvedAt` (Date), `closedAt` (Date)
- `lastCustomerReplyAt` (Date), `lastAdminReplyAt` (Date)
- `statusHistory` (`[{ fromStatus, toStatus, changedBy, changedByRole, note, changedAt }]`)
- **Indexes:** `{ ticketId: 1 }` (unique), `{ user: 1, updatedAt: -1 }`, `{ "guestContact.email": 1, createdAt: -1 }`, `{ status: 1, priority: -1, updatedAt: -1 }`, `{ category: 1, status: 1 }`, `{ assignedAdmin: 1, status: 1 }`, `{ escalated: 1, status: 1 }`.

### 5.3 `SupportMessage` (`support_messages`)
- `ticket` (ObjectId ref `SupportTicket`, required)
- `senderUser` (ObjectId ref `User`, nullable)
- `senderRole` (Enum: `customer`, `guest`, `admin`, `system`, `ai`)
- `senderName` (String)
- `body` (String, required, max 4000)
- `isInternalNote` (Boolean, default `false` — admin-only notes never sent to customers)
- `readByCustomerAt` (Date), `readByAdminAt` (Date)
- **Indexes:** `{ ticket: 1, createdAt: 1 }`.

### 5.4 `SupportKnowledgeItem` (`support_knowledge_items`)
- `slug` (String, unique)
- `type` (Enum: `faq`, `article`, `policy`)
- `category` (Enum: `general`, `account`, `listings`, `hosting`, `booking`, `payment`, `cancellation`, `refund`, `safety_legal`, `technical`)
- `title` (String, required)
- `summary` (String)
- `content` (String, required)
- `keywords` (`[String]`)
- `translations` (`Map` of `{ title, summary, content, keywords }`, supporting `hi` and additional language codes)
- `isOfficialPolicy` (Boolean, default `false`)
- `policySourceUrl` (String, e.g., `/terms`, `/privacy`)
- `isPublished` (Boolean, default `true`)
- `displayOrder` (Number, default `0`)
- `helpfulCount` (Number, default `0`)
- `createdBy` / `updatedBy` (ObjectId ref `User`)
- **Indexes:** `{ slug: 1 }` (unique), `{ isPublished: 1, type: 1, category: 1, displayOrder: 1 }`, weighted text index on `title`, `summary`, `content`, `keywords`.

### 5.5 `SupportBookingRequest` (`support_booking_requests`)
- `requestType` (Enum: `cancellation`, `refund`, `reschedule`, `payment_issue`, `dispute`)
- `executionMode` (Enum: `automated_eligible`, `admin_approval_required`, `manual_ticket_only`)
- `status` (Enum: `pending_confirmation`, `pending_admin`, `approved`, `rejected`, `executed`, `failed`)
- `user` (ObjectId ref `User`, required)
- `booking` (ObjectId ref `Booking`, required)
- `payment` (ObjectId ref `Payment`, nullable)
- `ticket` (ObjectId ref `SupportTicket`, nullable)
- `idempotencyKey` (String, unique sparse)
- `reason` (String)
- `requestedDetails` (Mixed — e.g., requested `newCheckIn` / `newCheckOut` for reschedule tickets, never auto-executed)
- `eligibilitySnapshot` (Mixed — server-checked status, paymentStatus, checkIn comparison)
- `reviewedBy` (ObjectId ref `User`, nullable), `reviewedAt` (Date), `adminNote` (String)
- `executedAt` (Date), `executionResult` (Mixed)
- **Indexes:** `{ idempotencyKey: 1 }` (unique sparse), `{ booking: 1, requestType: 1, status: 1 }`, `{ user: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`.

### 5.6 `SupportNotification` (`support_notifications`)
- `recipientRole` (Enum: `admin`, `customer`, `guest`)
- `recipientUser` (ObjectId ref `User`, nullable)
- `recipientEmail` (String, lowercase)
- `eventType` (Enum: `ticket_created`, `urgent_ticket`, `high_priority_ticket`, `ticket_escalated`, `customer_reply`, `admin_reply`, `status_changed`, `ticket_resolved`, `ticket_reopened`, `booking_request_pending`, `booking_request_updated`, `payment_complaint`)
- `priority` (Enum: `low`, `medium`, `high`, `urgent`)
- `title` (String), `message` (String), `link` (String)
- `ticket` (ObjectId ref `SupportTicket`, nullable)
- `isRead` (Boolean, default `false`), `readAt` (Date)
- `emailDelivery`: `{ enabled, status: ['pending'|'sent'|'failed'|'skipped'], attempts, messageId, lastError, lastAttemptAt, sentAt }`
- **Indexes:** `{ recipientRole: 1, isRead: 1, createdAt: -1 }`, `{ recipientUser: 1, isRead: 1, createdAt: -1 }`, `{ "emailDelivery.status": 1, createdAt: 1 }`.

### 5.7 `SupportAuditLog` (`support_audit_logs`) & `SupportSettings` (`support_settings`)
- **`SupportAuditLog`**: `actorUser`, `actorRole`, `action` (e.g., `ticket.created`, `ticket.status_changed`, `booking.cancelled_via_support`, `kb.published`, `settings.updated`), `targetType`, `targetId`, `metadata` (sanitized, zero secrets/PII leaks), `ipHash`, `createdAt`.
- **`SupportSettings`** (singleton config doc keyed by `key: "global"`): `chatbotEnabled`, `availabilityMessage`, `availabilityMessageHi`, `enabledCategories[]`, `escalationConfidenceThreshold`, `autoEscalateUrgent`, `emailNotificationsEnabled`, `adminNotificationEmail`, `notifyOnEvents[]`, `dailyChatRequestCap`, `updatedBy`.

---

## 6. Route & API Design

### 6.1 Customer Web & Support APIs (`routes/support.js` mounted at `/support`)

| Method | Path | Auth / Protection | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/support` | Public SSR | Dedicated Customer Support Hub (chatbot, FAQs, categories, ticket creation & lookup, policy links) |
| `GET` | `/support/tickets` | Authenticated OR Guest Token lookup page | Customer ticket dashboard (list own tickets; guest lookup by Ticket ID + Token) |
| `GET` | `/support/tickets/:ticketId` | Owner User OR Valid Guest Token | Complete ticket detail, conversation timeline, reply & reopen UI |
| `GET` | `/support/api/status` | Public | Sanitized chatbot availability, toggle state, languages, rate-limit info (never leaks keys) |
| `GET` | `/support/api/knowledge` | Public | Search/filter published FAQs, articles, and policies by category & language |
| `GET` | `/support/api/chat` | Session | Restore current support widget/page conversation |
| `POST` | `/support/api/chat` | CSRF + Joi + `supportChatLimiter` | Send message to AI customer support assistant (language detection, KB grounding, escalation, booking prompt) |
| `POST` | `/support/api/chat/reset` | CSRF | Restart support chat session cleanly |
| `POST` | `/support/api/tickets` | CSRF + Joi + `supportTicketLimiter` | Create support ticket (authenticated user or verified guest contact with CSPRNG access token returned once) |
| `GET` | `/support/api/tickets` | `isLoggedIn` | List authenticated customer's tickets only |
| `GET` | `/support/api/tickets/:ticketId` | Owner User OR Valid `X-Support-Token` / query token | Retrieve single ticket & non-internal messages |
| `POST` | `/support/api/tickets/:ticketId/messages` | CSRF + Joi + Owner OR Valid Guest Token | Post customer reply to ticket |
| `POST` | `/support/api/tickets/:ticketId/reopen` | CSRF + Joi + Owner OR Valid Guest Token | Reopen eligible resolved/closed ticket within policy window |
| `POST` | `/support/api/booking-assistance/cancel` | `isLoggedIn` + CSRF + Joi + Idempotency | Verify ownership/eligibility & execute confirmed cancellation via `BookingService.cancelBooking` (or escalate if ineligible) |
| `POST` | `/support/api/booking-assistance/request` | `isLoggedIn` + CSRF + Joi + Idempotency | Submit admin-reviewed reschedule, refund dispute, or payment failure request + linked ticket |

### 6.2 Admin Support Routes (`routes/admin.js` & `routes/api/v1/admin.api.js`, strictly gated by `isLoggedIn` + `isAdmin`)

- **Web SSR Views (`views/admin/support/*.ejs`)**:
  - `GET /admin/support` — Support overview KPIs, dashboard notification feed, unread count, unresolved questions, and analytics summary
  - `GET /admin/support/tickets` — Filterable/searchable ticket queue (status, category, priority, ticketId)
  - `GET /admin/support/tickets/:ticketId` — Ticket conversation, internal notes, priority/status/assignment controls, email retry status
  - `GET /admin/support/knowledge` — FAQ, Article & Policy CRUD, category grouping, EN/HI translations, publish/unpublish, live preview
  - `GET /admin/support/requests` — Pending booking cancellation/reschedule/refund dispute approval queue
  - `GET /admin/support/settings` — Chatbot toggle, availability message, escalation & email alert settings
- **Admin Actions & JSON APIs**:
  - Ticket replies, status/priority/assignment updates, request approve/reject, KB CRUD/toggle, notification mark-read, settings update, and aggregate analytics endpoints under `/admin/support/*` and `/api/v1/admin/support/*`.

---

## 7. Environment Variables Configuration Plan

Preserve all existing `.env` / `config/env.js` keys unchanged. Add in Phase 2:

```dotenv
# Support Chatbot & Knowledge System (Independent from AI Recommendations)
SUPPORT_CHATBOT_ENABLED=true
SUPPORT_GEMINI_API_KEY=
SUPPORT_GEMINI_MODEL=gemini-3.8-flash
SUPPORT_CHATBOT_REQUEST_LIMIT=25
SUPPORT_CHATBOT_DAILY_LIMIT=200
SUPPORT_CHATBOT_TIMEOUT_MS=10000
SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH=1000
SUPPORT_EMAIL_NOTIFICATIONS_ENABLED=true
SUPPORT_ADMIN_NOTIFICATION_EMAIL=
SUPPORT_GUEST_TOKEN_SECRET=
```

*(Reuse existing `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `SUPPORT_EMAIL`, `EMAIL_RETRY_*` for email delivery; reuse `GEMINI_API_KEY` as fallback only when `SUPPORT_GEMINI_API_KEY` is blank.)*

---

## 8. Integration Risk Assessment & Mitigations

| Risk | Severity | Impact | Mitigation |
| :--- | :--- | :--- | :--- |
| **Collision with Existing AI Features** | Critical | Could break `/recommendations`, `/assistant`, or fail `tests/ai-phase7-verification.test.js` | Separate services, routes, session keys (`req.session.supportChat` vs `req.session.aiAssistant`), separate CSS/JS, and preserve `views/includes/ai-floating-dock.ejs` untouched |
| **Floating Button Overlap on Mobile/PDP** | High | Widget could obscure `.ai-floating-dock`, `.mobile-bottom-nav`, or `.mobile-pdp-sticky-bar` | Independent `.mz-support-root` container offset cleanly beside/above `.ai-floating-dock` with responsive media queries matching PDP rules |
| **CSP Violation Blocking Widget JS** | High | `scriptSrcAttr: ['none']` blocks inline handlers; external scripts need proper asset routing | Externalize `/js/support-widget.js` & `/js/support-page.js`; stamp `<script nonce="<%= cspNonce %>">`; zero `onclick=` attributes |
| **CSRF Rejection on Widget Fetch Calls** | High | Browser `POST /support/api/*` blocked with HTTP 403 | Include `X-CSRF-Token` from `<meta name="csrf-token">`; initialize session CSRF on non-`/api/` GET paths |
| **Gemini Free-Tier Exhaustion / Downtime** | High | Chatbot fails if reliant solely on Gemini | Separate rate/daily limits, public FAQ TTL cache, cooldown short-circuit, and deterministic rule-based + MongoDB KB fallback |
| **PII Leakage to Gemini Free Tier** | Critical | Free tier terms prohibit sensitive customer data | Strict pre-Gemini scrubber; never pass auth tokens, cards, UPI PINs, passwords, or raw private booking/ticket records to Gemini |
| **Predictable Ticket ID Enumeration** | High | Guest user reads another guest's ticket | Require high-entropy CSPRNG access token (HMAC-SHA256 stored hashed) for guest access; strict `req.user._id` ownership checks for customer tickets |
| **Duplicate Booking Cancellations / Fake Refunds** | Critical | Double refunds or fabricated financial state | Server-side eligibility checks, explicit user confirmation step, `idempotencyKey` on `SupportBookingRequest`, and strict reliance on `BookingService.cancelBooking` / `PaymentService.processRefund` |
| **Resend Key Missing / Email Outage** | Medium | Could drop tickets if email throws synchronously | Persist tickets/notifications first; dispatch email asynchronously with retry tracking (`emailDelivery.status`) |

---

## 9. Nine-Phase Implementation Roadmap

| Phase | Scope & Deliverables | Commit Message |
| :--- | :--- | :--- |
| **Phase 1 (Current)** | Repository audit, protection boundaries, missing capability analysis, architecture & model/route design | `docs(customer-support): document chatbot architecture and integration audit` |
| **Phase 2** | Support Mongoose models, MongoDB indexes, `config/database.js` registration, `SUPPORT_*` env config, Joi validators, model unit tests | `feat(customer-support): add support data models and backend foundation` |
| **Phase 3** | Website knowledge seeding (FAQs, Terms, Privacy, Booking/Refund policies), MongoDB KB retrieval + caching, Admin KB CRUD & EN/HI management UI + chatbot controls | `feat(customer-support): add admin-managed knowledge base and FAQ system` |
| **Phase 4** | `SupportGeminiService` (`@google/genai`), language detection (EN/HI/extensible), KB-grounded structured responses, PII firewall, escalation detection, rate limits, fallback, mocked Gemini tests | `feat(customer-support): integrate Gemini multilingual support assistant` |
| **Phase 5** | Isolated floating widget (`support-widget.ejs/.css/.js`) in `boilerplate.ejs` + dedicated `/support` page, responsive desktop/mobile UI, UI & integration tests | `feat(customer-support): add floating chatbot and dedicated support page` |
| **Phase 6** | Full ticket CRUD, CSPRNG guest access tokens, customer ticket dashboard (`/support/tickets`), admin ticket console (`/admin/support/tickets`), replies, assignment, reopening, escalation | `feat(customer-support): implement customer tickets and admin management` |
| **Phase 7** | Authenticated booking status/confirmation lookup, eligible cancellation with confirmation & idempotency, unsupported operation & dispute requests (`/admin/support/requests`), audit logs | `feat(customer-support): integrate secure booking and refund assistance` |
| **Phase 8** | Resend customer & admin email notifications, dashboard unread alerts & notification history, retry handling, chatbot & unresolved-question analytics | `feat(customer-support): add email alerts dashboard notifications and analytics` |
| **Phase 9** | End-to-end functional, security, and non-regression suite across all features (including `/recommendations` & `/assistant`), updated `.env.example` & deployment docs | `test(customer-support): complete integration security and regression verification` |

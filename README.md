<p align="center">
  <img src="public/images/manzenia-brand-logo.png" alt="Manzenia — Hotel Booking" width="320" />
</p>

# Manzenia — Enterprise Vacation Rental Marketplace

[![Node.js Version](https://img.shields.io/badge/node-%3E%3D20.0.0-339933.svg?style=flat-square&logo=node.js)](https://nodejs.org/)
[![Express.js](https://img.shields.io/badge/Express.js-4.21.1-000000.svg?style=flat-square&logo=express)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Mongoose%208.8.1-47A248.svg?style=flat-square&logo=mongodb)](https://www.mongodb.com/)
[![Docker](https://img.shields.io/badge/Docker-Containerized-2496ED.svg?style=flat-square&logo=docker)](https://www.docker.com/)
[![PM2](https://img.shields.io/badge/PM2-Cluster%20Mode-2B037A.svg?style=flat-square&logo=pm2)](https://pm2.keymetrics.io/)
[![Automated Tests](https://img.shields.io/badge/Tests-216%20Passing%20(100%25)-brightgreen.svg?style=flat-square)](https://github.com/)
[![Security: Helmet & CSP](https://img.shields.io/badge/Security-Helmet%20%2B%20CSP%20%2B%20Sanitization-blueviolet.svg?style=flat-square)](https://helmetjs.github.io/)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg?style=flat-square)](https://opensource.org/licenses/ISC)

> **Manzenia** is a commercial, production-ready full-stack vacation rental marketplace built with **Node.js, Express, MongoDB, and modern EJS**. Engineered with high-throughput layered service architecture, multi-role RBAC governance, real-time messaging, payment gateway processing with GST-compliant tax invoicing, asynchronous event notifications, 6-dimensional reputation analytics, and containerized Docker deployment.

---

## Table of Contents

1. [Architectural Overview & System Design](#-architectural-overview--system-design)
2. [Commercial Feature Matrix](#-commercial-feature-matrix)
3. [Technology Stack](#-technology-stack)
4. [REST API v1 Specification](#-rest-api-v1-specification)
5. [Getting Started & Local Setup](#-getting-started--local-setup)
6. [Environment Configuration](#-environment-configuration)
7. [Database Seeding & Preserved State](#-database-seeding--preserved-state)
8. [Production Containerization (Docker)](#-production-containerization-docker)
9. [Process Management (PM2 Cluster)](#-process-management-pm2-cluster)
10. [Automated Testing & Quality Assurance](#-automated-testing--quality-assurance)
11. [Operational Runbook & Security Posture](#-operational-runbook--security-posture)
12. [License & Acknowledgments](#-license--acknowledgments)

---

## Architectural Overview & System Design

Manzenia follows a strict **Layered Service-Oriented Architecture (SoA)** decoupling HTTP transport, validation, business domain logic, data persistence, and security middleware:

```mermaid
flowchart TD
    Client["Client Devices (Browser / Mobile / API Consumers)"]
    
    subgraph EdgeSecurity ["Edge & Security Middleware"]
        Helmet["Helmet (Strict CSP, HSTS, X-Frame)"]
        Cors["CORS Policy Enforcement"]
        Compression["Gzip / Deflate Compression"]
        RateLimiter["Rate Limiters (API 500/15m, Auth 50/15m)"]
        Sanitizer["NoSQL Injection & Stored XSS Sanitizer"]
    end

    subgraph RoutingLayer ["Routing & Controller Layer"]
        WebRouter["Web MVC Routers (EJS Templates)"]
        ApiRouter["REST API v1 Routers (/api/v1/*)"]
        AuthMiddleware["Passport Session & RBAC Middleware"]
        JoiValidator["Joi Schema Input Validators"]
    end

    subgraph DomainServices ["Domain Services (Business Logic)"]
        ListingService["ListingService (Discovery, CRUD, Media)"]
        BookingService["BookingService (Date Conflicts, Pricing)"]
        PaymentService["PaymentService (Gateways, Tax Invoices)"]
        ReviewService["ReviewService (6D Ratings, Verified Stay)"]
        MessagingService["MessagingService (Threads, Inquiries)"]
        NotificationService["NotificationService (Multi-Event Engine)"]
        HostService["HostService (Financial Analytics, Payouts)"]
        AdminService["AdminService (Platform KPIs, Moderation)"]
    end

    subgraph PersistenceLayer ["Persistence & Caching Layer"]
        Mongoose["Mongoose 8 ODM (Schema Models & Indexes)"]
        Mongo["MongoDB 7 Database (manzenia)"]
        CompoundIndexes["Compound Indexes (IXSCAN Query Plans)"]
        StaticCache["Static Asset Cache (Cache-Control & ETags)"]
    end

    Client --> EdgeSecurity
    EdgeSecurity --> RoutingLayer
    RoutingLayer --> DomainServices
    DomainServices --> PersistenceLayer
    PersistenceLayer --> Mongo
```

### Marketplace Booking & Payment State Lifecycle

```mermaid
stateDiagram-v2
    [*] --> DateSelection: Guest selects dates
    DateSelection --> AvailabilityCheck: Query /listings/:id/booked-dates
    AvailabilityCheck --> ConflictBlocked: Dates Overlap (HTTP 400)
    AvailabilityCheck --> ReservationCreated: Dates Available
    
    ReservationCreated --> UnpaidBooking: Booking (confirmed, paymentStatus: unpaid)
    UnpaidBooking --> Checkout: Load /payments/checkout/:bookingId
    
    Checkout --> PaymentProcessing: Submit Payment (Card / UPI / NetBanking)
    PaymentProcessing --> PaymentFailed: Invalid details / Tampering
    PaymentProcessing --> PaymentSucceeded: Verified Payment
    
    PaymentSucceeded --> PaidBooking: Booking (paymentStatus: paid, Txn & INV IDs)
    PaidBooking --> NotificationsDispatched: Notify Host & Guest
    
    PaidBooking --> VerifiedStayReview: Guest leaves 6D Review (isVerifiedStay: true)
    PaidBooking --> CancellationWorkflow: Guest / Host cancels booking
    
    CancellationWorkflow --> RefundIssued: PaymentService.processRefund()
    RefundIssued --> ReleasedDates: Booking (cancelled, paymentStatus: refunded)
    ReleasedDates --> [*]
    VerifiedStayReview --> [*]
```

---

## Commercial Feature Matrix

| Domain Module | Key Features & Enterprise Capabilities |
| :--- | :--- |
| **Search & Discovery** | Full-text title/description search, regex match, 12 categories, 10 property types, price filtering, guest capacity filters, sorting (price asc/desc, newest, rating, views), debounced autocomplete suggestions (`/api/v1/listings/suggestions`), pagination with query parameter persistence. |
| **Media Pipeline** | Multi-image gallery with primary image flags, universal multipart/form-data upload pipeline (`handleListingUpload`), local disk storage with automated filename hashing and Cloudinary integration fallback, interactive Leaflet/OpenStreetMap geospatial coordinate rendering. |
| **UX & Design System** | High-contrast commercial design tokens, frosted glass blur navigation bar, mobile bottom drawer navigation, responsive sticky booking card, hover elevation animations, client-side wishlist management with modal views, dismissible flash toast alerts. |
| **Booking & Reservation** | Real-time calendar availability engine, date overlap collision prevention, transparent itemized pricing (nights $\times$ base price + ₹500 cleaning fee + 18% GST), guest trips dashboard, host reservations dashboard, self-booking prevention guard. |
| **Payment Gateway** | Multi-channel payment order processing (Credit/Debit Card, UPI, NetBanking), idempotency protection, tamper guards against price manipulation, automated transaction reference generation (`txn_`, `order_`, `INV-`), SAC code 996311 GST digital tax receipts with CGST/SGST itemization. |
| **Host Management** | User profile customization with avatar upload, Host Financial Analytics Dashboard (gross revenue, net earnings after 10% platform fee, booking counts, occupancy rates, monthly breakdown charts), Superhost elevation badge system. |
| **Reputation & Reviews** | 6-dimensional rating engine (`cleanliness`, `accuracy`, `communication`, `location`, `checkIn`, `value`), automated `isVerifiedStay` badge validation for confirmed bookings, star distribution breakdown (1-5 stars), host review responses, community helpfulness upvoting. |
| **Messaging & Chat** | Split-screen inbox, thread-based messaging between guests and hosts, direct listing inquiry modal, real-time unread message counters, self-messaging prevention guards. |
| **Event Notifications** | Asynchronous multi-event dispatch engine across reservations, payments, cancellations, reviews, and host replies; interactive notification bell in navbar with dynamic unread badge; dedicated Notification Center with read/unread filtering. |
| **Admin Governance** | Role-Based Access Control (`traveler`, `host`, `admin`), platform executive overview with Gross Merchandise Value (GMV) and transaction volume, user directory governance, listing status toggling (`published` vs `draft`), flagged review content moderation queue. |
| **Security Hardening** | Helmet HTTP security headers with custom Content Security Policy (CSP), API rate limiting (500 req/15m), auth rate limiting (50 req/15m), recursive NoSQL operator stripping (`$gt`, `$where`, `$ne`, dotted keys), stored XSS vector sanitization, `HttpOnly` `SameSite=lax` session cookies. |
| **Performance & Scale** | HTTP payload compression (Gzip/Deflate threshold 512B), static asset caching (`Cache-Control: public, max-age=86400`) and conditional validation (ETags, HTTP 304), compound database indexes (`Listing`, `Booking`, `Payment`, `Review`, `User`, `Notification`, `Conversation`, `Message`) verified for `IXSCAN` query plan execution. |

---

## Technology Stack

### Backend & Core Runtime
- **Node.js** (v20+ / v22+) — Asynchronous event-driven JavaScript runtime.
- **Express.js** (v4.21.1) — Web application framework and RESTful API router.
- **MongoDB** & **Mongoose** (v8.8.1) — Document database with schema validation, compound indexes, and relationship population.
- **Passport.js** & **passport-local-mongoose** — Session-based authentication with salted, hashed passwords.
- **Connect-Mongo** (v5.1.0) — MongoDB-backed session persistence with auto-touch refresh.

### Security & Middlewares
- **Helmet** (v8.3.0) — HTTP response headers security with custom Content Security Policy.
- **express-rate-limit** (v8.7.4) — Rate limiting on public API endpoints and sensitive authentication routes.
- **compression** (v1.8.2) — Gzip/Deflate response compression.
- **cors** (v2.8.5) — Cross-Origin Resource Sharing control.
- **Joi** (v17.13.3) — Declarative schema validation for listings, reviews, bookings, and messages.

### Presentation & Frontend
- **EJS** & **ejs-mate** (v4.0.0) — Server-side template layout composition.
- **Bootstrap 5.3.3** & **FontAwesome 6.6.0** — Responsive grid system and vector iconography.
- **Leaflet.js** & **OpenStreetMap** — Interactive property mapping and location markers.

### DevOps & Containerization
- **Docker** & **Docker Compose** — Multi-stage Alpine containerization and service orchestration.
- **PM2** — Enterprise production process manager with cluster mode.

---

## REST API v1 Specification

All API endpoints are mounted under `/api/v1` and return structured JSON responses:

```json
{
  "success": true,
  "status": "success",
  "data": { ... },
  "message": "Optional descriptive status message"
}
```

### Core API Endpoint Reference

| Method | Endpoint | Access Level | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Public | System liveness probe, uptime, and database connectivity state |
| `GET` | `/api/v1/listings` | Public | Filtered, sorted, and paginated property discovery query |
| `GET` | `/api/v1/listings/suggestions` | Public | Debounced autocomplete property search suggestions |
| `GET` | `/api/v1/listings/:id` | Public | Single listing detail with view counter and aggregated ratings |
| `GET` | `/api/v1/listings/:id/booked-dates` | Public | Array of booked check-in/check-out dates for calendar blocking |
| `POST` | `/api/v1/listings` | Authenticated | Create a new property listing with images and metadata |
| `PUT` | `/api/v1/listings/:id` | Listing Owner | Update property listing attributes |
| `DELETE` | `/api/v1/listings/:id` | Listing Owner / Admin | Delete property and cascade delete reviews |
| `POST` | `/api/v1/listings/:id/bookings` | Authenticated | Reserve property dates with itemized price calculation |
| `GET` | `/api/v1/bookings` | Authenticated | Retrieve current user's booked trips and receipts |
| `GET` | `/api/v1/bookings/host` | Authenticated | Retrieve reservations made on host's properties |
| `PATCH` | `/api/v1/bookings/:id/cancel` | Guest / Host | Cancel reservation and trigger automated payment refund |
| `POST` | `/api/v1/payments/create-order` | Authenticated | Process payment order (Card, UPI, NetBanking) and issue invoice |
| `GET` | `/api/v1/payments/:id` | Guest / Host / Admin | Retrieve payment transaction receipt metadata |
| `POST` | `/api/v1/listings/:id/reviews` | Authenticated | Submit 6D review with automated `isVerifiedStay` check |
| `POST` | `/api/v1/listings/:id/reviews/:revId/reply` | Host | Post host reply to a guest's review |
| `POST` | `/api/v1/listings/:id/reviews/:revId/helpful` | Authenticated | Upvote or toggle helpfulness of a review |
| `POST` | `/api/v1/listings/:id/reviews/:revId/flag` | Authenticated | Report review for administrative moderation |
| `GET` | `/api/v1/conversations` | Authenticated | List all active messaging conversations with unread counts |
| `POST` | `/api/v1/conversations/inquiry` | Authenticated | Initiate property inquiry to host |
| `GET` | `/api/v1/conversations/:id/messages` | Participant | Retrieve conversation messages and mark as read |
| `POST` | `/api/v1/conversations/:id/messages` | Participant | Send message in an active conversation thread |
| `GET` | `/api/v1/notifications` | Authenticated | Retrieve user notifications with optional unread filter |
| `PATCH` | `/api/v1/notifications/:id/read` | Recipient | Mark single notification as read |
| `POST` | `/api/v1/notifications/mark-all-read` | Authenticated | Mark all incoming notifications as read |
| `GET` | `/api/v1/host/metrics` | Host | Financial dashboard metrics, net payout, and occupancy rates |
| `GET` | `/api/v1/admin/overview` | Administrator | Platform-wide KPIs, GMV, user statistics, and moderation count |
| `PATCH` | `/api/v1/admin/users/:id/role` | Administrator | Modify user role (`traveler`, `host`, `admin`) |
| `PATCH` | `/api/v1/admin/users/:id/superhost` | Administrator | Toggle host Superhost status badge |
| `PATCH` | `/api/v1/admin/listings/:id/status` | Administrator | Toggle property publishing status (`published` / `draft`) |
| `GET` | `/api/v1/admin/moderation/reviews` | Administrator | Queue of flagged reviews pending moderation |
| `PATCH` | `/api/v1/admin/moderation/reviews/:id/dismiss` | Administrator | Dismiss report flag on a review |

---

## Getting Started & Local Setup

### Prerequisites
- **Node.js** >= 20.0.0
- **npm** >= 10.0.0
- **MongoDB Community Server** >= 6.0 running locally on `localhost:27017` (or MongoDB Atlas connection string)

### 1. Installation
Clone the repository and install dependencies:

```bash
git clone https://github.com/sdkrmehta/manzenia.git
cd manzenia
npm install
```

### 2. Environment Configuration
Copy the production-ready template to `.env`:

```bash
cp .env.example .env
```

Review `.env` and configure your local settings:

```dotenv
NODE_ENV=development
PORT=8080
DB_URL=mongodb://localhost:27017/manzenia
SESSION_SECRET=your_super_secret_session_key

# Resend Email Integration (OTP Verification & Booking Confirmations)
RESEND_API_KEY=re_your_resend_api_key
RESEND_SENDER_NAME=Manzenia
RESEND_FROM_EMAIL=Manzenia <manzenia@surajdeepkumarmehta.dev>
SUPPORT_EMAIL=manzenia@surajdeepkumarmehta.dev
EMAIL_RETRY_ATTEMPTS=4
EMAIL_RETRY_BASE_DELAY_MS=150
```

#### Automated Booking Confirmation & Host Notification Emails

After a Razorpay payment passes server-side cryptographic signature verification (`X-Razorpay-Signature` over the raw request body for webhooks, or HMAC-SHA256 + Razorpay API fetch for Payment Link / Order callbacks) and amount/currency/booking checks, Manzenia atomically confirms the reservation and sends two separate Resend emails:

1. **Customer Booking Confirmation** (`Booking Confirmed! Your Manzenia Reservation is Successful`) — delivered to the customer's registered email address with guest name, hotel name and location, check-in/check-out dates, guest count, total amount paid and currency, booking/invoice references, `Successful` payment status, `Confirmed` booking status, and Manzenia support contact details.
2. **Listing Owner Notification** (`New Hotel Booking Received – [Hotel Name]`) — dynamically resolves the booked listing's `owner` (`Listing -> owner -> User.email`) and delivers the reservation alert strictly to that owner's registered email address. `manzenia@surajdeepkumarmehta.dev` is used only as the sender/support identity and is never used as a fallback host recipient.
3. **Reliability & Idempotency** — Atomic per-payment email tracking (`emailNotifications.customer` / `emailNotifications.host`) plus `WebhookEvent` deduplication prevents duplicate emails across concurrent callbacks and webhook replays; transient delivery errors retry with exponential backoff without ever rolling back a confirmed booking.

### 3. Database Seeding (Optional)
If setting up a fresh database from scratch, seed the initial catalog of 30 properties:

```bash
node init/index.js
```

### 4. Running the Application
Start the development server with live reload:

```bash
npm run dev
```

Or start the production server:

```bash
npm start
```

Access the application in your browser at:
**`http://localhost:8080`**

---

## Production Containerization (Docker)

Manzenia includes a **multi-stage, security-hardened Dockerfile** and production `docker-compose.yml`:

### Run via Docker Compose

```bash
# Build images and start all services (App + MongoDB 7) in the background
docker-compose up -d --build

# Inspect running container status
docker-compose ps

# View live container logs
docker-compose logs -f app

# Stop containers and preserve database volumes
docker-compose down
```

### Manual Docker Build

```bash
# Build production image
docker build -t manzenia:latest .

# Run container with external MongoDB
docker run -d \
  --name manzenia \
  -p 8080:8080 \
  -e NODE_ENV=production \
  -e DB_URL="mongodb://host.docker.internal:27017/manzenia" \
  -e SESSION_SECRET="production_random_64_char_secret" \
  manzenia:latest
```

---

## Process Management (PM2 Cluster)

For high-availability, zero-downtime deployments on multi-core VPS or bare-metal servers, run Manzenia using the bundled `ecosystem.config.js`:

```bash
# Install PM2 globally (if not installed)
npm install -g pm2

# Start Manzenia in cluster mode across all CPU cores
pm2 start ecosystem.config.js --env production

# View real-time cluster monitoring
pm2 monit

# Zero-downtime graceful reload
pm2 reload manzenia-api

# Inspect logs
pm2 logs manzenia-api
```

## Operational Runbook & Security Posture

### Health & Readiness Probes
- **Liveness Probe (`GET /health`):** Verifies application process health, Node.js memory footprint (RSS/Heap), uptime, and MongoDB connectivity. Returns `200` when healthy; `503` when degraded.
- **Readiness Probe (`GET /ready`):** Fast ingress probe verifying database availability for load balancers. Returns `200` when ready to serve traffic; `503` when unavailable.

### Database Indexing & Maintenance
All collections are indexed using compound and specialized indexes for rapid query execution:
- To synchronize all database indexes without data loss:
  ```javascript
  const { syncAllIndexes } = require("./config/database");
  await syncAllIndexes();
  ```

### Data Backup Strategy
To back up the production database:
```bash
mongodump --uri="mongodb://localhost:27017/manzenia" --out=/backups/$(date +%Y%m%d_%H%M%S)
```

To restore from a backup archive:
```bash
mongorestore --uri="mongodb://localhost:27017/manzenia" --drop /backups/<backup_folder>/manzenia
```

---

## AI-Powered Recommendation System

Manzenia integrates a privacy-preserving, explainable AI accommodation discovery suite powered by **Google Gemini (`@google/genai`)** with deterministic rule-based fallback, backed strictly by **MongoDB** as the single source of truth for property names, images, nightly prices, amenities, ratings, and booking availability.

### Architecture Overview

1. **`services/gemini.service.js`** — Backend-only Google Gen AI client using `gemini-3.8-flash` (free-tier default) with strict structured JSON schemas, Joi response validation, bounded timeouts/retries, upstream `429` quota cooldown protection, per-user rate limiting, and pre-outbound PII/credential scrubbing.
2. **`services/recommendation.service.js`** — Core candidate retrieval, mandatory MongoDB filtering (location/country aliases, budget range, guest/room capacity, strict amenities, active booking conflict exclusion via `Booking`), configurable weighted ranking, transparent verified explanations, and offline rule-based natural-language parser.
3. **`services/assistant.service.js`** — Stateful multi-turn Conversational Travel Assistant persisted in session (`req.session.aiAssistant`), supporting incremental filter edits, removals, conversation restarts, contextual follow-up questions, inline verified property cards, and *"Find alternatives"* property discovery.
4. **`services/personalization.service.js`** — Tracks strictly scoped, non-PII accommodation affinity signals (recently viewed stays, searches, saved wishlists, confirmed bookings, and selected preferences) in `User.aiActivity` (`select: false`) and `req.session.aiActivity`. Provides personalized re-ranking, cold-start defaults for new visitors, similar stays (`/listings/:id`), genuine MongoDB popularity metrics (with short-TTL public caching), and explicit activity wipe controls (`DELETE /api/v1/ai/activity`).

### AI Web Routes & REST API v1 Endpoints

| Method | Endpoint | Access / Protection | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/recommendations` | Public SSR | Structured AI Recommendation Form & personalized/popular discovery sections |
| `GET` | `/assistant` | Public SSR | Conversational AI Travel Assistant UI with multi-turn session history |
| `GET` | `/api/v1/ai/status` | Public | Sanitized AI readiness & model metadata (never returns API keys) |
| `POST` | `/api/v1/ai/recommendations` | `aiLimiter` + CSRF + Joi | Structured + natural-language recommendations verified from MongoDB |
| `GET` | `/api/v1/ai/assistant` | Session | Retrieve active conversational assistant history & interpreted criteria |
| `POST` | `/api/v1/ai/assistant/message` | `aiLimiter` + CSRF + Joi | Submit conversational message or find alternatives to a listing |
| `POST` | `/api/v1/ai/assistant/reset` | CSRF | Restart conversation and clear prior chat criteria |
| `GET` | `/api/v1/ai/personalized` | `no-store` + Auth Guard | Caller-scoped personalized picks (cold-start safe) |
| `GET` | `/api/v1/ai/popular` | Public | Genuine popularity ranking (views, ratings, confirmed bookings) |
| `GET` | `/api/v1/ai/listings/:id/similar` | Public | Similar verified stays by location, style, amenities, and price |
| `GET` | `/api/v1/ai/activity/recently-viewed` | `no-store` + Auth Guard | Caller's recently viewed properties |
| `POST` | `/api/v1/ai/activity/wishlist` | CSRF + Joi + Auth Guard | Sync wishlist add/remove signal for caller |
| `DELETE` | `/api/v1/ai/activity` | CSRF + Auth Guard | Clear caller browsing, wishlist, search, and preference history |

### Google Gemini API & Environment Variables

Configure AI behavior exclusively via server environment variables (see `.env.example`):

```dotenv
GEMINI_API_KEY=                   # Google AI Studio free-tier API key (keep secret on backend only)
GEMINI_MODEL=gemini-3.8-flash     # Active free-tier Gemini model
AI_RECOMMENDATIONS_ENABLED=true   # Set "false" to force deterministic rule-based mode
AI_MAX_REQUESTS_PER_USER=20       # Per-user / session limit inside AI_RATE_LIMIT_WINDOW_MS
AI_RATE_LIMIT_WINDOW_MS=900000    # 15 minutes
AI_REQUEST_TIMEOUT_MS=10000       # Upstream timeout (ms) before automatic fallback
AI_RETRY_ATTEMPTS=2               # Bounded retries on transient 5xx failures
AI_RETRY_BASE_DELAY_MS=300        # Initial exponential backoff delay (ms)
AI_QUOTA_COOLDOWN_MS=60000        # Cooldown window (ms) after upstream HTTP 429
```

### MongoDB Requirements & Indexing

- **MongoDB Version:** MongoDB 6.0+ or MongoDB Atlas M0+ cluster supporting compound indexes, `2dsphere` geospatial queries, and text search (`ListingTextIndex`).
- **Recommendation Index:** `Listing` includes `{ status: 1, avgRating: -1, views: -1 }` alongside `{ status: 1, price: 1 }` and `Booking` `{ listing: 1, checkIn: 1, checkOut: 1, status: 1 }` so availability filtering and ranked retrieval execute via `IXSCAN` without full collection scans.
- Always run `syncAllIndexes()` (or allow startup index creation) when deploying new schemas.

### Render Deployment Instructions

1. **Create Web Service on Render:** Connect the GitHub repository (`v2` branch), select **Node**, set **Build Command** to `npm install`, and **Start Command** to `npm start`.
2. **Configure Production Environment Variables in Render Dashboard (never commit secrets):**
   - `NODE_ENV=production`
   - `DB_URL` / `ATLASDB_URL` (MongoDB Atlas SRV connection string; `MONGO_REQUIRE_TLS=true`)
   - `SESSION_SECRET` (64+ char random hex)
   - `TRUST_PROXY=1`, `COOKIE_SECURE=true`, `APP_BASE_URL=https://<your-service>.onrender.com`, `CORS_ORIGIN=https://<your-service>.onrender.com`
   - `RATE_LIMIT_STORE=mongo` (or `redis` if `REDIS_URL` is configured)
   - `GEMINI_API_KEY` (from Google AI Studio), `GEMINI_MODEL=gemini-3.8-flash`, `AI_RECOMMENDATIONS_ENABLED=true`
   - `SUPPORT_GUEST_TOKEN_SECRET` (64+ char random hex via `npm run secrets:generate`)
   - Existing `RAZORPAY_*`, `RESEND_*`, `CLOUD_*`, and `OTP_HASH_SECRET` secrets
3. **Health Check Path:** Set Render's Health Check Path to `/ready` (returns HTTP `200` once MongoDB is connected).

### AI Test Commands

```bash
npm run test:ai:phase2   # Gemini SDK, timeouts, retries, quota cooldown & secret redaction
npm run test:ai:phase3   # Core recommendation engine, ranking & rule-based fallback
npm run test:ai:phase4   # Structured AI form (/recommendations & POST API)
npm run test:ai:phase5   # Conversational travel assistant (/assistant & multi-turn API)
npm run test:ai:phase6   # Personalization, similar stays, popularity & privacy isolation
npm run test:ai:phase7   # Final integration, security/prompt-injection & performance audit
```

### Troubleshooting AI Recommendations

| Symptom | Cause & Resolution |
| :--- | :--- |
| Recommendations show **"Rule-Based Match"** instead of Gemini AI | Either `GEMINI_API_KEY` is unset/placeholder, `AI_RECOMMENDATIONS_ENABLED=false`, or an upstream `429` cooldown is active. Verify key in Render/host env and inspect `/api/v1/ai/status`. |
| Upstream HTTP `429` or `504` from Gemini | Free-tier rate limits or network latency triggered cooldown/timeout; rule-based fallback automatically keeps `/recommendations` and `/assistant` operational. Adjust `AI_REQUEST_TIMEOUT_MS` or wait for `AI_QUOTA_COOLDOWN_MS`. |
| HTTP `403 Forbidden` on `/api/v1/ai/*` POST/DELETE | Missing/stale session CSRF token or cross-user `userId` parameter tampering. Ensure browser session was initialized via GET page load and `X-CSRF-Token` matches `<meta name="csrf-token">`. |
| HTTP `429 Too Many Requests` from `aiLimiter` | Visitor exceeded `AI_MAX_REQUESTS_PER_USER` inside `AI_RATE_LIMIT_WINDOW_MS`. Wait for window reset or tune limits in backend env. |

---

## AI-Powered Customer Support System (Independent Module)

Manzenia includes an independent, multilingual (English & Hindi), 24/7 customer support system integrated across the platform while remaining **completely separate** from `/recommendations` and `/assistant`:

- **Entry Points:** Floating bottom-right support widget (coexisting cleanly beside `.ai-floating-dock`), dedicated Support Center (`/support`), booking support desk (`/support#booking-assistance`), and customer/guest ticket tracking (`/support/tickets`, `/support/tickets/:ticketId`).
- **Privacy & Security:** Outbound Gemini queries pass through `SupportPrivacyService` (redacting passwords, OTPs, card numbers, CVVs, UPI PINs, PAN/Aadhaar patterns, phone numbers, and emails before model inference). Guest ticket tracking uses high-entropy CSPRNG tokens stored HMAC-SHA256 hashed (`SUPPORT_GUEST_TOKEN_SECRET`). Private booking inspections, explicit-confirmation cancellations (`BookingService.cancelBooking` + `PaymentService.processRefund`), and notifications enforce strict session authentication, CSRF, and cross-user ownership isolation.
- **Administrator Support Console (`/admin`):**
  - `/admin/support/tickets` — Ticket queue, internal notes, public customer replies, status transitions, assignment, and priority escalation.
  - `/admin/support/requests` — Review queue for ineligible cancellations, date-rescheduling (with live `BookingService.hasDateConflict` checks), payment failures, and refund disputes.
  - `/admin/support/knowledge` — Bilingual EN/HI FAQ, policy, and troubleshooting guide CRUD with publish controls and live preview.
  - `/admin/support/notifications` — Dashboard unread alerts, Resend email delivery history, and manual retry controls.
  - `/admin/support/analytics` — Chatbot usage, language distribution, escalation/fallback rates, response latency, and scrubbed unresolved questions.
  - `/admin/support/settings` — Public chatbot availability toggle, localized fallback messages, daily cap, and email alert triggers.

### Customer Support Environment Variables

Add to `.env` cleanly alongside existing Resend / MongoDB settings (see `.env.example`):

```bash
SUPPORT_CHATBOT_ENABLED=true
SUPPORT_GEMINI_API_KEY=             # Optional separate Google Gemini key (falls back to GEMINI_API_KEY if empty)
SUPPORT_GEMINI_MODEL=gemini-3.8-flash
SUPPORT_CHATBOT_REQUEST_LIMIT=25    # Rolling-window chat rate limit
SUPPORT_CHATBOT_DAILY_LIMIT=200
SUPPORT_CHATBOT_TIMEOUT_MS=10000
SUPPORT_CHATBOT_MAX_MESSAGE_LENGTH=1000
SUPPORT_EMAIL_NOTIFICATIONS_ENABLED=true
SUPPORT_ADMIN_NOTIFICATION_EMAIL=   # Falls back to SUPPORT_EMAIL if unset
SUPPORT_GUEST_TOKEN_SECRET=         # 64+ hex secret for guest ticket HMAC token verification
```

### Customer Support Test Commands

```bash
npm run test:support:phase2   # Support Mongoose models, indexes, CSPRNG helpers & Joi schemas
npm run test:support:phase3   # Knowledge Base CRUD, EN/HI seeding, caching & admin RBAC
npm run test:support:phase4   # Gemini support engine, language detection, PII firewall & rate limiters
npm run test:support:phase5   # Floating widget UI, /support SSR page, CSS/JS isolation & CSP hygiene
npm run test:support:phase6   # Tickets lifecycle, guest tokens, internal notes, reopen & audit logs
npm run test:support:phase7   # Booking eligibility, confirmed idempotent cancellation, refund & admin queue
npm run test:support:phase8   # Resend email alerts, retry recovery, notifications feed & analytics
npm run test:support:phase9   # End-to-end integration, security, prompt injection, IXSCAN & AI isolation audit
npm run test:support:all      # Run Phases 2-9 customer support suites sequentially
```

### Troubleshooting Customer Support

| Symptom | Cause & Resolution |
| :--- | :--- |
| Chatbot shows deterministic KB fallback instead of Gemini response | Either `SUPPORT_GEMINI_API_KEY` (and `GEMINI_API_KEY`) is unset, chatbot quota cooldown triggered, or upstream timed out. Grounded MongoDB KB + ticket escalation remain available 24/7. |
| Email notifications marked `"skipped"` or `"failed"` | Ensure `RESEND_API_KEY` and verified `RESEND_FROM_EMAIL` are configured and `SUPPORT_EMAIL_NOTIFICATIONS_ENABLED=true`. Use **Retry Email** in `/admin/support/notifications` once resolved. |
| Guest ticket lookup returns `403` | Guest enquiries require both Ticket ID (`TKT-...`) and the CSPRNG Access Token issued on creation. |
| Cancellation button unavailable on `/support#booking-assistance` | Self-service cancellation is restricted to future active bookings prior to check-in. Past check-ins or completed stays submit an exception request to `/admin/support/requests`. |

---

## License & Acknowledgments

This project is licensed under the **ISC License**.

- Built with dedication for the global traveler and vacation rental host community.
- Repository: [https://github.com/sdkrmehta/manzenia](https://github.com/sdkrmehta/manzenia)

## Author
Suraj Deep Kumar Mehta
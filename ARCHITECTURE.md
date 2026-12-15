# ARCHITECTURE.md — HPG System Architecture & Engineering Blueprint

> **HPG**  
> _Sovereign • Self-Hosted • Zero-Fee • Deterministic UPI Payment Gateway Suite_  
> **Architecture Reference:** Production Specification V2  
> **Runtime Target:** Node.js `>= 20.0.0` (ESM Native) • SQLite WAL • Android Kotlin

---

## 1. Executive Summary & Mission Statement

**HPG** is a sovereign, self-hosted, white-label UPI and multi-modal payment gateway engineered for small-scale merchants, digital creators, and independent businesses in India.

### The Problem It Solves

Traditional Indian payment aggregators (Razorpay, Cashfree, PayU, Paytm) impose:

1. **Aggressive Fees:** 2.0% to 3.0% + 18% GST per transaction.
2. **Delayed Settlements:** T+2 to T+3 business day settlement cycles that choke operational cash flow.
3. **Arbitrary Account Freezes:** Unilateral merchant fund withholding and sudden KYC lockdowns.
4. **Phone Spoofing & Fraud:** Fraudulent orders placed using arbitrary fake phone numbers.

### The HPG Solution

HPG eliminates the aggregator intermediary completely:

- **0% Transaction Fees Forever:** Payments are settled directly into the merchant's bank account via peer-to-peer (P2P) UPI rails.
- **Sub-Second Direct Settlement:** Zero holdbacks. Funds land in the merchant's account instantly.
- **Deterministic Bank Observation:** Uses incoming cellular Bank SMS and Gmail notifications to verify payment credits cryptographically without official banking API licenses.
- **Name-Based Checkout:** Collects a customer name before starting a payment; no messaging account or OTP is required.
- **Native Host Execution:** Runs 100% natively on standard Linux and Windows hosts without mandatory Docker containers.

---

## 2. Core Architectural Invariants

Every subsystem in HPG adheres to eight strict mathematical and operational invariants:

### Invariant 1 — Deterministic Amount-Only Attribution

Payment attribution enforces a strict equality invariant:
$$\text{expected\_amount} == \text{observed\_amount}$$
The system never uses fuzzy matching, probabilistic scoring, or guesswork. A payment session transitions to `SUCCESS` if and only if an observed banking credit exactly matches the session's expected amount on the assigned receiving account.

### Invariant 2 — Exclusive Single-Active-Slot FIFO Queue

Because standard P2P UPI transfers do not carry programmatic merchant transaction IDs in bank SMS alerts, multiple simultaneous transactions of identical amounts on the same VPA would cause attribution ambiguity.

- **The Invariant:** Exactly **ONE** customer payment session can occupy an `ACTIVE` or `PROCESSING` state on a given receiving VPA at any instant.
- **Concurrency Management:** Additional concurrent customers are serialized into a database-backed **FIFO Queue** (`QUEUED` state).
- **Live Promotion:** As soon as the active session succeeds, fails, or expires, the queue arbiter atomically promotes customer #1 to `ACTIVE` and pushes real-time Server-Sent Events (SSE) to update the customer's browser.

### Invariant 3 — Server-Authoritative Decoupled Dual Timers

Timing is governed exclusively by the backend state machine, not client-side JavaScript:

1. **5-Minute Payment Window (`ACTIVE`):** Countdown for the customer to scan the QR code and pay. Remains immutable across browser refreshes and server reboots.
2. **30-Second Verification Window (`PROCESSING`):** Triggered when the customer clicks _"PAYMENT DONE — CHECK MY PAYMENT"_. Decoupled from the 5-minute timer to allow dedicated, high-frequency observer polling.

### Invariant 4 — Pure Vector SVG QR Code Engine

Generates mathematically genuine ISO/IEC 18004 compliant vector SVG QR codes for standard UPI URIs (`upi://pay?pa=...&pn=...&am=...&tn=...`).

- Zero reliance on external Google Charts or third-party image generation APIs.
- Sub-second vector generation that scales crisply to any resolution.

### Invariant 5 — Integer Minor Units (Paise) Arithmetic

All financial calculations, database fields, and API contracts represent money strictly as 64-bit integer minor units (**Paise**).

- ₹1.00 = `100` paise | ₹499.00 = `49900` paise.
- Zero floating-point representation (`0.1 + 0.2` rounding errors are mathematically impossible).

### Invariant 6 — Gateway-Owned Pre-Checkout Identity

The Payment Gateway is the exclusive owner of customer authentication. Merchandising storefronts do not collect or verify customer mobile credentials:

- Customers enter a name to start checkout; payment observation remains through bank SMS and Gmail.
- Eliminates phone number spoofing, unauthenticated bot sessions, and fake orders before slot allocation.

### Invariant 7 — Pure Source & SQLite WAL Architecture

The active production persistence layer uses Node.js native `node:sqlite` (`DatabaseSync`) operating in Write-Ahead Logging (`WAL`) mode with foreign key constraints enabled (`PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`).

- Zero external database daemon dependencies.
- Zero Docker container overhead.

### Invariant 8 — Zero-Config Database Auto-Provisioning

On first system boot or after cloning, HPG guarantees zero-config database provisioning:

- Automatically detects if `data/youpi_pg.sqlite` and core tables exist (`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='merchants'`).
- If missing, creates the parent directory `data/` and runs all schema DDL and baseline seeds idempotently before accepting HTTP traffic.
- Eliminates manual database creation scripts and avoids runtime `SqliteError: no such table` crashes entirely.

---

## 3. High-Level System Architecture

```mermaid
flowchart TB
    subgraph ClientLayer["Client & Storefront Layer"]
        BuyerBrowser["Buyer Browser / Smartphone"]
        MerchantStore["Merchant E-Commerce Storefront"]
        CashierPOS["In-Store Cashier POS Counter"]
    end

    subgraph GatewayFrontend["Gateway Frontend Services"]
        CheckoutPortal["Checkout Portal (Port 7000)<br/>• Dynamic Vector UPI QR<br/>• Customer Name Form<br/>• Decoupled Dual Timers<br/>• Mobile Bottom Sheet"]
        AdminDashboard["Merchant Admin Panel (Port 6001)<br/>• White-Label Customizer<br/>• Cashier Till Dock<br/>• Live VPA Slot Hub<br/>• Observer Pairing"]
        DemoStore["HPG Showcase Store (Port 5000)<br/>• Enterprise Gateway PDP<br/>• 5 Outcome Demos<br/>• Developer Guide"]
    end

    subgraph CoreBackend["Payment Core REST Engine (Port 6100)"]
        APIEndpoints["REST Routing & SSE Stream Engine"]
        CheckoutIdentity["Name-Based Checkout"]
        QueueEngine["FIFO Slot Arbiter & Queue Engine"]
        TimingEngine["Dual Server-Authoritative Timers"]
        AttributionEngine["Attribution & Deduplication Normalizer"]
        FraudEngine["Browser Fingerprinting & Instant Ban"]
        WebhookEngine["HMAC-SHA256 Webhook Dispatcher"]
    end

    subgraph ObservationMesh["Tri-Channel Banking Observation Mesh"]
        AndroidAPK["Android Observer APK<br/>• SMS_RECEIVED Broadcast<br/>• NotificationListenerService<br/>• Ephemeral QR Pairing<br/>• HMAC-SHA256 Payload Signing"]
        GmailObserver["Gmail Observer (Port 6003)<br/>• Google Cloud OAuth2 API<br/>• Headless Chrome CDP Inbox Poller"]
        SMSObserver["SMS Observer (Port 6002)<br/>• Google Messages Web CDP<br/>• Real-time DOM Text Extractor"]
    end

    subgraph PersistenceLayer["Storage & Supervision"]
        SQLiteDB[("SQLite WAL Database<br/>• data/youpi_pg.sqlite<br/>• Strict Foreign Keys<br/>• Atomic BEGIN/COMMIT")]
        ControlCenter["Control Center (Port 8090)<br/>• Host Process Supervisor<br/>• Health & Log Aggregator"]
    end

    BuyerBrowser -->|Interacts with| CheckoutPortal
    MerchantStore -->|SDK Embed / youpi.js| CheckoutPortal
    CashierPOS -->|Approves Till Cash/Card| AdminDashboard

    CheckoutPortal -->|REST & SSE Stream| APIEndpoints
    AdminDashboard -->|Management API| APIEndpoints
    DemoStore -->|/api/checkout| APIEndpoints

    APIEndpoints --> AuthService
    APIEndpoints --> QueueEngine
    APIEndpoints --> TimingEngine
    APIEndpoints --> AttributionEngine
    APIEndpoints --> FraudEngine

    AuthService --> SQLiteDB
    QueueEngine --> SQLiteDB
    TimingEngine --> SQLiteDB

    AndroidAPK -->|POST /api/v1/observers/sms (Signed)| APIEndpoints
    GmailObserver -->|POST /api/v1/observers/gmail| APIEndpoints
    SMSObserver -->|POST /api/v1/observers/sms| APIEndpoints

    AttributionEngine --> SQLiteDB
    AttributionEngine --> WebhookEngine
    WebhookEngine -->|Signed HMAC Webhook| MerchantStore

    ControlCenter -.->|Supervises PIDs| CoreBackend
    ControlCenter -.->|Supervises PIDs| GatewayFrontend
    ControlCenter -.->|Supervises PIDs| ObservationMesh
```

---

## 4. Subsystem Deep-Dive

### 4.1 Invariant Single-Slot Queue Engine

The queue engine guarantees serialized, non-conflicting payment slot assignment.

```mermaid
stateDiagram-v2
    [*] --> INITIATED : Merchant creates checkout session
    INITIATED --> AUTH_PENDING : Customer arrives at portal
    NAME_REQUIRED --> PAYMENT_ACTIVE : customer name submitted

    AUTHENTICATED --> ACTIVE : Slot available (is_slot_busy = 0)
    AUTHENTICATED --> QUEUED : Slot occupied (assigned FIFO position #1, #2...)

    QUEUED --> ACTIVE : Prior session completes or expires

    ACTIVE --> PROCESSING : Customer clicks "Payment Done" (30s timer)
    ACTIVE --> EXPIRED : 5:00 payment window elapses
    ACTIVE --> CANCELLED : Customer cancels session

    PROCESSING --> SUCCESS : Bank credit verified (L1/L2/L3)
    PROCESSING --> FAILED : 30s expires with zero credit match

    SUCCESS --> [*]
    FAILED --> [*]
    EXPIRED --> [*]
    CANCELLED --> [*]
```

#### Atomic Slot Acquisition Logic

```javascript
// packages/core/src/queue-engine.js (Abstracted Schema)
db.exec("BEGIN IMMEDIATE TRANSACTION");
const account = db
  .prepare("SELECT is_slot_busy FROM payment_receiving_accounts WHERE id = ?")
  .get(accountId);

if (!account.is_slot_busy) {
  // Acquire Slot Immediately
  db.prepare(
    "UPDATE payment_receiving_accounts SET is_slot_busy = 1 WHERE id = ?",
  ).run(accountId);
  db.prepare(
    `UPDATE payment_sessions SET 
    status = 'ACTIVE', 
    expires_at = datetime('now', '+5 minutes'),
    activated_at = datetime('now')
    WHERE id = ?`,
  ).run(sessionId);
} else {
  // Enqueue Customer
  const nextPos = db
    .prepare(
      'SELECT COALESCE(MAX(queue_position), 0) + 1 AS pos FROM payment_sessions WHERE receiving_account_id = ? AND status = "QUEUED"',
    )
    .get(accountId).pos;
  db.prepare(
    `UPDATE payment_sessions SET 
    status = 'QUEUED', 
    queue_position = ? 
    WHERE id = ?`,
  ).run(nextPos, sessionId);
}
db.exec("COMMIT");
```

---

### 4.2 Customer Checkout Identity

The checkout asks the buyer for a name before starting a payment. No messaging based authentication is required.

### 4.3 Tri-Channel Banking Observation Engine

HPG captures bank credit alerts across three redundant layers:

| Layer       | Component                                     | Mechanism                                                                                                                          | Security & Integrity                                                                                                                                                                    |
| :---------- | :-------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Layer 1** | **Native Android APK** (`com.youpi.observer`) | Intercepts cellular SMS (`android.provider.Telephony.SMS_RECEIVED`) and bank push notifications via `NotificationListenerService`. | Paired via ephemeral QR enrollment token. Dispatches payloads to `/api/v1/observers/sms` signed with **HMAC-SHA256(deviceSecret)** and anti-replay timestamp drift protection ($<60$s). |
| **Layer 2** | **Gmail Observer** (Port 6003)                | Google Cloud OAuth2 API polling (`users.messages.list`) or headless CDP Chrome inbox scraper (`@youpi/observer-sdk`).              | Scans incoming bank transaction emails matching regex patterns (HDFC, ICICI, SBI, Axis, Kotak, PNB).                                                                                    |
| **Layer 3** | **SMS Observer** (Port 6002)                  | Headless Chrome CDP automation pairing with Google Messages for Web (`messages.google.com/web`).                                   | Real-time DOM text parsing extracting incoming SMS banking alerts without physical phone cables.                                                                                        |

#### Unified Normalization & Deduplication

Every incoming observation passes through `ObservationNormalizer`:

- Extracts normalized fields: `amountPaise`, `receivingAccount`, `utr`, `senderVpa`, `timestamp`.
- Computes observation cluster fingerprint:
  $$\text{hash} = \text{SHA-256}(\text{receivingAccount} + \text{amountPaise} + \text{utr} + \text{timeBucket})$$
- Identical notifications from multiple channels (e.g., Bank SMS + Push Notification + Gmail Alert) are deduplicated; the first confirms the payment, while redundant alerts increment the verification tier:
  - **L1 (Single Channel Verified):** Transition to `SUCCESS` immediately.
  - **L2 (Dual Channel Verified):** Confirmed across 2 distinct observers.
  - **L3 (Triple Channel Verified):** Confirmed across SMS, Push Notification, and Gmail.

---

### 4.4 Dual Operational Modalities

```mermaid
graph TD
    GatewayMode[Operational Modality]

    GatewayMode --> OnlineMode[Online Selling Mode]
    OnlineMode --> OnlineUPI[UPI Vector QR Code]
    OnlineMode --> OnlineCOD[Cash on Delivery with Customer Name]

    GatewayMode --> OfflineMode[Offline Store Counter Mode]
    OfflineMode --> OfflineUPI[Customer-Facing Dynamic QR]
    OfflineMode --> OfflineCash[Cash at Till Desk - CASH_COUNTER]
    OfflineMode --> OfflineCard[Card at POS Terminal - CARD_COUNTER]
```

1. **Online Selling Mode:**
   - Exposes **UPI QR** and **Cash on Delivery (COD)**.
   - Decoupled COD timer prevents slot acquisition blocking while awaiting customer address confirmation.
2. **Offline Store Counter Mode:**
   - Designed for retail cashier counters.
   - Exposes **UPI QR**, **Cash at Till (`CASH_COUNTER`)**, and **Card at POS (`CARD_COUNTER`)**.
   - Cashier panel (Operations > Counter desk, [operations.tsx](apps/web/src/components/admin/operations.tsx)) displays a real-time till dock that polls `/api/v1/admin/counter-pending` and broadcasts instant approval/decline via SSE directly to the customer checkout screen.

---

### 4.5 Universal Merchant Integration (`youpi.js`)

HPG distributes a single, framework-independent universal browser bundle: [`/youpi.js`](apps/checkout-portal/src/sdk/youpi.js).

#### 1. Zero-JS Declarative Button Embedding

Merchants add the script and declarative attributes to any HTML button:

```html
<script
  src="https://pay.yourdomain.com/youpi.js"
  data-youpi-key="MERCHANT_PUBLIC_KEY"
></script>

<button
  data-youpi-pay
  data-order-id="ORD-1001"
  data-amount="499.00"
  data-currency="INR"
>
  Buy Now with HPG
</button>
```

#### 2. Programmatic Invocation (`Youpi.pay`)

For SPAs (React, Next.js, Vue, Nuxt, Angular):

```javascript
window.Youpi.pay({
  checkoutUrl: session.checkoutUrl,
  order_id: "ORD-1001",
  amount: 499.0,
  currency: "INR",
  name: "Acme Store",
  description: "Digital License Top-Up",
  handler: function (response) {
    // response: { status: 'SUCCESS', order_id, amount_received, utr }
    console.log("Payment Confirmed! UTR:", response.utr);
  },
  onClose: function () {
    console.log("Customer dismissed modal");
  },
});
```

#### 3. Standardized Browser DOM CustomEvents

Driven directly on `window` for reactive UI animations:

- `youpi:payment:success` (`e.detail: { order_id, amount_received, utr }`)
- `youpi:payment:failed` (`e.detail: { order_id, reason }`)
- `youpi:payment:suspicious` (`e.detail: { order_id }`)
- `youpi:payment:expired` (`e.detail: { order_id }`)
- `youpi:payment:cancelled` (`e.detail: { order_id }`)

#### 4. Authoritative Webhook Security Contract

Frontend browser events are never trusted for order fulfillment or provisioning digital goods. Order completion requires verifying the authoritative server-to-server webhook:

- **Cryptographic Signature:** Generated via HMAC-SHA256 using the merchant's `webhookSecret` and delivered in header `X-Gateway-Signature: sha256=<64_char_hex_hash>`.
- **Raw Body Integrity Invariant:** The HMAC must be computed strictly against the raw, unparsed request bytes. Parsing JSON into objects before HMAC verification alters whitespace and key order, causing signature failure.
- **Constant-Time Comparison:** Verification must utilize constant-time comparison functions (e.g. `crypto.timingSafeEqual`, `hmac.compare_digest`, `hash_equals`, `hmac.Equal`) to mitigate timing side-channel attacks.
- **Replay Protection & Idempotency:** Every delivery carries an `X-Gateway-Timestamp` (millisecond epoch) and unique `X-Gateway-Delivery-Id` (UUIDv4) to guarantee idempotent order fulfillment and prevent replay attacks.

```javascript
import crypto from "node:crypto";

app.post(
  "/api/youpi-webhook",
  express.raw({ type: "application/json" }),
  (req, res) => {
    const signature = req.headers["x-gateway-signature"] || "";
    const secret = process.env.YOUPI_WEBHOOK_SECRET;
    const expected =
      "sha256=" +
      crypto.createHmac("sha256", secret).update(req.body).digest("hex");

    if (
      signature.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return res.status(401).json({ error: "Signature mismatch" });
    }

    const event = JSON.parse(req.body.toString("utf8"));
    if (event.event === "SUCCESS") {
      fulfillOrder(event.orderId, event.utr, event.amount);
    }
    res.json({ received: true });
  },
);
```

---

### 4.6 5 Standardized Merchant Outcome Pages

To prevent broken 404 links and inconsistent customer experiences, HPG provides 5 canonical outcome pages served from Port 5000:

1. **`/order-success`:** Confirmed bank credit, displays verified UTR, provisions license/digital product.
2. **`/order-failed`:** Informs buyer that verification timed out and confirms zero funds were deducted.
3. **`/order-suspicious`:** Flagged by fraud heuristics; order held for manual merchant audit.
4. **`/order-expired`:** 5-minute session expired; slot released for queued customers.
5. **`/order-cancelled`:** Buyer explicitly dismissed checkout or cancelled payment.

---

### 4.7 White-Label Customization Engine

HPG implements a **3-Tier Hierarchical Branding Engine** ensuring platform instances can be fully customized or whitelisted per merchant:

1. **Tier 1 (Global Environment Defaults):** Configured via `.env` (`DEFAULT_APP_NAME`, `DEFAULT_PRIMARY_COLOR`, `DEFAULT_SUPPORT_EMAIL`, `DEFAULT_SUPPORT_PHONE`, `DEFAULT_LOGO_URL`, `DEFAULT_TRUST_BADGE_TEXT`, `DEFAULT_FOOTER_GUARANTEE`).
2. **Tier 2 (Per-Merchant Database Record):** Configured via Tab 5 of the Merchant Admin dashboard and persisted in `merchants.branding` JSON (`appName`, `primaryColor`, `logoUrl`, `customCss`, etc.).
3. **Tier 3 (Runtime Session Resolution):** Cascades dynamically: `session.branding || merchant.branding || env.DEFAULT_* || 'HPG'`.

Key capabilities:

- **Merchant Brand Name & Subtitle**
- **Custom Logo URL & Dynamic Monogram Fallback**
- **Custom Accent Color (`--primary`) & Header Gradients**
- **Trust Badges & Security Sub-banners**
- **Cloudflare Tunnel Custom Domain Binding (`pay.yourdomain.com`)**
- **Complete Elimination of Default Platform Attribution (`DEFAULT_HIDE_POWERED_BY=true`)**

---

## 5. Network Topology & Port Bindings

| Service                 |  Port  | Process Entrypoint                    | Health Route  | Primary Purpose                                                           |
| :---------------------- | :----: | :------------------------------------ | :------------ | :------------------------------------------------------------------------ |
| **Payment Core API**    | `6100` | `apps/payment-api/src/index.js`       | `GET /health` | State machine, atomic DB transactions, REST API, SSE streams              |
| **Checkout Portal**     | `7000` | `apps/checkout-portal/src/index.js`   | `GET /health` | Customer iframe checkout, dynamic Vector QR, SDK bundle                   |
| **Merchant Admin**      | `6001` | `apps/merchant-admin/src/index.js`    | `GET /health` | Admin dashboard, cashier desk, branding customizer, observer pairing      |
| **Showcase Demo Store** | `5000` | `apps/coin-wallet-store/src/index.js` | `GET /health` | Reference enterprise merchant store, outcome pages showcase, SDK testbed  |
| **Control Center**      | `8090` | `apps/control-center/src/index.js`    | `GET /health` | Local process supervisor for starting, stopping, and logging all services |
| **SMS Observer**        | `6002` | `apps/sms-observer/src/index.js`      | `GET /health` | Google Messages Web CDP automation for cellular SMS parsing               |
| **Gmail Observer**      | `6003` | `apps/gmail-observer/src/index.js`    | `GET /health` | Google Cloud OAuth2 API & Chrome CDP inbox monitoring                     |
| **Android SMS APK**     |  N/A   | Native Android Device (Foreground)    | N/A           | Captures incoming cellular banking SMS & push notifications               |

---

## 6. Persistence & Multi-Merchant Data Design

Runtime state is stored in SQLite WAL with foreign-key enforcement. The canonical tenant boundary is a merchant; each merchant owns one or more stores. All merchant-facing reads and writes must derive the merchant from the authenticated principal and scope store resources by both `merchant_id` and `store_id`.

This section defines the target data model for the upcoming phases. The existing database is not yet migrated to store-scoped records.

### Tenant and identity entities

| Entity | Ownership and purpose |
| :--- | :--- |
| `merchants` | Tenant root, lifecycle status, KYC/verification status, plan, limits, and encrypted webhook credentials. |
| `merchant_users` | Password-hashed merchant identities and roles; user sessions are revocable and invalidated on suspension or password change. |
| `stores` | Child of one merchant; each store has its own status, settings, receiving accounts, API credentials, and observer devices. |
| `merchant_user_stores` | Grants a merchant user explicit access to selected stores. Owners can manage all stores under their merchant. |
| `platform_users`, `roles`, `permissions` | Separate platform-admin identities and permission assignments; admin authority is not inferred from a merchant role. |
| `merchant_plans`, `merchant_kyc_records` | Plan entitlements/limits and reviewable verification records, with audit history for state changes. |

### Store-scoped payment and integration records

`payment_receiving_accounts`, `payment_sessions`, `android_devices`, API keys, webhook endpoints, idempotency records, refunds, and webhook deliveries carry the owning merchant and store. Where supported, composite foreign keys enforce that the store belongs to the same merchant. Tenant-scoped unique indexes use `(merchant_id, store_id, ...)`, including active order and idempotency keys; no public lookup is authorized by an opaque payment ID alone.

Money remains integer minor units (`amount_paise`). An order can be matched to at most one observed bank credit, and an observation can be attributed to at most one payment. Ambiguous, duplicate, or cross-order matches remain in manual review; client-side checkout state never establishes payment success.

| Entity | Required invariant |
| :--- | :--- |
| `merchant_api_keys` | Persist only a one-way secret hash and display prefix; separate `test` and `live` credentials, scopes, and revocation timestamps. |
| `merchant_webhooks` / `webhook_deliveries` | Store encrypted signing secrets, signed event payloads, unique delivery IDs, retry state, and endpoint response metadata. |
| `idempotency_records` | Scope each key to a merchant, store, and operation; reject reuse with a different request hash. |
| `refunds` | Link to one payment and store; record manual refunds unless a connected provider confirms API-backed refunds. |
| `android_devices` | Bind each device to its merchant, store, and registering user; retain only a hash of the revocable device credential and record revocation/last-seen state. |
| `audit_logs` | Record admin and merchant mutations with actor, merchant/store scope, action, and timestamp. |

### Migration and isolation rules

1. Add store records before routing new store-scoped traffic; migrate each existing merchant to a clearly marked default store.
2. Backfill existing receiving accounts, payment sessions, devices, and webhook deliveries to that default store without changing payment identifiers or statuses.
3. Keep legacy merchant-level API credentials during a compatibility window; issue new store-scoped test/live keys and revoke legacy credentials explicitly.
4. Apply tenant-scoped unique indexes only after checking for conflicts. Do not silently choose a store or merge duplicate orders during migration.
5. Test foreign-key ownership, same-order isolation across stores, duplicate observation attribution, credential revocation, and webhook retry idempotency before enabling the new routes.

---

## 7. Verification & Quality Assurance Suite

HPG enforces zero regression via a unified test runner:

```bash
node scripts/test-all.js
```

The suite executes **39 curated test suites** across packages, applications, and chaos-concurrency harnesses in under 35 seconds:

- **Common & Contracts:** Types, enums, paise minor units, UPI URIs, crypto builders.
- **Database & Repositories:** SQLite migrations, foreign keys, transaction rollbacks, auth matrix.
- **Core Engine:** Queue arbitration, dual timers, attribution normalizer, webhooks.
- **Payment API:** name-based checkout, counter billing, COD decoupling, fraud pipeline, device binding.
- **Checkout Portal & SDK:** Universal embed script, postMessage protocols, vector QR SVG generator.
- **Observers:** Android HMAC signing, Gmail OAuth2 parsing, SMS regex patterns.
- **Chaos & Concurrency:** Multi-tenant race conditions, high-concurrency slot contention, and deadlocks.

# Merchant Integration & Webhook Guide

## 1. Overview
The HPG public contract is designed to be minimal and robust. Merchant systems do not need to understand queue mechanics, five-minute timers, 30-second verification windows, or multi-channel observation.

An observer match is not a bank settlement. UPI alerts move a session to `OBSERVED_SUCCESS` with `settlementState: NOT_RECONCILED`. `RECONCILED` is emitted only after an admin imports a bank-statement CSV and one line matches that session on receiving account, amount in paise, and 12-digit reference. There is no bank API and no scheduled pull. Do not fulfill a UPI order on `SUCCESS` or `OBSERVED_SUCCESS`.

Public outcomes:
- `OBSERVED_SUCCESS`: A bank alert was attributed to this UPI session. Not statement-reconciled.
- `RECONCILED`: A downloaded statement line matched this UPI session. This is not sent for an observer alert alone.
- `MANUAL_REVIEW`: More than one session could explain the alert, or the payment was flagged. Do not fulfill.
- `SUCCESS`: A counter order was placed. This is not a UPI bank settlement (`settlementState: NOT_BANK_SETTLEMENT`).
- `FAILED`: Verification window elapsed with no matching observation.
- `EXPIRED`: Payment window elapsed.
- `CANCELLED`: Customer cancelled checkout.

Breaking change: UPI observer webhooks now send `X-Gateway-Event: OBSERVED_SUCCESS` and `event: "OBSERVED_SUCCESS"`. Older integrations that treated UPI `SUCCESS` as paid must switch. New Cash on Delivery orders are not supported. Historical COD records remain readable but are never counted as money received.

Each merchant may own multiple stores. Existing integrations may omit `storeId` and
continue using the merchant's default store. Server-side integrations can set `storeId`
when creating a payment; it is checked against the selected merchant before the receiving
account or order is accessed. Merchant users can only use stores assigned to their account.
The merchant portal provides `GET /api/v1/merchant/stores`,
`GET /api/v1/merchant/dashboard?storeId=<id>`,
`GET /api/v1/merchant/transactions?storeId=<id>&status=<status>&search=<text>`, and
`GET /api/v1/merchant/transactions/export.csv?storeId=<id>`. These require a merchant-user
bearer session and enforce store membership.

The dashboard also returns `summary` (money received today, last 7 days, this month and all
time in IST, excluding historical COD records, plus counts of pending and manual-review payments).
The three list endpoints accept `from` and `to` (`YYYY-MM-DD`, IST, by creation date) and
include the observed bank reference (`utr`) and payer UPI ID (`payerVpa`) when known.

A merchant **Owner** can set a store's UPI ID with
`POST /api/v1/merchant/stores/<storeId>/upi` and `{ "upiId", "currentPassword", "payeeName"? }`.
The change is refused while a payment is in progress and is written to the audit log.

Platform admins can manage merchant team accounts from **Admin → Merchant users**:
edit a user's name and email, change their Owner/Member role, and assign active stores
to Members. Owners automatically access every active store; Members can access only
the selected stores. Changing a user's email, role, or store access revokes their
current dashboard sessions and registered Observer devices.

---

## 2. Using `@HPG/merchant-sdk`

### Installation
```bash
npm install @HPG/merchant-sdk
```

### Initialize Client
```javascript
import { HPGPaymentClient } from '@HPG/merchant-sdk';

const client = new HPGPaymentClient({
  apiUrl: 'https://pay.yourbusiness.com',
  merchantId: 'your-merchant-uuid',
  webhookSecret: 'your-webhook-secret-key'
});
```

### 1. Create a Payment
```javascript
// Merchant initiates payment with order details.
// Customer identity and authentication are fully owned and handled by the Payment Gateway.
const payment = await client.createPayment({
  orderId: 'ORD-98765',
  amount: '200.00',           // Exact INR amount
  currency: 'INR',
  returnUrl: 'https://store.example.com/checkout/complete',
  metadata: {
    productId: 'SUBSCRIPTION_YEARLY'
  }
});

// Redirect customer immediately to hosted checkout portal
res.redirect(payment.checkoutUrl);
```

> **Customer Identity Note**: The merchant developer does **not** collect customer passwords, sessions, or credentials. When the customer reaches the hosted checkout portal, the Payment Gateway securely authenticates the customer (supporting Sign In, Sign Up with 4 profile fields, and 2 remembered accounts) before starting the payment session.

### 2. Verify Signed Webhook
```javascript
app.post('/api/payment/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const signature = req.headers['x-gateway-signature']; // 'sha256=abcdef...'
  const rawBody = req.body.toString('utf8');

  try {
    const event = client.verifyWebhook(rawBody, signature);

    switch (event.event) {
      case 'OBSERVED_SUCCESS':
        // Alert matched. Do not fulfill. Wait for RECONCILED.
        break;
      case 'RECONCILED':
        if (event.method === 'UPI' && event.settlementState === 'RECONCILED') {
          unlockServiceForCustomer(event.orderId, event.metadata);
        }
        break;
      case 'MANUAL_REVIEW':
        // Hold the order. Do not fulfill.
        break;
      case 'SUCCESS':
        // Counter order placed. Do not treat this event as money received.
        break;
      case 'FAILED':
        // Mark order as failed, notify customer to retry
        break;
      case 'EXPIRED':
        // Handle abandoned checkout
        break;
      case 'CANCELLED':
        // Return customer items to cart
        break;
    }

    res.status(200).json({ received: true });
  } catch (err) {
    console.error('Invalid webhook signature:', err.message);
    res.status(400).send('Invalid signature');
  }
});
```

---

## 3. Direct REST API Integration (Without SDK)

If integrating from Python, Go, PHP, or Java:

### 1. Create Payment
- **`POST /api/v1/payments`**
- **Headers:** `Content-Type: application/json`, `X-Merchant-Id: <UUID>`, `X-Merchant-Key: <API key>` (required; call this from your server only, otherwise `401 MISSING_MERCHANT_KEY`)
- **Payload:**
  ```json
  {
    "orderId": "ORD-12345",
    "amount": "200.00",
    "currency": "INR",
    "storeId": "<optional-store-id>",
    "returnUrl": "https://store.example.com/complete"
  }
  ```
- **Response:**
  ```json
  {
    "paymentId": "...",
    "orderId": "ORD-12345",
    "amount": "200.00",
    "status": "ACTIVE",
    "checkoutUrl": "https://pay.yourbusiness.com/checkout/..."
  }
  ```

### 2. Webhook Signature Verification Algorithm
- Compute `expectedSig = HMAC-SHA256(merchant.webhookSecret, rawBodyString)`.
- Compare against header `X-Gateway-Signature` (strip `sha256=` prefix) using a constant-time comparison function to prevent timing attacks.

## Payment screenshots and review

After paying, the payer can upload a screenshot (`POST /api/v1/checkout/:id/screenshot`, `{ "image": "data:image/jpeg;base64,..." }`). Store users view it with `GET /api/v1/merchant/payments/:id/screenshot`. A screenshot never confirms a payment by itself. A store user may record an approval or rejection with `POST /api/v1/merchant/payments/:id/review` (`{ "decision": "APPROVE" | "REJECT" }`). This records an audit decision only: it never changes payment status or emits a payment-success webhook. Confirm payment only from the server-side verification engine. Images are kept in the database until the payment session is deleted.

## Merchant roles, summaries, and webhook delivery

Merchant sign-in uses an Owner or Member account. Owners can manage only their merchant's stores, UPI IDs, wallet QR, integrations, team access, phones, payment review, reports, support tickets, audit log, and plan usage. Members can use only assigned stores to create and view payments, review screenshots, export transactions, view daily summaries and phone status, and change their own password. Server-side authorization applies to every merchant endpoint. New or reset merchant-user passwords are entered by the administrator or Owner and must be at least 10 characters; no first-login password change is required.

`GET /api/v1/merchant/daily-summary?storeId=<id>` returns 30 days of per-day counts and integer-paise totals for received payments and payments needing review, grouped by IST day. Download the same report as CSV from `GET /api/v1/merchant/daily-summary.csv?storeId=<id>`.

Owners can inspect `GET /api/v1/merchant/webhook-deliveries` and manually resend a stored event with `POST /api/v1/merchant/webhook-deliveries/<deliveryId>/resend`. Resends use the stored raw payload and HMAC signature and do not change payment status. Resends are rate-limited and audited with the acting user. The log does not expose secrets, signatures, or payloads. Super Admins use the corresponding `/api/v1/admin/webhook-deliveries` endpoints and can view all merchants.

## Wallet QR

A store Owner can add the store's own wallet QR under **Settings → Wallet QR** (`POST /api/v1/merchant/stores/:storeId/wallet-qr` with `{ "image", "label", "currentPassword" }`; an empty `image` removes it). The checkout then lets the payer switch between UPI and the wallet QR. No bank alert confirms a wallet payment, so it follows the screenshot review above.

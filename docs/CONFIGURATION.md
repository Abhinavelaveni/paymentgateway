# Configuration & Secret Management Guide

## 1. Environment Parameters Reference

| Variable | Default Value | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | `development` | Runtime environment (`development` or `production`) |
| `HPG_PUBLIC_BIND_HOST` | `127.0.0.1` | Optional bind address for the checkout portal and authenticated merchant-admin entry points. Set to `0.0.0.0` for LAN access; internal APIs, observers, and control center remain loopback-bound |
| `HPG_API_BIND_HOST` | `127.0.0.1` | Optional bind address for the payment API when a paired Android observer needs to reach it on a trusted LAN |
| `HPG_BIND_HOST` | `127.0.0.1` | Bind address for internal services. Leave at loopback when only the checkout and admin entry points need LAN access |
| `CONTROL_CENTER_PORT` | `8090` | Host port for the Local Process Supervisor |
| `PAYMENT_API_PORT` | `6100` | Host port for the central Payment Core REST API |
| `CHECKOUT_PORTAL_PORT` | `7000` | Host port for the customer-facing Checkout page |
| `MERCHANT_ADMIN_PORT` | `6001` | Host port for the Merchant Admin Dashboard |
| `HELP_PORTAL_PORT` | `3000` | Host port for the Customer Payment Help Portal |
| `GMAIL_OBSERVER_PORT` | `6003` | Host port for the Gmail Polling Service & OAuth Callback |
| `SMS_OBSERVER_PORT` | `6002` | Host port for the Google Messages / SMS Web Automator |
| `DATABASE_URL` | `postgresql://...` | PostgreSQL connection URL |
| `USE_SQLITE_FALLBACK` | `true` | When true, uses embedded SQLite if PostgreSQL is unreachable |
| `SQLITE_DB_PATH` | `./data/HPG_pg.sqlite`| Path to local SQLite database file |
| `ENCRYPTION_MASTER_KEY` | `64-hex chars` | 256-bit key for encrypting OAuth credentials and device keys |
| `JWT_SECRET` | `32+ chars` | Secret key for customer and admin session tokens |
| `PAYMENT_ACTIVE_WINDOW_MS` | `300000` | Duration of active payment slot (5 minutes = 300,000ms) |
| `HPG_UNIQUE_PAISE` | `false` | Set to `true` so many customers can pay the same amount at the same time. The first order at an amount pays the exact price; a clashing one pays 1-99 paise less and must pay exactly the amount shown. An amount stays reserved across all the merchant's stores while live, for 2 minutes after payment and 30 minutes after an unpaid end. Webhooks and `GET /api/v1/payments/:id` send `amountPaise` (charged) and `orderAmountPaise` (order price): check your order total against `orderAmountPaise`. Orders queue if all amounts are taken. Changes the DB slot index on start. Restart required |
| `PUBLIC_API_URL` | _(unset)_ | Address put in the Android pairing QR. Default: the address the admin page was opened on (public URL, or the PC's LAN IP), or the derived API hostname in Cloudflare production mode |
| `NEXT_WEB_PORT` / `NEXT_WEB_URL` | `7100` / `http://127.0.0.1:7100` | Where the Next.js app listens and where the legacy servers relay to |
| `HPG_WEB_DEV` | `false` | Run `next dev` instead of a production build for the Next.js app |
| `HPG_DEFAULT_MERCHANT_ID` | `00000000-0000-0000-0000-000000000001` | `x-merchant-id` the Next.js `/api` proxy adds when the browser sends none |
| `PAYMENT_PROCESSING_WINDOW_MS` | `30000` | Duration of verification slot (30 seconds = 30,000ms) |
| `PAYMENT_QUEUE_TIMEOUT_MS` | `600000` | How long a payment may wait in the UPI queue before it expires (10 minutes) |
| `LATE_OBSERVATION_WINDOW_MS` | `1800000` | Safety window for matching late observations (30 minutes) |
| `PAYMENT_GRACE_PERIOD_MS` | `5000` | Wait for a second source before confirming on the first alert. `0` confirms immediately; a later second source still upgrades the payment |
| `HPG_VERIFICATION_POLICY` | `STANDARD` | `STANDARD`, `REQUIRE_DUAL_CHANNEL` (never auto-confirm on one source) or `SINGLE_CHANNEL_VALIDATED_GMAIL` |
| `HPG_ENFORCE_OBSERVER_HEALTH` | on outside tests | Refuse new UPI payments while no phone/SMS observer is healthy; `true` forces it on |
| `HPG_OBSERVER_CHANNEL` | `ALL` | `SMS_ONLY` stops the control center starting the Gmail observer |
| `OBSERVER_ONLINE_WINDOW_MS` | `10000` | How long after its last heartbeat a phone counts as online. When it passes, or the phone's socket closes, the store stops taking new UPI payments. |
| `OBSERVER_POLL_INTERVAL_MS` / `OBSERVER_SWEEP_COOLDOWN_MS` | `1500` / `2000` | Observer worker polling rhythm and the minimum gap between sweeps |
| `ANDROID_ENROLLMENT_SECRET` | auto-generated | Secret used to authorize device QR pairing. If unset, a random value is created in `data/.secrets/android_enrollment_secret` |
| `ADMIN_API_TOKEN` | auto-generated | Bearer token required by `/api/v1/admin/*` (the Merchant Admin page asks for it once per tab). If unset, a random value is created in `data/.secrets/admin_api_token` |
| `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD` | unset | Creates the `/admin` email login on boot if none exists. The password needs 10 or more characters. |
| `OBSERVER_API_TOKEN` | auto-generated | Bearer token the local Gmail/SMS observers use to submit observations (`data/.secrets/observer_api_token`) |
| `COIN_STORE_WEBHOOK_SECRET` | auto-generated | Webhook secret seeded for the default merchant and used by the demo coin store (`data/.secrets/coin_store_webhook_secret`) |
| `HPG_ALLOW_DEV_TOOLS` | unset | Developer test-mode / simulator endpoints (`/admin/dev/*`, `simulate-observation`) are refused when `NODE_ENV=production` unless this is `true` |
| `GMAIL_REDIRECT_URI` | derived | Gmail OAuth redirect URI. Defaults to `<gmail host from your configured domain>/oauth/callback` |
| `ANDROID_HEARTBEAT_TIMEOUT_MS` | `180000` | Inactivity window before Android device is marked DISCONNECTED |
| `CHECKOUT_FRAME_ANCESTORS` | unset (any origin in development, `'self'` in production) | Merchant origins (comma or space separated, e.g. `https://shop.example.com`) allowed to embed `/checkout/:id`. The `hpg.js` modal is an iframe, so a store on a different origin than the checkout portal must be listed here or the browser blocks the modal. When unset, any site may frame the checkout page in development, while a production deployment (either `NODE_ENV=production` or `HPG_MODE=production`) fences the page to its own origin. Only bare `http(s)` origins are accepted — a path, query, embedded credential or wildcard is ignored, so the value cannot widen the CSP or inject another directive |
| `HPG_ALLOW_PRIVATE_WEBHOOKS` | unset | Set to `true` to permit merchant webhook URLs on loopback/private networks. Required for self-hosted LAN targets; blocked by default as an SSRF guard |
| `DEFAULT_APP_NAME` | `HPG` | Gateway application name displayed in checkout, merchant admin, and transaction notifications |
| `DEFAULT_PRIMARY_COLOR` | `#2563eb` | Default primary brand color (hex) across customer checkout pages |
| `DEFAULT_SUPPORT_EMAIL` | `support@hpg.local` | Default support email rendered on customer help modal and receipts |
| `DEFAULT_SUPPORT_PHONE` | `9876543210` | Default customer helpline phone number |
| `DEFAULT_LOGO_URL` | unset (monogram) | Default brand logo image URL for customer checkout portal |
| `DEFAULT_TRUST_BADGE_TEXT` | unset | Custom trust badge label (e.g. `${DEFAULT_APP_NAME} Verified Business`) |
| `DEFAULT_FOOTER_GUARANTEE` | unset | Custom customer protection guarantee text in checkout footer |
| `DEFAULT_HIDE_POWERED_BY` | `false` | When `true`, completely hides gateway branding from checkout page |
| `DEFAULT_MERCHANT_NAME` | `HPG Demo Store` | Initial merchant business name seeded on first database boot |
| `DEFAULT_MERCHANT_SLUG` | `demo-store` | Initial merchant slug seeded on first database boot |

---

## 1a. `returnUrl` requirements

`POST /api/v1/payments` accepts a `returnUrl` that is echoed back to the customer's
browser as a redirect target after the payment completes, so the gateway stores only
**absolute** `http:` / `https:` URLs. A relative value, a `javascript:` URL or any other
scheme is rejected with `400`.

The official SDK resolves a relative `data-success-url` (for example `/success`) against
the storefront's own origin before sending it, so relative storefront paths keep working
without any change to merchant code. If you call the API directly, send an absolute URL.

---

## 1b. Merchant API Authentication (`X-Merchant-Key`)

Endpoints that expose merchant-private or customer-contact data require the caller to
prove which merchant it is. There are three accepted credentials:

| Credential | Header | Grants |
| :--- | :--- | :--- |
| Merchant webhook secret | `X-Merchant-Key: <merchant webhook secret>` | Full merchant-private view of that merchant's own sessions: `metadata`, `internalStatus`, `verificationLevel` / `verificationSources` / `verificationTag`, `returnUrl`, and customer contact details |
| Admin password session | `POST /api/v1/admin/login`, then `Authorization: Bearer asess_…` | Same access as the admin token for 12 hours or until the API restarts. Set the email and password in the panel under **Admin sign-in** |
| Admin bearer token | `Authorization: Bearer <ADMIN_API_TOKEN>` | Full access to every merchant's data (operator tooling) |
| Observer bearer token | `Authorization: Bearer <OBSERVER_API_TOKEN>` | Full access to every merchant's data (local observer processes) |

Affected routes: `GET /api/v1/payments/:id` and `GET /api/v1/checkout/:id/state`.
The former COD-specific read routes have been removed; historical COD records remain
available through the normal payment read APIs and are never counted as money received.

### On `POST /api/v1/payments`

`X-Merchant-Key` is **optional** here, and the request is refused with
`401 MISSING_MERCHANT_KEY` only when it names a merchant other than the gateway's
default one. The public one-script integration (the browser SDK) cannot carry a
merchant secret — a secret in browser JavaScript is public — so the default-merchant
path has to stay open. Use `X-Merchant-Key` (or `X-Order-Token`) whenever a request
targets a specific tenant, and reuse an `orderId` only with the same amount: a
mismatch is rejected with `409 ORDER_AMOUNT_MISMATCH`.

`autoActivate: true` is restricted to admin-authenticated requests or to
`NODE_ENV=test`; elsewhere it is refused with `403 AUTOACTIVATE_FORBIDDEN`.

### Multiple merchants

The central admin dashboard can onboard multiple merchants and invite merchant users. Each
merchant has its own receiving account, API key, owner, and team. Merchant users sign in at
`/merchant` with their email and temporary password, then set a new password. Their portal only
returns the signed-in user's merchant data and payment sessions. Owners can add team members;
the central admin can reset passwords or disable member accounts. A merchant's API key is
shared by its authorized team and is shown only when first issued or rotated.

For server integrations, create payment sessions from that merchant's backend with its merchant
ID and API key. Keep `X-Merchant-Key` on the server; never put it in browser JavaScript. Then
send the returned `checkoutUrl` to the browser or pass it to
`HPG.pay({ checkoutUrl })`:

```http
POST /api/v1/payments
Content-Type: application/json
X-Merchant-Id: <merchant-id>
X-Merchant-Key: <merchant-secret-api-key>

{
  "orderId": "ORDER-1001",
  "amount": 499,
  "currency": "INR",
  "method": "UPI"
}
```

**Without a credential these routes return a redacted public view** — status, amount,
currency, method and order id only. Customer name, email and phone number are never
disclosed to an anonymous caller that merely holds a payment id.

The official SDK sends `X-Merchant-Key` automatically when the merchant secret is
configured, so existing integrations receive the full view with no code change:

```javascript
const client = new HPGPaymentClient({
  apiUrl: 'https://pay-api.example.com',
  merchantId: '00000000-0000-0000-0000-000000000001',
  webhookSecret: 'your-merchant-webhook-secret'   // enables the merchant-scoped view
});
```

A customer browsing the checkout page sees their own profile because the checkout client
sends the customer session token (`x-customer-token`), not because the payment id is
enough to unlock it.

---

## 2. Cryptographic Secret Generation

Generate strong 256-bit encryption and HMAC keys using Node.js native crypto:

```bash
# Generate 256-bit Master Key (64 hex characters)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Never commit production `.env` files to source code repositories.

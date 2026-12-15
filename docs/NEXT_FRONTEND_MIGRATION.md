# Web frontend and merchant portals

`apps/web` is the Next.js App Router frontend for customer checkout, the central admin dashboard,
and individual merchant logins. It uses TypeScript, Tailwind CSS, and shadcn/ui.

## Routes and service layout

| URL | Purpose |
| :-- | :-- |
| `/checkout/:id` | Hosted UPI checkout |
| `/admin` | Central operator dashboard: merchant selection, onboarding, users, receiving accounts, observers, settings, and operations |
| `/merchant` | Merchant/team sign-in and isolated merchant portal |
| `/hpg.js` | Merchant integration script |
| `/health` | Frontend health response |
| `/api/*` | Server-side proxy to the payment API; SSE responses are streamed |

In the normal local topology, `checkout-portal` (`7000`) and `merchant-admin` (`6001`) relay page
requests and static assets to the Next.js service (`7100`). The API listens on `6100`; the control
center listens on `8090`. `npm start` starts the production services. `npm run dev` starts the
development services. For direct frontend development, use `npm run dev -w @youpi/web` and open
`http://localhost:7100`.

On Render, the Next.js app is the public entry point and proxies API requests to the private API
inside the deployment. See [DEPLOYMENT.md](DEPLOYMENT.md).

## Authentication and tenant isolation

- `/admin` requires the `ADMIN_API_TOKEN` and lets the operator select a merchant, create merchant
  accounts, manage merchant users, and create UPI payment sessions.
- `/merchant` uses an individual email/password account. Merchant users must change their
  temporary password on first sign-in. Each user only sees its own merchant's receiving account,
  payment list, API-key controls (owner only), and team users.
- API keys and webhook secrets are server credentials. Do not embed either in browser JavaScript.
- The selected merchant context in the central admin is sent through authenticated requests and
  is enforced by the API; it is not an authorization boundary by itself.

## Checkout behavior and request load

Online checkout supports UPI. On mobile it offers a PhonePe direct-pay link, a copyable UPI ID,
and a QR code. Bank SMS, Android payment-app notifications, and Gmail observations are received
by server-side observers; the browser does not declare a payment successful.

Checkout uses a single adaptive fallback poll: it refreshes more frequently while queued, stops at
terminal or blocked states, and pauses when its tab is hidden. Admin data refreshes also run one at
a time and pause in hidden tabs. Server-sent events provide live updates where available.

For security, the checkout accepts messages only from its configured/known storefront origin,
validates redirect and UPI targets, and sends credentials in request headers.

## Build and typecheck

```bash
npm run typecheck
npm run build -w @youpi/web
```

`npm run build` at the repository root runs the TypeScript project build. See the root
[README](../README.md) for the quickstart and [CONFIGURATION.md](CONFIGURATION.md) for environment
settings.

# HPG deployment guide

This guide covers the native multi-service setup and the single-public-port Render service.
For installation commands see [INSTALLATION.md](INSTALLATION.md); for environment variables see
[CONFIGURATION.md](CONFIGURATION.md).

## Requirements

- Node.js `>=24.22.1` for native deployment.
- A persistent writable `data` directory (or the path configured by `SQLITE_DB_PATH`).
- Stable, private secrets for encryption, sessions, and admin access in production.
- TLS at the public reverse proxy for internet-facing use.

## Native host deployment

1. Install dependencies with `npm ci` (or `npm install` when updating the lockfile).
2. Copy `.env.example` to `.env`. Set persistent secret values and the correct public service URLs.
3. Start the system with `npm start`. For local development use `npm run dev`.
4. Configure the merchant's receiving UPI account in `/admin`, then pair an Android observer or
   configure Gmail/SMS observation as needed.
5. Check `http://localhost:6100/health` and open the admin dashboard at `http://localhost:6001`.

The native service ports are configurable; defaults are API `6100`, checkout portal `7000`, admin
`6001`, demo store `5000`, SMS observer `6002`, Gmail observer `6003`, and control center `8090`.
The Next.js UI listens on `7100` internally and is relayed through the checkout/admin hosts.
By default, services bind to loopback. For a trusted LAN, set the appropriate public bind host and
firewall only the intended entry points. Do not expose the control center or admin port directly to
the public internet.

## Reverse proxy and TLS

Terminate TLS at NGINX, Caddy, or a managed tunnel. Route checkout traffic to port `7000`, admin
traffic to `6001` on a trusted operator network, and observer/API traffic only as required by the
deployment. Set `CHECKOUT_FRAME_ANCESTORS` to the exact storefront origins that embed checkout.
Set `CHECKOUT_PUBLIC_URL`, `BASE_CHECKOUT_URL`, `BASE_PAYMENT_API_URL`, and/or `PUBLIC_API_URL` to
the public URLs actually used by the deployment. Never expose internal service URLs or secrets in
browser JavaScript.

## VPS with CloudPanel

One Node.js site behind CloudPanel's Nginx, run by PM2 from `ecosystem.config.cjs`. Step by step:
[DEPLOY_CLOUDPANEL.md](DEPLOY_CLOUDPANEL.md).

## Render

`render.yaml` defines one native Node web service with automatic source deployment disabled.
Push the project to a private Git repository, create a Blueprint from it, and deploy manually. `scripts/start-render.js` starts the Next.js app on
Render's public `$PORT` and the payment API privately on `127.0.0.1:6100`:

```text
Internet -> Next.js ($PORT) -> /api/* -> Payment API (127.0.0.1:6100) -> SQLite (data/)
```

The build command compiles the TypeScript packages and the Next.js frontend. SQLite and generated
keys live under `data/` in the project directory.

Before deployment, configure persistent disk storage at `/opt/render/project/src/data` and set stable values for
`ENCRYPTION_MASTER_KEY`, `JWT_SECRET`, and `ADMIN_API_TOKEN` in the hosting provider's secret store.
The checked-in Blueprint currently selects the free plan and leaves the disk block commented out;
that is an ephemeral demo configuration. Enable an appropriate persistent disk/instance in Render
before relying on stored merchant keys, receiving accounts, observer pairing, or payment records.

The Render launcher starts the payment API and web frontend only. It does not start the local
control center, Gmail observer, or legacy SMS browser automation services. Android observer events
can reach the public API through the deployment URL. Configure the health check at `/health` and
set `CHECKOUT_FRAME_ANCESTORS` for embedding storefronts.

SQLite is a single-instance database. Do not scale this deployment horizontally without migrating
to a shared database implementation that supports the required transaction and uniqueness
invariants. Private/loopback merchant webhook destinations are blocked unless explicitly enabled
with `HPG_ALLOW_PRIVATE_WEBHOOKS`.

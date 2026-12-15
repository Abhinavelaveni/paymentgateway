# YOUPI PG V2 Engineering Standard

This document describes implementation, security, and payment lifecycle requirements for the source distribution.

## Developer operating standard

- Make focused changes, preserve unrelated work, and run the narrowest relevant tests before broader suites.
- Run `npm run typecheck` and `npm test` for changes that affect shared TypeScript contracts or payment behavior.
- Document new environment variables in `.env.example` and `docs/CONFIGURATION.md`.
- Never hardcode API keys, tokens, or private credentials into source code.

## Real-world verification

When adding banking identifiers, regulatory domain rules, bank alert formats, or payment network behavior, verify assumptions against authoritative regulatory or official sources and authentic real-world examples. Tests and parsers must reflect observed formats, including verified legacy formats where applicable.

## Payment lifecycle invariants

- Never add a public endpoint that can arbitrarily declare a payment successful.
- Only the server-side verification engine may confirm payment from a bank observation.
- Browser events are for user interface updates only; fulfill orders only after verifying the server-to-server webhook.
- Compute webhook HMAC signatures over the raw request bytes.
- Preserve customer metadata, use idempotent webhook processing, and keep webhook secrets, database credentials, and observer tokens on the backend.
- Treat cash on delivery as an order placement, not money received.
- Keep all financial amounts in integer minor units and send unclear payment matches to manual review.

## Merchant integration

The merchant integration, checkout, observer, and payment API contracts are documented in `docs/` and `openapi.yaml`. New APIs must enforce merchant and store ownership at the server boundary.

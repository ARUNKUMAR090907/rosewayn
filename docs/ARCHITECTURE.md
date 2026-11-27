# Architecture

**One Next.js app**: server-rendered storefront and admin pages (`src/app`), a single JSON API mounted at `/api/*` (`src/app/api/[...path]/route.ts`) that dispatches to a small router (`src/server/router.ts`). Business logic lives in `src/server/*` and talks to PostgreSQL via `pg` (`src/lib/db.ts`). Migrations are plain SQL in `db/migrations` (001–004), applied by `scripts/migrate.ts`.

## Layout
- `src/server/routes/{auth,store,account,admin,admin2}.ts` — HTTP layer. Every `/api/admin*` route must declare a `staff` permission (or `anonymousAdmin` for login); this is enforced at registration and by a test.
- `src/server/` — `auth`, `catalog`, `cart`, `pricing`, `orders`, `payments`, `inventory`, `fulfillment`, `content`, `reports`, `loyalty`, `notifications`, `engagement`, `analytics`, `settings`, `storage`.
- `src/components` (storefront) and `src/components/admin` (admin UI); `src/lib` holds money, validation, RBAC, sessions, crypto, env.

## Key decisions
- **Money**: integer paise everywhere; the UPI `am` parameter is built from exact decimal strings.
- **Four separate state machines**: order, payment, fulfilment, refund. Revenue reports count only confirmed/paid orders.
- **Inventory**: reservations taken in one transaction with variant rows locked in sorted order (no deadlocks); immutable `inventory_ledger`; stock committed only on payment verification.
- **Payments**: customer UTR/screenshot is a *claim*. Only staff with `payments:verify` can confirm, against a real bank credit. `bank_txn_ref` is UNIQUE so one bank transaction cannot pay two orders; a partial unique index allows one open attempt per order; late payments go to a reconciliation queue. Payment-destination changes: owner only, fresh re-authentication, audit row.
- **Immutability**: order item/price snapshots and audit/ledger tables are append-only (DB triggers).
- **Auth**: scrypt passwords, TOTP MFA + hashed recovery codes with replay protection, DB-backed sessions (admin 8h absolute / 30 min idle), 5-minute re-auth window for sensitive actions, RBAC (owner, catalog_manager, order_manager), same-origin CSRF check, Postgres-backed rate limits.
- **Privacy**: first-party analytics with no PII; marketing messages require recorded consent and honour a suppression list; messages stay `queued` until a provider is configured and are never shown as delivered.
- **Security headers/CSP** in `next.config.ts`; uploads validated by magic bytes and re-encoded (sharp); admin-only evidence served as attachment.

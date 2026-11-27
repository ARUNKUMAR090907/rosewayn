# Rosewayn — cosmetics ecommerce (temporary brand name)

Database-backed cosmetics store + secured `/admin`. India defaults: INR (stored as integer paise), manual UPI payment verification, women's makeup & skincare, inclusive shade range.
**"Rosewayn" is a placeholder** (`is_temporary=true` in settings; change it in Admin → Settings). All seeded data is labelled **DEV SAMPLE** and is not real.

## Stack / versions
Node 22+ · Next.js 16.4.6 (App Router) · React 19.3.1 · TypeScript · PostgreSQL 14+ (developed on 16) · `pg`, zod 4, sharp, qrcode · vitest (tests run on real Postgres).

## Quick start (VS Code)
1. `npm install`
2. Database — pick one:
   - Docker: `npm run db:up` (uses `docker-compose.yml`)
   - Embedded (non-root user only): `npm run db:embedded`
   - Your own Postgres: create a DB and set `DATABASE_URL`.
3. `cp .env.example .env.local` and `cp .env.example .env`; set `APP_SECRET` (see comment in file).
4. `npm run db:migrate`
5. `npm run db:seed` — DEV SAMPLE catalogue (refuses to run when `APP_ENV=production`).
6. `npm run owner:create` — prompts for email and a password (hidden). No default admin password exists.
7. `npm run dev` → http://localhost:3000 ; admin at http://localhost:3000/admin (you will be forced to enrol TOTP MFA on first login; save the recovery codes).

## Test
- `npm run typecheck`
- `npm test` — needs `TEST_DATABASE_URL` (a throwaway DB; tests truncate it) or runs an embedded Postgres.
- `npm run build && npm start`, then `npm run smoke` against the running server.

## Deploy (not done for you)
Any Node host + managed PostgreSQL. Set `APP_ENV=production`, `APP_ORIGIN=https://your-domain`, strong `APP_SECRET`, `JOB_SECRET`, `DATABASE_URL`; run `npm run db:migrate`; do **not** run the seed; create the owner with `npm run owner:create`. Terminate TLS in front (Secure cookies + MFA are enforced in production). Media: local disk is for single-server use only; the S3 adapter is **untested**. Schedule `npm run jobs:run` (or POST `/api/jobs/run` with `JOB_SECRET`) every few minutes for payment-window expiry, reservation release and queued reminders.

## Docs
`docs/ARCHITECTURE.md` · `OWNER_SETUP.md` · `PAYMENT_GUIDE.md` · `MEDIA_GUIDE.md` · `LAUNCH_CHECKLIST.md` · `STATUS_REPORT.md` · `OPERATIONS.md` (backup/restore/monitoring/retention) · `YOUPI_PG_EVALUATION.md` · `ASSET_SOURCES.md`

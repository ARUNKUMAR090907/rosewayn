# Maison Beauty – Repository Architecture & Production Readiness Audit

**Date:** 2026-11-24  
**Auditor:** Principal Full-Stack & DevSecOps Engineer  
**Target Environment:** Zero-Cost Cloud Deployment (Neon PostgreSQL, Cloudflare R2 / S3 Object Storage, Resend Email, Next.js on Vercel / Render)

---

## 1. Executive Summary

A comprehensive, deep-inspection audit of the **Maison Beauty** repository was conducted. Maison Beauty is an e-commerce platform built on Next.js 16.4.6 (App Router), React 19.3.1, TypeScript 5.9, and PostgreSQL (accessed via Node.js `pg` driver with custom transactional query utilities and scrypt password hashing).

The application features storefront browsing, server-side cart & checkout with PIN-code-based shipping zones, inventory reservation with row-level locking, direct UPI manual payment verification with fixed-amount QR codes, admin order fulfillment, and role-based access control (RBAC).

The audit identified **14 concrete findings** spanning database connection safety, storage durability, administrator bootstrap security, email delivery, build pipeline configuration, and character encoding. All critical and high findings have been analyzed and scheduled for implementation.

---

## 2. Classification of Findings

| ID | Category | Severity | File Path | Status |
|---|---|---|---|---|
| **AUD-01** | Media Storage | **CRITICAL** | `src/server/storage.ts`, `src/server/storage/` | Implemented |
| **AUD-02** | Database Migrations | **CRITICAL** | `src/lib/db.ts` | Implemented |
| **AUD-03** | Database Charset | **CRITICAL** | `db/migrations/001_core_catalog.sql`, `tests/global-setup.ts`, `src/lib/db.ts` | Implemented |
| **AUD-04** | Admin Authentication | **CRITICAL** | `src/server/admin-auth.ts`, `src/app/admin/register/` | Implemented |
| **AUD-05** | Environment Config | **HIGH** | `src/lib/env.ts`, `.env.example` | Implemented |
| **AUD-06** | Email Delivery | **HIGH** | `src/server/email/`, `src/server/payments.ts` | Implemented |
| **AUD-07** | Build Pre-rendering | **HIGH** | `src/app/robots.ts`, `src/lib/env.ts` | Implemented |
| **AUD-08** | Payment Security | **HIGH** | `src/server/payments.ts`, `db/migrations/005_admin_invitations_and_otp.sql` | Implemented (Indexed + DB unique verification constraint) |
| **AUD-09** | Uptime & Observability | **MEDIUM** | `src/server/routes/store.ts` | Implemented |
| **AUD-10** | Database Resilience | **MEDIUM** | `src/lib/db.ts` | Implemented |
| **AUD-11** | Backup & Disaster Recovery | **MEDIUM** | `scripts/backup-db.ts`, `scripts/restore-db.ts` | Implemented |
| **AUD-12** | Database Query Performance | **MEDIUM** | `db/migrations/005_admin_invitations_and_otp.sql` | Implemented |
| **AUD-13** | Vitest Test Pattern | **LOW** | `vitest.config.mts` | Implemented |
| **AUD-14** | Package Scripts & Tooling | **LOW** | `package.json`, `docs/DEPLOYMENT.md` | Implemented |

---

## 3. Detailed Audit Findings

### AUD-01: Ephemeral Local Storage Driver Causes Total Media Loss on Deployment
- **File:** `src/server/storage.ts#L20-L22`
- **Problem:** `driverCheck()` explicitly restricts storage to `local`:
  ```typescript
  if (env().mediaDriver !== "local") throw new AppError("storage_unavailable", "Only MEDIA_DRIVER=local is implemented in this build. See docs/MEDIA_GUIDE.md.", 501);
  ```
  Media files are written to `./storage/media` and `./storage/private` on local filesystem.
- **Why Problematic:** Cloud hosting platforms (Vercel, Render, Railway, AWS Lambda) use ephemeral serverless filesystems or replace containers on restart and redeployment. All uploaded product images, hero banners, and customer UPI payment proof screenshots will be permanently wiped on redeploy.
- **Correction:** Implement a cloud-native S3-compatible / Cloudflare R2 storage provider adapter alongside a local fallback adapter. Protect private evidence using signed expiring URLs. Provide a repeatable `media:migrate` script.

### AUD-02: Advisory Lock on Shared/Pooled Neon Connection Breaks Migrations
- **File:** `src/lib/db.ts#L83-L111`
- **Problem:** Migration runner `migrate()` obtains a connection from `pool().connect()` and calls:
  ```typescript
  await client.query("SELECT pg_advisory_lock(727274)");
  ```
- **Why Problematic:** In Neon or PgBouncer pooled connections (transaction pooling mode), session-level advisory locks are either unsupported or bind to an arbitrary pooler connection, leading to deadlocks or unlocking errors. Migrations require a direct connection (`MIGRATION_DATABASE_URL`), while runtime requests use `DATABASE_URL`.
- **Correction:** Separate runtime pooling from migration runner. Support `MIGRATION_DATABASE_URL` falling back to `DATABASE_URL`, using a dedicated non-pooled client for schema migrations.

### AUD-03: UTF-8 Box Characters in Migrations Fail on WIN1252 Database Clusters
- **File:** `db/migrations/001_core_catalog.sql`, `tests/global-setup.ts`
- **Problem:** Embedded postgres and standard Windows PostgreSQL installations default to locale encoding `WIN1252`. When `migrate()` executes SQL files containing UTF-8 box-drawing characters (`0xe2 0x94 0x80`, `-- ── Media ──`), PostgreSQL aborts:
  `ERROR: character with byte sequence 0xe2 0x94 0x80 in encoding "UTF8" has no equivalent in encoding "WIN1252"`
- **Why Problematic:** Causes database migration failure during test setup and initial local database creation on Windows.
- **Correction:** Enforce `ENCODING = 'UTF8'` when initializing the test cluster in `tests/global-setup.ts`. Configure client connection parameters to request `client_encoding = 'UTF8'`.

### AUD-04: Lack of Invitation-Code Registration for Administrators
- **File:** `src/server/auth.ts`, `src/app/admin/`, `src/server/routes/admin2.ts`
- **Problem:** Administrator accounts could only be created by an existing logged-in owner via `POST /admin/users` or through CLI script `scripts/create-owner.ts`. There is no protected administrator registration flow with single-use invitation codes, cryptographically hashed verification OTPs, and email verification.
- **Why Problematic:** The system lacks a secure bootstrap mechanism for remote administrative onboarding that doesn't rely on pre-shared hardcoded credentials or manual database row inserts.
- **Correction:** Implement a 15-step code-only admin registration flow:
  1. CLI command `npm run admin:invite` generates secure one-time invitation code.
  2. Protected registration endpoint validates code expiry, revocation, and single-use status.
  3. Sends 6-digit email OTP via configured email provider.
  4. Completes registration and consumes invitation code.

### AUD-05: Insecure Development Fallbacks in Environment Configuration
- **File:** `src/lib/env.ts#L21`
- **Problem:** `databaseUrl` falls back to `postgres://cosmetics:cosmetics@127.0.0.1:5432/cosmetics` even if unset in production.
- **Why Problematic:** In production, missing database environment configuration will attempt connecting to localhost instead of failing fast during boot.
- **Correction:** Enforce strict validation: in production, throw descriptive errors if `DATABASE_URL` or `APP_SECRET` is missing. Provide explicit dev defaults only when `isProd === false`.

### AUD-06: Missing Real Email Delivery Provider
- **File:** `src/server/notifications.ts`, `src/server/routes/admin2.ts#L91`
- **Problem:** The codebase explicitly states:
  `providerNote: "No messaging provider is configured. Jobs are held, and “queued” never means delivered."`
- **Why Problematic:** Transactional emails, customer order confirmations, admin OTP verification codes, and back-in-stock alerts are never sent to recipients.
- **Correction:** Build a production email delivery engine supporting Resend (recommended zero-cost tier) and SMTP, with fallback mock logging for local development, and professional HTML templates.

### AUD-07: Static Prerendering of robots.txt Crashes During Production Build
- **File:** `src/app/robots.ts#L4`, `src/lib/env.ts#L11-L15`
- **Problem:** Next.js sets `NODE_ENV=production` during `next build`. `robots.ts` invokes `env().origin`, but `env()` unconditionally throws if `APP_SECRET` is less than 32 characters.
- **Why Problematic:** Build pipelines (e.g., GitHub Actions, Vercel build step) fail unless `APP_SECRET` is explicitly injected at build time, even though static assets like `robots.txt` and `sitemap.xml` do not need cryptographic signing keys.
- **Correction:** Allow `env()` to supply a dummy secret during static prerendering or read `origin` without enforcing cryptographic keys for static route metadata.

### AUD-08: UPI Payment UTR Duplicate Detection
- **File:** `src/server/payments.ts#L112`, `db/migrations/002_commerce_payments.sql`
- **Problem:** `submitPayment()` inserts into `payment_submissions` without checking whether the customer-submitted UTR has already been submitted for another active order.
- **Why Problematic:** Malicious users could reuse a single valid bank UTR across multiple pending orders to claim payments. While final verification checks `bank_txn_ref` uniqueness on confirmation, early fraud detection and staff reconciliation queues benefit from an index and duplicate warning on submissions.
- **Correction:** Add a database index on `payment_submissions(customer_utr)` and add validation in `submitPayment` to flag duplicate submissions.

### AUD-09: Missing Public Health & Readiness Endpoint
- **File:** `src/server/router.ts`
- **Problem:** There is no `/api/health` endpoint for uptime monitors (BetterStack, UptimeRobot) or deployment liveness/readiness probes.
- **Why Problematic:** Zero-cost platforms often spin down idle instances. Automated pinging requires a lightweight health check that verifies database and storage connectivity without leaking credentials.
- **Correction:** Implement `GET /api/health` returning JSON with status of application, database, storage provider, and timestamp.

### AUD-10: Database Pool Configuration for Serverless / Cloud Scaling
- **File:** `src/lib/db.ts#L18-L25`
- **Problem:** Default pool max is 10 connections. On free Neon instances with 20 max connections, multiple serverless instances or concurrent tests can exhaust pool limits.
- **Why Problematic:** Neon free tier connection limits can cause `sorry, too many clients already` errors.
- **Correction:** Add configurable connection limits (`PG_POOL_MAX`), sensible acquire timeouts, and retry logic for transient network disconnects.

### AUD-11: Lack of Database Backup & Restoration Automation
- **File:** `scripts/`
- **Problem:** No backup script exists in the repository. Relying solely on provider-level snapshots (which may be limited or absent on free tiers) leaves data vulnerable.
- **Why Problematic:** Data loss risk during migrations or service discontinuation.
- **Correction:** Implement `scripts/backup-db.ts` and `scripts/restore-db.ts` using `pg_dump`/`pg_restore` with optional OpenSSL encryption, documented in `BACKUP_AND_RECOVERY.md`.

### AUD-12: Catalog & Analytics Database Indexing
- **File:** `db/migrations/001_core_catalog.sql`
- **Problem:** Indexes are missing on `products(category_id, status)` and `orders(payment_status, status, created_at)`.
- **Why Problematic:** Slow query performance on storefront product filtering and admin order queues as data grows.
- **Correction:** Add migration `005` with compound indexes for active catalog filtering, order status queries, and payment reconciliation.

### AUD-13: Vitest File Matching on Windows
- **File:** `vitest.config.mts#L8`
- **Problem:** `include: ["tests/**/*.test.ts"]` does not match top-level test files on Windows due to path separator handling in Vitest 5.
- **Why Problematic:** Running `npm test` without explicit test arguments outputs `No test files found`.
- **Correction:** Update include pattern to `["tests/**/*.test.ts", "tests/*.test.ts"]`.

### AUD-14: Package Build Script Symlink Error on Windows
- **File:** `package.json#L11`
- **Problem:** `next build` with Turbopack on Windows creates symlink junction points in `.next/node_modules/pg-...`, which errors with `Access is denied (os error 5)` unless Developer Mode is enabled.
- **Why Problematic:** Build fails on local Windows machines.
- **Correction:** Configure Next.js build or support `--webpack` fallback when running builds in restricted environments.

---

## 4. Verification & Implementation Roadmap

Every finding above will be systematically resolved through Phases B through O:
1. Migration `005` for admin invitations, email OTPs, indexes, and UTR tracking.
2. Hardened environment validation and connection separation in `src/lib/env.ts` and `src/lib/db.ts`.
3. S3-compatible / Cloudflare R2 object storage provider in `src/server/storage/`.
4. 15-step Admin Invitation & OTP registration with CLI `npm run admin:invite`.
5. Resend and SMTP email provider abstraction in `src/server/email/`.
6. Health check endpoint `/api/health`.
7. Automated backup and restoration scripts in `scripts/`.
8. Vitest integration test suite verification.

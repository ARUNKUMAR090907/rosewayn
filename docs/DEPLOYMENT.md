# Maison Beauty — Production Deployment Guide (₹0 Initial Budget)

Yes — you can deploy the **complete project (frontend, backend API, and PostgreSQL database)** at **₹0/month** using free-tier cloud services with zero vendor lock-in.

---

## 1. Recommended ₹0 Architecture

| Layer | Provider | Free Tier Allowance | Why |
|---|---|---|---|
| **Frontend + Backend API** | **Vercel** (Hobby) or **Render** | Unlimited Next.js deployments, serverless API routes | Next.js 16 App Router serves both storefront UI and `/api/*` backend routes from one deployment. |
| **PostgreSQL Database** | **Neon** (`neon.com`) | 0.5 GB storage, autoscaling compute | Standard PostgreSQL with pooled (`DATABASE_URL`) and direct (`MIGRATION_DATABASE_URL`) endpoints. |
| **Media & Evidence Storage** | **Cloudflare R2** | 10 GB storage, 0 egress fees, 1M writes / 10M reads per month | S3-compatible persistent object storage; prevents media loss on redeploys. |
| **Transactional Email** | **Resend** (`resend.com`) | 3,000 emails/month (100/day) | Delivers admin OTPs, invitations, and order confirmation emails. |

> **Alternative**: You can also self-host the Next.js app + PostgreSQL together via `docker-compose.yml` on any VPS.

---

## 2. Step-by-Step Deployment

### Step 1: Provision PostgreSQL (Neon)
1. Create a free project on [neon.com](https://neon.com/).
2. Copy **two** connection strings from the Neon dashboard:
   - **Pooled connection** (contains `-pooler` in hostname, `?sslmode=require`) → set as `DATABASE_URL`
   - **Direct connection** (no `-pooler`, `?sslmode=require`) → set as `MIGRATION_DATABASE_URL`
3. Run migrations from your local machine against the direct URL:
   ```bash
   MIGRATION_DATABASE_URL="postgres://..." npm run db:migrate
   ```
4. *(Optional)* Seed sample catalog data in staging/dev only (never run automatically in production):
   ```bash
   DATABASE_URL="postgres://..." npm run db:seed
   ```

### Step 2: Provision Persistent Object Storage (Cloudflare R2)
1. In Cloudflare Dashboard → **R2 Object Storage**, create a bucket (e.g. `maison-beauty-media`).
2. Create an R2 API Token with **Object Read & Write** permissions for that bucket.
3. Enable a custom domain or `r2.dev` public URL for public product media (`S3_PUBLIC_URL`). Private UPI payment evidence remains private and is served via signed URLs.
4. Set these environment variables:
   ```env
   MEDIA_DRIVER=r2
   S3_BUCKET=maison-beauty-media
   S3_REGION=auto
   S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
   S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
   S3_PUBLIC_URL=https://media.yourdomain.com
   S3_FORCE_PATH_STYLE=false
   ```
5. If you have existing local media files to upload:
   ```bash
   npm run media:migrate
   ```

### Step 3: Provision Transactional Email (Resend)
1. Create a free account on [resend.com](https://resend.com/) and verify your domain (or use Resend's sandbox sender for testing).
2. Set:
   ```env
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=re_xxxxxxxxx
   EMAIL_FROM="Maison Beauty <hello@yourdomain.com>"
   ```
   *(Or set `EMAIL_PROVIDER=smtp` with `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE`.)*

### Step 4: Deploy Frontend + Backend (Vercel / Render)
1. Push your repository to GitHub (ensure `.env` and `.env.local` are **not** committed).
2. Import the repository into **Vercel** (Framework Preset: **Next.js**).
3. Configure all production environment variables in Vercel Project Settings:
   - `APP_ENV=production`
   - `APP_ORIGIN=https://yourdomain.com`
   - `APP_SECRET=<48+ random bytes base64url>` (generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`)
   - `DATABASE_URL` & `MIGRATION_DATABASE_URL`
   - `PG_POOL_MAX=10`
   - `ADMIN_REQUIRE_MFA=true`
   - `MEDIA_DRIVER=r2` + S3/R2 variables
   - `EMAIL_PROVIDER=resend` + `RESEND_API_KEY` + `EMAIL_FROM`
   - `JOB_SECRET=<random secret for cron jobs>`
4. Deploy!

---

## 3. First Admin Bootstrap (Code-Only Registration)

Maison Beauty has **no default admin passwords**. To onboard the first owner/admin securely:

1. Run the CLI invitation generator (pointed at production `DATABASE_URL`):
   ```bash
   npm run admin:invite -- --email owner@yourdomain.com --role owner
   ```
2. Copy the one-time invitation code (`MB-XXXXXX-XXXXXX-XXXXXX`) printed to the terminal.
3. Visit `https://yourdomain.com/admin/register`, enter the invitation code, email, name, and password, then verify the 6-digit OTP sent to your email.
4. Enrol TOTP MFA on first login (`ADMIN_REQUIRE_MFA=true`).

---

## 4. Operations, Cron Jobs & Backups

### Health Monitoring
Configure UptimeRobot or BetterStack (free tier) to ping:
```
GET https://yourdomain.com/api/health
```
Returns HTTP `200` when database, storage, and email providers are healthy (`503` if degraded), without exposing secrets.

### Scheduled Jobs (Reservation Expiry, Payment Timeout, Evidence Purge)
Trigger `POST /api/jobs/run` every 5–15 minutes (e.g., via Vercel Cron, GitHub Actions, or cron-job.org) with header:
```
x-job-secret: <JOB_SECRET>
```

### Encrypted Database Backups
Run on a schedule or before major migrations:
```bash
npm run db:backup
```
Produces an AES-256-GCM encrypted `.mbkp` file with 14-day retention. Restore with:
```bash
npm run db:restore -- --file ./backups/<filename>.mbkp
```

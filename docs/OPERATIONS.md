# Operations
## Backup
- Database: nightly `pg_dump -Fc "$DATABASE_URL" > backup-$(date +%F).dump`; keep ≥ 14 days, off-site, encrypted. Prefer managed point-in-time recovery.
- Media/evidence: back up `MEDIA_DIR` and `PRIVATE_DIR` (payment evidence is private) alongside the DB.
- Keep `APP_SECRET` in a secret manager: without it MFA secrets cannot be decrypted.
## Restore (test quarterly)
1. Create empty DB. 2. `pg_restore -d "$DATABASE_URL" --no-owner backup.dump`. 3. Restore media/private dirs. 4. `npm run db:migrate` (idempotent). 5. Start app; open `/api/home` and the admin dashboard; verify latest order numbers.
## Monitoring
Uptime check on `/api/home`; alert on 5xx rate; set the error webhook; watch Admin → Payments for items waiting > a few hours; watch the job queue in Admin → Consent & messages (stuck or failed jobs); disk usage for media; DB connections.
## Retention & deletion
- Orders, payments, refunds and invoices are kept for statutory accounting/tax periods (confirm with your accountant; commonly several years).
- Customer account deletion (account page) anonymises personal profile data and removes addresses, wishlist and preferences; order records needed for accounting remain with the personal fields minimised.
- Marketing consent history and the suppression list are retained so opt-outs keep being honoured.
- Analytics are PII-free. Payment evidence images: delete once the order is settled and the retention period you set has passed (manual today — no automated purge is implemented).

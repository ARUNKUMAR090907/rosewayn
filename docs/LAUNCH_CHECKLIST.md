# Launch checklist
**Business inputs still missing (placeholders in the build)**
- [ ] Final brand name, logo, colours; remove `is_temporary`.
- [ ] Real products, shade names/photography, INCI ingredient lists, warnings, manufacturer/importer details (legal-metrology fields), batch/expiry practice.
- [ ] Real UPI payee/bank account; confirm your bank permits business collections this way.
- [ ] GST registration/treatment decision; set tax settings; invoicing format.
- [ ] Shipping zones, rates, courier; return/refund policy.
- [ ] Reviewed Privacy Policy (India DPDP Act), Terms, Shipping, Returns, FAQ — all current pages are placeholders.
- [ ] Hero video/poster and product media you have rights to.
- [ ] Real testimonials only with written permission (none included).

**External approvals / providers (blocked until you act)**
- [ ] Hosting, managed Postgres, domain, TLS.
- [ ] Email/SMS/WhatsApp provider + template approvals (until then messages stay "queued").
- [ ] Legal review; consumer-law/cosmetics regulatory compliance (e.g. CDSCO/BIS requirements as applicable).
- [ ] Payment gateway account if you move beyond manual UPI.

**Technical before go-live**
- [ ] `APP_ENV=production`, unique `APP_SECRET`/`JOB_SECRET`, no seed data, owner created with MFA.
- [ ] Run `npm test`, `npm run build`, `npm run smoke` on the deployed environment.
- [ ] Automated DB backups + a tested restore (see OPERATIONS.md); media backup.
- [ ] Schedule the jobs runner; set error-report webhook.
- [ ] Do a real ₹1-style end-to-end payment and verification; place/cancel/refund test orders; then delete test data.
- [ ] Independent security review/penetration test; accessibility audit with real assistive tech; Lighthouse on production.

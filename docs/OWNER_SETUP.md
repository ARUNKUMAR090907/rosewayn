# Owner setup
1. `npm run owner:create` (prompts; password ≥ 12 chars, hidden input).
2. Sign in at `/admin` → scan the QR with an authenticator app → enter the code → store the 8 recovery codes offline.
3. **Admin → Payment destination** (owner only; asks you to re-enter password + MFA): enter your UPI ID/payee name, merchant category if you have one, window length. The seed's `dev-sample@devbank` is fake — replace it before any real sale.
4. **Settings**: brand name (remove "temporary"), contact details, tax (set `reviewed_by_owner` only after your accountant confirms GST treatment), shipping zones, loyalty/referral/sample rules.
5. **Homepage & pages**: replace the placeholder Privacy, Terms, Shipping, Returns, FAQ with text reviewed by a qualified professional. Add testimonials only if real and approved.
6. Add staff under **Staff** with the least role needed.

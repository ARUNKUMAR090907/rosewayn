# Payment guide (direct UPI, manual verification)

## How it works
Checkout creates an order (stock reserved for the payment window) and shows a UPI deep link/QR and copyable payee details. The customer pays in their own UPI app. They may submit a UTR and/or screenshot — **these are only claims**. The order stays *awaiting verification* until staff open **Admin → Payments**, find the credit in the bank app/statement, tick the beneficiary, amount and reference checks, and enter the bank transaction reference and amount. The server re-checks that amount equals the order total exactly. Only then does the order become confirmed/paid and stock is committed.

## Rules the system enforces
- One bank transaction reference can confirm only one order (database UNIQUE).
- Mismatch → "Dispute", not confirmation. No credit → "Reject".
- Payment after the window expired is accepted into a **reconciliation** queue; stock may be gone, so staff choose: confirm if stock allows, or refund. The UI never says a transfer is impossible after expiry.
- The site never asks for a UPI PIN, password or OTP, and does not read SMS or call undocumented bank APIs.

## Daily reconciliation
Each day: export bank statement; open Payments → Awaiting verification and Reconciliation; match each credit; clear disputes; check the dashboard "unpaid vs confirmed" split. Refunds are recorded in Admin → Orders (the money transfer itself is done in your bank app; record the external reference).

## Cost categories (no promise of free operation)
Hosting/server, managed Postgres, domain/TLS, media storage/CDN, email/SMS/WhatsApp provider (when added), staff time for manual verification, bank/UPI limits or charges that apply to your account type, payment-gateway MDR if you later switch to a provider, accounting/legal/GST compliance, shipping costs, refunds/chargebacks. UPI app compatibility differs by app and bank; **do not promise it works in every UPI app**. Check your bank's rules on collecting business payments to a personal/current account.

## Later: provider integration
`src/server/payments.ts` separates the provider interface from the manual mode (`manual_upi`). A gateway adapter would create attempts and confirm via signed webhooks; it is **not implemented**.

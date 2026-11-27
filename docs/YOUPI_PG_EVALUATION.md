# YouPI-PG evaluation (candidate only — NOT used)
Source: the project's GitHub repository page (github.com/youpi-pg/YouPI-PG), read on 2026-11-16. Source files, LICENSE text and dependency manifests were **not** inspected, so those items are unverified.

| Criterion | Finding |
|---|---|
| License | Not determined; README refers to a `LICENSE` file without naming it. Commercial-use rights unverified. |
| Maintenance | Maintainer change noted (now "Zenuxs"); 318 commits; last-commit date not visible; no releases published. |
| Stack/dependencies | Node ≥ 22.13, built-in `node:sqlite` (SQLite default, Postgres/Redis optional); Android observer app (Kotlin); Gmail/Google Messages observers driven via Chrome DevTools; WhatsApp via Baileys. Full dependency tree unverified. |
| Verification mechanism | Reads bank SMS/notifications and bank-alert emails (observers); results are "observed", not settled; becomes reconciled only after an operator imports a bank statement CSV, which the README itself calls trusted operator input. |
| Security docs | SECURITY_AUDIT.md and remediation report exist (not reviewed); README says tests passing ≠ secure and recommends independent review. |
| Self-declared status | "Experimental research and learning project"; not certified, bank-approved, NPCI-approved, audited or production-ready; not for business-critical or high-volume payments. |
| Blockers for us | (1) SMS/notification/email scraping is explicitly outside our rules; (2) self-declared not production-ready; (3) license unverified; (4) suggested ≤ 20 txns/day and single-slot queue per VPA; (5) heavy extra runtime surface (Android app, Chrome automation). |

**Decision:** not integrated and not a dependency. Launch path is manual bank verification (see PAYMENT_GUIDE.md). A bank-approved gateway with signed webhooks is the recommended upgrade if volume grows.

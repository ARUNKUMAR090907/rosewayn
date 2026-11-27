import { db, withTx, one, isUniqueViolation, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { AppError, badRequest, conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { randomToken } from "@/lib/crypto";
import { paiseToDecimal } from "@/lib/money";
import { commitReservations, extendReservations, lockVariants, recordMovement, releaseReservations } from "./inventory";
import { getAllSettings, getPaymentSettings, PaymentSettingsSchema, type PaymentSettings } from "./settings";
import { enqueue } from "./notifications";
import { emitEvent } from "./analytics";
import { logOrderEvent, reverseOrderBenefits } from "./order-benefits";
import { assertRecentReauth } from "./auth";
import type { ResolvedSession } from "@/lib/session";
import { getEmailProvider, renderOrderConfirmationEmail } from "./email/index";
import { env } from "@/lib/env";

/**
 * DIRECT UPI + MANUAL BANK VERIFICATION
 * ─────────────────────────────────────
 * Nothing the customer does (typing a UTR, uploading a screenshot, returning from a UPI app, pressing "I've paid")
 * can mark an order paid. Only a staff member with `payments:verify` who has checked the real incoming bank
 * credit can call `verifyPayment`, and one bank transaction can pay at most one order (DB-level UNIQUE).
 */

// ── Provider abstraction ───────────────────────────────────
export interface PaymentIntent { reference: string; upiUri: string; payeeVpa: string; payeeName: string; amountPaise: number }
export interface PaymentProvider {
  id: string;
  /** "manual" providers need staff verification; "automated" providers must deliver verified, signed events (not implemented). */
  mode: "manual" | "automated";
  createIntent(input: { orderNumber: string; amountPaise: number; settings: PaymentSettings }): PaymentIntent;
}

export const VPA_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}@[a-zA-Z][a-zA-Z0-9]{1,31}$/;

export function buildUpiUri(p: { vpa: string; name: string; amountPaise: number; reference: string; mcc?: string }): string {
  const q = new URLSearchParams();
  q.set("pa", p.vpa);
  q.set("pn", p.name);
  q.set("am", paiseToDecimal(p.amountPaise)); // exact decimal string, never float math
  q.set("cu", "INR");
  q.set("tn", `Order ${p.reference}`.slice(0, 50));
  q.set("tr", p.reference);
  if (p.mcc) q.set("mc", p.mcc);
  return `upi://pay?${q.toString().replace(/\+/g, "%20")}`;
}

export const manualUpiProvider: PaymentProvider = {
  id: "manual_upi",
  mode: "manual",
  createIntent({ orderNumber, amountPaise, settings }) {
    return {
      reference: orderNumber, payeeVpa: settings.payee_vpa, payeeName: settings.payee_name, amountPaise,
      upiUri: buildUpiUri({ vpa: settings.payee_vpa, name: settings.payee_name, amountPaise, reference: orderNumber, mcc: settings.merchant_category_code || undefined }),
    };
  },
};
const providers: Record<string, PaymentProvider> = { manual_upi: manualUpiProvider };
export const getProvider = (id: string) => providers[id] ?? manualUpiProvider;

export async function paymentsConfigured(d: Db = db) {
  const s = await getPaymentSettings(d);
  return VPA_RE.test(s.payee_vpa) && s.payee_name.trim().length > 0;
}

// ── Attempts ───────────────────────────────────────────────
const OPEN = ["awaiting_customer", "submitted", "late_pending_review"];

/** Create (or return) the order's current payment attempt, using the CURRENT receiving account. */
export async function ensureOpenAttempt(d: Db, orderId: string) {
  const ps = await getPaymentSettings(d);
  if (!VPA_RE.test(ps.payee_vpa) || !ps.payee_name.trim()) throw new AppError("payments_not_configured", "Online payment isn't set up yet. Please contact the store.", 503);
  const order = await one(d, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
  if (!order) throw notFound("Order not found.");
  if (order.status !== "pending_payment") throw conflict("This order is no longer awaiting payment.", "order_not_payable");
  const cur = await one(d, "SELECT * FROM payment_attempts WHERE order_id = $1 AND status = ANY($2) ORDER BY created_at DESC LIMIT 1", [orderId, OPEN]);
  if (cur && cur.payee_vpa === ps.payee_vpa) return cur;
  if (cur?.status === "awaiting_customer") {
    // Receiving account changed after this attempt was created: retire it so customers never pay a stale account.
    await d.query("UPDATE payment_attempts SET status = 'superseded' WHERE id = $1", [cur.id]);
  } else if (cur) return cur; // submitted/late attempts stay with their original payee for reconciliation
  const intent = getProvider("manual_upi").createIntent({ orderNumber: order.number, amountPaise: order.total_paise, settings: ps });
  // Reference = order number for the first attempt, then ORDER-2, ORDER-3… (unique per attempt, always traceable to the order).
  const nPrev = (await d.query("SELECT count(*)::int AS n FROM payment_attempts WHERE order_id = $1", [orderId])).rows[0].n as number;
  const ref = nPrev === 0 ? order.number : `${order.number}-${nPrev + 1}`;
  const upiUri = nPrev === 0 ? intent.upiUri : buildUpiUri({ vpa: ps.payee_vpa, name: ps.payee_name, amountPaise: order.total_paise, reference: ref, mcc: ps.merchant_category_code || undefined });
  const expires = new Date(Date.now() + ps.attempt_expiry_minutes * 60_000);
  const r = await d.query(
    `INSERT INTO payment_attempts(order_id, provider, amount_paise, reference, payee_vpa, payee_name, upi_uri, expires_at)
     VALUES ($1,'manual_upi',$2,$3,$4,$5,$6,$7) RETURNING *`,
    [orderId, order.total_paise, ref, intent.payeeVpa, intent.payeeName, upiUri, expires],
  );
  await logOrderEvent(d, orderId, "payment.attempt_created", { attempt: r.rows[0].id, reference: ref });
  return r.rows[0];
}

// ── Customer submission (a CLAIM, not proof) ───────────────
const UTR_RE = /^[A-Za-z0-9]{6,30}$/;

export async function submitPayment(
  d: Db, orderId: string, input: { utr?: string | null; evidenceId?: string | null; note?: string | null; ip?: string | null },
) {
  const utr = input.utr?.trim().toUpperCase() || null;
  if (utr && !UTR_RE.test(utr)) throw badRequest("Enter the transaction reference exactly as shown in your UPI app (letters and numbers only).");
  if (!utr && !input.evidenceId) throw badRequest("Add the transaction reference or upload a screenshot so we can find your payment.");
  const order = await one(d, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
  if (!order) throw notFound("Order not found.");
  if (order.payment_status === "paid") throw conflict("This order is already paid.", "already_paid");
  const attempt = await one(d, "SELECT * FROM payment_attempts WHERE order_id = $1 AND status = ANY($2::text[]) ORDER BY created_at DESC LIMIT 1 FOR UPDATE", [orderId, [...OPEN, "expired"]]);
  if (!attempt) throw conflict("There is no open payment for this order.", "no_attempt");
  const settings = await getAllSettings(d);
  const late = attempt.status === "expired" || order.status === "expired" || order.status === "cancelled";
  if (order.status === "cancelled") throw conflict("This order was cancelled. If you already paid, contact us with your transaction reference.", "order_cancelled");

  await d.query("INSERT INTO payment_submissions(attempt_id, order_id, customer_utr, evidence_id, note, submitted_ip) VALUES ($1,$2,$3,$4,$5,$6)", [attempt.id, orderId, utr, input.evidenceId ?? null, input.note?.slice(0, 500) ?? null, input.ip ?? null]);

  if (late) {
    // Customer says they paid after the window closed. Never silently reject: route to reconciliation for staff review.
    await d.query("UPDATE payment_attempts SET status = 'late_pending_review', submitted_at = now() WHERE id = $1", [attempt.id]);
    await d.query("UPDATE orders SET payment_status = 'needs_reconciliation', updated_at = now() WHERE id = $1", [orderId]);
    await d.query("INSERT INTO reconciliation_items(order_id, attempt_id, reason, notes) VALUES ($1,$2,'late_payment',$3)", [orderId, attempt.id, "Customer submitted payment details after the payment window ended."]);
    await logOrderEvent(d, orderId, "payment.late_submitted", { attempt: attempt.id });
    return { state: "needs_reconciliation" as const };
  }
  await d.query("UPDATE payment_attempts SET status = 'submitted', submitted_at = now() WHERE id = $1", [attempt.id]);
  await d.query("UPDATE orders SET payment_status = 'awaiting_verification', updated_at = now() WHERE id = $1", [orderId]);
  // Hold the stock while a person checks the bank statement; configurable, and never silently forever.
  await extendReservations(d, orderId, new Date(Date.now() + settings.inventory.review_hold_hours * 3600_000));
  await logOrderEvent(d, orderId, "payment.submitted", { attempt: attempt.id, utr_present: !!utr, evidence: !!input.evidenceId });
  return { state: "awaiting_verification" as const };
}

// ── Staff verification ─────────────────────────────────────
export const normalizeBankRef = (s: string) => s.replace(/\s+/g, "").toUpperCase();

export type VerifyInput = {
  attemptId: string;
  bankTxnRef: string;
  bankTxnAmountPaise: number;
  bankTxnAt?: string | null;
  beneficiaryMatch: boolean;
  amountMatch: boolean;
  referenceMatch: boolean;
  notes?: string | null;
};
export type VerifyOutcome = { outcome: "confirmed" | "already_confirmed" | "needs_reconciliation"; orderId: string };

class DuplicateBankTxn extends AppError {
  constructor(public orderNumber: string) { super("duplicate_bank_txn", `That bank transaction has already been used to pay order ${orderNumber}. A bank transaction can pay only one order.`, 409); }
}

export async function verifyPayment(actor: Actor, input: VerifyInput): Promise<VerifyOutcome> {
  const ref = normalizeBankRef(input.bankTxnRef || "");
  if (!/^[A-Z0-9]{6,40}$/.test(ref)) throw badRequest("Enter the bank's transaction reference (UTR/RRN) exactly as it appears on the statement.");
  if (!actor.id) throw forbidden();
  try {
    return await withTx(async (tx) => {
      const a = await one(tx, "SELECT a.* FROM payment_attempts a WHERE a.id = $1 FOR UPDATE", [input.attemptId]);
      if (!a) throw notFound("Payment attempt not found.");
      const order = await one(tx, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [a.order_id]);
      if (!order) throw notFound("Order not found.");

      // Idempotent replay: same attempt, same bank txn → no new side effects.
      if (a.status === "verified") {
        const done = await one(tx, "SELECT bank_txn_ref FROM verified_bank_transactions WHERE attempt_id = $1", [a.id]);
        if (done?.bank_txn_ref === ref) return { outcome: "already_confirmed" as const, orderId: order.id };
        throw conflict("This payment was already verified with a different bank reference.", "already_verified");
      }
      if (!["awaiting_customer", "submitted", "late_pending_review", "expired"].includes(a.status)) throw conflict(`This payment attempt is ${a.status} and cannot be approved.`, "bad_state");
      if (order.payment_status === "paid") throw conflict("This order is already paid via another transaction.", "already_paid");

      // Staff attestations AND hard server-side checks. All must hold.
      if (!input.beneficiaryMatch) throw unprocessable("Confirm the credit was received in the store's account (beneficiary matches).", "beneficiary_mismatch");
      if (!input.referenceMatch) throw unprocessable("Confirm the order reference or customer details match the credit.", "reference_mismatch");
      if (!input.amountMatch || input.bankTxnAmountPaise !== a.amount_paise) {
        throw unprocessable(`The credited amount must equal the order amount exactly (₹${paiseToDecimal(a.amount_paise)}). Use “Dispute / mismatch” instead.`, "amount_mismatch");
      }

      try {
        await tx.query("SAVEPOINT bank_txn");
        await tx.query(
          `INSERT INTO verified_bank_transactions(bank_txn_ref, order_id, attempt_id, amount_paise, txn_at, verified_by) VALUES ($1,$2,$3,$4,$5,$6)`,
          [ref, order.id, a.id, a.amount_paise, input.bankTxnAt || null, actor.id],
        );
      } catch (e: any) {
        if (!isUniqueViolation(e, "verified_bank_txn_ref_uq")) throw e;
        await tx.query("ROLLBACK TO SAVEPOINT bank_txn");
        const prev = await one(tx, "SELECT o.number FROM verified_bank_transactions v JOIN orders o ON o.id = v.order_id WHERE v.bank_txn_ref = $1", [ref]);
        throw new DuplicateBankTxn(prev?.number ?? "another order");
      }

      await tx.query(
        `INSERT INTO payment_verifications(attempt_id, order_id, verifier_id, decision, bank_txn_ref, bank_txn_amount_paise, bank_txn_at, beneficiary_match, amount_match, reference_match, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,true,true,true,$8)`,
        [a.id, order.id, actor.id, a.status === "awaiting_customer" || a.status === "submitted" ? "approved" : "late_reinstated", ref, a.amount_paise, input.bankTxnAt || null, input.notes?.slice(0, 1000) ?? null],
      );

      // Are reservations still held? If not (expired/released) try to re-reserve; if stock is gone, send to reconciliation.
      const active = (await tx.query("SELECT count(*)::int AS n FROM reservations WHERE order_id = $1 AND status = 'active'", [order.id])).rows[0].n;
      let canConfirm = order.status === "pending_payment" && active > 0;
      if (!canConfirm && ["expired", "pending_payment"].includes(order.status)) canConfirm = await tryReinstate(tx, order.id);

      if (!canConfirm) {
        await tx.query("UPDATE payment_attempts SET status = 'late_pending_review', verified_at = now() WHERE id = $1", [a.id]);
        await tx.query("UPDATE orders SET payment_status = 'needs_reconciliation', updated_at = now() WHERE id = $1", [order.id]);
        await tx.query("INSERT INTO reconciliation_items(order_id, attempt_id, reason, notes) VALUES ($1,$2,'payment_after_release',$3)", [order.id, a.id, "Money received but stock could not be re-reserved (or order no longer open). Decide: fulfil manually, or refund."]);
        await logOrderEvent(tx, order.id, "payment.needs_reconciliation", { attempt: a.id, bank_ref: ref }, actor.id);
        await audit(tx, actor, "payment.verify.needs_reconciliation", { type: "order", id: order.id }, { attempt: a.id, bank_ref: ref });
        return { outcome: "needs_reconciliation" as const, orderId: order.id };
      }

      await confirmOrderPaid(tx, order.id, a.id, actor);
      await audit(tx, actor, "payment.verify.approve", { type: "order", id: order.id }, { attempt: a.id, bank_ref: ref, amount_paise: a.amount_paise });
      return { outcome: "confirmed" as const, orderId: order.id };
    });
  } catch (e) {
    if (e instanceof DuplicateBankTxn) {
      // Record the blocked attempt OUTSIDE the rolled-back transaction so the evidence survives.
      await db.query(
        `INSERT INTO payment_verifications(attempt_id, order_id, verifier_id, decision, bank_txn_ref, bank_txn_amount_paise, notes)
         SELECT a.id, a.order_id, $2, 'duplicate', $3, $4, 'Blocked: bank transaction already used' FROM payment_attempts a WHERE a.id = $1`,
        [input.attemptId, actor.id, ref, input.bankTxnAmountPaise],
      );
      await audit(db, actor, "payment.verify.duplicate_blocked", { type: "attempt", id: input.attemptId }, { bank_ref: ref });
    }
    throw e;
  }
}

/** Re-reserve stock for an expired order. Returns false (leaving state untouched) if any line can't be satisfied. */
async function tryReinstate(tx: Db, orderId: string): Promise<boolean> {
  const items = (await tx.query("SELECT variant_id, qty FROM order_items WHERE order_id = $1 ORDER BY variant_id", [orderId])).rows;
  const locked = await lockVariants(tx, items.map((i: any) => i.variant_id));
  const byId = new Map(locked.map((v: any) => [v.id, v]));
  for (const i of items) {
    const v: any = byId.get(i.variant_id);
    if (!v || v.on_hand - v.reserved < i.qty) return false;
  }
  const far = new Date(Date.now() + 3600_000);
  for (const i of items) {
    const r = await tx.query("INSERT INTO reservations(order_id, variant_id, qty, expires_at) VALUES ($1,$2,$3,$4) RETURNING id", [orderId, i.variant_id, i.qty, far]);
    await recordMovement(tx, { variantId: i.variant_id, kind: "reserve", deltaReserved: i.qty, refType: "order", refId: orderId, idempotencyKey: `reserve:${r.rows[0].id}`, reason: "Re-reserved for late verified payment" });
  }
  return true;
}

/** The one place an order becomes confirmed/paid. Idempotent: guarded by status and keyed stock movements. */
export async function confirmOrderPaid(tx: Db, orderId: string, attemptId: string, actor: Actor | null) {
  const o = await one(tx, "SELECT status, payment_status, user_id, email FROM orders WHERE id = $1 FOR UPDATE", [orderId]);
  if (!o) throw notFound("Order not found.");
  if (o.payment_status === "paid") return false;
  await commitReservations(tx, orderId);
  await tx.query("UPDATE payment_attempts SET status = 'verified', verified_at = now() WHERE id = $1", [attemptId]);
  await tx.query("UPDATE payment_attempts SET status = 'superseded' WHERE order_id = $1 AND id <> $2 AND status IN ('awaiting_customer','submitted')", [orderId, attemptId]);
  await tx.query(
    `UPDATE orders SET status = 'confirmed', payment_status = 'paid', fulfillment_status = CASE WHEN fulfillment_status = 'cancelled' THEN 'unfulfilled' ELSE fulfillment_status END,
            confirmed_at = now(), expires_at = NULL, updated_at = now() WHERE id = $1`, [orderId]);
  await tx.query("UPDATE reconciliation_items SET status = 'resolved', resolution = 'verified', resolved_at = now(), resolved_by = $2 WHERE order_id = $1 AND status = 'open'", [orderId, actor?.id ?? null]);
  await logOrderEvent(tx, orderId, "payment.verified", { attempt: attemptId }, actor?.id ?? null);
  await enqueue(tx, { purpose: "transactional", recipient: o.email, userId: o.user_id, template: "order_confirmed", payload: { orderId }, dedupeKey: `order_confirmed:${orderId}` });

  // Real email notification
  try {
    const orderDetails = await one(tx, "SELECT number, customer_name, total_paise, email FROM orders WHERE id = $1", [orderId]);
    const items = (await tx.query("SELECT product_name, qty, line_total_paise FROM order_items WHERE order_id = $1", [orderId])).rows;
    if (orderDetails && orderDetails.email) {
      const emailContent = renderOrderConfirmationEmail({
        orderNumber: orderDetails.number,
        customerName: orderDetails.customer_name,
        totalPaise: orderDetails.total_paise,
        items: items.map((it: any) => ({ name: it.product_name, qty: it.qty, lineTotalPaise: it.line_total_paise })),
        origin: env().origin,
      });
      getEmailProvider().send({
        to: orderDetails.email,
        subject: emailContent.subject,
        html: emailContent.html,
        text: emailContent.text,
      }).catch((e) => console.error("[Order Email Send Error]", e));
    }
  } catch (e) {
    console.error("[Order Confirmation Email Prep Error]", e);
  }
  const prior = (await tx.query("SELECT count(*)::int AS n FROM orders WHERE status IN ('confirmed','completed') AND id <> $1 AND (($2::uuid IS NOT NULL AND user_id = $2) OR lower(email) = lower($3))", [orderId, o.user_id, o.email])).rows[0].n;
  const total = (await tx.query("SELECT total_paise, (SELECT count(*)::int FROM order_items WHERE order_id = $1) AS items FROM orders WHERE id = $1", [orderId])).rows[0];
  await emitEvent(tx, "purchase_verified", { order_total_paise: total.total_paise, item_count: total.items });
  if (prior > 0) await emitEvent(tx, "repeat_order", { order_total_paise: total.total_paise });
  return true;
}

/** Staff: the credit was not found / does not match. Order stays open so the customer can retry until expiry. */
export async function rejectPayment(actor: Actor, attemptId: string, reason: string) {
  if (!reason.trim()) throw badRequest("A reason is required.");
  return withTx(async (tx) => {
    const a = await one(tx, "SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE", [attemptId]);
    if (!a) throw notFound("Payment attempt not found.");
    if (!["submitted", "awaiting_customer", "late_pending_review"].includes(a.status)) throw conflict(`Attempt is already ${a.status}.`, "bad_state");
    await tx.query("UPDATE payment_attempts SET status = 'rejected' WHERE id = $1", [attemptId]);
    const order = await one(tx, "SELECT status FROM orders WHERE id = $1 FOR UPDATE", [a.order_id]);
    await tx.query("UPDATE orders SET payment_status = CASE WHEN payment_status = 'paid' THEN payment_status ELSE 'unpaid' END, updated_at = now() WHERE id = $1", [a.order_id]);
    await tx.query("INSERT INTO payment_verifications(attempt_id, order_id, verifier_id, decision, notes) VALUES ($1,$2,$3,'rejected',$4)", [a.id, a.order_id, actor.id, reason.slice(0, 1000)]);
    await tx.query("UPDATE reconciliation_items SET status='resolved', resolution='rejected', resolved_at=now(), resolved_by=$2 WHERE attempt_id=$1 AND status='open'", [a.id, actor.id]);
    await logOrderEvent(tx, a.order_id, "payment.rejected", { attempt: a.id, reason }, actor.id);
    await audit(tx, actor, "payment.verify.reject", { type: "order", id: a.order_id }, { attempt: a.id, reason });
    // Give the customer a fresh attempt only while the order still holds stock; otherwise the normal expiry flow applies.
    return { orderStatus: order?.status as string };
  });
}

export async function markDisputed(actor: Actor, attemptId: string, notes: string, reason: "amount_mismatch" | "unmatched" | "duplicate_reference" = "amount_mismatch") {
  if (!notes.trim()) throw badRequest("Describe the discrepancy (for example, the amount actually credited).");
  return withTx(async (tx) => {
    const a = await one(tx, "SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE", [attemptId]);
    if (!a) throw notFound("Payment attempt not found.");
    if (["verified", "superseded"].includes(a.status)) throw conflict(`Attempt is already ${a.status}.`, "bad_state");
    await tx.query("UPDATE payment_attempts SET status = 'disputed' WHERE id = $1", [attemptId]);
    await tx.query("UPDATE orders SET payment_status = 'disputed', updated_at = now() WHERE id = $1 AND payment_status <> 'paid'", [a.order_id]);
    await tx.query("INSERT INTO payment_verifications(attempt_id, order_id, verifier_id, decision, notes) VALUES ($1,$2,$3,'disputed',$4)", [a.id, a.order_id, actor.id, notes.slice(0, 1000)]);
    await tx.query("INSERT INTO reconciliation_items(order_id, attempt_id, reason, notes) VALUES ($1,$2,$3,$4)", [a.order_id, a.id, reason, notes.slice(0, 1000)]);
    // Stock stays held (bounded by review hold) while staff sort the discrepancy out.
    await extendReservations(tx, a.order_id, new Date(Date.now() + 48 * 3600_000));
    await logOrderEvent(tx, a.order_id, "payment.disputed", { attempt: a.id, notes }, actor.id);
    await audit(tx, actor, "payment.dispute", { type: "order", id: a.order_id }, { attempt: a.id, notes });
  });
}

/** Resolve a reconciliation item. `dismiss` = nothing was received; `refund_due` = money received and must be returned (record the refund separately). */
export async function resolveReconciliation(actor: Actor, itemId: string, resolution: "dismiss" | "refund_due" | "note", notes: string) {
  if (!notes.trim()) throw badRequest("Add a note explaining the outcome.");
  await withTx(async (tx) => {
    const it = await one(tx, "SELECT * FROM reconciliation_items WHERE id = $1 FOR UPDATE", [itemId]);
    if (!it) throw notFound("Item not found.");
    if (it.status !== "open") throw conflict("Already resolved.", "bad_state");
    if (resolution === "refund_due") {
      const paid = await one(tx, "SELECT 1 FROM verified_bank_transactions WHERE order_id = $1", [it.order_id]);
      if (!paid) throw unprocessable("No verified bank credit is recorded for this order. Verify the credit first, or dismiss.", "no_verified_credit");
    }
    await tx.query("UPDATE reconciliation_items SET status = 'resolved', resolution = $2, notes = concat_ws(E'\\n', notes, $3::text), resolved_by = $4, resolved_at = now() WHERE id = $1", [itemId, resolution, notes.slice(0, 1000), actor.id]);
    if (it.attempt_id) {
      const decision = resolution === "dismiss" ? "late_dismissed" : resolution === "refund_due" ? "late_refund_due" : null;
      if (decision) await tx.query("INSERT INTO payment_verifications(attempt_id, order_id, verifier_id, decision, notes) VALUES ($1,$2,$3,$4,$5)", [it.attempt_id, it.order_id, actor.id, decision, notes.slice(0, 1000)]);
    }
    if (resolution === "dismiss") await tx.query("UPDATE orders SET payment_status = 'unpaid' WHERE id = $1 AND payment_status IN ('needs_reconciliation','disputed')", [it.order_id]);
    await audit(tx, actor, "reconciliation.resolve", { type: "order", id: it.order_id }, { item: itemId, resolution, notes });
  });
}

// ── Expiry job: release stock for unpaid, abandoned orders ──
export async function expireStaleOrders(d: Db = db): Promise<{ attempts: number; orders: number }> {
  let attempts = 0, orders = 0;
  const due = (await d.query(`SELECT id FROM payment_attempts WHERE status = 'awaiting_customer' AND expires_at < now()`)).rows;
  for (const a of due) {
    const r = await d.query("UPDATE payment_attempts SET status = 'expired' WHERE id = $1 AND status = 'awaiting_customer'", [a.id]);
    attempts += r.rowCount;
  }
  // Orders whose reservation window passed and that have NO claim under review.
  const cand = (await d.query(
    `SELECT DISTINCT o.id FROM orders o JOIN reservations r ON r.order_id = o.id AND r.status = 'active' AND r.expires_at < now()
      WHERE o.status = 'pending_payment' AND o.payment_status IN ('unpaid','awaiting_verification','disputed')`)).rows;
  for (const c of cand) {
    await withTx(async (tx) => {
      const o = await one(tx, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [c.id]);
      if (!o || o.status !== "pending_payment" || o.payment_status === "paid") return;
      const stillActive = await one(tx, "SELECT 1 FROM reservations WHERE order_id = $1 AND status = 'active' AND expires_at >= now()", [c.id]);
      if (stillActive) return;
      const hasClaim = o.payment_status === "awaiting_verification" || o.payment_status === "disputed";
      await releaseReservations(tx, c.id, "expired");
      if (hasClaim) {
        // Customer says they paid. Keep the ORDER open for staff; stock is released, so approval goes via the late-payment path.
        await logOrderEvent(tx, c.id, "reservation.expired_under_review", {});
        return;
      }
      await tx.query("UPDATE payment_attempts SET status = 'expired' WHERE order_id = $1 AND status = 'awaiting_customer'", [c.id]);
      await tx.query("UPDATE orders SET status = 'expired', fulfillment_status = 'cancelled', updated_at = now() WHERE id = $1", [c.id]);
      await reverseOrderBenefits(tx, c.id);
      await logOrderEvent(tx, c.id, "order.expired", {});
      orders++;
    });
  }
  return { attempts, orders };
}

// ── Owner-only payment destination ─────────────────────────
export async function updatePaymentDestination(session: ResolvedSession, actor: Actor, input: unknown, reason: string) {
  if (session.user.role !== "owner") throw forbidden("Only the owner can change where customer payments are received.");
  assertRecentReauth(session); // password (+ authenticator code) re-entered in the last few minutes
  const parsed: PaymentSettings = PaymentSettingsSchema.parse({ ...(await getPaymentSettings()), ...(input as object) });
  if (parsed.payee_vpa && !VPA_RE.test(parsed.payee_vpa)) throw badRequest("That doesn't look like a valid UPI ID (for example name@bank).");
  if (!reason.trim()) throw badRequest("Record why the receiving account is changing.");
  return withTx(async (tx) => {
    const old = await getPaymentSettings(tx);
    await tx.query(
      `INSERT INTO settings(key, value, updated_by, updated_at) VALUES ('payment',$1,$2,now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(parsed), actor.id]);
    const changedDest = old.payee_vpa !== parsed.payee_vpa || old.payee_name !== parsed.payee_name;
    if (changedDest) {
      await tx.query("INSERT INTO payment_destination_history(changed_by, old_vpa, new_vpa, old_name, new_name, reason) VALUES ($1,$2,$3,$4,$5,$6)", [actor.id, old.payee_vpa, parsed.payee_vpa, old.payee_name, parsed.payee_name, reason.slice(0, 500)]);
    }
    await audit(tx, actor, changedDest ? "payment.destination.change" : "payment.settings.update", { type: "setting", id: "payment" }, { old_vpa: old.payee_vpa, new_vpa: parsed.payee_vpa, old_name: old.payee_name, new_name: parsed.payee_name, reason });
    return parsed;
  });
}

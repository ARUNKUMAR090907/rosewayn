import { db, withTx, one, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict, notFound, unprocessable } from "@/lib/errors";
import { releaseReservations, restock } from "./inventory";
import { awardForOrder, qualifyReferral, reverseEarnedForRefund } from "./loyalty";
import { getSetting } from "./settings";
import { enqueue } from "./notifications";
import { issueSampleCredits, voidSampleCredits } from "./engagement";
import { logOrderEvent, reverseOrderBenefits } from "./order-benefits";

/** State models are deliberately separate: order.status, payment_status, fulfillment_status, refund_status. */
const FLOW = ["unfulfilled", "processing", "packed", "shipped", "delivered"] as const;

async function lockOrder(tx: Db, id: string) {
  const o = await one(tx, "SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id]);
  if (!o) throw notFound("Order not found.");
  return o;
}

async function milestone(tx: Db, orderId: string, reached: "shipped" | "delivered") {
  const cfg = (await getSetting("loyalty", tx)).earn_milestone;
  if (cfg !== reached) return;
  await awardForOrder(tx, orderId);
  await qualifyReferral(tx, orderId);
}

export async function setFulfillment(actor: Actor, orderId: string, to: "processing" | "packed", note?: string) {
  await withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    if (o.payment_status !== "paid" || !["confirmed"].includes(o.status)) throw conflict("Only paid, confirmed orders can be fulfilled.", "not_paid");
    if (FLOW.indexOf(to) <= FLOW.indexOf(o.fulfillment_status)) throw conflict(`Order is already ${o.fulfillment_status}.`, "bad_state");
    if (o.fulfillment_status === "shipped" || o.fulfillment_status === "delivered") throw conflict("Order already left the warehouse.", "bad_state");
    await tx.query("UPDATE orders SET fulfillment_status = $2, updated_at = now() WHERE id = $1", [orderId, to]);
    await logOrderEvent(tx, orderId, `fulfillment.${to}`, { note }, actor.id);
    await audit(tx, actor, `order.fulfillment.${to}`, { type: "order", id: orderId });
  });
}

export async function markShipped(actor: Actor, orderId: string, t: { carrier?: string; trackingNumber?: string; trackingUrl?: string }) {
  if (t.trackingUrl && !/^https?:\/\//i.test(t.trackingUrl)) throw badRequest("Tracking link must start with http:// or https://");
  await withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    if (o.payment_status !== "paid" || o.status !== "confirmed") throw conflict("Only paid, confirmed orders can be shipped.", "not_paid");
    if (["shipped", "delivered"].includes(o.fulfillment_status)) throw conflict("This order is already shipped.", "bad_state");
    await tx.query("INSERT INTO shipments(order_id, carrier, tracking_number, tracking_url, status, shipped_at, created_by) VALUES ($1,$2,$3,$4,'shipped',now(),$5)", [orderId, t.carrier?.slice(0, 60) || null, t.trackingNumber?.slice(0, 80) || null, t.trackingUrl?.slice(0, 500) || null, actor.id]);
    await tx.query("UPDATE orders SET fulfillment_status = 'shipped', updated_at = now() WHERE id = $1", [orderId]);
    await logOrderEvent(tx, orderId, "fulfillment.shipped", { carrier: t.carrier, tracking: t.trackingNumber }, actor.id);
    await enqueue(tx, { purpose: "transactional", recipient: o.email, userId: o.user_id, template: "order_shipped", payload: { orderId }, dedupeKey: `order_shipped:${orderId}` });
    await audit(tx, actor, "order.ship", { type: "order", id: orderId }, { carrier: t.carrier, tracking: t.trackingNumber });
    await milestone(tx, orderId, "shipped");
  });
}

export async function updateTracking(actor: Actor, orderId: string, t: { carrier?: string; trackingNumber?: string; trackingUrl?: string }) {
  if (t.trackingUrl && !/^https?:\/\//i.test(t.trackingUrl)) throw badRequest("Tracking link must start with http:// or https://");
  const r = await db.query(
    `UPDATE shipments SET carrier = COALESCE($2,carrier), tracking_number = COALESCE($3,tracking_number), tracking_url = COALESCE($4,tracking_url)
      WHERE id = (SELECT id FROM shipments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1)`, [orderId, t.carrier ?? null, t.trackingNumber ?? null, t.trackingUrl ?? null]);
  if (!r.rowCount) throw notFound("No shipment on this order yet.");
  await audit(db, actor, "order.tracking.update", { type: "order", id: orderId }, t);
}

export async function markDelivered(actor: Actor, orderId: string) {
  await withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    if (o.fulfillment_status === "delivered") return; // idempotent
    if (o.fulfillment_status !== "shipped") throw conflict("Only shipped orders can be marked delivered.", "bad_state");
    await tx.query("UPDATE shipments SET status = 'delivered', delivered_at = now() WHERE order_id = $1 AND status <> 'delivered'", [orderId]);
    await tx.query("UPDATE orders SET fulfillment_status = 'delivered', status = 'completed', delivered_at = now(), updated_at = now() WHERE id = $1", [orderId]);
    await logOrderEvent(tx, orderId, "fulfillment.delivered", {}, actor.id);
    await audit(tx, actor, "order.deliver", { type: "order", id: orderId });
    await milestone(tx, orderId, "delivered");
    await issueSampleCredits(tx, orderId); // follow-up credit toward the full size, only once the sample is delivered
  });
}

// Replenishment reminders are never auto-enrolled: they exist only when a customer creates one (with explicit consent).

// ── Cancellation ───────────────────────────────────────────
export async function cancelOrder(actor: Actor | null, orderId: string, reason: string, opts: { byCustomer?: boolean } = {}) {
  if (!reason.trim()) throw badRequest("A reason is required.");
  return withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    if (["cancelled", "expired"].includes(o.status)) return { already: true };
    if (["shipped", "delivered"].includes(o.fulfillment_status)) throw conflict("This order has shipped. Please start a return instead.", "already_shipped");
    if (opts.byCustomer && o.payment_status !== "unpaid") throw conflict("This order is already paid or under review. Please contact us to cancel.", "not_cancellable");

    if (o.status === "pending_payment") {
      await releaseReservations(tx, orderId, "released");
      await tx.query("UPDATE payment_attempts SET status = CASE WHEN status IN ('awaiting_customer') THEN 'superseded' ELSE status END WHERE order_id = $1", [orderId]);
      await tx.query("UPDATE orders SET status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now(), cancel_reason = $2, updated_at = now() WHERE id = $1", [orderId, reason.slice(0, 300)]);
      await reverseOrderBenefits(tx, orderId);
    } else if (o.status === "confirmed" && o.payment_status === "paid") {
      const items = (await tx.query("SELECT id, variant_id, qty, restocked_qty, returned_qty FROM order_items WHERE order_id = $1 AND NOT is_sample ORDER BY variant_id", [orderId])).rows;
      await restock(tx, orderId, items.map((i: any) => ({ variantId: i.variant_id, qty: i.qty - i.restocked_qty, key: `cancel_restock:${i.id}` })).filter((l) => l.qty > 0), "cancel_restock", actor?.id);
      await tx.query("UPDATE order_items SET restocked_qty = qty WHERE order_id = $1 AND NOT is_sample", [orderId]);
      await tx.query("UPDATE orders SET status = 'cancelled', fulfillment_status = 'cancelled', cancelled_at = now(), cancel_reason = $2, refund_status = 'pending', updated_at = now() WHERE id = $1", [orderId, reason.slice(0, 300)]);
      await reverseOrderBenefits(tx, orderId);
      await voidSampleCredits(tx, orderId);
      await reverseEarnedForRefund(tx, orderId, o.total_paise);
      // A refund obligation exists, but NOTHING has been sent. Staff send the money themselves and then record the reference.
      const open = await one(tx, "SELECT 1 FROM refunds WHERE order_id = $1 AND status <> 'cancelled'", [orderId]);
      if (!open) await tx.query("INSERT INTO refunds(order_id, amount_paise, reason, status, recorded_by) VALUES ($1,$2,$3,'pending',$4)", [orderId, o.total_paise, `Cancelled: ${reason.slice(0, 200)}`, actor?.id ?? null]);
    } else {
      throw conflict(`An order that is ${o.status} / ${o.payment_status} can't be cancelled this way. Use payment reconciliation.`, "not_cancellable");
    }
    await logOrderEvent(tx, orderId, "order.cancelled", { reason, by: opts.byCustomer ? "customer" : "staff" }, actor?.id ?? null);
    await audit(tx, actor ?? { id: null }, "order.cancel", { type: "order", id: orderId }, { reason });
    return { already: false };
  });
}

// ── Returns ────────────────────────────────────────────────
export type ReturnLine = { orderItemId: string; qty: number; restock: boolean };

export async function createReturn(actor: Actor, orderId: string, lines: ReturnLine[], reason: string) {
  if (!lines.length) throw badRequest("Select at least one item.");
  return withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    if (!["shipped", "delivered"].includes(o.fulfillment_status)) throw conflict("Only shipped or delivered orders can have returns.", "bad_state");
    const items = (await tx.query("SELECT id, qty, returned_qty FROM order_items WHERE order_id = $1 FOR UPDATE", [orderId])).rows;
    const pending = (await tx.query("SELECT items FROM returns WHERE order_id = $1 AND status IN ('requested','approved')", [orderId])).rows.flatMap((r: any) => r.items as ReturnLine[] & { order_item_id: string; qty: number }[]);
    for (const l of lines) {
      const it = items.find((x: any) => x.id === l.orderItemId);
      if (!it) throw badRequest("That item isn't part of this order.");
      const inFlight = pending.filter((p: any) => p.order_item_id === l.orderItemId).reduce((a: number, p: any) => a + p.qty, 0);
      if (!Number.isInteger(l.qty) || l.qty < 1 || l.qty + it.returned_qty + inFlight > it.qty) throw unprocessable("Return quantity exceeds what was purchased.", "return_qty");
    }
    const r = await tx.query("INSERT INTO returns(order_id, reason, items, created_by) VALUES ($1,$2,$3,$4) RETURNING id", [orderId, reason.slice(0, 500), JSON.stringify(lines.map((l) => ({ order_item_id: l.orderItemId, qty: l.qty, restock: l.restock }))), actor.id]);
    await logOrderEvent(tx, orderId, "return.requested", { return: r.rows[0].id }, actor.id);
    await audit(tx, actor, "return.create", { type: "order", id: orderId }, { return: r.rows[0].id });
    return { id: r.rows[0].id as string };
  });
}

export async function setReturnStatus(actor: Actor, returnId: string, to: "approved" | "rejected" | "received" | "closed") {
  await withTx(async (tx) => {
    const r = await one(tx, "SELECT * FROM returns WHERE id = $1 FOR UPDATE", [returnId]);
    if (!r) throw notFound("Return not found.");
    const order = await lockOrder(tx, r.order_id);
    const ok: Record<string, string[]> = { requested: ["approved", "rejected"], approved: ["received", "rejected"], received: ["closed"], rejected: [], closed: [] };
    if (r.status === to) return; // idempotent
    if (!ok[r.status].includes(to)) throw conflict(`A ${r.status} return can't become ${to}.`, "bad_state");
    if (to === "received") {
      for (const l of r.items as { order_item_id: string; qty: number; restock: boolean }[]) {
        await tx.query("UPDATE order_items SET returned_qty = returned_qty + $2 WHERE id = $1", [l.order_item_id, l.qty]);
        if (l.restock) {
          const it = (await tx.query("SELECT variant_id FROM order_items WHERE id = $1", [l.order_item_id])).rows[0];
          await restock(tx, order.id, [{ variantId: it.variant_id, qty: l.qty, key: `return_restock:${returnId}:${l.order_item_id}` }], "return_restock", actor.id);
          await tx.query("UPDATE order_items SET restocked_qty = restocked_qty + $2 WHERE id = $1", [l.order_item_id, l.qty]);
        }
      }
      const left = (await tx.query("SELECT count(*)::int AS n FROM order_items WHERE order_id = $1 AND returned_qty < qty AND NOT is_sample", [order.id])).rows[0].n;
      if (left === 0) await tx.query("UPDATE orders SET fulfillment_status = 'returned', updated_at = now() WHERE id = $1", [order.id]);
    }
    await tx.query("UPDATE returns SET status = $2, updated_at = now() WHERE id = $1", [returnId, to]);
    await logOrderEvent(tx, order.id, `return.${to}`, { return: returnId }, actor.id);
    await audit(tx, actor, `return.${to}`, { type: "order", id: order.id }, { return: returnId });
  });
}

// ── Refund ledger (records only; staff move the money outside this system) ──
export async function recordRefund(actor: Actor, orderId: string, amountPaise: number, reason: string, returnId?: string | null) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw badRequest("Enter a refund amount greater than zero.");
  if (!reason.trim()) throw badRequest("A reason is required.");
  return withTx(async (tx) => {
    const o = await lockOrder(tx, orderId);
    const credited = await one(tx, "SELECT 1 FROM verified_bank_transactions WHERE order_id = $1", [orderId]);
    if (!credited) throw unprocessable("No verified payment exists for this order, so there is nothing to refund.", "nothing_to_refund");
    const used = (await tx.query("SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds WHERE order_id = $1 AND status <> 'cancelled'", [orderId])).rows[0].s;
    if (used + amountPaise > o.total_paise) throw unprocessable(`Refunds would exceed the amount paid. Remaining refundable: ₹${((o.total_paise - used) / 100).toFixed(2)}.`, "refund_exceeds_paid");
    const r = await tx.query("INSERT INTO refunds(order_id, return_id, amount_paise, reason, status, recorded_by) VALUES ($1,$2,$3,$4,'pending',$5) RETURNING id", [orderId, returnId ?? null, amountPaise, reason.slice(0, 500), actor.id]);
    await tx.query("UPDATE orders SET refund_status = 'pending', updated_at = now() WHERE id = $1", [orderId]);
    await logOrderEvent(tx, orderId, "refund.recorded", { refund: r.rows[0].id, amount_paise: amountPaise }, actor.id);
    await audit(tx, actor, "refund.record", { type: "order", id: orderId }, { refund: r.rows[0].id, amount_paise: amountPaise, reason });
    return { id: r.rows[0].id as string };
  });
}

/** Staff confirm they sent the money (their own bank/UPI) and type the reference. Idempotent. */
export async function markRefundPaid(actor: Actor, refundId: string, externalReference: string) {
  const ref = externalReference.trim();
  if (ref.length < 4) throw badRequest("Enter the bank/UPI reference of the transfer you made.");
  await withTx(async (tx) => {
    const rf = await one(tx, "SELECT * FROM refunds WHERE id = $1 FOR UPDATE", [refundId]);
    if (!rf) throw notFound("Refund not found.");
    if (rf.status === "paid_recorded") return;
    if (rf.status === "cancelled") throw conflict("This refund was cancelled.", "bad_state");
    const o = await lockOrder(tx, rf.order_id);
    await tx.query("UPDATE refunds SET status = 'paid_recorded', external_reference = $2, paid_recorded_at = now(), recorded_by = $3 WHERE id = $1", [refundId, ref.slice(0, 80), actor.id]);
    const paid = (await tx.query("SELECT COALESCE(sum(amount_paise),0)::int AS s FROM refunds WHERE order_id = $1 AND status = 'paid_recorded'", [o.id])).rows[0].s;
    const full = paid >= o.total_paise;
    await tx.query(
      `UPDATE orders SET refund_status = $2, payment_status = CASE WHEN payment_status IN ('paid','partially_refunded') THEN $3 ELSE payment_status END, updated_at = now() WHERE id = $1`,
      [o.id, full ? "full" : "partial", full ? "refunded" : "partially_refunded"]);
    await reverseEarnedForRefund(tx, o.id, paid);
    await logOrderEvent(tx, o.id, "refund.paid_recorded", { refund: refundId, amount_paise: rf.amount_paise }, actor.id);
    await audit(tx, actor, "refund.mark_paid", { type: "order", id: o.id }, { refund: refundId, external_reference: ref, amount_paise: rf.amount_paise });
  });
}

export async function addOrderNote(actor: Actor, orderId: string, body: string) {
  if (!body.trim()) throw badRequest("Note is empty.");
  await db.query("INSERT INTO order_notes(order_id, author_id, body) VALUES ($1,$2,$3)", [orderId, actor.id, body.slice(0, 2000)]);
  await audit(db, actor, "order.note", { type: "order", id: orderId });
}

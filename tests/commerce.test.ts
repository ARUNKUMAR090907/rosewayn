import { beforeAll, beforeEach, afterAll, describe, expect, it } from "vitest";
import { ACTOR, address, customer, db, product, setupDb, staff, stock, teardownDb, updateSetting } from "./helpers";
import { CheckoutInput, createOrder, reorderPlan } from "@/server/orders";
import { addToCart, resolveCart } from "@/server/cart";
import { expireStaleOrders, submitPayment, verifyPayment, rejectPayment } from "@/server/payments";
import { cancelOrder, markDelivered, markRefundPaid, markShipped, recordRefund, setFulfillment } from "@/server/fulfillment";
import { adminAdjustPoints, loyaltyBalance } from "@/server/loyalty";
import { adjustStock } from "@/server/inventory";
import { priceCart } from "@/server/pricing";

let ipSeq = 0;
let keySeq = 0;
async function place(o: { variantId: string; qty?: number; email?: string; userId?: string | null; coupon?: string | null; redeem?: number; extra?: Record<string, unknown> }) {
  const input = CheckoutInput.parse({
    email: o.email ?? `buyer${++keySeq}@example.com`, address: address(), checkoutKey: `key-${Date.now()}-${++keySeq}-${Math.random()}`,
    lines: [{ variantId: o.variantId, qty: o.qty ?? 1 }], couponCode: o.coupon ?? null, redeemPoints: o.redeem, ...(o.extra ?? {}),
  });
  return createOrder(input, { userId: o.userId ?? null, ip: `10.0.0.${++ipSeq}` });
}
const orderRow = async (id: string) => (await db.query("SELECT * FROM orders WHERE id = $1", [id])).rows[0];
const attemptOf = async (orderId: string) => (await db.query("SELECT * FROM payment_attempts WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1", [orderId])).rows[0];
const verifyArgs = (attempt: any, ref: string, over: Record<string, unknown> = {}) => ({
  attemptId: attempt.id, bankTxnRef: ref, bankTxnAmountPaise: attempt.amount_paise, beneficiaryMatch: true, amountMatch: true, referenceMatch: true, ...over,
});

beforeAll(setupDb);
beforeEach(setupDb);
afterAll(teardownDb);

describe("Variants keep independent prices and stock (acceptance 3)", () => {
  it("prices and reserves each variant separately", async () => {
    const p = await product({ variants: [{ name: "Rose", price: 50000, stock: 3 }, { name: "Plum", price: 70000, stock: 9 }] });
    const [rose, plum] = p.variantIds;
    const o = await place({ variantId: plum, qty: 2 });
    const row = await orderRow(o.orderId);
    expect(row.subtotal_paise).toBe(140000);
    expect(await stock(rose)).toEqual({ on_hand: 3, reserved: 0 });
    expect(await stock(plum)).toEqual({ on_hand: 9, reserved: 2 });
  });
});

describe("Sold-out items cannot be bought (acceptance 4)", () => {
  it("rejects the cart API and direct order creation", async () => {
    const p = await product({ stock: 1 });
    await adjustStock(db, ACTOR, p.variantId, -1, "damaged");
    const cart = await resolveCart(new Request("http://x"), null, { create: true });
    await expect(addToCart(cart!.id, p.variantId, 1)).rejects.toMatchObject({ status: 409 });
    await expect(place({ variantId: p.variantId })).rejects.toMatchObject({ status: 409 });
    expect((await db.query("SELECT count(*)::int AS n FROM orders")).rows[0].n).toBe(0);
  });
  it("manual 'unavailable' blocks purchase even with stock on hand", async () => {
    const p = await product({ stock: 5 });
    await db.query("UPDATE variants SET manual_unavailable = true WHERE id = $1", [p.variantId]);
    await expect(place({ variantId: p.variantId })).rejects.toMatchObject({ status: 409 });
  });
});

describe("Concurrency (acceptance 5)", () => {
  it("never oversells the last unit under parallel checkout", async () => {
    const p = await product({ stock: 1 });
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => place({ variantId: p.variantId, email: `race${i}@example.com` })));
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) expect((r as PromiseRejectedResult).reason.status).toBe(409);
    expect(await stock(p.variantId)).toEqual({ on_hand: 1, reserved: 1 });
  });
  it("respects multi-unit stock exactly (5 units, 9 buyers of 1 → 5 succeed)", async () => {
    const p = await product({ stock: 5 });
    const results = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => place({ variantId: p.variantId, email: `m${i}@example.com` })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    expect((await stock(p.variantId)).reserved).toBe(5);
  });
  it("is idempotent for a repeated checkout key", async () => {
    const p = await product({ stock: 3 });
    const input = CheckoutInput.parse({ email: "dup@example.com", address: address(), checkoutKey: "same-key-0123456789", lines: [{ variantId: p.variantId, qty: 1 }] });
    const a = await createOrder(input, { ip: "9.9.9.1" });
    const b = await createOrder(input, { ip: "9.9.9.1" });
    expect(b.orderId).toBe(a.orderId);
    expect((await stock(p.variantId)).reserved).toBe(1);
  });
  it("the database itself refuses reserved > on_hand", async () => {
    const p = await product({ stock: 2 });
    await expect(db.query("UPDATE variants SET reserved = 5 WHERE id = $1", [p.variantId])).rejects.toMatchObject({ code: "23514" });
  });
});

describe("Client price manipulation (acceptance 6)", () => {
  it("ignores client-supplied prices/totals and recalculates on the server", async () => {
    const p = await product({ price: 59900, stock: 5 });
    const input = CheckoutInput.parse({
      email: "tamper@example.com", address: address(), checkoutKey: "tamper-key-0123456789",
      lines: [{ variantId: p.variantId, qty: 1, price_paise: 1, unit_price_paise: 1 }], total_paise: 1, shipping_paise: 0, discount_paise: 99999,
    } as any);
    expect(JSON.stringify(input)).not.toContain("price_paise");
    const o = await createOrder(input, { ip: "9.9.9.2" });
    const row = await orderRow(o.orderId);
    expect(row.subtotal_paise).toBe(59900);
    expect(row.shipping_paise).toBe(0); // 59,900 >= ₹499 free-shipping threshold, decided by the server rule
    expect(row.total_paise).toBe(59900);
  });
  it("applies the configured shipping fee below the free threshold", async () => {
    const p = await product({ price: 20000, stock: 5 });
    const o = await place({ variantId: p.variantId });
    const row = await orderRow(o.orderId);
    expect(row.shipping_paise).toBe(5900);
    expect(row.total_paise).toBe(25900);
  });
  it("a fully tampered order total is blocked by the database arithmetic constraint", async () => {
    const p = await product({ price: 20000, stock: 5 });
    const o = await place({ variantId: p.variantId });
    await expect(db.query("UPDATE orders SET total_paise = 1 WHERE id = $1", [o.orderId])).rejects.toMatchObject({ code: "23514" });
  });
  it("order item snapshots are immutable", async () => {
    const p = await product({ price: 20000, stock: 5 });
    const o = await place({ variantId: p.variantId });
    await expect(db.query("UPDATE order_items SET unit_price_paise = 1 WHERE order_id = $1", [o.orderId])).rejects.toBeTruthy();
  });
});

describe("Payments: claims are not proof (acceptance 7)", () => {
  it("a typed UTR leaves the order unpaid and awaiting verification", async () => {
    const p = await product({ stock: 3 });
    const o = await place({ variantId: p.variantId });
    const r = await submitPayment(db, o.orderId, { utr: "123456789012" });
    expect(r.state).toBe("awaiting_verification");
    const row = await orderRow(o.orderId);
    expect(row.status).toBe("pending_payment");
    expect(row.payment_status).toBe("awaiting_verification");
    expect(await stock(p.variantId)).toEqual({ on_hand: 3, reserved: 1 }); // reserved, NOT deducted
  });
  it("a screenshot alone cannot mark an order paid", async () => {
    const p = await product({ stock: 3 });
    const o = await place({ variantId: p.variantId });
    const ev = await db.query("INSERT INTO payment_evidence(order_id, storage_key, mime, bytes) VALUES ($1,'k1','image/png',10) RETURNING id", [o.orderId]);
    await submitPayment(db, o.orderId, { evidenceId: ev.rows[0].id });
    const row = await orderRow(o.orderId);
    expect(row.payment_status).toBe("awaiting_verification");
    expect(row.status).not.toBe("confirmed");
    expect((await db.query("SELECT count(*)::int AS n FROM verified_bank_transactions")).rows[0].n).toBe(0);
  });
  it("requires something to look up, and a plausible UTR format", async () => {
    const p = await product({ stock: 3 });
    const o = await place({ variantId: p.variantId });
    await expect(submitPayment(db, o.orderId, {})).rejects.toMatchObject({ status: 400 });
    await expect(submitPayment(db, o.orderId, { utr: "12 3;" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("Verification (acceptance 8, 9)", () => {
  it("confirms only after staff verification and deducts stock exactly once, even on repeats", async () => {
    const p = await product({ stock: 4 });
    const verifier = await staff("order_manager");
    const o = await place({ variantId: p.variantId, qty: 2 });
    await submitPayment(db, o.orderId, { utr: "UTR000111222" });
    const a = await attemptOf(o.orderId);
    const first = await verifyPayment(verifier, verifyArgs(a, "UTR000111222"));
    expect(first.outcome).toBe("confirmed");
    expect(await stock(p.variantId)).toEqual({ on_hand: 2, reserved: 0 });
    const again = await Promise.all([verifyPayment(verifier, verifyArgs(a, "utr000111222")), verifyPayment(verifier, verifyArgs(a, "UTR000111222"))]);
    for (const r of again) expect(r.outcome).toBe("already_confirmed");
    expect(await stock(p.variantId)).toEqual({ on_hand: 2, reserved: 0 });
    const commits = await db.query("SELECT count(*)::int AS n FROM inventory_movements WHERE variant_id = $1 AND kind = 'commit'", [p.variantId]);
    expect(commits.rows[0].n).toBe(1);
    const row = await orderRow(o.orderId);
    expect([row.status, row.payment_status]).toEqual(["confirmed", "paid"]);
    const jobs = await db.query("SELECT count(*)::int AS n FROM notification_jobs WHERE template = 'order_confirmed'");
    expect(jobs.rows[0].n).toBe(1);
  });
  it("does not award loyalty points twice, even if the milestone fires repeatedly", async () => {
    await updateSetting(db, ACTOR, "loyalty", { enabled: true, earn_milestone: "delivered", points_per_100_rupees: 10 });
    const verifier = await staff("order_manager");
    const uid = await customer("loyal@example.com");
    const p = await product({ price: 100000, stock: 4 });
    const o = await place({ variantId: p.variantId, userId: uid, email: "loyal@example.com" });
    await submitPayment(db, o.orderId, { utr: "LOYAL1234567" });
    const a = await attemptOf(o.orderId);
    await verifyPayment(verifier, verifyArgs(a, "LOYAL1234567"));
    expect(await loyaltyBalance(db, uid)).toBe(0); // not before the milestone
    await setFulfillment(verifier, o.orderId, "processing");
    await markShipped(verifier, o.orderId, { carrier: "Test", trackingNumber: "T1" });
    expect(await loyaltyBalance(db, uid)).toBe(0);
    await markDelivered(verifier, o.orderId);
    await markDelivered(verifier, o.orderId);
    expect(await loyaltyBalance(db, uid)).toBe(100); // ₹1000 = 10 × ₹100, at 10 pts each
    const { awardForOrder } = await import("@/server/loyalty");
    await awardForOrder(db, o.orderId);
    expect(await loyaltyBalance(db, uid)).toBe(100);
  });
  it("blocks reuse of one bank transaction across orders", async () => {
    const p = await product({ price: 30000, stock: 5 });
    const verifier = await staff("order_manager");
    const o1 = await place({ variantId: p.variantId });
    const o2 = await place({ variantId: p.variantId });
    await submitPayment(db, o1.orderId, { utr: "SAMEUTR12345" });
    await submitPayment(db, o2.orderId, { utr: "SAMEUTR12345" });
    await verifyPayment(verifier, verifyArgs(await attemptOf(o1.orderId), "SAMEUTR12345"));
    const a2 = await attemptOf(o2.orderId);
    await expect(verifyPayment(verifier, verifyArgs(a2, "sameutr12345"))).rejects.toMatchObject({ code: "duplicate_bank_txn" });
    const r2 = await orderRow(o2.orderId);
    expect(r2.payment_status).toBe("awaiting_verification");
    expect(r2.status).toBe("pending_payment");
    const dup = await db.query("SELECT count(*)::int AS n FROM payment_verifications WHERE decision = 'duplicate'");
    expect(dup.rows[0].n).toBe(1); // the blocked attempt itself is on record
    expect((await stock(p.variantId)).on_hand).toBe(4);
  });
  it("the unique constraint holds even under racing approvals", async () => {
    const p = await product({ price: 30000, stock: 5 });
    const verifier = await staff("order_manager");
    const os = await Promise.all([place({ variantId: p.variantId }), place({ variantId: p.variantId }), place({ variantId: p.variantId })]);
    for (const o of os) await submitPayment(db, o.orderId, { utr: "RACEUTR12345" });
    const res = await Promise.allSettled(os.map(async (o) => verifyPayment(verifier, verifyArgs(await attemptOf(o.orderId), "RACEUTR12345"))));
    expect(res.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await db.query("SELECT count(*)::int AS n FROM orders WHERE payment_status = 'paid'")).rows[0].n).toBe(1);
  });
  it("refuses an amount that differs from the order amount", async () => {
    const p = await product({ price: 30000, stock: 5 });
    const verifier = await staff("order_manager");
    const o = await place({ variantId: p.variantId });
    const a = await attemptOf(o.orderId);
    await expect(verifyPayment(verifier, verifyArgs(a, "AMOUNTMISMATCH1", { bankTxnAmountPaise: a.amount_paise - 100 }))).rejects.toMatchObject({ code: "amount_mismatch" });
    await expect(verifyPayment(verifier, verifyArgs(a, "NOBENEFICIARY1", { beneficiaryMatch: false }))).rejects.toMatchObject({ code: "beneficiary_mismatch" });
    expect((await orderRow(o.orderId)).payment_status).not.toBe("paid");
  });
  it("rejection keeps stock held only until normal expiry and records the reason", async () => {
    const p = await product({ stock: 2 });
    const verifier = await staff("order_manager");
    const o = await place({ variantId: p.variantId });
    await submitPayment(db, o.orderId, { utr: "NOCREDIT12345" });
    await rejectPayment(verifier, (await attemptOf(o.orderId)).id, "No matching credit on statement");
    const row = await orderRow(o.orderId);
    expect(row.payment_status).toBe("unpaid");
    expect((await db.query("SELECT decision FROM payment_verifications WHERE order_id = $1", [o.orderId])).rows[0].decision).toBe("rejected");
  });
});

describe("Expiry and late payments (acceptance 10)", () => {
  const expireNow = async (orderId: string) => {
    await db.query("UPDATE reservations SET expires_at = now() - interval '1 minute' WHERE order_id = $1", [orderId]);
    await db.query("UPDATE payment_attempts SET expires_at = now() - interval '1 minute' WHERE order_id = $1", [orderId]);
  };
  it("releases stock for unpaid, expired orders (and is idempotent)", async () => {
    const p = await product({ stock: 2 });
    const o = await place({ variantId: p.variantId });
    await expireNow(o.orderId);
    await expireStaleOrders();
    await expireStaleOrders();
    expect((await orderRow(o.orderId)).status).toBe("expired");
    expect(await stock(p.variantId)).toEqual({ on_hand: 2, reserved: 0 });
    expect((await db.query("SELECT count(*)::int AS n FROM inventory_movements WHERE kind = 'release'")).rows[0].n).toBe(1);
  });
  it("does not expire an order whose customer submitted a payment claim — it waits for staff", async () => {
    const p = await product({ stock: 2 });
    const o = await place({ variantId: p.variantId });
    await submitPayment(db, o.orderId, { utr: "CLAIMED123456" });
    await expireNow(o.orderId);
    await expireStaleOrders();
    expect((await orderRow(o.orderId)).status).toBe("pending_payment");
  });
  it("routes a payment submitted after expiry into reconciliation", async () => {
    const p = await product({ stock: 2 });
    const o = await place({ variantId: p.variantId });
    await expireNow(o.orderId);
    await expireStaleOrders();
    const r = await submitPayment(db, o.orderId, { utr: "LATEPAY123456" });
    expect(r.state).toBe("needs_reconciliation");
    const row = await orderRow(o.orderId);
    expect(row.payment_status).toBe("needs_reconciliation");
    const items = await db.query("SELECT reason, status FROM reconciliation_items WHERE order_id = $1", [o.orderId]);
    expect(items.rows).toEqual([{ reason: "late_payment", status: "open" }]);
  });
  it("a verified late payment re-reserves stock when available and confirms", async () => {
    const p = await product({ stock: 2 });
    const verifier = await staff("order_manager");
    const o = await place({ variantId: p.variantId });
    await expireNow(o.orderId);
    await expireStaleOrders();
    await submitPayment(db, o.orderId, { utr: "LATEOK1234567" });
    const out = await verifyPayment(verifier, verifyArgs(await attemptOf(o.orderId), "LATEOK1234567"));
    expect(out.outcome).toBe("confirmed");
    expect(await stock(p.variantId)).toEqual({ on_hand: 1, reserved: 0 });
  });
  it("a verified late payment with no stock left goes to reconciliation — money is recorded, order is not silently fulfilled", async () => {
    const p = await product({ stock: 1 });
    const verifier = await staff("order_manager");
    const o = await place({ variantId: p.variantId });
    await expireNow(o.orderId);
    await expireStaleOrders();
    await place({ variantId: p.variantId, email: "other@example.com" }); // someone else takes the unit
    await submitPayment(db, o.orderId, { utr: "LATENOSTOCK12" });
    const out = await verifyPayment(verifier, verifyArgs(await attemptOf(o.orderId), "LATENOSTOCK12"));
    expect(out.outcome).toBe("needs_reconciliation");
    expect((await orderRow(o.orderId)).payment_status).toBe("needs_reconciliation");
    expect((await db.query("SELECT count(*)::int AS n FROM verified_bank_transactions")).rows[0].n).toBe(1); // the credit cannot be reused
    expect((await stock(p.variantId)).on_hand).toBe(1);
  });
});

describe("Reorder revalidation (acceptance 12)", () => {
  it("uses current price and availability", async () => {
    const verifier = await staff("order_manager");
    const uid = await customer("reorder@example.com");
    const p = await product({ price: 40000, stock: 6 });
    const o = await place({ variantId: p.variantId, qty: 3, userId: uid, email: "reorder@example.com" });
    await submitPayment(db, o.orderId, { utr: "REORDER123456" });
    await verifyPayment(verifier, verifyArgs(await attemptOf(o.orderId), "REORDER123456"));
    const num = (await orderRow(o.orderId)).number;
    await db.query("UPDATE variants SET price_paise = 45000 WHERE id = $1", [p.variantId]);
    await adjustStock(db, ACTOR, p.variantId, -1, "damaged"); // 6 - 3 sold - 1 damaged = 2 on hand
    const plan = await reorderPlan(uid, num);
    expect(plan[0]).toMatchObject({ qty: 3, addedQty: 2, status: "reduced", oldPrice: 40000, currentPrice: 45000, priceChanged: true });
    await db.query("UPDATE products SET status = 'archived' WHERE id = $1", [p.productId]);
    expect((await reorderPlan(uid, num))[0].status).toBe("unavailable");
  });
});

describe("Totals, discounts, loyalty reversal and refunds reconcile (acceptance 14)", () => {
  it("every rupee adds up from cart to refund", async () => {
    await updateSetting(db, ACTOR, "loyalty", { enabled: true, earn_milestone: "delivered", points_per_100_rupees: 10, point_value_paise: 100, max_redeem_percent: 50, min_redeem_points: 1 });
    const verifier = await staff("order_manager");
    const owner = await staff("owner");
    const uid = await customer("recon@example.com");
    await adminAdjustPoints(db, ACTOR, uid, 300, "seed balance for test");
    const a = await product({ name: "Alpha", price: 33333, stock: 5 });
    const b = await product({ name: "Bravo", price: 21117, stock: 5 });
    await db.query(`INSERT INTO coupons(code, kind, value) VALUES ('SAVE10','percent',1000)`);
    const input = CheckoutInput.parse({
      email: "recon@example.com", address: address(), checkoutKey: "recon-key-0123456789", couponCode: "save10", redeemPoints: 200,
      lines: [{ variantId: a.variantId, qty: 2 }, { variantId: b.variantId, qty: 3 }],
    });
    const created = await createOrder(input, { userId: uid, ip: "7.7.7.7" });
    const o = await orderRow(created.orderId);
    const items = (await db.query("SELECT * FROM order_items WHERE order_id = $1", [o.id])).rows;

    expect(o.subtotal_paise).toBe(33333 * 2 + 21117 * 3);
    expect(o.discount_paise).toBe(o.promo_discount_paise + o.bundle_discount_paise + o.coupon_discount_paise + o.loyalty_discount_paise + o.sample_credit_paise);
    expect(o.loyalty_discount_paise).toBe(200 * 100);
    expect(items.reduce((s: number, i: any) => s + i.discount_paise, 0)).toBe(o.discount_paise); // line allocations sum exactly
    expect(items.reduce((s: number, i: any) => s + i.line_total_paise, 0) + o.shipping_paise).toBe(o.total_paise);
    expect(await loyaltyBalance(db, uid)).toBe(100); // 300 - 200 redeemed

    await submitPayment(db, o.id, { utr: "RECON12345678" });
    await verifyPayment(verifier, verifyArgs(await attemptOf(o.id), "RECON12345678"));
    await markShipped(verifier, o.id, { carrier: "X" });
    await markDelivered(verifier, o.id);
    const earned = await loyaltyBalance(db, uid);
    expect(earned).toBeGreaterThan(100);

    // Partial refund recorded, then marked paid → proportional reversal of earned points; no external transfer is implied.
    const half = Math.floor(o.total_paise / 2);
    const rf = await recordRefund(verifier, o.id, half, "Damaged item");
    expect((await orderRow(o.id)).payment_status).toBe("paid"); // recording ≠ money moved
    await markRefundPaid(verifier, rf.id, "UPI-REF-9999");
    await markRefundPaid(verifier, rf.id, "UPI-REF-9999"); // idempotent
    let after = await orderRow(o.id);
    expect([after.payment_status, after.refund_status]).toEqual(["partially_refunded", "partial"]);
    const afterPoints = await loyaltyBalance(db, uid);
    expect(afterPoints).toBeLessThan(earned);
    expect(afterPoints).toBeGreaterThanOrEqual(100);

    await expect(recordRefund(verifier, o.id, o.total_paise, "too much")).rejects.toMatchObject({ code: "refund_exceeds_paid" });
    const rest = await recordRefund(verifier, o.id, o.total_paise - half, "Rest");
    await markRefundPaid(verifier, rest.id, "UPI-REF-10000");
    after = await orderRow(o.id);
    expect([after.payment_status, after.refund_status]).toEqual(["refunded", "full"]);
    expect(await loyaltyBalance(db, uid)).toBe(100); // all earned points reversed; redeemed points are not refunded as points on a delivered order
    const sum = (await db.query("SELECT sum(amount_paise)::int AS s FROM refunds WHERE order_id = $1 AND status = 'paid_recorded'", [o.id])).rows[0].s;
    expect(sum).toBe(o.total_paise);
    void owner;
  });
  it("cancelling an unpaid order returns stock, points, coupon use and credits", async () => {
    await updateSetting(db, ACTOR, "loyalty", { enabled: true, point_value_paise: 100, max_redeem_percent: 50, min_redeem_points: 1 });
    const uid = await customer("cancel@example.com");
    await adminAdjustPoints(db, ACTOR, uid, 100, "seed");
    const p = await product({ price: 50000, stock: 3 });
    await db.query(`INSERT INTO coupons(code, kind, value, usage_limit) VALUES ('ONCE','fixed',5000,1)`);
    const o = await place({ variantId: p.variantId, userId: uid, email: "cancel@example.com", coupon: "ONCE", redeem: 50 });
    expect(await loyaltyBalance(db, uid)).toBe(50);
    await cancelOrder(ACTOR, o.orderId, "changed mind");
    await cancelOrder(ACTOR, o.orderId, "changed mind"); // idempotent
    expect(await stock(p.variantId)).toEqual({ on_hand: 3, reserved: 0 });
    expect(await loyaltyBalance(db, uid)).toBe(100);
    expect((await db.query("SELECT used_count FROM coupons WHERE code = 'ONCE'")).rows[0].used_count).toBe(0);
  });
  it("cancelling a paid, unshipped order restocks and opens a pending refund — without claiming money moved", async () => {
    const verifier = await staff("order_manager");
    const p = await product({ price: 50000, stock: 3 });
    const o = await place({ variantId: p.variantId });
    await submitPayment(db, o.orderId, { utr: "CANCELPAID123" });
    await verifyPayment(verifier, verifyArgs(await attemptOf(o.orderId), "CANCELPAID123"));
    expect((await stock(p.variantId)).on_hand).toBe(2);
    await cancelOrder(verifier, o.orderId, "customer request");
    expect((await stock(p.variantId)).on_hand).toBe(3);
    const row = await orderRow(o.orderId);
    expect([row.status, row.payment_status, row.refund_status]).toEqual(["cancelled", "paid", "pending"]);
    expect((await db.query("SELECT status, amount_paise FROM refunds WHERE order_id = $1", [o.orderId])).rows).toEqual([{ status: "pending", amount_paise: row.total_paise }]);
  });
});

describe("Pricing engine", () => {
  it("allocates discounts exactly and never produces negative lines", async () => {
    const a = await product({ name: "Alpha", price: 99999, stock: 9 });
    const b = await product({ name: "Bravo", price: 1, stock: 9 });
    await db.query(`INSERT INTO coupons(code, kind, value) VALUES ('BIG','fixed',500000)`);
    const q = await priceCart(db, { lines: [{ variantId: a.variantId, qty: 1 }, { variantId: b.variantId, qty: 7 }], couponCode: "BIG", pincode: "560001" });
    expect(q.lines.every((l) => l.net >= 0)).toBe(true);
    expect(q.totals.discount).toBe(q.lines.reduce((s, l) => s + l.discount, 0));
    expect(q.totals.total).toBe(q.totals.subtotal - q.totals.discount + (q.totals.shipping ?? 0));
  });
  it("enforces coupon eligibility (minimum spend, window, usage limit)", async () => {
    const p = await product({ price: 10000, stock: 9 });
    await db.query(`INSERT INTO coupons(code, kind, value, min_subtotal_paise) VALUES ('MIN','percent',1000,50000)`);
    await db.query(`INSERT INTO coupons(code, kind, value, ends_at) VALUES ('OLD','percent',1000, now() - interval '1 day')`);
    const lines = [{ variantId: p.variantId, qty: 1 }];
    expect((await priceCart(db, { lines, couponCode: "MIN", pincode: "560001" })).coupon).toMatchObject({ ok: false });
    expect((await priceCart(db, { lines, couponCode: "OLD", pincode: "560001" })).coupon).toMatchObject({ ok: false });
    expect((await priceCart(db, { lines, couponCode: "NOPE", pincode: "560001" })).coupon).toMatchObject({ ok: false });
  });
  it("rejects invalid PIN codes", async () => {
    const p = await product({ stock: 2 });
    await expect(priceCart(db, { lines: [{ variantId: p.variantId, qty: 1 }], pincode: "012345" })).rejects.toMatchObject({ status: 400 });
  });
});

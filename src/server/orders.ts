import crypto from "node:crypto";
import { z } from "zod";
import { db, withTx, one, isUniqueViolation, type Db } from "@/lib/db";
import { randomToken, sha256Hex, timingSafeEq } from "@/lib/crypto";
import { AppError, badRequest, conflict, notFound, unprocessable } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { getAllSettings } from "./settings";
import { priceCart, isValidPincode, type Quote } from "./pricing";
import { lockVariants, reserveForOrder } from "./inventory";
import { redeemForOrder, registerReferral } from "./loyalty";
import { ensureOpenAttempt, paymentsConfigured } from "./payments";
import { logOrderEvent } from "./order-benefits";
import { recordConsent } from "./notifications";
import { emitEvent } from "./analytics";
import { assertEmail, normEmail } from "./auth";
import { clearCart } from "./cart";

export const INDIAN_STATES = [
  "Andaman and Nicobar Islands", "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chandigarh", "Chhattisgarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Goa", "Gujarat",
  "Haryana", "Himachal Pradesh", "Jammu and Kashmir", "Jharkhand", "Karnataka", "Kerala", "Ladakh", "Lakshadweep", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland",
  "Odisha", "Puducherry", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
] as const;

export const AddressInput = z.object({
  full_name: z.string().trim().min(2).max(100),
  phone: z.string().trim().transform((s) => s.replace(/[\s-]/g, "").replace(/^(\+91|91|0)(?=\d{10}$)/, "")).refine((s) => /^[6-9]\d{9}$/.test(s), "Enter a valid 10-digit Indian mobile number"),
  line1: z.string().trim().min(3).max(200),
  line2: z.string().trim().max(200).optional().nullable().transform((v) => v || null),
  landmark: z.string().trim().max(120).optional().nullable().transform((v) => v || null),
  city: z.string().trim().min(2).max(80),
  state: z.enum(INDIAN_STATES),
  pincode: z.string().trim().refine(isValidPincode, "Enter a valid 6-digit PIN code"),
});
export type AddressT = z.infer<typeof AddressInput>;

export const CheckoutInput = z.object({
  email: z.string().trim().max(254),
  address: AddressInput,
  checkoutKey: z.string().min(16).max(80),
  lines: z.array(z.object({ variantId: z.string().uuid(), qty: z.number().int().min(1).max(20), bundleId: z.string().uuid().nullable().optional() })).min(1).max(40),
  couponCode: z.string().max(40).nullable().optional(),
  redeemPoints: z.number().int().min(0).max(1_000_000).optional(),
  referralCode: z.string().max(24).nullable().optional(),
  // Marketing consent is opt-in and defaults to OFF. Never pre-ticked.
  consentMarketing: z.boolean().default(false),
  consentAbandoned: z.boolean().default(false),
  saveAddress: z.boolean().default(false),
});
export type CheckoutInputT = z.infer<typeof CheckoutInput>;

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function newOrderNumber() {
  const b = crypto.randomBytes(8);
  return "MB" + Array.from(b, (x) => ALPHABET[x % ALPHABET.length]).join("");
}

export async function createOrder(input: CheckoutInputT, ctx: { userId?: string | null; ip?: string | null }) {
  assertEmail(input.email);
  const email = normEmail(input.email);
  if (!(await paymentsConfigured())) throw new AppError("payments_not_configured", "Online payment isn't set up yet, so we can't take orders. Please contact the store.", 503);

  // Anti stock-hoarding: bounded reservation creation per email and per IP, and a cap on unpaid open orders.
  await rateLimit(`order:email:${email}`, 8, 3600, { failClosed: true });
  await rateLimit(`order:ip:${ctx.ip ?? "anon"}`, 20, 3600, { failClosed: true });
  const open = (await db.query("SELECT count(*)::int AS n FROM orders WHERE lower(email) = $1 AND status = 'pending_payment' AND payment_status = 'unpaid'", [email])).rows[0].n;
  const settings = await getAllSettings();
  if (open >= 3 && !input.checkoutKey) throw new AppError("too_many_open_orders", "You have several unpaid orders open. Please complete or wait for them to expire.", 429);

  const token = randomToken(24);
  const result = await withTx(async (tx) => {
    // Idempotent creation: a repeated submit with the same key returns the same order.
    const dup = await one(tx, "SELECT id, number, status FROM orders WHERE checkout_key = $1 FOR UPDATE", [input.checkoutKey]);
    if (dup) {
      await tx.query("UPDATE orders SET access_token_hash = $2 WHERE id = $1 AND status = 'pending_payment'", [dup.id, sha256Hex(token)]);
      return { orderId: dup.id as string, number: dup.number as string, replay: true };
    }
    if (open >= 3) throw new AppError("too_many_open_orders", "You have several unpaid orders open. Please complete or wait for them to expire.", 429);

    // Lock the variant rows FIRST, in sorted order, before inserting anything that references them. Inserting order_items
    // takes a shared FK lock on the variant; taking the exclusive lock afterwards would deadlock two concurrent buyers.
    await lockVariants(tx, input.lines.map((l) => l.variantId));

    const quote = await priceCart(tx, {
      lines: input.lines, couponCode: input.couponCode, pincode: input.address.pincode, userId: ctx.userId ?? null, email,
      redeemPoints: input.redeemPoints, skipAvailability: true,
    });
    const blocking = quote.issues.filter((i) => i.code !== "insufficient_stock");
    if (blocking.length) throw new AppError("cart_changed", blocking[0].message, 409, blocking);
    if (quote.coupon && !quote.coupon.ok) throw unprocessable(quote.coupon.reason || "That code can't be used.", "coupon_invalid");
    if (quote.shipping.serviceable === false || quote.totals.shipping == null || quote.totals.total == null) throw unprocessable("Sorry, we don't deliver to that PIN code yet.", "not_serviceable");
    if (quote.totals.total <= 0) throw unprocessable("This order has nothing to pay. Please adjust your discounts.", "zero_total");
    if (input.redeemPoints && quote.redeemedPoints !== input.redeemPoints) {
      throw new AppError("loyalty_changed", `Loyalty redemption was adjusted to ${quote.redeemedPoints} points. Please review the total.`, 409);
    }

    const expires = new Date(Date.now() + settings.inventory.reservation_minutes * 60_000);
    const t = quote.totals;
    let orderId = "", number = "";
    for (let i = 0; i < 6; i++) {
      number = newOrderNumber();
      try {
        await tx.query("SAVEPOINT ord");
        const r = await tx.query(
          `INSERT INTO orders(number, user_id, email, phone, customer_name, access_token_hash, checkout_key, shipping_address, subtotal_paise,
             promo_discount_paise, bundle_discount_paise, coupon_discount_paise, loyalty_discount_paise, sample_credit_paise, discount_paise, shipping_paise,
             tax_paise, tax_inclusive, total_paise, coupon_id, coupon_code, loyalty_points_redeemed, referral_code_used, pricing_snapshot, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) RETURNING id`,
          [number, ctx.userId ?? null, email, input.address.phone, input.address.full_name, sha256Hex(token), input.checkoutKey, JSON.stringify(input.address),
           t.subtotal, t.promoDiscount, t.bundleDiscount, t.couponDiscount, t.loyaltyDiscount, t.sampleCredit, t.discount, t.shipping, t.tax, t.taxInclusive, t.total,
           null, quote.coupon?.ok ? quote.coupon.code : null, quote.redeemedPoints, input.referralCode?.trim().toUpperCase() || null,
           JSON.stringify({ totals: t, shipping: quote.shipping, coupon: quote.coupon, bundles: quote.bundles, taxEnabled: settings.tax.enabled }), expires],
        );
        orderId = r.rows[0].id;
        break;
      } catch (e: any) {
        if (!isUniqueViolation(e, "orders_number_key")) throw e;
        await tx.query("ROLLBACK TO SAVEPOINT ord");
      }
    }
    if (!orderId) throw new AppError("internal", "Could not allocate an order number.", 500);

    // Immutable snapshots of what was bought, at what price.
    for (const l of quote.lines) {
      await tx.query(
        `INSERT INTO order_items(order_id, variant_id, product_id, bundle_id, product_name, variant_name, sku, shade_name, image_url, hsn_code, unit_price_paise, qty, line_subtotal_paise,
           discount_paise, tax_rate_bps, tax_paise, line_total_paise, discount_detail, is_sample)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
        [orderId, l.variantId, l.productId, l.bundleId, l.productName, l.variantName, l.sku, l.shadeName, l.imageId ? `/api/media/${l.imageId}` : null, l.hsnCode, l.unitPrice, l.qty, l.subtotal,
         l.discount, l.taxRateBps, l.tax, l.total, JSON.stringify({ promo: l.promoDiscount, bundle: l.bundleDiscount, coupon: l.couponDiscount, sample_credit: l.sampleCredit, loyalty: l.loyaltyDiscount, ...l.detail }), l.isSample],
      );
    }

    // Stock is reserved under row locks; the DB CHECK (reserved <= on_hand) is the final guard.
    await reserveForOrder(tx, orderId, quote.lines.map((l) => ({ variantId: l.variantId, qty: l.qty })), expires);

    if (quote.coupon?.ok) {
      const c = await one(tx, "SELECT id, usage_limit, used_count FROM coupons WHERE upper(code) = upper($1) FOR UPDATE", [quote.coupon.code]);
      if (!c || (c.usage_limit != null && c.used_count >= c.usage_limit)) throw unprocessable("That code has just been fully redeemed.", "coupon_invalid");
      await tx.query("INSERT INTO coupon_redemptions(coupon_id, order_id, user_id, email_lower, amount_paise) VALUES ($1,$2,$3,$4,$5)", [c.id, orderId, ctx.userId ?? null, email, t.couponDiscount]);
      await tx.query("UPDATE coupons SET used_count = used_count + 1 WHERE id = $1", [c.id]);
      await tx.query("UPDATE orders SET coupon_id = $2 WHERE id = $1", [orderId, c.id]);
    }
    if (ctx.userId && quote.redeemedPoints > 0) await redeemForOrder(tx, ctx.userId, orderId, quote.redeemedPoints);
    if (quote.sampleCreditIds.length) {
      const u = await tx.query("UPDATE sample_credits SET status = 'redeemed', redeemed_order_id = $2 WHERE id = ANY($1::uuid[]) AND status = 'available'", [quote.sampleCreditIds, orderId]);
      if (u.rowCount !== quote.sampleCreditIds.length) throw conflict("A sample credit was just used. Please review your cart.", "credit_changed");
    }
    if (input.referralCode) await registerReferral(tx, { code: input.referralCode, email, phone: input.address.phone, address: input.address });
    if (input.consentMarketing) await recordConsent(tx, { userId: ctx.userId, subject: email, purpose: "marketing", status: "granted", source: "checkout", ip: ctx.ip });
    if (input.consentAbandoned) await recordConsent(tx, { userId: ctx.userId, subject: email, purpose: "abandoned_checkout", status: "granted", source: "checkout", ip: ctx.ip });
    if (ctx.userId && input.saveAddress) {
      await tx.query("INSERT INTO addresses(user_id, full_name, phone, line1, line2, landmark, city, state, pincode) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [ctx.userId, input.address.full_name, input.address.phone, input.address.line1, input.address.line2, input.address.landmark, input.address.city, input.address.state, input.address.pincode]);
    }
    await logOrderEvent(tx, orderId, "order.created", { total_paise: t.total, items: quote.lines.length });
    await ensureOpenAttempt(tx, orderId);
    await emitEvent(tx, "begin_checkout", { order_total_paise: t.total ?? 0, item_count: quote.lines.length });
    return { orderId, number, replay: false };
  });
  return { ...result, accessToken: token };
}

// ── Access control ─────────────────────────────────────────
/** An order is visible to: the signed-in customer who owns it, or whoever holds its secret tracking token. Others get 404. */
export async function getOrderForCustomer(number: string, access: { token?: string | null; userId?: string | null }, d: Db = db) {
  const o = await one(d, "SELECT * FROM orders WHERE number = $1", [number.toUpperCase()]);
  if (!o) throw notFound("We couldn't find that order.");
  const byUser = !!access.userId && o.user_id === access.userId;
  const byToken = !!access.token && timingSafeEq(sha256Hex(access.token), o.access_token_hash);
  if (!byUser && !byToken) throw notFound("We couldn't find that order.");
  return o;
}

export async function orderDetail(order: any, d: Db = db) {
  const [items, attempt, shipments, refunds, events, evidenceCount] = await Promise.all([
    d.query("SELECT id, product_id, variant_id, product_name, variant_name, sku, shade_name, image_url, unit_price_paise, qty, line_subtotal_paise, discount_paise, line_total_paise, is_sample FROM order_items WHERE order_id = $1 ORDER BY id", [order.id]),
    d.query("SELECT id, status, amount_paise, reference, payee_vpa, payee_name, upi_uri, expires_at, submitted_at FROM payment_attempts WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1", [order.id]),
    d.query("SELECT carrier, tracking_number, tracking_url, status, shipped_at, delivered_at FROM shipments WHERE order_id = $1 ORDER BY created_at", [order.id]),
    d.query("SELECT amount_paise, status, external_reference, created_at, paid_recorded_at FROM refunds WHERE order_id = $1 ORDER BY created_at", [order.id]),
    d.query("SELECT kind, created_at FROM order_events WHERE order_id = $1 AND kind IN ('order.created','payment.submitted','payment.verified','order.expired','fulfillment.shipped','fulfillment.delivered','order.cancelled','refund.recorded') ORDER BY id", [order.id]),
    d.query("SELECT count(*)::int AS n FROM payment_evidence WHERE order_id = $1", [order.id]),
  ]);
  return {
    number: order.number, status: order.status, payment_status: order.payment_status, fulfillment_status: order.fulfillment_status, refund_status: order.refund_status,
    created_at: order.created_at, expires_at: order.expires_at, customer_name: order.customer_name, email: order.email, shipping_address: order.shipping_address,
    totals: {
      subtotal: order.subtotal_paise, promo: order.promo_discount_paise, bundle: order.bundle_discount_paise, coupon: order.coupon_discount_paise, loyalty: order.loyalty_discount_paise,
      sample_credit: order.sample_credit_paise, discount: order.discount_paise, shipping: order.shipping_paise, tax: order.tax_paise, tax_inclusive: order.tax_inclusive, total: order.total_paise,
    },
    coupon_code: order.coupon_code, items: items.rows, payment: attempt.rows[0] ?? null, shipments: shipments.rows, refunds: refunds.rows, timeline: events.rows, evidence_uploaded: evidenceCount.rows[0].n > 0,
  };
}

export async function listOrdersForUser(userId: string, d: Db = db) {
  return (await d.query(
    `SELECT o.number, o.status, o.payment_status, o.fulfillment_status, o.total_paise, o.created_at,
            (SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id) AS item_count
       FROM orders o WHERE o.user_id = $1 ORDER BY o.created_at DESC LIMIT 100`, [userId])).rows;
}

// ── Reorder: revalidates current price and availability ────
export async function reorderPlan(userId: string, number: string) {
  const o = await one(db, "SELECT id FROM orders WHERE number = $1 AND user_id = $2", [number.toUpperCase(), userId]);
  if (!o) throw notFound("Order not found.");
  const items = (await db.query("SELECT variant_id, qty, product_name, variant_name, unit_price_paise FROM order_items WHERE order_id = $1 AND NOT is_sample AND bundle_id IS NULL", [o.id])).rows;
  const out: { variantId: string; name: string; qty: number; addedQty: number; oldPrice: number; currentPrice: number | null; priceChanged: boolean; status: "ok" | "reduced" | "sold_out" | "unavailable" }[] = [];
  for (const it of items) {
    const v = await one(db, `SELECT v.*, p.status AS ps, p.manual_unavailable AS pmu FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [it.variant_id]);
    const name = `${it.product_name} — ${it.variant_name}`;
    if (!v || v.ps !== "active" || !v.is_active || v.manual_unavailable || v.pmu) { out.push({ variantId: it.variant_id, name, qty: it.qty, addedQty: 0, oldPrice: it.unit_price_paise, currentPrice: null, priceChanged: false, status: "unavailable" }); continue; }
    const avail = Math.max(v.on_hand - v.reserved, 0);
    const add = Math.min(it.qty, avail);
    out.push({ variantId: it.variant_id, name, qty: it.qty, addedQty: add, oldPrice: it.unit_price_paise, currentPrice: v.price_paise, priceChanged: v.price_paise !== it.unit_price_paise, status: add === 0 ? "sold_out" : add < it.qty ? "reduced" : "ok" });
  }
  return out;
}

export async function listOrderNotes(orderId: string, d: Db = db) {
  return (await d.query("SELECT n.*, u.email AS author_email FROM order_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.order_id = $1 ORDER BY n.created_at DESC", [orderId])).rows;
}

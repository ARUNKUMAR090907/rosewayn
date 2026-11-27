import { db, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict } from "@/lib/errors";
import { getAllSettings } from "./settings";

export async function loyaltyBalance(d: Db, userId: string): Promise<number> {
  const r = await d.query("SELECT COALESCE(sum(points),0)::int AS b FROM loyalty_ledger WHERE user_id = $1", [userId]);
  return r.rows[0].b;
}
export async function loyaltyHistory(userId: string, d: Db = db, limit = 100) {
  return (await d.query("SELECT id, kind, points, order_id, note, created_at FROM loyalty_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT $2", [userId, limit])).rows;
}

async function post(d: Db, userId: string, kind: string, points: number, key: string, orderId: string | null, note?: string) {
  if (points === 0) return false;
  const r = await d.query(
    `INSERT INTO loyalty_ledger(user_id, kind, points, order_id, idempotency_key, note) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING`,
    [userId, kind, points, orderId, key, note ?? null],
  );
  return r.rowCount > 0;
}

/** Deduct points when the order is created. Serialises per user so two checkouts can't spend the same points. */
export async function redeemForOrder(d: Db, userId: string, orderId: string, points: number) {
  if (points <= 0) return;
  await d.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
  if ((await loyaltyBalance(d, userId)) < points) throw conflict("Your loyalty balance changed. Please review your cart.", "loyalty_insufficient");
  await post(d, userId, "redeem", -points, `redeem:${orderId}`, orderId, "Redeemed at checkout");
}

/** Give redeemed points back when an unpaid order expires/cancels, or when a paid order is cancelled/refunded in full. Idempotent. */
export async function reverseRedemption(d: Db, orderId: string) {
  const r = (await d.query("SELECT user_id, loyalty_points_redeemed FROM orders WHERE id = $1", [orderId])).rows[0];
  if (!r?.user_id || !r.loyalty_points_redeemed) return false;
  return post(d, r.user_id, "reverse_redeem", r.loyalty_points_redeemed, `rev_redeem:${orderId}`, orderId, "Order did not complete");
}

/** Eligible spend = merchandise net of discounts; excludes shipping, tax-on-top and sample items. */
export async function eligibleSpend(d: Db, orderId: string): Promise<number> {
  const r = await d.query("SELECT COALESCE(sum(line_subtotal_paise - discount_paise),0)::int AS s FROM order_items WHERE order_id = $1 AND NOT is_sample", [orderId]);
  return r.rows[0].s;
}

/** Credit points once the configured fulfilment milestone is reached. Safe to call repeatedly. */
export async function awardForOrder(d: Db, orderId: string): Promise<number> {
  const s = (await getAllSettings(d)).loyalty;
  if (!s.enabled) return 0;
  const o = (await d.query("SELECT id, user_id, status, payment_status FROM orders WHERE id = $1 FOR UPDATE", [orderId])).rows[0];
  if (!o?.user_id || !["confirmed", "completed"].includes(o.status) || !["paid", "partially_refunded"].includes(o.payment_status)) return 0;
  const pts = Math.floor((await eligibleSpend(d, orderId)) * s.points_per_100_rupees / 10000);
  const done = await post(d, o.user_id, "earn", pts, `earn:${orderId}`, orderId, "Points for your order");
  return done ? pts : 0;
}

/**
 * Reverse earned points in proportion to cumulative refunds (or fully on cancellation/return of everything).
 * Keyed on the cumulative refunded amount, so replays never double-reverse.
 */
export async function reverseEarnedForRefund(d: Db, orderId: string, cumulativeRefundedPaise: number) {
  const o = (await d.query("SELECT user_id FROM orders WHERE id = $1", [orderId])).rows[0];
  if (!o?.user_id) return 0;
  const earned = (await d.query("SELECT COALESCE(sum(points),0)::int AS p FROM loyalty_ledger WHERE order_id = $1 AND kind = 'earn'", [orderId])).rows[0].p;
  if (earned <= 0) return 0;
  const reversed = -(await d.query("SELECT COALESCE(sum(points),0)::int AS p FROM loyalty_ledger WHERE order_id = $1 AND kind = 'reverse_earn'", [orderId])).rows[0].p;
  const base = (await d.query("SELECT total_paise FROM orders WHERE id = $1", [orderId])).rows[0].total_paise || 1;
  const target = Math.min(earned, Math.round((earned * Math.min(cumulativeRefundedPaise, base)) / base));
  const delta = target - reversed;
  if (delta <= 0) return 0;
  const ok = await post(d, o.user_id, "reverse_earn", -delta, `rev_earn:${orderId}:${cumulativeRefundedPaise}`, orderId, "Reversed after refund/cancellation");
  return ok ? delta : 0;
}

export async function adminAdjustPoints(d: Db, actor: Actor, userId: string, points: number, note: string) {
  if (!Number.isInteger(points) || points === 0) throw badRequest("Enter a non-zero whole number of points.");
  if (!note.trim()) throw badRequest("A note is required.");
  await post(d, userId, "adjust", points, `adjust:${userId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`, null, note);
  await audit(d, actor, "loyalty.adjust", { type: "user", id: userId }, { points, note });
}

// ── Referrals ──────────────────────────────────────────────
const norm = (s: string) => s.trim().toLowerCase();
const addrKey = (a: any) => `${String(a?.line1 ?? "").toLowerCase().replace(/\W+/g, "")}|${a?.pincode ?? ""}`;

/** Record that `email` was referred by `code`. Silently ignores self-referrals, repeat customers and duplicates. */
export async function registerReferral(d: Db, input: { code: string; email: string; phone?: string | null; address?: any }) {
  const s = (await getAllSettings(d)).referral;
  if (!s.enabled || !input.code?.trim()) return { registered: false as const, reason: "disabled_or_empty" };
  const referrer = (await d.query("SELECT id, email, phone FROM users WHERE referral_code = $1 AND status = 'active'", [input.code.trim().toUpperCase()])).rows[0];
  if (!referrer) return { registered: false as const, reason: "unknown_code" };
  const email = norm(input.email);
  if (norm(referrer.email) === email) return { registered: false as const, reason: "self_referral" };
  if (referrer.phone && input.phone && referrer.phone.replace(/\D/g, "").slice(-10) === input.phone.replace(/\D/g, "").slice(-10)) return { registered: false as const, reason: "self_referral" };
  const prior = (await d.query("SELECT 1 FROM orders WHERE lower(email) = $1 AND status IN ('confirmed','completed') LIMIT 1", [email])).rows.length;
  if (prior) return { registered: false as const, reason: "not_new_customer" };
  if (input.address) {
    const ref = (await d.query("SELECT line1, pincode FROM addresses WHERE user_id = $1", [referrer.id])).rows;
    if (ref.some((a: any) => addrKey(a) === addrKey(input.address))) return { registered: false as const, reason: "self_referral" };
  }
  const r = await d.query(
    `INSERT INTO referrals(referrer_user_id, referee_email_lower, code) VALUES ($1,$2,$3) ON CONFLICT (referee_email_lower) DO NOTHING RETURNING id`,
    [referrer.id, email, input.code.trim().toUpperCase()],
  );
  return r.rows[0] ? { registered: true as const, id: r.rows[0].id as string } : { registered: false as const, reason: "duplicate" };
}

/** After the milestone on a qualifying order, reward both sides once. */
export async function qualifyReferral(d: Db, orderId: string) {
  const s = (await getAllSettings(d)).referral;
  if (!s.enabled) return { rewarded: false };
  const o = (await d.query("SELECT id, user_id, email, status, payment_status, total_paise FROM orders WHERE id = $1", [orderId])).rows[0];
  if (!o || !["confirmed", "completed"].includes(o.status) || o.payment_status !== "paid") return { rewarded: false };
  const ref = (await d.query("SELECT * FROM referrals WHERE referee_email_lower = $1 AND status = 'pending' FOR UPDATE", [norm(o.email)])).rows[0];
  if (!ref) return { rewarded: false };
  if (o.user_id && o.user_id === ref.referrer_user_id) {
    await d.query("UPDATE referrals SET status = 'rejected', reject_reason = 'self_referral' WHERE id = $1", [ref.id]);
    return { rewarded: false };
  }
  if ((await eligibleSpend(d, orderId)) < s.min_order_paise) return { rewarded: false };
  await d.query("UPDATE referrals SET status = 'rewarded', qualifying_order_id = $2, referee_user_id = $3 WHERE id = $1", [ref.id, orderId, o.user_id]);
  await post(d, ref.referrer_user_id, "referral_reward", s.referrer_points, `ref:${ref.id}:referrer`, orderId, "Referral reward");
  if (o.user_id) await post(d, o.user_id, "referral_reward", s.referee_points, `ref:${ref.id}:referee`, orderId, "Welcome reward");
  return { rewarded: true };
}

import type { Db } from "@/lib/db";
import { reverseRedemption } from "./loyalty";

/**
 * Undo everything an order consumed besides stock: coupon redemption, loyalty points, sample credits.
 * Called when an unpaid order expires or is cancelled, and when a paid order is cancelled before shipping. Idempotent.
 */
export async function reverseOrderBenefits(d: Db, orderId: string) {
  const red = await d.query("UPDATE coupon_redemptions SET reversed_at = now() WHERE order_id = $1 AND reversed_at IS NULL RETURNING coupon_id", [orderId]);
  for (const r of red.rows) await d.query("UPDATE coupons SET used_count = GREATEST(used_count - 1, 0) WHERE id = $1", [r.coupon_id]);
  await reverseRedemption(d, orderId);
  await d.query(
    `UPDATE sample_credits SET status = CASE WHEN expires_at IS NOT NULL AND expires_at < now() THEN 'expired' ELSE 'available' END, redeemed_order_id = NULL
      WHERE redeemed_order_id = $1 AND status = 'redeemed'`,
    [orderId],
  );
}

export async function logOrderEvent(d: Db, orderId: string, kind: string, detail: Record<string, unknown> = {}, actorId: string | null = null) {
  await d.query("INSERT INTO order_events(order_id, kind, detail, actor_id) VALUES ($1,$2,$3,$4)", [orderId, kind, JSON.stringify(detail), actorId]);
}

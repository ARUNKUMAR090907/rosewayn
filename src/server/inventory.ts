import { db, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { AppError, badRequest, conflict, notFound } from "@/lib/errors";
import { queueBackInStock } from "./notifications";

export type MovementKind = "receipt" | "adjustment" | "reserve" | "release" | "commit" | "cancel_restock" | "return_restock" | "sample_issue";

/**
 * Apply a stock delta to ONE variant and write the ledger row in the same transaction.
 * The caller must already be inside a transaction. Row is locked by the UPDATE; the table CHECKs
 * (on_hand >= 0, reserved >= 0, reserved <= on_hand) make overselling impossible even if app code is wrong.
 * Returns { applied:false } when `idempotencyKey` was already used (safe replays).
 */
export async function recordMovement(
  d: Db,
  m: { variantId: string; kind: MovementKind; deltaOnHand?: number; deltaReserved?: number; reason?: string; refType?: string; refId?: string; idempotencyKey?: string; actorId?: string | null },
): Promise<{ applied: boolean; onHand?: number; reserved?: number }> {
  const dOn = m.deltaOnHand ?? 0, dRes = m.deltaReserved ?? 0;
  if (m.idempotencyKey) {
    const seen = await d.query("SELECT 1 FROM inventory_movements WHERE idempotency_key = $1", [m.idempotencyKey]);
    if (seen.rows.length) return { applied: false };
  }
  let after;
  try {
    after = await d.query<{ on_hand: number; reserved: number; before_available: number }>(
      `WITH prev AS (SELECT id, on_hand - reserved AS avail FROM variants WHERE id = $1 FOR UPDATE)
       UPDATE variants v SET on_hand = v.on_hand + $2, reserved = v.reserved + $3, updated_at = now()
         FROM prev WHERE v.id = prev.id RETURNING v.on_hand, v.reserved, prev.avail AS before_available`,
      [m.variantId, dOn, dRes],
    );
  } catch (e: any) {
    if (e?.code === "23514") throw conflict("Not enough available stock for that change.", "insufficient_stock");
    throw e;
  }
  const row = after.rows[0];
  if (!row) throw notFound("Variant not found.");
  await d.query(
    `INSERT INTO inventory_movements(variant_id, kind, delta_on_hand, delta_reserved, on_hand_after, reserved_after, reason, ref_type, ref_id, idempotency_key, actor_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [m.variantId, m.kind, dOn, dRes, row.on_hand, row.reserved, m.reason ?? null, m.refType ?? null, m.refId ?? null, m.idempotencyKey ?? null, m.actorId ?? null],
  );
  const availAfter = row.on_hand - row.reserved;
  if (row.before_available <= 0 && availAfter > 0) await queueBackInStock(d, m.variantId);
  return { applied: true, onHand: row.on_hand, reserved: row.reserved };
}

/** Admin stock correction / goods received. `delta` may be negative (e.g. damaged stock). */
export async function adjustStock(d: Db, actor: Actor, variantId: string, delta: number, reason: string) {
  if (!Number.isInteger(delta) || delta === 0) throw badRequest("Enter a non-zero whole number.");
  if (!reason?.trim()) throw badRequest("A reason is required for stock changes.");
  const r = await recordMovement(d, { variantId, kind: delta > 0 ? "receipt" : "adjustment", deltaOnHand: delta, reason: reason.trim(), actorId: actor.id });
  await audit(d, actor, "inventory.adjust", { type: "variant", id: variantId }, { delta, reason });
  return r;
}

export type ReserveItem = { variantId: string; qty: number };

/** Lock variant rows in id order (prevents deadlocks between concurrent checkouts) and return them. */
export async function lockVariants(d: Db, ids: string[]) {
  const uniq = [...new Set(ids)].sort();
  const r = await d.query(
    `SELECT v.*, p.status AS product_status, p.manual_unavailable AS product_manual_unavailable, p.name AS product_name, p.is_sample
       FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[]) ORDER BY v.id FOR UPDATE OF v`,
    [uniq],
  );
  return r.rows;
}

/** Reserve stock for an order. Throws a 409 `insufficient_stock` naming the offending lines if any cannot be satisfied. */
export async function reserveForOrder(d: Db, orderId: string, items: ReserveItem[], expiresAt: Date) {
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.variantId, (merged.get(i.variantId) ?? 0) + i.qty);
  const locked = await lockVariants(d, [...merged.keys()]);
  const byId = new Map(locked.map((v: any) => [v.id, v]));
  const problems: { variantId: string; name: string; requested: number; available: number }[] = [];
  for (const [id, qty] of merged) {
    const v: any = byId.get(id);
    const purchasable = v && v.is_active && !v.manual_unavailable && v.product_status === "active" && !v.product_manual_unavailable;
    const available = purchasable ? Math.max(v.on_hand - v.reserved, 0) : 0;
    if (!v || available < qty) problems.push({ variantId: id, name: v ? `${v.product_name} — ${v.name}` : "Unknown item", requested: qty, available });
  }
  if (problems.length) throw new AppError("insufficient_stock", "Some items are no longer available in the quantity requested.", 409, problems);
  for (const [id, qty] of merged) {
    const res = await d.query("INSERT INTO reservations(order_id, variant_id, qty, expires_at) VALUES ($1,$2,$3,$4) RETURNING id", [orderId, id, qty, expiresAt]);
    await recordMovement(d, { variantId: id, kind: "reserve", deltaReserved: qty, refType: "order", refId: orderId, idempotencyKey: `reserve:${res.rows[0].id}`, reason: "Checkout reservation" });
  }
}

/** Turn an order's active reservations into permanent stock deductions. Idempotent per reservation. */
export async function commitReservations(d: Db, orderId: string): Promise<number> {
  const rs = (await d.query("SELECT id, variant_id, qty FROM reservations WHERE order_id = $1 AND status = 'active' ORDER BY variant_id FOR UPDATE", [orderId])).rows;
  for (const r of rs) {
    await recordMovement(d, { variantId: r.variant_id, kind: "commit", deltaOnHand: -r.qty, deltaReserved: -r.qty, refType: "order", refId: orderId, idempotencyKey: `commit:${r.id}`, reason: "Payment verified" });
    await d.query("UPDATE reservations SET status = 'committed', closed_at = now() WHERE id = $1", [r.id]);
  }
  return rs.length;
}

/** Return reserved-but-uncommitted stock to the shelf. Idempotent. */
export async function releaseReservations(d: Db, orderId: string, why: "released" | "expired"): Promise<number> {
  const rs = (await d.query("SELECT id, variant_id, qty FROM reservations WHERE order_id = $1 AND status = 'active' ORDER BY variant_id FOR UPDATE", [orderId])).rows;
  for (const r of rs) {
    await recordMovement(d, { variantId: r.variant_id, kind: "release", deltaReserved: -r.qty, refType: "order", refId: orderId, idempotencyKey: `release:${r.id}`, reason: why === "expired" ? "Reservation expired" : "Reservation released" });
    await d.query("UPDATE reservations SET status = $2, closed_at = now() WHERE id = $1", [r.id, why]);
  }
  return rs.length;
}

/** Push the reservation expiry out (used while a submitted payment awaits manual verification). */
export async function extendReservations(d: Db, orderId: string, until: Date) {
  await d.query("UPDATE reservations SET expires_at = GREATEST(expires_at, $2) WHERE order_id = $1 AND status = 'active'", [orderId, until]);
}

/** Put committed units back on the shelf after a cancellation or restockable return. */
export async function restock(d: Db, orderId: string, lines: { variantId: string; qty: number; key: string }[], kind: "cancel_restock" | "return_restock", actorId?: string | null) {
  for (const l of lines) {
    await recordMovement(d, { variantId: l.variantId, kind, deltaOnHand: l.qty, refType: "order", refId: orderId, idempotencyKey: l.key, reason: kind === "cancel_restock" ? "Order cancelled" : "Return restocked", actorId });
  }
}

export async function lowStock(d: Db = db) {
  return (
    await d.query(
      `SELECT v.id, v.sku, v.name AS variant_name, p.id AS product_id, p.name AS product_name, v.on_hand, v.reserved, (v.on_hand - v.reserved) AS available, v.low_stock_threshold
         FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.is_active AND p.status = 'active' AND NOT p.is_sample AND (v.on_hand - v.reserved) <= v.low_stock_threshold
        ORDER BY (v.on_hand - v.reserved), p.name LIMIT 200`,
    )
  ).rows;
}

export async function inventoryOverview(d: Db = db) {
  return (
    await d.query(
      `SELECT v.id, v.sku, v.name AS variant_name, p.id AS product_id, p.name AS product_name, p.status, v.on_hand, v.reserved, (v.on_hand - v.reserved) AS available, v.low_stock_threshold, v.batch_no, v.expiry_date
         FROM variants v JOIN products p ON p.id = v.product_id ORDER BY p.name, v.position, v.name LIMIT 2000`,
    )
  ).rows;
}

export async function movementHistory(variantId: string, d: Db = db, limit = 100) {
  return (await d.query("SELECT * FROM inventory_movements WHERE variant_id = $1 ORDER BY id DESC LIMIT $2", [variantId, limit])).rows;
}

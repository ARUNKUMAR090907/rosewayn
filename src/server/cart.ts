import { db, withTx, one, type Db } from "@/lib/db";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { AppError, badRequest, notFound } from "@/lib/errors";
import { COOKIE_CART, cookieHeader, parseCookies } from "@/lib/session";
import { getSetting } from "./settings";
import { isPurchasable } from "./catalog";
import { priceCart, type Quote } from "./pricing";

/**
 * The cart lives in the database. The browser only holds an opaque random cart token (HttpOnly cookie) — never prices,
 * product data or totals — so the browser cannot be the source of truth for anything payable.
 */
export type CartRef = { id: string; userId: string | null; couponCode: string | null; setCookie?: string };

const CART_COOKIE_AGE = 60 * 86400;

export async function resolveCart(req: Request, userId: string | null, opts: { create: boolean }): Promise<CartRef | null> {
  const token = parseCookies(req.headers.get("cookie"))[COOKIE_CART];
  if (userId) {
    let cart = await one(db, "SELECT * FROM carts WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1", [userId]);
    if (token) {
      const guest = await one(db, "SELECT * FROM carts WHERE token_hash = $1 AND user_id IS NULL", [sha256Hex(token)]);
      if (guest) cart = await withTx((tx) => mergeCarts(tx, guest.id, cart?.id ?? null, userId));
    }
    if (!cart && opts.create) cart = (await db.query("INSERT INTO carts(user_id) VALUES ($1) RETURNING *", [userId])).rows[0];
    return cart ? { id: cart.id, userId, couponCode: cart.coupon_code, setCookie: token ? cookieHeader(COOKIE_CART, "", 0) : undefined } : null;
  }
  if (token) {
    const c = await one(db, "SELECT * FROM carts WHERE token_hash = $1 AND user_id IS NULL", [sha256Hex(token)]);
    if (c) return { id: c.id, userId: null, couponCode: c.coupon_code };
  }
  if (!opts.create) return null;
  const fresh = randomToken(24);
  const c = (await db.query("INSERT INTO carts(token_hash) VALUES ($1) RETURNING *", [sha256Hex(fresh)])).rows[0];
  return { id: c.id, userId: null, couponCode: null, setCookie: cookieHeader(COOKIE_CART, fresh, CART_COOKIE_AGE) };
}

async function mergeCarts(tx: Db, guestId: string, userCartId: string | null, userId: string) {
  let target = userCartId;
  if (!target) {
    await tx.query("UPDATE carts SET user_id = $2, token_hash = NULL, updated_at = now() WHERE id = $1", [guestId, userId]);
    return (await tx.query("SELECT * FROM carts WHERE id = $1", [guestId])).rows[0];
  }
  const items = (await tx.query("SELECT variant_id, qty, bundle_id FROM cart_items WHERE cart_id = $1", [guestId])).rows;
  for (const i of items) {
    await tx.query(
      `INSERT INTO cart_items(cart_id, variant_id, qty, bundle_id) VALUES ($1,$2,$3,$4)
       ON CONFLICT DO NOTHING`, [target, i.variant_id, i.qty, i.bundle_id]);
  }
  await tx.query("DELETE FROM carts WHERE id = $1", [guestId]);
  return (await tx.query("SELECT * FROM carts WHERE id = $1", [target])).rows[0];
}

export async function cartLines(cartId: string, d: Db = db) {
  return (await d.query("SELECT variant_id AS \"variantId\", qty, bundle_id AS \"bundleId\" FROM cart_items WHERE cart_id = $1 ORDER BY created_at", [cartId])).rows as { variantId: string; qty: number; bundleId: string | null }[];
}

export async function addToCart(cartId: string, variantId: string, qty: number, bundleId: string | null = null) {
  if (!Number.isInteger(qty) || qty < 1) throw badRequest("Choose a quantity of at least 1.");
  const max = (await getSetting("inventory")).max_qty_per_line;
  const v = await one(db, `SELECT v.*, p.status AS ps, p.manual_unavailable AS pmu, p.name AS pname FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [variantId]);
  if (!v) throw notFound("That product could not be found.");
  if (!isPurchasable({ status: v.ps, manual_unavailable: v.pmu }, v)) throw new AppError("sold_out", `${v.pname} is sold out right now.`, 409);
  const available = v.on_hand - v.reserved;
  await withTx(async (tx) => {
    const ex = await one(tx, `SELECT id, qty FROM cart_items WHERE cart_id = $1 AND variant_id = $2 AND bundle_id IS NOT DISTINCT FROM $3 FOR UPDATE`, [cartId, variantId, bundleId]);
    const next = Math.min((ex?.qty ?? 0) + qty, max, available);
    if (next < 1) throw new AppError("sold_out", "That item is sold out.", 409);
    if (ex) await tx.query("UPDATE cart_items SET qty = $2 WHERE id = $1", [ex.id, next]);
    else await tx.query("INSERT INTO cart_items(cart_id, variant_id, qty, bundle_id) VALUES ($1,$2,$3,$4)", [cartId, variantId, next, bundleId]);
    await tx.query("UPDATE carts SET updated_at = now() WHERE id = $1", [cartId]);
  });
}

export async function setCartQty(cartId: string, variantId: string, qty: number, bundleId: string | null = null) {
  if (!Number.isInteger(qty) || qty < 0) throw badRequest("Invalid quantity.");
  if (qty === 0) return removeFromCart(cartId, variantId, bundleId);
  const max = (await getSetting("inventory")).max_qty_per_line;
  await db.query(`UPDATE cart_items SET qty = $4 WHERE cart_id = $1 AND variant_id = $2 AND bundle_id IS NOT DISTINCT FROM $3`, [cartId, variantId, bundleId, Math.min(qty, max)]);
  await db.query("UPDATE carts SET updated_at = now() WHERE id = $1", [cartId]);
}
export async function removeFromCart(cartId: string, variantId: string, bundleId: string | null = null) {
  await db.query(`DELETE FROM cart_items WHERE cart_id = $1 AND variant_id = $2 AND bundle_id IS NOT DISTINCT FROM $3`, [cartId, variantId, bundleId]);
  await db.query("UPDATE carts SET updated_at = now() WHERE id = $1", [cartId]);
}
export async function clearCart(cartId: string, d: Db = db) {
  await d.query("DELETE FROM cart_items WHERE cart_id = $1", [cartId]);
  await d.query("UPDATE carts SET coupon_code = NULL, updated_at = now() WHERE id = $1", [cartId]);
}
export async function setCartCoupon(cartId: string, code: string | null) {
  await db.query("UPDATE carts SET coupon_code = $2, updated_at = now() WHERE id = $1", [cartId, code?.trim() || null]);
}

/** Everything the cart page needs, priced by the server from the database. */
export async function cartView(cart: CartRef | null, opts: { pincode?: string | null; email?: string | null; redeemPoints?: number }) {
  const empty = { items: [] as any[], quote: null as Quote | null, count: 0 };
  if (!cart) return empty;
  const lines = await cartLines(cart.id);
  if (!lines.length) return empty;
  const quote = await priceCart(db, { lines, couponCode: cart.couponCode, pincode: opts.pincode ?? null, userId: cart.userId, email: opts.email ?? null, redeemPoints: opts.redeemPoints });
  const missing = lines.filter((l) => !quote.lines.some((q) => q.variantId === l.variantId && q.bundleId === l.bundleId));
  const slugs = (await db.query(`SELECT v.id, p.slug FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[])`, [lines.map((l) => l.variantId)])).rows;
  const slugBy = new Map(slugs.map((s: any) => [s.id, s.slug]));
  const names = missing.length
    ? (await db.query(`SELECT v.id, p.name AS pname, v.name FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[])`, [missing.map((m) => m.variantId)])).rows
    : [];
  return {
    items: [
      ...quote.lines.map((l) => ({ ...l, slug: slugBy.get(l.variantId), unavailable: false })),
      ...missing.map((m) => ({ variantId: m.variantId, bundleId: m.bundleId, qty: m.qty, productName: names.find((n: any) => n.id === m.variantId)?.pname ?? "Item", variantName: names.find((n: any) => n.id === m.variantId)?.name ?? "", slug: slugBy.get(m.variantId), unavailable: true })),
    ],
    quote,
    count: lines.reduce((a, l) => a + l.qty, 0),
  };
}

export async function cartCount(cartId: string | null | undefined): Promise<number> {
  if (!cartId) return 0;
  return (await db.query("SELECT COALESCE(sum(qty),0)::int AS n FROM cart_items WHERE cart_id = $1", [cartId])).rows[0].n;
}

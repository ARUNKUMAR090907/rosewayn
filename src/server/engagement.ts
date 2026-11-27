import { db, one, withTx, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { getAllSettings } from "./settings";
import { bestsellers, listProducts } from "./catalog";
import { recordConsent, CONSENT_PURPOSES, type ConsentPurpose, currentConsent } from "./notifications";

// ── Reviews (verified purchase only, moderated) ────────────
export async function createReview(userId: string, input: { orderItemId: string; rating: number; title?: string; body?: string }) {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) throw badRequest("Choose a rating from 1 to 5.");
  const title = (input.title ?? "").trim().slice(0, 120), body = (input.body ?? "").trim().slice(0, 3000);
  if (body.length < 10) throw badRequest("Please write at least a sentence about your experience.");
  await rateLimit(`review:${userId}`, 10, 86400);
  const it = await one(db, `SELECT i.id, i.product_id, o.user_id, o.payment_status, o.fulfillment_status FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = $1`, [input.orderItemId]);
  if (!it || it.user_id !== userId) throw notFound("We couldn't find that purchase.");
  if (!["paid", "partially_refunded"].includes(it.payment_status) || it.fulfillment_status !== "delivered") throw forbidden("You can review a product once your order has been delivered.");
  try {
    const r = await db.query("INSERT INTO reviews(product_id, user_id, order_item_id, rating, title, body) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [it.product_id, userId, it.id, input.rating, title || null, body]);
    return { id: r.rows[0].id as string, status: "pending" as const };
  } catch (e: any) {
    if (e?.code === "23505") throw conflict("You've already reviewed this purchase.", "already_reviewed");
    throw e;
  }
}
export async function reviewsForProduct(productId: string, d: Db = db, limit = 30) {
  return (await d.query(
    `SELECT r.id, r.rating, r.title, r.body, r.created_at, COALESCE(split_part(u.name,' ',1), 'Verified buyer') AS author
       FROM reviews r JOIN users u ON u.id = r.user_id WHERE r.product_id = $1 AND r.status = 'approved' ORDER BY r.created_at DESC LIMIT $2`, [productId, limit])).rows;
}
export async function reviewableItems(userId: string) {
  return (await db.query(
    `SELECT i.id AS order_item_id, i.product_name, i.variant_name, o.number
       FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE o.user_id = $1 AND o.payment_status IN ('paid','partially_refunded') AND o.fulfillment_status = 'delivered' AND NOT i.is_sample
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_item_id = i.id) ORDER BY o.created_at DESC LIMIT 50`, [userId])).rows;
}
export async function reportReview(reviewId: string, userId: string | null, ip: string, reason: string) {
  const text = reason.trim().slice(0, 500);
  if (text.length < 3) throw badRequest("Tell us briefly what's wrong with this review.");
  await rateLimit(`review_report:${userId ?? ip}`, 10, 86400);
  if (!(await one(db, "SELECT 1 FROM reviews WHERE id = $1 AND status = 'approved'", [reviewId]))) throw notFound("Review not found.");
  await db.query("INSERT INTO review_reports(review_id, reporter_user_id, reason) VALUES ($1,$2,$3)", [reviewId, userId, text]);
}
export async function moderateReview(d: Db, actor: Actor, id: string, status: "approved" | "rejected") {
  const r = await d.query("UPDATE reviews SET status = $2, moderated_by = $3, moderated_at = now() WHERE id = $1 RETURNING id", [id, status, actor.id]);
  if (!r.rowCount) throw notFound("Review not found.");
  await audit(d, actor, `review.${status}`, { type: "review", id });
}
export async function moderationQueue(d: Db = db) {
  return {
    pending: (await d.query(`SELECT r.*, p.name AS product_name, u.email FROM reviews r JOIN products p ON p.id = r.product_id JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.created_at LIMIT 100`)).rows,
    reported: (await d.query(`SELECT r.id, r.rating, r.title, r.body, p.name AS product_name, count(rr.id)::int AS reports, max(rr.reason) AS last_reason FROM reviews r JOIN review_reports rr ON rr.review_id = r.id JOIN products p ON p.id = r.product_id WHERE r.status = 'approved' GROUP BY r.id, p.name ORDER BY reports DESC LIMIT 100`)).rows,
  };
}

// ── Wishlist / saved routines / reminders / preferences ────
export async function toggleWishlist(userId: string, productId: string) {
  if (!(await one(db, "SELECT 1 FROM products WHERE id = $1 AND status = 'active'", [productId]))) throw notFound("Product not found.");
  const del = await db.query("DELETE FROM wishlist_items WHERE user_id = $1 AND product_id = $2", [userId, productId]);
  if (del.rowCount) return { saved: false };
  await db.query("INSERT INTO wishlist_items(user_id, product_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [userId, productId]);
  return { saved: true };
}
export async function wishlistProducts(userId: string) {
  const ids = (await db.query("SELECT product_id FROM wishlist_items WHERE user_id = $1 ORDER BY created_at DESC", [userId])).rows.map((r: any) => r.product_id);
  if (!ids.length) return [];
  const all = (await listProducts({ pageSize: 60 })).items;
  const byId = new Map(all.map((i: any) => [i.id, i]));
  const defaults = (await db.query(`SELECT DISTINCT ON (v.product_id) v.product_id, v.id AS variant_id FROM variants v WHERE v.product_id = ANY($1::uuid[]) AND v.is_active AND v.on_hand - v.reserved > 0 AND NOT v.manual_unavailable ORDER BY v.product_id, v.position`, [ids])).rows;
  const dv = new Map(defaults.map((r: any) => [r.product_id, r.variant_id]));
  // Items no longer sold stay visible as unavailable rather than vanishing.
  const gone = (await db.query("SELECT id, name, slug FROM products WHERE id = ANY($1::uuid[])", [ids])).rows;
  return ids.map((id: string) => {
    const live: any = byId.get(id);
    const g = gone.find((x: any) => x.id === id);
    return live ? { ...live, default_variant_id: dv.get(id) ?? null } : { id, name: g?.name ?? "Item", slug: g?.slug, unavailable: true, default_variant_id: null };
  });
}
export async function saveRoutine(userId: string, name: string, variantIds: string[]) {
  const n = name.trim().slice(0, 80);
  if (!n) throw badRequest("Give your routine a name.");
  if (!variantIds.length || variantIds.length > 15) throw badRequest("A routine needs between 1 and 15 products.");
  const count = (await db.query("SELECT count(*)::int AS c FROM saved_routines WHERE user_id = $1", [userId])).rows[0].c;
  if (count >= 20) throw conflict("You can save up to 20 routines.", "limit");
  const ok = (await db.query("SELECT count(*)::int AS c FROM variants WHERE id = ANY($1::uuid[])", [variantIds])).rows[0].c;
  if (ok !== new Set(variantIds).size) throw badRequest("Some products in this routine no longer exist.");
  const r = await db.query("INSERT INTO saved_routines(user_id, name, variant_ids) VALUES ($1,$2,$3) RETURNING id", [userId, n, [...new Set(variantIds)]]);
  return { id: r.rows[0].id as string };
}
export async function listSavedRoutines(userId: string) {
  const rows = (await db.query("SELECT * FROM saved_routines WHERE user_id = $1 ORDER BY created_at DESC", [userId])).rows;
  const all = [...new Set(rows.flatMap((r: any) => r.variant_ids))];
  const vs = all.length ? (await db.query(`SELECT v.id, v.name, v.price_paise, v.on_hand - v.reserved AS available, p.name AS product_name, p.slug, (p.status = 'active' AND v.is_active AND NOT v.manual_unavailable AND NOT p.manual_unavailable) AS sellable FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1::uuid[])`, [all])).rows : [];
  const by = new Map(vs.map((v: any) => [v.id, v]));
  return rows.map((r: any) => ({ id: r.id, name: r.name, created_at: r.created_at, items: r.variant_ids.map((id: string) => by.get(id)).filter(Boolean) }));
}
export async function deleteSavedRoutine(userId: string, id: string) { await db.query("DELETE FROM saved_routines WHERE id = $1 AND user_id = $2", [id, userId]); }
export async function renameSavedRoutine(userId: string, id: string, name: string) {
  if (!name.trim()) throw badRequest("Give your routine a name.");
  await db.query("UPDATE saved_routines SET name = $3 WHERE id = $1 AND user_id = $2", [id, userId, name.trim().slice(0, 80)]);
}

export async function setReminder(userId: string, email: string, variantId: string, intervalDays: number, ip?: string | null) {
  if (!Number.isInteger(intervalDays) || intervalDays < 14 || intervalDays > 365) throw badRequest("Choose a reminder interval between 14 and 365 days.");
  if (!(await one(db, "SELECT 1 FROM variants WHERE id = $1", [variantId]))) throw notFound("Product not found.");
  await withTx(async (tx) => {
    await recordConsent(tx, { userId, subject: email, purpose: "replenishment", status: "granted", source: "beauty_shelf", ip });
    await tx.query(
      `INSERT INTO replenishment_reminders(user_id, variant_id, interval_days, next_due_at) VALUES ($1,$2,$3, now() + make_interval(days => $3))
       ON CONFLICT (user_id, variant_id) DO UPDATE SET interval_days = EXCLUDED.interval_days, next_due_at = EXCLUDED.next_due_at, is_active = true`, [userId, variantId, intervalDays]);
  });
}
export async function removeReminder(userId: string, variantId: string) { await db.query("DELETE FROM replenishment_reminders WHERE user_id = $1 AND variant_id = $2", [userId, variantId]); }
export async function listReminders(userId: string) {
  return (await db.query(`SELECT r.variant_id, r.interval_days, r.next_due_at, p.name AS product_name, v.name AS variant_name FROM replenishment_reminders r JOIN variants v ON v.id = r.variant_id JOIN products p ON p.id = v.product_id WHERE r.user_id = $1 AND r.is_active ORDER BY r.next_due_at`, [userId])).rows;
}

export async function getPreferences(userId: string, email: string) {
  const consent: Record<string, boolean> = {};
  for (const p of CONSENT_PURPOSES) consent[p] = (await currentConsent(db, email, "email", p)) === "granted";
  const u = await one(db, "SELECT birth_month FROM users WHERE id = $1", [userId]);
  return { consent, birth_month: u?.birth_month ?? null };
}
export async function setPreferences(userId: string, email: string, prefs: { consent?: Partial<Record<ConsentPurpose, boolean>>; birth_month?: number | null }, ip?: string | null) {
  await withTx(async (tx) => {
    for (const [purpose, on] of Object.entries(prefs.consent ?? {})) {
      if (!(CONSENT_PURPOSES as string[]).includes(purpose)) continue;
      const cur = (await currentConsent(tx, email, "email", purpose as ConsentPurpose)) === "granted";
      if (cur !== !!on) await recordConsent(tx, { userId, subject: email, purpose: purpose as ConsentPurpose, status: on ? "granted" : "withdrawn", source: "account_preferences", ip });
    }
    if (prefs.birth_month !== undefined) {
      if (prefs.birth_month !== null && (!Number.isInteger(prefs.birth_month) || prefs.birth_month < 1 || prefs.birth_month > 12)) throw badRequest("Choose a month from 1 to 12.");
      await tx.query("UPDATE users SET birth_month = $2 WHERE id = $1", [userId, prefs.birth_month]);
    }
  });
}

// ── Routine finder ─────────────────────────────────────────
export type FinderAnswers = { skinType?: string; budgetPaise?: number; steps?: number; finish?: string };
const SLOT_TYPES: [string, string[]][] = [
  ["Cleanse", ["cleanser", "face wash", "cleansing balm"]],
  ["Treat", ["serum", "treatment", "essence"]],
  ["Moisturise", ["moisturiser", "moisturizer", "cream", "lotion"]],
  ["Protect", ["sunscreen", "spf"]],
  ["Colour", ["lipstick", "foundation", "tint", "blush"]],
  ["Finish", ["mascara", "eyeliner", "setting spray", "highlighter"]],
];

/** Recommend REAL, currently purchasable products. Reasons are plain statements about labelled attributes; no diagnosis, no outcome promises. */
export async function recommendRoutine(a: FinderAnswers) {
  const steps = Math.min(Math.max(a.steps ?? 3, 1), 6);
  const budget = a.budgetPaise && a.budgetPaise > 0 ? a.budgetPaise : null;
  const items = (await listProducts({ pageSize: 60, availability: "in_stock" })).items;
  const out: { slot: string; productId: string; slug: string; name: string; variantId: string; variantName: string; pricePaise: number; reasons: string[] }[] = [];
  const full = (await db.query(`SELECT p.id, p.skin_types, p.finishes, p.product_type FROM products p WHERE p.id = ANY($1::uuid[])`, [items.map((i: any) => i.id)])).rows;
  const meta = new Map(full.map((r: any) => [r.id, r]));
  const popular = new Map((await bestsellers(30)).map((p: any, i: number) => [p.id, 30 - i]));
  const picked = new Set<string>();
  for (const [slot, types] of SLOT_TYPES) {
    if (out.length >= steps) break;
    const cands = items.filter((i: any) => i.product_type && types.includes(String(i.product_type).toLowerCase()) && !picked.has(i.id));
    const scored = cands.map((c: any) => {
      const m: any = meta.get(c.id);
      let score = (popular.get(c.id) ?? 0) / 10;
      const reasons: string[] = [];
      if (a.skinType && m.skin_types?.includes(a.skinType)) { score += 5; reasons.push(`Labelled by the brand for ${a.skinType} skin`); }
      else if (a.skinType && m.skin_types?.length && !m.skin_types.includes(a.skinType)) score -= 4;
      if (a.finish && m.finishes?.includes(a.finish)) { score += 3; reasons.push(`${a.finish[0].toUpperCase()}${a.finish.slice(1)} finish, as you asked`); }
      return { c, score, reasons };
    }).sort((x, y) => y.score - x.score || x.c.min_price - y.c.min_price);
    const best = scored[0];
    if (!best) continue;
    const v = (await db.query("SELECT id, name, price_paise FROM variants WHERE product_id = $1 AND is_active AND on_hand - reserved > 0 AND NOT manual_unavailable ORDER BY position LIMIT 1", [best.c.id])).rows[0];
    if (!v) continue;
    const reasons = best.reasons.length ? best.reasons : [`Covers the “${slot.toLowerCase()}” step`];
    if (budget) reasons.push("In stock now");
    out.push({ slot, productId: best.c.id, slug: best.c.slug, name: best.c.name, variantId: v.id, variantName: v.name, pricePaise: v.price_paise, reasons });
    picked.add(best.c.id);
  }
  // Fit to budget by dropping the highest-priced optional steps (never the first).
  let total = out.reduce((s, x) => s + x.pricePaise, 0);
  const dropped: string[] = [];
  while (budget && total > budget && out.length > 1) {
    const idx = out.reduce((hi, x, i) => (x.pricePaise > out[hi].pricePaise && i > 0 ? i : hi), 1);
    dropped.push(out[idx].name); total -= out[idx].pricePaise; out.splice(idx, 1);
  }
  const note = out.length === 0
    ? "We don't have a matching set in stock right now. Browse the shop to see what's available."
    : budget && dropped.length ? `To stay within your budget we left out ${dropped.length} step${dropped.length > 1 ? "s" : ""}.` : null;
  return { items: out, totalPaise: total, note, disclaimer: "These are suggestions based on product labels and your preferences, not medical or dermatological advice. If you have a skin condition or allergy, check ingredients and consult a professional." };
}

// ── Build my kit ───────────────────────────────────────────
export async function listKits(d: Db = db) {
  const kits = (await d.query("SELECT * FROM bundles WHERE is_active AND kind = 'build_kit' AND (starts_at IS NULL OR starts_at <= now()) AND (ends_at IS NULL OR ends_at > now()) ORDER BY created_at")).rows;
  const out = [];
  for (const k of kits) {
    const prods = (await d.query(
      `SELECT p.id, p.slug, p.name, p.ingredients_text, v.id AS variant_id, v.name AS variant_name, v.price_paise, GREATEST(v.on_hand - v.reserved,0) AS available, (p.status='active' AND v.is_active AND NOT v.manual_unavailable AND NOT p.manual_unavailable) AS sellable
         FROM bundle_products bp JOIN products p ON p.id = bp.product_id JOIN variants v ON v.product_id = p.id AND v.is_active WHERE bp.bundle_id = $1 ORDER BY p.name, v.position`, [k.id])).rows;
    out.push({ id: k.id, slug: k.slug, name: k.name, description: k.description, minItems: k.min_items, maxItems: k.max_items, discountKind: k.discount_kind, discountValue: k.discount_value, options: prods.filter((p: any) => p.sellable && p.available > 0) });
  }
  return out;
}

// ── Samples ────────────────────────────────────────────────
export async function listSamples(d: Db = db) {
  const s = (await getAllSettings(d)).samples;
  if (!s.enabled) return { enabled: false as const, items: [] };
  const rows = (await d.query(
    `SELECT p.id, p.slug, p.name, p.sample_for_product_id, fp.name AS full_size_name, fp.slug AS full_size_slug, COALESCE(p.sample_credit_paise, $1) AS credit_paise,
            v.id AS variant_id, v.price_paise, v.on_hand - v.reserved AS available
       FROM products p JOIN variants v ON v.product_id = p.id AND v.is_active LEFT JOIN products fp ON fp.id = p.sample_for_product_id
      WHERE p.is_sample AND p.status = 'active' AND NOT p.manual_unavailable AND NOT v.manual_unavailable AND v.on_hand - v.reserved > 0 ORDER BY p.name`, [s.default_credit_paise])).rows;
  return { enabled: true as const, maxPerOrder: s.max_per_order, creditValidDays: s.credit_valid_days, items: rows };
}

/** On delivery of an order containing samples, issue the follow-up credit toward the matching full size. Idempotent (unique index). */
export async function issueSampleCredits(d: Db, orderId: string) {
  const s = (await getAllSettings(d)).samples;
  if (!s.enabled) return 0;
  const o = await one(d, "SELECT user_id, email FROM orders WHERE id = $1", [orderId]);
  if (!o) return 0;
  const rows = (await d.query(
    `SELECT DISTINCT p.id AS sample_id, p.sample_for_product_id AS full_id, COALESCE(p.sample_credit_paise, $2) AS credit
       FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = $1 AND i.is_sample AND p.sample_for_product_id IS NOT NULL`, [orderId, s.default_credit_paise])).rows;
  let n = 0;
  for (const r of rows) {
    if (!r.credit || r.credit <= 0) continue;
    const ins = await d.query(
      `INSERT INTO sample_credits(user_id, email_lower, order_id, sample_product_id, full_size_product_id, credit_paise, status, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,'available', now() + make_interval(days => $7)) ON CONFLICT (order_id, sample_product_id) DO NOTHING`,
      [o.user_id, o.email.toLowerCase(), orderId, r.sample_id, r.full_id, r.credit, s.credit_valid_days]);
    n += ins.rowCount;
  }
  return n;
}
export async function voidSampleCredits(d: Db, orderId: string) {
  await d.query("UPDATE sample_credits SET status = 'void' WHERE order_id = $1 AND status IN ('pending','available')", [orderId]);
}
export async function myCredits(userId: string) {
  return (await db.query(`SELECT c.id, c.credit_paise, c.status, c.expires_at, fp.name AS full_size_name, fp.slug FROM sample_credits c JOIN products fp ON fp.id = c.full_size_product_id WHERE c.user_id = $1 AND c.status IN ('available','redeemed','expired') ORDER BY c.created_at DESC`, [userId])).rows;
}
void unprocessable;

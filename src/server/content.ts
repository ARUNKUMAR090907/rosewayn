import { z } from "zod";
import { db, one, type Db } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict, notFound } from "@/lib/errors";
import { getAllSettings } from "./settings";
import { bestsellers, listCategories, newArrivals, uniqueSlug } from "./catalog";

export const mediaUrl = (id?: string | null, w?: number) => (id ? `/api/media/${id}${w ? `?w=${w}` : ""}` : null);

/** Everything the homepage renders. Only real, active, purchasable data; empty sections are simply omitted by the page. */
export async function getHome(d: Db = db) {
  const s = await getAllSettings(d);
  const [sections, categories, routines, arrivals, best, looks, testimonials, guides, nav] = await Promise.all([
    d.query("SELECT * FROM home_sections WHERE is_active ORDER BY position, id"),
    listCategories(d, { onlyActive: true }),
    d.query(`SELECT r.id, r.slug, r.name, r.description, r.complexity,
              COALESCE((SELECT json_agg(json_build_object('label', rs.label, 'name', p.name, 'slug', p.slug) ORDER BY rs.step_order) FROM routine_steps rs JOIN products p ON p.id = rs.product_id AND p.status = 'active' WHERE rs.routine_id = r.id), '[]') AS steps
             FROM routines r WHERE r.is_active ORDER BY r.position LIMIT 6`),
    newArrivals(8, d),
    bestsellers(8, d),
    d.query("SELECT * FROM looks WHERE is_active ORDER BY position LIMIT 4"),
    d.query("SELECT quote, author, source FROM testimonials WHERE approved ORDER BY created_at DESC LIMIT 6"),
    d.query("SELECT slug, name, summary FROM ingredient_guides WHERE is_published ORDER BY name LIMIT 6"),
    d.query("SELECT label, href FROM nav_items WHERE is_active ORDER BY position, label"),
  ]);
  const looksFull = [];
  for (const l of looks.rows) looksFull.push({ ...l, image: mediaUrl(l.media_id, 1200), items: await lookItems(l.id, d) });
  const heroVideo = s.hero.video_media_id ? await one(d, "SELECT id, mime, is_placeholder FROM media WHERE id = $1 AND deleted_at IS NULL", [s.hero.video_media_id]) : null;
  const heroPoster = s.hero.poster_media_id ? await one(d, "SELECT id, alt_text, width, height, focal_x, focal_y, is_placeholder FROM media WHERE id = $1 AND deleted_at IS NULL", [s.hero.poster_media_id]) : null;
  return {
    brand: s.brand, announcement: s.announcement, contact: s.contact,
    hero: { ...s.hero, video: heroVideo ? { src: mediaUrl(heroVideo.id), mime: heroVideo.mime, isPlaceholder: heroVideo.is_placeholder } : null, poster: heroPoster ? { src: mediaUrl(heroPoster.id, 1600), alt: heroPoster.alt_text, w: heroPoster.width, h: heroPoster.height, fx: heroPoster.focal_x, fy: heroPoster.focal_y, isPlaceholder: heroPoster.is_placeholder } : null },
    sections: sections.rows, categories: categories.filter((c: any) => c.product_count > 0), routines: routines.rows,
    newArrivals: arrivals, bestsellers: best, looks: looksFull, testimonials: testimonials.rows, ingredientGuides: guides.rows, nav: nav.rows,
  };
}

export async function lookItems(lookId: string, d: Db = db) {
  return (await d.query(
    `SELECT li.note, p.id AS product_id, p.slug, p.name, v.id AS variant_id, v.name AS variant_name, v.price_paise, v.shade_hex,
            (p.status='active' AND v.is_active AND NOT v.manual_unavailable AND NOT p.manual_unavailable AND v.on_hand - v.reserved > 0) AS purchasable
       FROM look_items li JOIN products p ON p.id = li.product_id AND p.status = 'active'
       LEFT JOIN LATERAL (SELECT * FROM variants v0 WHERE v0.product_id = p.id AND v0.is_active AND (li.variant_id IS NULL OR v0.id = li.variant_id) ORDER BY (v0.on_hand - v0.reserved > 0) DESC, v0.position LIMIT 1) v ON true
      WHERE li.look_id = $1 ORDER BY li.position`, [lookId])).rows;
}

export async function getPage(slug: string, d: Db = db) {
  return one(d, "SELECT slug, title, body, is_placeholder, updated_at FROM pages WHERE slug = $1 AND is_published", [slug]);
}
export const PAGE_SLUGS = ["about", "contact", "faq", "shipping", "returns", "privacy", "terms"] as const;

// ── Admin CRUD (explicit column allowlists; zod-validated) ──
const optText = (n: number) => z.string().max(n).nullable().optional();
export const SectionInput = z.object({
  kind: z.enum(["hero", "categories", "routines", "new_arrivals", "bestsellers", "shop_the_look", "ingredients", "brand_story", "testimonials", "banner"]),
  title: optText(120), subtitle: optText(300), config: z.record(z.string(), z.any()).default({}), position: z.number().int().default(0), is_active: z.boolean().default(true),
});
export const NavInput = z.object({ label: z.string().min(1).max(40), href: z.string().max(200).refine((h) => h.startsWith("/") && !h.startsWith("//"), "Links must be site paths like /shop"), position: z.number().int().default(0), is_active: z.boolean().default(true) });
export const PageInput = z.object({ title: z.string().min(1).max(120), body: z.string().max(40000), is_published: z.boolean().default(true), is_placeholder: z.boolean().default(false) });
export const TestimonialInput = z.object({ quote: z.string().min(5).max(600), author: z.string().min(1).max(80), source: optText(120), approved: z.boolean().default(false) });
export const GuideInput = z.object({ slug: z.string().regex(/^[a-z0-9-]{2,60}$/), name: z.string().min(2).max(80), summary: z.string().min(5).max(1200), is_published: z.boolean().default(false) });
export const RoutineInput = z.object({
  name: z.string().min(2).max(100), description: optText(500), skin_types: z.array(z.string().max(30)).max(8).default([]), complexity: z.number().int().min(1).max(10).default(3),
  is_active: z.boolean().default(true), position: z.number().int().default(0), steps: z.array(z.object({ label: z.string().min(1).max(40), product_id: z.string().uuid() })).max(10).default([]),
});
export const LookInput = z.object({
  title: z.string().min(2).max(120), description: optText(600), media_id: z.string().uuid().nullable().optional(), is_active: z.boolean().default(true), position: z.number().int().default(0),
  items: z.array(z.object({ product_id: z.string().uuid(), variant_id: z.string().uuid().nullable().optional(), note: optText(160) })).max(12).default([]),
});
export const CouponInput = z.object({
  code: z.string().trim().min(3).max(30).regex(/^[A-Za-z0-9_-]+$/), description: optText(200), kind: z.enum(["percent", "fixed", "free_shipping"]), value: z.number().int().min(0).max(100_000_000),
  min_subtotal_paise: z.number().int().min(0).default(0), max_discount_paise: z.number().int().min(0).nullable().optional(), starts_at: z.string().datetime().nullable().optional(), ends_at: z.string().datetime().nullable().optional(),
  usage_limit: z.number().int().min(1).nullable().optional(), per_customer_limit: z.number().int().min(1).nullable().optional(),
  eligible_product_ids: z.array(z.string().uuid()).default([]), eligible_category_ids: z.array(z.string().uuid()).default([]), excluded_product_ids: z.array(z.string().uuid()).default([]),
  first_order_only: z.boolean().default(false), requires_birthday_month: z.boolean().default(false), stackable_with_promotions: z.boolean().default(true), is_active: z.boolean().default(true),
}).refine((c) => c.kind !== "percent" || c.value <= 10000, { message: "Percent is in basis points (max 10000 = 100%)", path: ["value"] });
export const PromotionInput = z.object({
  name: z.string().min(2).max(100), kind: z.enum(["percent_off", "fixed_off"]), value: z.number().int().min(1).max(100_000_000), eligible_product_ids: z.array(z.string().uuid()).default([]),
  eligible_category_ids: z.array(z.string().uuid()).default([]), starts_at: z.string().datetime().nullable().optional(), ends_at: z.string().datetime().nullable().optional(), is_active: z.boolean().default(true),
}).refine((p) => p.kind !== "percent_off" || p.value <= 10000, { message: "Percent is in basis points (max 10000)", path: ["value"] });
export const BundleInput = z.object({
  name: z.string().min(2).max(100), description: optText(500), kind: z.enum(["fixed_set", "build_kit"]), discount_kind: z.enum(["percent", "fixed"]), discount_value: z.number().int().min(0).max(100_000_000),
  min_items: z.number().int().min(1).max(20).default(2), max_items: z.number().int().min(1).max(20).nullable().optional(), starts_at: z.string().datetime().nullable().optional(), ends_at: z.string().datetime().nullable().optional(),
  is_active: z.boolean().default(true), products: z.array(z.object({ product_id: z.string().uuid(), variant_id: z.string().uuid().nullable().optional(), qty: z.number().int().min(1).max(10).default(1) })).min(1).max(30),
});
export const ShippingZoneInput = z.object({
  name: z.string().min(2).max(80), pincode_prefixes: z.array(z.string().regex(/^[1-9]\d{0,5}$/)).max(200).default([]), flat_rate_paise: z.number().int().min(0).max(10_000_000),
  free_threshold_paise: z.number().int().min(0).nullable().optional(), est_days_min: z.number().int().min(0).max(60), est_days_max: z.number().int().min(0).max(90), is_default: z.boolean().default(false), is_active: z.boolean().default(true),
});

type Row = Record<string, any>;
async function upsert(d: Db, actor: Actor, table: string, cols: string[], data: Row, id: string | null, auditKey: string, extra: Row = {}) {
  const all = { ...data, ...extra };
  const use = cols.filter((c) => all[c] !== undefined);
  if (id) {
    if (!use.length) return id;
    const r = await d.query(`UPDATE ${table} SET ${use.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1 RETURNING id`, [id, ...use.map((c) => all[c])]);
    if (!r.rowCount) throw notFound("Not found.");
    await audit(d, actor, `${auditKey}.update`, { type: auditKey, id }, { fields: use });
    return id;
  }
  const r = await d.query(`INSERT INTO ${table}(${use.join(",")}) VALUES (${use.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, use.map((c) => all[c]));
  await audit(d, actor, `${auditKey}.create`, { type: auditKey, id: r.rows[0].id });
  return r.rows[0].id as string;
}
async function remove(d: Db, actor: Actor, table: string, id: string, key: string) {
  const r = await d.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
  if (!r.rowCount) throw notFound("Not found.");
  await audit(d, actor, `${key}.delete`, { type: key, id });
}

export const saveSection = (d: Db, a: Actor, data: z.infer<typeof SectionInput>, id: string | null = null) => upsert(d, a, "home_sections", ["kind", "title", "subtitle", "position", "is_active"], data, id, "home_section", { config: JSON.stringify(data.config ?? {}) }).then(async (rid) => { await d.query("UPDATE home_sections SET config = $2 WHERE id = $1", [rid, JSON.stringify(data.config ?? {})]); return rid; });
export const deleteSection = (d: Db, a: Actor, id: string) => remove(d, a, "home_sections", id, "home_section");
export const saveNav = (d: Db, a: Actor, data: z.infer<typeof NavInput>, id: string | null = null) => upsert(d, a, "nav_items", ["label", "href", "position", "is_active"], data, id, "nav_item");
export const deleteNav = (d: Db, a: Actor, id: string) => remove(d, a, "nav_items", id, "nav_item");
export const saveTestimonial = (d: Db, a: Actor, data: z.infer<typeof TestimonialInput>, id: string | null = null) => upsert(d, a, "testimonials", ["quote", "author", "source", "approved"], data, id, "testimonial");
export const deleteTestimonial = (d: Db, a: Actor, id: string) => remove(d, a, "testimonials", id, "testimonial");
export const saveGuide = (d: Db, a: Actor, data: z.infer<typeof GuideInput>, id: string | null = null) => upsert(d, a, "ingredient_guides", ["slug", "name", "summary", "is_published"], data, id, "ingredient_guide");
export const deleteGuide = (d: Db, a: Actor, id: string) => remove(d, a, "ingredient_guides", id, "ingredient_guide");

export async function savePage(d: Db, actor: Actor, slug: string, data: z.infer<typeof PageInput>) {
  if (!(PAGE_SLUGS as readonly string[]).includes(slug)) throw badRequest("Unknown page.");
  await d.query(
    `INSERT INTO pages(slug, title, body, is_published, is_placeholder, updated_at) VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, is_published = EXCLUDED.is_published, is_placeholder = EXCLUDED.is_placeholder, updated_at = now()`,
    [slug, data.title, data.body, data.is_published, data.is_placeholder]);
  await audit(d, actor, "page.update", { type: "page", id: slug }, { placeholder: data.is_placeholder });
}

export async function saveRoutine(d: Db, actor: Actor, data: z.infer<typeof RoutineInput>, id: string | null = null) {
  const slug = id ? undefined : await uniqueSlug(d, "routines", data.name);
  const rid = await upsert(d, actor, "routines", ["slug", "name", "description", "skin_types", "complexity", "is_active", "position"], data, id, "routine", slug ? { slug } : {});
  await d.query("DELETE FROM routine_steps WHERE routine_id = $1", [rid]);
  for (let i = 0; i < data.steps.length; i++) await d.query("INSERT INTO routine_steps(routine_id, step_order, label, product_id) VALUES ($1,$2,$3,$4)", [rid, i + 1, data.steps[i].label, data.steps[i].product_id]);
  return rid;
}
export const deleteRoutine = (d: Db, a: Actor, id: string) => remove(d, a, "routines", id, "routine");
export async function saveLook(d: Db, actor: Actor, data: z.infer<typeof LookInput>, id: string | null = null) {
  const slug = id ? undefined : await uniqueSlug(d, "looks", data.title);
  const lid = await upsert(d, actor, "looks", ["slug", "title", "description", "media_id", "is_active", "position"], data, id, "look", slug ? { slug } : {});
  await d.query("DELETE FROM look_items WHERE look_id = $1", [lid]);
  for (let i = 0; i < data.items.length; i++) await d.query("INSERT INTO look_items(look_id, product_id, variant_id, note, position) VALUES ($1,$2,$3,$4,$5)", [lid, data.items[i].product_id, data.items[i].variant_id ?? null, data.items[i].note ?? null, i]);
  return lid;
}
export const deleteLook = (d: Db, a: Actor, id: string) => remove(d, a, "looks", id, "look");

export async function saveCoupon(d: Db, actor: Actor, data: z.infer<typeof CouponInput>, id: string | null = null) {
  try {
    return await upsert(d, actor, "coupons", ["code", "description", "kind", "value", "min_subtotal_paise", "max_discount_paise", "starts_at", "ends_at", "usage_limit", "per_customer_limit", "eligible_product_ids", "eligible_category_ids", "excluded_product_ids", "first_order_only", "requires_birthday_month", "stackable_with_promotions", "is_active"], data, id, "coupon", { created_by: actor.id });
  } catch (e: any) { if (e?.code === "23505") throw conflict("That coupon code already exists.", "code_taken"); throw e; }
}
export const savePromotion = (d: Db, a: Actor, data: z.infer<typeof PromotionInput>, id: string | null = null) => upsert(d, a, "promotions", ["name", "kind", "value", "eligible_product_ids", "eligible_category_ids", "starts_at", "ends_at", "is_active"], data, id, "promotion");
export async function saveBundle(d: Db, actor: Actor, data: z.infer<typeof BundleInput>, id: string | null = null) {
  const slug = id ? undefined : await uniqueSlug(d, "bundles", data.name);
  const bid = await upsert(d, actor, "bundles", ["slug", "name", "description", "kind", "discount_kind", "discount_value", "min_items", "max_items", "starts_at", "ends_at", "is_active"], data, id, "bundle", slug ? { slug } : {});
  await d.query("DELETE FROM bundle_products WHERE bundle_id = $1", [bid]);
  for (const p of data.products) await d.query("INSERT INTO bundle_products(bundle_id, product_id, variant_id, qty) VALUES ($1,$2,$3,$4) ON CONFLICT (bundle_id, product_id) DO UPDATE SET qty = EXCLUDED.qty, variant_id = EXCLUDED.variant_id", [bid, p.product_id, p.variant_id ?? null, p.qty]);
  return bid;
}
export const saveShippingZone = async (d: Db, a: Actor, data: z.infer<typeof ShippingZoneInput>, id: string | null = null) => {
  if (data.is_default) await d.query("UPDATE shipping_zones SET is_default = false WHERE is_default AND id IS DISTINCT FROM $1", [id]);
  return upsert(d, a, "shipping_zones", ["name", "pincode_prefixes", "flat_rate_paise", "free_threshold_paise", "est_days_min", "est_days_max", "is_default", "is_active"], data, id, "shipping_zone");
};
export const deleteShippingZone = (d: Db, a: Actor, id: string) => remove(d, a, "shipping_zones", id, "shipping_zone");
export const deleteCouponSafe = async (d: Db, a: Actor, id: string) => {
  const used = (await d.query("SELECT count(*)::int AS n FROM coupon_redemptions WHERE coupon_id = $1", [id])).rows[0].n;
  if (used > 0) { await d.query("UPDATE coupons SET is_active = false WHERE id = $1", [id]); await audit(d, a, "coupon.deactivate", { type: "coupon", id }); return { deactivated: true }; }
  await remove(d, a, "coupons", id, "coupon");
  return { deactivated: false };
};

import { z } from "zod";
import { route } from "../router";
import { db, withTx } from "@/lib/db";
import { env } from "@/lib/env";
import { AppError, badRequest, notFound } from "@/lib/errors";
import {
  adminGetProduct, adminListProducts, archiveProduct, CategoryInput, createCategory, createProduct, createVariant, deleteCategory, deleteProduct, deleteVariant,
  listCategories, ProductInput, updateCategory, updateProduct, updateVariant, VariantInput,
} from "../catalog";
import { adjustStock, inventoryOverview, lowStock, movementHistory } from "../inventory";
import { attachProductMedia, deleteMedia, detachProductMedia, listMedia, reorderProductMedia, replaceImage, replaceVideo, saveImage, saveVideo, sniff, updateMediaMeta } from "../storage";
import {
  BundleInput, CouponInput, deleteCouponSafe, deleteGuide, deleteLook, deleteNav, deleteRoutine, deleteSection, deleteShippingZone, deleteTestimonial, GuideInput, LookInput, NavInput,
  PageInput, PAGE_SLUGS, PromotionInput, RoutineInput, saveBundle, saveCoupon, saveGuide, saveLook, saveNav, savePage, savePromotion, saveRoutine, saveSection, saveShippingZone,
  SectionInput, ShippingZoneInput, saveTestimonial, TestimonialInput,
} from "../content";
import { getAllSettings, getPaymentSettings, SETTING_SCHEMAS, updateSetting } from "../settings";
import { adminReviews } from "../reports";
import { moderateReview } from "../engagement";

const id = z.string().uuid();
const A = (c: any) => c.staff.actor;
const uuidParam = (v: string) => { if (!id.safeParse(v).success) throw notFound("Not found."); return v; };

// ── Catalog ────────────────────────────────────────────────
route("GET", "/admin/products", { staff: "catalog:write" }, async (c) => ({ products: await adminListProducts(db, { q: c.query.get("q") || undefined, status: c.query.get("status") || undefined }) }));
route("GET", "/admin/products/:id", { staff: "catalog:write" }, async (c) => {
  const p = await adminGetProduct(uuidParam(c.params.id));
  if (!p) throw notFound("Product not found.");
  return p;
});
route("POST", "/admin/products", { staff: "catalog:write", body: ProductInput }, async (c) => withTx((tx) => createProduct(tx, A(c), c.body)));
route("PATCH", "/admin/products/:id", { staff: "catalog:write", body: ProductInput.partial() }, async (c) => withTx(async (tx) => { await updateProduct(tx, A(c), uuidParam(c.params.id), c.body); return { ok: true }; }));
route("POST", "/admin/products/:id/archive", { staff: "catalog:write" }, async (c) => withTx(async (tx) => { await archiveProduct(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));
route("DELETE", "/admin/products/:id", { staff: "catalog:write" }, async (c) => withTx(async (tx) => { await deleteProduct(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));

route("POST", "/admin/products/:id/variants", { staff: "catalog:write", body: VariantInput }, async (c) => withTx((tx) => createVariant(tx, A(c), uuidParam(c.params.id), c.body)));
route("PATCH", "/admin/variants/:id", { staff: "catalog:write", body: VariantInput.omit({ initial_stock: true }).partial() }, async (c) => withTx(async (tx) => { await updateVariant(tx, A(c), uuidParam(c.params.id), c.body); return { ok: true }; }));
route("DELETE", "/admin/variants/:id", { staff: "catalog:write" }, async (c) => withTx(async (tx) => { await deleteVariant(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));

route("GET", "/admin/categories", { staff: "catalog:write" }, async () => ({ categories: await listCategories(db) }));
route("POST", "/admin/categories", { staff: "catalog:write", body: CategoryInput }, async (c) => withTx((tx) => createCategory(tx, A(c), c.body)));
route("PATCH", "/admin/categories/:id", { staff: "catalog:write", body: CategoryInput.partial() }, async (c) => withTx(async (tx) => { await updateCategory(tx, A(c), uuidParam(c.params.id), c.body); return { ok: true }; }));
route("DELETE", "/admin/categories/:id", { staff: "catalog:write" }, async (c) => withTx(async (tx) => { await deleteCategory(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));

// ── Inventory ──────────────────────────────────────────────
route("GET", "/admin/inventory", { staff: "inventory:write" }, async () => ({ items: await inventoryOverview(), low: await lowStock() }));
route("GET", "/admin/inventory/:variantId/movements", { staff: "inventory:write" }, async (c) => ({ movements: await movementHistory(uuidParam(c.params.variantId)) }));
route("POST", "/admin/inventory/:variantId/adjust", { staff: "inventory:write", body: z.object({ delta: z.number().int().min(-100000).max(100000).refine((n) => n !== 0, "Enter a non-zero change"), reason: z.string().trim().min(3).max(300) }) }, async (c) =>
  withTx(async (tx) => { await adjustStock(tx, A(c), uuidParam(c.params.variantId), c.body.delta, c.body.reason); return { ok: true }; }));

// ── Media ──────────────────────────────────────────────────
function checkLen(req: Request, max: number) {
  if (Number(req.headers.get("content-length") || 0) > max + 256 * 1024) throw new AppError("too_large", "That file is too large.", 413);
}
async function readUpload(req: Request, max: number) {
  checkLen(req, max);
  const form = await req.formData();
  const f = form.get("file");
  if (!(f instanceof File)) throw badRequest("Choose a file to upload.");
  const buf = Buffer.from(await f.arrayBuffer());
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" && v.trim() ? v.trim() : undefined; };
  return { buf, name: f.name, alt: text("alt"), source: text("source"), license: text("license"), isPlaceholder: form.get("is_placeholder") === "true" };
}

route("GET", "/admin/media", { staff: "media:write" }, async () => ({ media: await listMedia() }));
route("POST", "/admin/media", { staff: "media:write", rate: { key: "media-up", limit: 60, windowSec: 600 } }, async (c) => {
  const u = await readUpload(c.req, env().maxVideoBytes);
  const kind = sniff(u.buf);
  const meta = { alt: u.alt, source: u.source, license: u.license, isPlaceholder: u.isPlaceholder, originalName: u.name };
  if (kind === "mp4" || kind === "webm") return withTx((tx) => saveVideo(tx, A(c), u.buf, meta));
  return withTx((tx) => saveImage(tx, A(c), u.buf, meta));
});
route("POST", "/admin/media/:id/replace", { staff: "media:write" }, async (c) => {
  const u = await readUpload(c.req, env().maxVideoBytes);
  const kind = sniff(u.buf);
  await withTx((tx) => (kind === "mp4" || kind === "webm" ? replaceVideo(tx, A(c), uuidParam(c.params.id), u.buf) : replaceImage(tx, A(c), uuidParam(c.params.id), u.buf)));
  return { ok: true };
});
route("PATCH", "/admin/media/:id", { staff: "media:write", body: z.object({ alt_text: z.string().max(300).optional(), focal_x: z.number().min(0).max(1).optional(), focal_y: z.number().min(0).max(1).optional(), source: z.string().max(300).nullable().optional(), license: z.string().max(300).nullable().optional(), is_placeholder: z.boolean().optional() }) }, async (c) =>
  withTx(async (tx) => { await updateMediaMeta(tx, A(c), uuidParam(c.params.id), c.body); return { ok: true }; }));
route("DELETE", "/admin/media/:id", { staff: "media:write" }, async (c) => withTx(async (tx) => { await deleteMedia(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));
route("POST", "/admin/products/:id/media", { staff: "media:write", body: z.object({ mediaId: id, variantId: id.nullable().optional() }) }, async (c) => withTx(async (tx) => { await attachProductMedia(tx, A(c), uuidParam(c.params.id), c.body.mediaId, c.body.variantId); return { ok: true }; }));
route("DELETE", "/admin/products/:id/media/:mediaId", { staff: "media:write" }, async (c) => withTx(async (tx) => { await detachProductMedia(tx, A(c), uuidParam(c.params.id), uuidParam(c.params.mediaId)); return { ok: true }; }));
route("PUT", "/admin/products/:id/media/order", { staff: "media:write", body: z.object({ mediaIds: z.array(id).max(30) }) }, async (c) => withTx(async (tx) => { await reorderProductMedia(tx, A(c), uuidParam(c.params.id), c.body.mediaIds); return { ok: true }; }));

// ── Homepage / content ─────────────────────────────────────
route("GET", "/admin/content", { staff: "content:write" }, async () => {
  const q = async (t: string, o = "position") => (await db.query(`SELECT * FROM ${t} ORDER BY ${o}`)).rows;
  return {
    sections: await q("home_sections"), nav: await q("nav_items"), routines: await q("routines"), looks: await q("looks"), testimonials: await q("testimonials", "created_at DESC"),
    guides: await q("ingredient_guides", "name"), pages: (await db.query("SELECT slug, title, body, is_published, is_placeholder, updated_at FROM pages ORDER BY slug")).rows, pageSlugs: PAGE_SLUGS,
    settings: { brand: (await getAllSettings()).brand, announcement: (await getAllSettings()).announcement, hero: (await getAllSettings()).hero },
  };
});
const crud = <T extends z.ZodTypeAny>(base: string, schema: T, save: (d: any, a: any, data: any, id: string | null) => Promise<unknown>, del?: (d: any, a: any, id: string) => Promise<unknown>) => {
  route("POST", `/admin/${base}`, { staff: "content:write", body: schema }, async (c) => withTx(async (tx) => ({ id: await save(tx, A(c), c.body, null) })));
  route("PUT", `/admin/${base}/:id`, { staff: "content:write", body: schema }, async (c) => withTx(async (tx) => { await save(tx, A(c), c.body, uuidParam(c.params.id)); return { ok: true }; }));
  if (del) route("DELETE", `/admin/${base}/:id`, { staff: "content:write" }, async (c) => withTx(async (tx) => { await del(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));
};
crud("sections", SectionInput, saveSection, deleteSection);
crud("nav", NavInput, saveNav, deleteNav);
crud("testimonials", TestimonialInput, saveTestimonial, deleteTestimonial);
crud("guides", GuideInput, saveGuide, deleteGuide);
crud("routines", RoutineInput, saveRoutine, deleteRoutine);
crud("looks", LookInput, saveLook, deleteLook);
route("PUT", "/admin/pages/:slug", { staff: "content:write", body: PageInput }, async (c) => withTx(async (tx) => { await savePage(tx, A(c), c.params.slug, c.body); return { ok: true }; }));

// ── Promotions & shipping ──────────────────────────────────
route("GET", "/admin/promotions", { staff: "promotions:write" }, async () => {
  const q = async (t: string) => (await db.query(`SELECT * FROM ${t} ORDER BY created_at DESC`)).rows;
  return { coupons: await q("coupons"), promotions: await q("promotions"), bundles: await q("bundles"), shippingZones: (await db.query("SELECT * FROM shipping_zones ORDER BY is_default DESC, name")).rows };
});
route("POST", "/admin/coupons", { staff: "promotions:write", body: CouponInput }, async (c) => withTx(async (tx) => ({ id: await saveCoupon(tx, A(c), c.body) })));
route("PUT", "/admin/coupons/:id", { staff: "promotions:write", body: CouponInput }, async (c) => withTx(async (tx) => { await saveCoupon(tx, A(c), c.body, uuidParam(c.params.id)); return { ok: true }; }));
route("DELETE", "/admin/coupons/:id", { staff: "promotions:write" }, async (c) => withTx((tx) => deleteCouponSafe(tx, A(c), uuidParam(c.params.id))));
route("POST", "/admin/promotions", { staff: "promotions:write", body: PromotionInput }, async (c) => withTx(async (tx) => ({ id: await savePromotion(tx, A(c), c.body) })));
route("PUT", "/admin/promotions/:id", { staff: "promotions:write", body: PromotionInput }, async (c) => withTx(async (tx) => { await savePromotion(tx, A(c), c.body, uuidParam(c.params.id)); return { ok: true }; }));
route("POST", "/admin/bundles", { staff: "promotions:write", body: BundleInput }, async (c) => withTx(async (tx) => ({ id: await saveBundle(tx, A(c), c.body) })));
route("PUT", "/admin/bundles/:id", { staff: "promotions:write", body: BundleInput }, async (c) => withTx(async (tx) => { await saveBundle(tx, A(c), c.body, uuidParam(c.params.id)); return { ok: true }; }));
route("POST", "/admin/shipping-zones", { staff: "promotions:write", body: ShippingZoneInput }, async (c) => withTx(async (tx) => ({ id: await saveShippingZone(tx, A(c), c.body) })));
route("PUT", "/admin/shipping-zones/:id", { staff: "promotions:write", body: ShippingZoneInput }, async (c) => withTx(async (tx) => { await saveShippingZone(tx, A(c), c.body, uuidParam(c.params.id)); return { ok: true }; }));
route("DELETE", "/admin/shipping-zones/:id", { staff: "promotions:write" }, async (c) => withTx(async (tx) => { await deleteShippingZone(tx, A(c), uuidParam(c.params.id)); return { ok: true }; }));

// ── Reviews ────────────────────────────────────────────────
route("GET", "/admin/reviews", { staff: "reviews:moderate" }, async (c) => ({ reviews: await adminReviews(c.query.get("status") || "pending"), reports: (await db.query("SELECT rr.*, r.body FROM review_reports rr JOIN reviews r ON r.id = rr.review_id ORDER BY rr.created_at DESC LIMIT 100")).rows }));
route("POST", "/admin/reviews/:id/moderate", { staff: "reviews:moderate", body: z.object({ status: z.enum(["approved", "rejected"]) }) }, async (c) => withTx(async (tx) => { await moderateReview(tx, A(c), uuidParam(c.params.id), c.body.status); return { ok: true }; }));

// ── Settings (payment destination is deliberately NOT here) ──
route("GET", "/admin/settings", { staff: "settings:write" }, async () => ({ settings: await getAllSettings() }));
route("PUT", "/admin/settings/:key", { staff: "settings:write", body: z.record(z.string(), z.any()) }, async (c) => {
  if (!(c.params.key in SETTING_SCHEMAS)) throw badRequest("Unknown setting.");
  return withTx((tx) => updateSetting(tx, A(c), c.params.key, c.body));
});
// Brand/hero/announcement are edited by content managers too, through the same validated path.
route("PUT", "/admin/content/settings/:key", { staff: "content:write", body: z.record(z.string(), z.any()) }, async (c) => {
  if (!["brand", "announcement", "hero"].includes(c.params.key)) throw badRequest("Not editable here.");
  return withTx((tx) => updateSetting(tx, A(c), c.params.key, c.body));
});
void getPaymentSettings;

import { z } from "zod";
import { db, type Db, one } from "@/lib/db";
import { audit, type Actor } from "@/lib/audit";
import { badRequest, conflict, notFound, unprocessable } from "@/lib/errors";
import { recordMovement } from "./inventory";

export const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "item";

export async function uniqueSlug(d: Db, table: "products" | "categories" | "bundles" | "routines" | "looks", base: string, ignoreId?: string) {
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const s = i === 0 ? root : `${root}-${i + 1}`;
    const r = await d.query(`SELECT id FROM ${table} WHERE slug = $1 ${ignoreId ? "AND id <> $2" : ""}`, ignoreId ? [s, ignoreId] : [s]);
    if (!r.rows.length) return s;
  }
  return `${root}-${Date.now()}`;
}

const txt = (max = 4000) => z.string().max(max).trim().optional().nullable().transform((v) => (v ? v : null));
const strArr = z.array(z.string().trim().min(1).max(60)).max(40).default([]);

export const ProductInput = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().max(80).optional(),
  brand: txt(80),
  short_description: txt(300),
  description: txt(8000),
  category_id: z.string().uuid().nullable().optional(),
  product_type: txt(60),
  skin_types: strArr,
  finishes: strArr,
  tags: strArr,
  ingredients_text: txt(6000),
  usage_instructions: txt(3000),
  warnings: txt(3000),
  manufacturer_name: txt(200),
  manufacturer_address: txt(500),
  importer_name: txt(200),
  importer_address: txt(500),
  country_of_origin: txt(80),
  net_quantity_text: txt(80),
  shelf_life_text: txt(200),
  hsn_code: txt(12),
  gst_rate_bps: z.number().int().min(0).max(10000).nullable().optional(),
  status: z.enum(["draft", "active", "archived"]).default("draft"),
  manual_unavailable: z.boolean().default(false),
  is_sample: z.boolean().default(false),
  sample_for_product_id: z.string().uuid().nullable().optional(),
  sample_credit_paise: z.number().int().min(0).max(10_000_000).nullable().optional(),
  video_media_id: z.string().uuid().nullable().optional(),
  seo_title: txt(120),
  seo_description: txt(300),
});
export type ProductInputT = z.infer<typeof ProductInput>;

export const VariantInput = z.object({
  sku: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9._-]+$/, "SKU may contain letters, numbers, . _ -"),
  name: z.string().trim().min(1).max(120),
  size_text: txt(40),
  shade_name: txt(60),
  shade_family: txt(30),
  undertone: txt(30),
  shade_hex: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  finish: txt(40),
  price_paise: z.number().int().min(0).max(100_000_000),
  compare_at_paise: z.number().int().min(0).max(100_000_000).nullable().optional(),
  weight_grams: z.number().int().min(0).max(100000).nullable().optional(),
  barcode: txt(40),
  batch_no: txt(60),
  expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  low_stock_threshold: z.number().int().min(0).max(100000).default(5),
  is_active: z.boolean().default(true),
  manual_unavailable: z.boolean().default(false),
  position: z.number().int().default(0),
  initial_stock: z.number().int().min(0).max(1_000_000).default(0),
});
export type VariantInputT = z.infer<typeof VariantInput>;

export const CategoryInput = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z.string().trim().max(80).optional(),
  parent_id: z.string().uuid().nullable().optional(),
  description: txt(600),
  sort_order: z.number().int().default(0),
  image_media_id: z.string().uuid().nullable().optional(),
  seo_title: txt(120),
  seo_description: txt(300),
  is_active: z.boolean().default(true),
});

export function parseIngredients(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set(text.split(/[,;\n]/).map((s) => s.trim().toLowerCase().replace(/\.$/, "")).filter((s) => s && s.length <= 80))].slice(0, 120);
}

/** A variant can be bought only if everything allows it AND stock is actually available. */
export function isPurchasable(p: { status: string; manual_unavailable: boolean }, v: { is_active: boolean; manual_unavailable: boolean; on_hand: number; reserved: number }) {
  return p.status === "active" && !p.manual_unavailable && v.is_active && !v.manual_unavailable && v.on_hand - v.reserved > 0;
}

export async function rebuildSearchText(d: Db, productId: string) {
  const r = await d.query(
    `SELECT p.*, c.name AS category_name,
            COALESCE((SELECT string_agg(concat_ws(' ', v.name, v.shade_name, v.shade_family, v.undertone, v.finish, v.sku), ' ') FROM variants v WHERE v.product_id = p.id AND v.is_active), '') AS variant_text
       FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = $1`,
    [productId],
  );
  const p = r.rows[0];
  if (!p) return;
  const text = [p.name, p.brand, p.category_name, p.product_type, p.short_description, (p.tags || []).join(" "), (p.finishes || []).join(" "), (p.skin_types || []).join(" "), (p.ingredients_list || []).join(" "), p.variant_text]
    .filter(Boolean).join(" ").toLowerCase();
  await d.query("UPDATE products SET search_text = $2 WHERE id = $1", [productId, text]);
}

// ── Admin: products ────────────────────────────────────────
export async function createProduct(d: Db, actor: Actor, input: ProductInputT) {
  const slug = await uniqueSlug(d, "products", input.slug || input.name);
  const r = await d.query(
    `INSERT INTO products(slug,name,brand,short_description,description,category_id,product_type,skin_types,finishes,tags,ingredients_text,ingredients_list,
       usage_instructions,warnings,manufacturer_name,manufacturer_address,importer_name,importer_address,country_of_origin,net_quantity_text,shelf_life_text,
       hsn_code,gst_rate_bps,status,manual_unavailable,is_sample,sample_for_product_id,video_media_id,seo_title,seo_description,sample_credit_paise)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31) RETURNING id`,
    [slug, input.name, input.brand, input.short_description, input.description, input.category_id ?? null, input.product_type, input.skin_types, input.finishes, input.tags,
     input.ingredients_text, parseIngredients(input.ingredients_text), input.usage_instructions, input.warnings, input.manufacturer_name, input.manufacturer_address,
     input.importer_name, input.importer_address, input.country_of_origin, input.net_quantity_text, input.shelf_life_text, input.hsn_code, input.gst_rate_bps ?? null,
     input.status === "active" ? "draft" : input.status, input.manual_unavailable, input.is_sample, input.sample_for_product_id ?? null, input.video_media_id ?? null,
     input.seo_title, input.seo_description, input.sample_credit_paise ?? null],
  );
  const id = r.rows[0].id as string;
  await rebuildSearchText(d, id);
  await audit(d, actor, "product.create", { type: "product", id }, { name: input.name });
  return { id, slug };
}

export async function updateProduct(d: Db, actor: Actor, id: string, input: Partial<ProductInputT>) {
  const cur = await one(d, "SELECT * FROM products WHERE id = $1 FOR UPDATE", [id]);
  if (!cur) throw notFound("Product not found.");
  const m = { ...cur, ...input } as any;
  if (input.status === "active") {
    const n = (await d.query("SELECT count(*)::int AS n FROM variants WHERE product_id = $1 AND is_active", [id])).rows[0].n;
    if (n === 0) throw unprocessable("Add at least one active variant before publishing this product.", "no_variants");
  }
  const slug = input.slug && input.slug !== cur.slug ? await uniqueSlug(d, "products", input.slug, id) : cur.slug;
  await d.query(
    `UPDATE products SET slug=$2,name=$3,brand=$4,short_description=$5,description=$6,category_id=$7,product_type=$8,skin_types=$9,finishes=$10,tags=$11,
       ingredients_text=$12,ingredients_list=$13,usage_instructions=$14,warnings=$15,manufacturer_name=$16,manufacturer_address=$17,importer_name=$18,importer_address=$19,
       country_of_origin=$20,net_quantity_text=$21,shelf_life_text=$22,hsn_code=$23,gst_rate_bps=$24,status=$25,manual_unavailable=$26,is_sample=$27,
       sample_for_product_id=$28,video_media_id=$29,seo_title=$30,seo_description=$31,sample_credit_paise=$32,updated_at=now(),
       archived_at = CASE WHEN $25 = 'archived' AND archived_at IS NULL THEN now() WHEN $25 <> 'archived' THEN NULL ELSE archived_at END
     WHERE id = $1`,
    [id, slug, m.name, m.brand, m.short_description, m.description, m.category_id ?? null, m.product_type, m.skin_types, m.finishes, m.tags, m.ingredients_text,
     input.ingredients_text !== undefined ? parseIngredients(m.ingredients_text) : cur.ingredients_list, m.usage_instructions, m.warnings, m.manufacturer_name,
     m.manufacturer_address, m.importer_name, m.importer_address, m.country_of_origin, m.net_quantity_text, m.shelf_life_text, m.hsn_code, m.gst_rate_bps ?? null,
     m.status, m.manual_unavailable, m.is_sample, m.sample_for_product_id ?? null, m.video_media_id ?? null, m.seo_title, m.seo_description, m.sample_credit_paise ?? null],
  );
  await rebuildSearchText(d, id);
  await audit(d, actor, "product.update", { type: "product", id }, { fields: Object.keys(input) });
  return { id, slug };
}

export async function archiveProduct(d: Db, actor: Actor, id: string) {
  await updateProduct(d, actor, id, { status: "archived" });
  await audit(d, actor, "product.archive", { type: "product", id });
}

/** Hard delete only when no order has ever referenced the product; otherwise the caller must archive. */
export async function deleteProduct(d: Db, actor: Actor, id: string) {
  const used = (await d.query("SELECT count(*)::int AS n FROM order_items WHERE product_id = $1", [id])).rows[0].n;
  if (used > 0) throw conflict("This product appears in past orders, so it can't be deleted. Archive it instead — order history is preserved.", "has_orders");
  const hasMovements = (await d.query("SELECT count(*)::int AS n FROM inventory_movements WHERE variant_id IN (SELECT id FROM variants WHERE product_id = $1)", [id])).rows[0].n;
  if (hasMovements > 0) throw conflict("This product has inventory history. Archive it instead to keep the stock ledger intact.", "has_inventory_history");
  const r = await d.query("DELETE FROM products WHERE id = $1", [id]);
  if (!r.rowCount) throw notFound("Product not found.");
  await audit(d, actor, "product.delete", { type: "product", id });
}

export async function createVariant(d: Db, actor: Actor, productId: string, input: VariantInputT) {
  if (!(await one(d, "SELECT 1 FROM products WHERE id = $1", [productId]))) throw notFound("Product not found.");
  try {
    const r = await d.query(
      `INSERT INTO variants(product_id,sku,name,size_text,shade_name,shade_family,undertone,shade_hex,finish,price_paise,compare_at_paise,weight_grams,barcode,batch_no,expiry_date,
         low_stock_threshold,is_active,manual_unavailable,position)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
      [productId, input.sku, input.name, input.size_text, input.shade_name, input.shade_family, input.undertone, input.shade_hex ?? null, input.finish, input.price_paise,
       input.compare_at_paise ?? null, input.weight_grams ?? null, input.barcode, input.batch_no, input.expiry_date ?? null, input.low_stock_threshold, input.is_active,
       input.manual_unavailable, input.position],
    );
    const id = r.rows[0].id as string;
    if (input.initial_stock > 0) await recordMovement(d, { variantId: id, kind: "receipt", deltaOnHand: input.initial_stock, reason: "Initial stock", actorId: actor.id });
    await rebuildSearchText(d, productId);
    await audit(d, actor, "variant.create", { type: "variant", id }, { sku: input.sku, price_paise: input.price_paise });
    return { id };
  } catch (e: any) {
    if (e?.code === "23505") throw conflict(`SKU "${input.sku}" is already in use.`, "sku_taken");
    throw e;
  }
}

export async function updateVariant(d: Db, actor: Actor, id: string, input: Partial<Omit<VariantInputT, "initial_stock">>) {
  const cur = await one(d, "SELECT * FROM variants WHERE id = $1 FOR UPDATE", [id]);
  if (!cur) throw notFound("Variant not found.");
  const m = { ...cur, ...input } as any;
  try {
    await d.query(
      `UPDATE variants SET sku=$2,name=$3,size_text=$4,shade_name=$5,shade_family=$6,undertone=$7,shade_hex=$8,finish=$9,price_paise=$10,compare_at_paise=$11,weight_grams=$12,
         barcode=$13,batch_no=$14,expiry_date=$15,low_stock_threshold=$16,is_active=$17,manual_unavailable=$18,position=$19,updated_at=now() WHERE id=$1`,
      [id, m.sku, m.name, m.size_text, m.shade_name, m.shade_family, m.undertone, m.shade_hex ?? null, m.finish, m.price_paise, m.compare_at_paise ?? null, m.weight_grams ?? null,
       m.barcode, m.batch_no, m.expiry_date ?? null, m.low_stock_threshold, m.is_active, m.manual_unavailable, m.position],
    );
  } catch (e: any) {
    if (e?.code === "23505") throw conflict(`SKU "${m.sku}" is already in use.`, "sku_taken");
    throw e;
  }
  await rebuildSearchText(d, cur.product_id);
  await audit(d, actor, "variant.update", { type: "variant", id }, { fields: Object.keys(input), price_before: cur.price_paise, price_after: m.price_paise });
}

export async function deleteVariant(d: Db, actor: Actor, id: string) {
  const used = (await d.query("SELECT count(*)::int AS n FROM order_items WHERE variant_id = $1", [id])).rows[0].n;
  const mv = (await d.query("SELECT count(*)::int AS n FROM inventory_movements WHERE variant_id = $1", [id])).rows[0].n;
  if (used > 0 || mv > 0) throw conflict("This variant has order or stock history. Deactivate it instead.", "has_history");
  const r = await d.query("DELETE FROM variants WHERE id = $1 RETURNING product_id", [id]);
  if (!r.rows[0]) throw notFound("Variant not found.");
  await rebuildSearchText(d, r.rows[0].product_id);
  await audit(d, actor, "variant.delete", { type: "variant", id });
}

// ── Categories ─────────────────────────────────────────────
export async function listCategories(d: Db = db, opts: { onlyActive?: boolean } = {}) {
  const r = await d.query(
    `SELECT c.*, (SELECT count(*)::int FROM products p WHERE p.category_id = c.id AND p.status = 'active' AND NOT p.is_sample) AS product_count
       FROM categories c ${opts.onlyActive ? "WHERE c.is_active" : ""} ORDER BY c.sort_order, c.name`,
  );
  return r.rows;
}
export async function createCategory(d: Db, actor: Actor, input: z.infer<typeof CategoryInput>) {
  const slug = await uniqueSlug(d, "categories", input.slug || input.name);
  const r = await d.query(
    `INSERT INTO categories(slug,name,parent_id,description,sort_order,image_media_id,seo_title,seo_description,is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [slug, input.name, input.parent_id ?? null, input.description, input.sort_order, input.image_media_id ?? null, input.seo_title, input.seo_description, input.is_active],
  );
  await audit(d, actor, "category.create", { type: "category", id: r.rows[0].id }, { name: input.name });
  return { id: r.rows[0].id as string, slug };
}
export async function updateCategory(d: Db, actor: Actor, id: string, input: Partial<z.infer<typeof CategoryInput>>) {
  const cur = await one(d, "SELECT * FROM categories WHERE id = $1", [id]);
  if (!cur) throw notFound("Category not found.");
  if (input.parent_id === id) throw badRequest("A category cannot be its own parent.");
  const m = { ...cur, ...input } as any;
  await d.query(
    `UPDATE categories SET name=$2,description=$3,sort_order=$4,image_media_id=$5,seo_title=$6,seo_description=$7,is_active=$8,parent_id=$9 WHERE id=$1`,
    [id, m.name, m.description, m.sort_order, m.image_media_id ?? null, m.seo_title, m.seo_description, m.is_active, m.parent_id ?? null],
  );
  await audit(d, actor, "category.update", { type: "category", id }, { fields: Object.keys(input) });
}
export async function deleteCategory(d: Db, actor: Actor, id: string) {
  const used = (await d.query("SELECT count(*)::int AS n FROM products WHERE category_id = $1", [id])).rows[0].n;
  if (used > 0) throw conflict("Move or archive the products in this category first.", "category_in_use");
  await d.query("DELETE FROM categories WHERE id = $1", [id]);
  await audit(d, actor, "category.delete", { type: "category", id });
}

// ── Storefront: listing, search, detail ────────────────────
export const SORTS = ["relevance", "price_asc", "price_desc", "new", "popular"] as const;
export type Sort = (typeof SORTS)[number];

export type ListFilters = {
  q?: string; category?: string; type?: string[]; skin?: string[]; finish?: string[]; shade?: string[];
  min?: number; max?: number; availability?: "in_stock" | "all"; sort?: Sort; page?: number; pageSize?: number; includeSamples?: boolean;
};

const esc = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

export async function listProducts(f: ListFilters, d: Db = db) {
  const where: string[] = ["p.status = 'active'"];
  const params: unknown[] = [];
  const P = (v: unknown) => (params.push(v), `$${params.length}`);
  if (!f.includeSamples) where.push("NOT p.is_sample");

  const tokens = (f.q || "").toLowerCase().split(/\s+/).map((t) => t.replace(/[^\p{L}\p{N}.-]/gu, "")).filter(Boolean).slice(0, 6);
  let relevance = "0";
  if (tokens.length) {
    const parts: string[] = [];
    for (const t of tokens) {
      const ph = P(`%${esc(t)}%`);
      where.push(`p.search_text LIKE ${ph}`);
      parts.push(`(CASE WHEN lower(p.name) LIKE ${ph} THEN 10 ELSE 0 END + CASE WHEN lower(coalesce(p.brand,'')) LIKE ${ph} THEN 5 ELSE 0 END + CASE WHEN lower(coalesce(p.product_type,'')) LIKE ${ph} THEN 3 ELSE 1 END)`);
    }
    relevance = parts.join(" + ");
  }
  if (f.category) {
    const ph = P(f.category);
    where.push(`(p.category_id IN (SELECT id FROM categories WHERE slug = ${ph} OR parent_id IN (SELECT id FROM categories WHERE slug = ${ph})))`);
  }
  if (f.type?.length) where.push(`p.product_type = ANY(${P(f.type)})`);
  if (f.skin?.length) where.push(`p.skin_types && ${P(f.skin)}::text[]`);
  if (f.finish?.length) where.push(`(p.finishes && ${P(f.finish)}::text[] OR EXISTS (SELECT 1 FROM variants fv WHERE fv.product_id = p.id AND fv.is_active AND fv.finish = ANY(${P(f.finish)})))`);
  if (f.shade?.length) where.push(`EXISTS (SELECT 1 FROM variants sv WHERE sv.product_id = p.id AND sv.is_active AND sv.shade_family = ANY(${P(f.shade)}))`);
  if (f.min != null) where.push(`agg.max_price >= ${P(f.min)}`);
  if (f.max != null) where.push(`agg.min_price <= ${P(f.max)}`);
  if (f.availability === "in_stock") where.push(`agg.available_units > 0 AND NOT p.manual_unavailable`);

  const order = {
    relevance: tokens.length ? "relevance DESC, popularity DESC, p.created_at DESC" : "popularity DESC, p.created_at DESC",
    price_asc: "agg.min_price ASC, p.name", price_desc: "agg.max_price DESC, p.name", new: "p.created_at DESC", popular: "popularity DESC, p.created_at DESC",
  }[f.sort ?? "relevance"];

  const pageSize = Math.min(Math.max(f.pageSize ?? 24, 1), 60);
  const page = Math.max(f.page ?? 1, 1);
  const base = `
    FROM products p
    JOIN LATERAL (
      SELECT min(v.price_paise) AS min_price, max(v.price_paise) AS max_price,
             COALESCE(sum(GREATEST(v.on_hand - v.reserved, 0)) FILTER (WHERE NOT v.manual_unavailable), 0)::int AS available_units,
             count(*)::int AS variant_count
        FROM variants v WHERE v.product_id = p.id AND v.is_active
    ) agg ON agg.variant_count > 0
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(oi.qty), 0)::int AS popularity
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE oi.product_id = p.id AND o.payment_status IN ('paid','partially_refunded') AND o.status IN ('confirmed','completed')
    ) pop ON true
    WHERE ${where.join(" AND ")}`;
  const total = (await d.query(`SELECT count(*)::int AS n ${base}`, params)).rows[0].n as number;
  const rows = (
    await d.query(
      `SELECT p.id, p.slug, p.name, p.brand, p.short_description, p.product_type, p.is_dev_sample, p.manual_unavailable, p.created_at,
              agg.min_price, agg.max_price, agg.available_units, pop.popularity, (${relevance})::int AS relevance,
              (SELECT m.id FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL AND m.kind = 'image' WHERE pm.product_id = p.id ORDER BY pm.position, m.created_at LIMIT 1) AS image_id,
              (SELECT m.alt_text FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL AND m.kind = 'image' WHERE pm.product_id = p.id ORDER BY pm.position, m.created_at LIMIT 1) AS image_alt,
              (SELECT m.is_placeholder FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL AND m.kind = 'image' WHERE pm.product_id = p.id ORDER BY pm.position, m.created_at LIMIT 1) AS image_is_placeholder,
              COALESCE((SELECT json_agg(json_build_object('hex', s.shade_hex, 'name', s.shade_name) ORDER BY s.position) FROM (SELECT DISTINCT ON (v.shade_hex) v.shade_hex, v.shade_name, v.position FROM variants v WHERE v.product_id = p.id AND v.is_active AND v.shade_hex IS NOT NULL ORDER BY v.shade_hex, v.position LIMIT 8) s), '[]') AS swatches
       ${base} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    )
  ).rows;
  return { items: rows, total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function filterFacets(d: Db = db) {
  const [types, skin, finishes, shades, price] = await Promise.all([
    d.query(`SELECT product_type AS v, count(*)::int AS n FROM products WHERE status='active' AND NOT is_sample AND product_type IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1`),
    d.query(`SELECT s AS v, count(*)::int AS n FROM products, unnest(skin_types) s WHERE status='active' AND NOT is_sample GROUP BY 1 ORDER BY 2 DESC, 1`),
    d.query(`SELECT f AS v, count(*)::int AS n FROM (SELECT unnest(finishes) f FROM products WHERE status='active' AND NOT is_sample UNION ALL SELECT finish FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.is_active AND v.finish IS NOT NULL) x GROUP BY 1 ORDER BY 2 DESC, 1`),
    d.query(`SELECT shade_family AS v, count(*)::int AS n FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.is_active AND v.shade_family IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1`),
    d.query(`SELECT COALESCE(min(price_paise),0)::int AS lo, COALESCE(max(price_paise),0)::int AS hi FROM variants v JOIN products p ON p.id=v.product_id WHERE p.status='active' AND v.is_active`),
  ]);
  return { types: types.rows, skinTypes: skin.rows, finishes: finishes.rows, shadeFamilies: shades.rows, price: price.rows[0] as { lo: number; hi: number } };
}

/** Helpful suggestions when a search/filter returns nothing. Never fabricates results. */
export async function zeroResultSuggestions(q: string | undefined, d: Db = db) {
  const tokens = (q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const alt: { term: string; count: number }[] = [];
  for (const t of tokens.slice(0, 4)) {
    const n = (await d.query(`SELECT count(*)::int AS n FROM products WHERE status='active' AND NOT is_sample AND search_text LIKE $1`, [`%${esc(t)}%`])).rows[0].n;
    if (n > 0) alt.push({ term: t, count: n });
  }
  const cats = (await listCategories(d, { onlyActive: true })).filter((c: any) => c.product_count > 0).slice(0, 6);
  const best = await bestsellers(4, d);
  const fresh = best.length ? [] : (await listProducts({ sort: "new", pageSize: 4 }, d)).items;
  return { alternativeTerms: alt, categories: cats, products: best.length ? best : fresh };
}

/** Bestsellers are derived ONLY from confirmed, paid orders. With no sales yet, returns []. */
export async function bestsellers(limit = 8, d: Db = db) {
  const ids = (
    await d.query(
      `SELECT oi.product_id, sum(oi.qty)::int AS sold
         FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN products p ON p.id = oi.product_id
        WHERE o.payment_status IN ('paid','partially_refunded') AND o.status IN ('confirmed','completed') AND p.status = 'active' AND NOT p.is_sample
        GROUP BY oi.product_id ORDER BY sold DESC LIMIT $1`, [limit],
    )
  ).rows;
  if (!ids.length) return [];
  const listing = await listProducts({ pageSize: 60 }, d);
  const byId = new Map(listing.items.map((i: any) => [i.id, i]));
  return ids.map((r: any) => ({ ...byId.get(r.product_id), sold: r.sold })).filter((x: any) => x.id);
}

export async function newArrivals(limit = 8, d: Db = db) {
  return (await listProducts({ sort: "new", pageSize: limit, availability: "in_stock" }, d)).items;
}

export async function getProductBySlug(slug: string, d: Db = db, opts: { allowDraft?: boolean } = {}) {
  const p = await one(d, `SELECT p.*, c.name AS category_name, c.slug AS category_slug FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.slug = $1`, [slug]);
  if (!p || (!opts.allowDraft && p.status !== "active")) return null;
  const variants = (await d.query(`SELECT * FROM variants WHERE product_id = $1 AND is_active ORDER BY position, name`, [p.id])).rows.map((v: any) => ({
    ...v, available: Math.max(v.on_hand - v.reserved, 0), purchasable: isPurchasable(p, v),
  }));
  const media = (
    await d.query(
      `SELECT m.id, m.kind, m.alt_text, m.focal_x, m.focal_y, m.is_placeholder, m.width, m.height, pm.variant_id, pm.position
         FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL WHERE pm.product_id = $1 ORDER BY pm.position, m.created_at`, [p.id],
    )
  ).rows;
  const rv = (await d.query(`SELECT count(*)::int AS n, COALESCE(avg(rating),0)::float AS avg FROM reviews WHERE product_id = $1 AND status = 'approved'`, [p.id])).rows[0];
  return { ...p, variants, media, review_summary: { count: rv.n as number, average: rv.n ? Math.round(rv.avg * 10) / 10 : null } };
}

export async function relatedProducts(productId: string, limit = 4, d: Db = db) {
  const p = await one(d, "SELECT category_id, product_type FROM products WHERE id = $1", [productId]);
  if (!p) return [];
  const all = (await listProducts({ pageSize: 60, availability: "in_stock" }, d)).items.filter((i: any) => i.id !== productId);
  const ids = (await d.query(`SELECT id FROM products WHERE id <> $1 AND status='active' AND (category_id IS NOT DISTINCT FROM $2 OR product_type IS NOT DISTINCT FROM $3) AND NOT is_sample`, [productId, p.category_id, p.product_type])).rows.map((r: any) => r.id);
  return all.filter((i: any) => ids.includes(i.id)).slice(0, limit);
}

/** Products that curated routines pair with this product (e.g. its cleanser/serum/moisturiser steps). */
export async function routinePairings(productId: string, d: Db = db) {
  const rows = (
    await d.query(
      `SELECT r.id AS routine_id, r.name AS routine_name, rs.label, rs.step_order, p.id AS product_id, p.slug, p.name
         FROM routine_steps mine
         JOIN routines r ON r.id = mine.routine_id AND r.is_active
         JOIN routine_steps rs ON rs.routine_id = r.id AND rs.product_id <> mine.product_id
         JOIN products p ON p.id = rs.product_id AND p.status = 'active'
        WHERE mine.product_id = $1 ORDER BY r.position, rs.step_order LIMIT 8`, [productId],
    )
  ).rows;
  return rows;
}

export async function adminListProducts(d: Db = db, opts: { q?: string; status?: string } = {}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.status) { params.push(opts.status); where.push(`p.status = $${params.length}`); }
  if (opts.q) { params.push(`%${esc(opts.q.toLowerCase())}%`); where.push(`p.search_text LIKE $${params.length}`); }
  return (
    await d.query(
      `SELECT p.id, p.slug, p.name, p.status, p.is_dev_sample, p.manual_unavailable, p.updated_at, c.name AS category_name,
              (SELECT count(*)::int FROM variants v WHERE v.product_id = p.id) AS variant_count,
              (SELECT COALESCE(sum(v.on_hand - v.reserved),0)::int FROM variants v WHERE v.product_id = p.id) AS available_units,
              (SELECT min(v.price_paise) FROM variants v WHERE v.product_id = p.id) AS min_price
         FROM products p LEFT JOIN categories c ON c.id = p.category_id ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.updated_at DESC LIMIT 500`, params,
    )
  ).rows;
}

export async function adminGetProduct(id: string, d: Db = db) {
  const p = await one(d, "SELECT * FROM products WHERE id = $1", [id]);
  if (!p) return null;
  const variants = (await d.query("SELECT * FROM variants WHERE product_id = $1 ORDER BY position, name", [id])).rows;
  const media = (await d.query(`SELECT m.*, pm.variant_id, pm.position FROM product_media pm JOIN media m ON m.id = pm.media_id AND m.deleted_at IS NULL WHERE pm.product_id = $1 ORDER BY pm.position`, [id])).rows;
  return { ...p, variants, media };
}

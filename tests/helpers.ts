import { db, migrate, closePool, withTx } from "@/lib/db";
import { createProduct, createVariant, ProductInput, VariantInput, updateProduct } from "@/server/catalog";
import { updateSetting } from "@/server/settings";
import { hashPassword } from "@/lib/crypto";

export const ACTOR = { id: null as string | null, email: "test", role: "owner" };
let migrated = false;

export async function setupDb() {
  if (!migrated) { await migrate(); migrated = true; }
  const t = await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations'");
  await db.query(`TRUNCATE ${t.rows.map((r: any) => `"${r.tablename}"`).join(",")} RESTART IDENTITY CASCADE`);
  await db.query("INSERT INTO shipping_zones(name, flat_rate_paise, free_threshold_paise, est_days_min, est_days_max, is_default) VALUES ('India', 5900, 49900, 3, 7, true)");
  await db.query(`INSERT INTO settings(key, value) VALUES ('payment', $1)`, [JSON.stringify({ mode: "manual_upi", payee_vpa: "teststore@testbank", payee_name: "Test Store", merchant_category_code: "", attempt_expiry_minutes: 30, require_customer_reference: false })]);
}
export const teardownDb = () => closePool();

export async function staff(role: "owner" | "catalog_manager" | "order_manager" = "order_manager", email = `${role}@example.com`) {
  const r = await db.query("INSERT INTO users(email, password_hash, role, name) VALUES ($1,$2,$3,$4) RETURNING id, email, role", [email, await hashPassword("CorrectHorse-Battery-9"), role, role]);
  return { id: r.rows[0].id as string, email, role, ip: "127.0.0.1" };
}
export async function customer(email = "cust@example.com") {
  const r = await db.query("INSERT INTO users(email, password_hash, role, referral_code) VALUES ($1,$2,'customer',$3) RETURNING id", [email, await hashPassword("CorrectHorse-Battery-9"), "REF" + Math.random().toString(36).slice(2, 7).toUpperCase()]);
  return r.rows[0].id as string;
}

let seq = 0;
export async function product(opts: { name?: string; price?: number; stock?: number; status?: "active" | "draft"; variants?: { name: string; price: number; stock: number }[]; category?: string | null } = {}) {
  seq++;
  const p = await createProduct(db, ACTOR, ProductInput.parse({ name: opts.name ?? `Test Product ${seq}`, status: "draft", category_id: opts.category ?? null }));
  const vs = opts.variants ?? [{ name: "Default", price: opts.price ?? 59900, stock: opts.stock ?? 10 }];
  const variantIds: string[] = [];
  for (const v of vs) {
    const r = await createVariant(db, ACTOR, p.id, VariantInput.parse({ sku: `SKU-${seq}-${variantIds.length}-${Math.random().toString(36).slice(2, 6)}`, name: v.name, price_paise: v.price, initial_stock: v.stock }));
    variantIds.push(r.id);
  }
  if ((opts.status ?? "active") === "active") await updateProduct(db, ACTOR, p.id, { status: "active" });
  return { productId: p.id, slug: p.slug, variantId: variantIds[0], variantIds };
}

export const address = (over: Record<string, unknown> = {}) => ({
  full_name: "Asha Rao", phone: "9876543210", line1: "12 MG Road", line2: null, landmark: null, city: "Bengaluru", state: "Karnataka" as const, pincode: "560001", ...over,
});
export const stock = async (variantId: string) => (await db.query("SELECT on_hand, reserved FROM variants WHERE id = $1", [variantId])).rows[0] as { on_hand: number; reserved: number };
export { withTx, db, updateSetting };

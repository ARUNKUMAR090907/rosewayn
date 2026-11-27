import { z } from "zod";
import { route } from "../router";
import { db } from "@/lib/db";
import { notFound } from "@/lib/errors";
import { AddressInput, listOrdersForUser, orderDetail, reorderPlan } from "../orders";
import { cancelOrder } from "../fulfillment";
import { deleteCustomerAccount } from "../auth";
import { addToCart, resolveCart } from "../cart";
import { createReview, deleteSavedRoutine, getPreferences, listReminders, listSavedRoutines, removeReminder, renameSavedRoutine, reviewableItems, saveRoutine, setPreferences, setReminder, toggleWishlist, wishlistProducts, myCredits } from "../engagement";
import { loyaltyBalance, loyaltyHistory } from "../loyalty";
import { clearCookieHeader, COOKIE_CUSTOMER } from "@/lib/session";

const C = { customer: "required" as const };
const uid = (c: any) => c.customer.user.id as string;

route("GET", "/account", C, async (c) => {
  const u = c.customer!.user;
  const addresses = (await db.query("SELECT id, full_name, phone, line1, line2, landmark, city, state, pincode, is_default FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC", [u.id])).rows;
  return { user: { id: u.id, email: u.email, name: u.name, phone: u.phone, birth_month: u.birth_month, referral_code: u.referral_code }, addresses, points: await loyaltyBalance(db, u.id) };
});
route("PATCH", "/account", { ...C, body: z.object({ name: z.string().trim().max(100).optional(), phone: z.string().trim().max(20).optional() }) }, async (c) => {
  await db.query("UPDATE users SET name = COALESCE($2, name), phone = COALESCE($3, phone) WHERE id = $1", [uid(c), c.body.name ?? null, c.body.phone ?? null]);
  return { ok: true };
});
route("DELETE", "/account", { ...C, body: z.object({ confirm: z.literal("DELETE") }) }, async (c) => {
  await deleteCustomerAccount(uid(c), c.ip);
  c.cookies.push(clearCookieHeader(COOKIE_CUSTOMER));
  return { ok: true };
});

route("GET", "/account/orders", C, async (c) => ({ orders: await listOrdersForUser(uid(c)) }));
route("GET", "/account/orders/:number", C, async (c) => {
  const o = (await db.query("SELECT * FROM orders WHERE number = $1 AND user_id = $2", [c.params.number.toUpperCase(), uid(c)])).rows[0];
  if (!o) throw notFound("We couldn't find that order.");
  return orderDetail(o);
});
route("POST", "/account/orders/:number/reorder", C, async (c) => {
  // Revalidated against current price and stock; nothing is added blindly.
  const plan = await reorderPlan(uid(c), c.params.number);
  const cart = (await resolveCart(c.req, uid(c), { create: true }))!;
  for (const l of plan) if (l.addedQty > 0) await addToCart(cart.id, l.variantId, l.addedQty).catch(() => { l.addedQty = 0; l.status = "unavailable"; });
  return { items: plan };
});

route("POST", "/account/addresses", { ...C, body: z.object({ address: AddressInput, isDefault: z.boolean().default(false) }) }, async (c) => {
  const n = (await db.query("SELECT count(*)::int AS n FROM addresses WHERE user_id = $1", [uid(c)])).rows[0].n;
  if (n >= 10) throw notFound("You can save up to 10 addresses.");
  if (c.body.isDefault) await db.query("UPDATE addresses SET is_default = false WHERE user_id = $1", [uid(c)]);
  const a = c.body.address;
  const r = await db.query("INSERT INTO addresses(user_id, full_name, phone, line1, line2, landmark, city, state, pincode, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [uid(c), a.full_name, a.phone, a.line1, a.line2, a.landmark, a.city, a.state, a.pincode, c.body.isDefault]);
  return { id: r.rows[0].id };
});
route("DELETE", "/account/addresses/:id", C, async (c) => { await db.query("DELETE FROM addresses WHERE id = $1 AND user_id = $2", [c.params.id, uid(c)]); return { ok: true }; });

route("GET", "/account/wishlist", C, async (c) => ({ items: await wishlistProducts(uid(c)) }));
route("POST", "/account/wishlist", { ...C, body: z.object({ productId: z.string().uuid() }) }, async (c) => toggleWishlist(uid(c), c.body.productId));

route("GET", "/account/routines", C, async (c) => ({ routines: await listSavedRoutines(uid(c)) }));
route("POST", "/account/routines", { ...C, body: z.object({ name: z.string().max(80), variantIds: z.array(z.string().uuid()).max(15) }) }, async (c) => saveRoutine(uid(c), c.body.name, c.body.variantIds));
route("PATCH", "/account/routines/:id", { ...C, body: z.object({ name: z.string().max(80) }) }, async (c) => { await renameSavedRoutine(uid(c), c.params.id, c.body.name); return { ok: true }; });
route("DELETE", "/account/routines/:id", C, async (c) => { await deleteSavedRoutine(uid(c), c.params.id); return { ok: true }; });

route("GET", "/account/shelf", C, async (c) => ({ reminders: await listReminders(uid(c)) }));
route("POST", "/account/shelf/reminder", { ...C, body: z.object({ variantId: z.string().uuid(), intervalDays: z.number().int() }) }, async (c) => { await setReminder(uid(c), c.customer!.user.email, c.body.variantId, c.body.intervalDays, c.ip); return { ok: true }; });
route("DELETE", "/account/shelf/reminder/:variantId", C, async (c) => { await removeReminder(uid(c), c.params.variantId); return { ok: true }; });

route("GET", "/account/preferences", C, async (c) => getPreferences(uid(c), c.customer!.user.email));
route("PUT", "/account/preferences", { ...C, body: z.object({ consent: z.record(z.string(), z.boolean()).optional(), birth_month: z.number().int().min(1).max(12).nullable().optional() }) }, async (c) => {
  await setPreferences(uid(c), c.customer!.user.email, c.body as any, c.ip);
  return { ok: true };
});

route("GET", "/account/loyalty", C, async (c) => ({ balance: await loyaltyBalance(db, uid(c)), history: await loyaltyHistory(uid(c)), credits: await myCredits(uid(c)) }));
route("GET", "/account/reviewable", C, async (c) => ({ items: await reviewableItems(uid(c)) }));
route("POST", "/account/reviews", { ...C, body: z.object({ orderItemId: z.coerce.number().or(z.string()), rating: z.number().int().min(1).max(5), title: z.string().max(120).optional(), body: z.string().max(3000).optional() }) }, async (c) =>
  createReview(uid(c), { ...c.body, orderItemId: String(c.body.orderItemId) } as any));
route("POST", "/account/orders/:number/cancel", { ...C, body: z.object({ reason: z.string().max(300).optional() }) }, async (c) => {
  const o = (await db.query("SELECT id FROM orders WHERE number = $1 AND user_id = $2", [c.params.number.toUpperCase(), uid(c)])).rows[0];
  if (!o) throw notFound("We couldn't find that order.");
  await cancelOrder(null, o.id, c.body.reason || "Cancelled by customer", { byCustomer: true });
  return { ok: true };
});

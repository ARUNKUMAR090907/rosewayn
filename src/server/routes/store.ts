import fs from "node:fs";
import { Readable } from "node:stream";
import QRCode from "qrcode";
import { z } from "zod";
import { route } from "../router";
import { db, checkDatabaseHealth } from "@/lib/db";
import { getStorageProvider } from "../storage/index";
import { getEmailProvider } from "../email/index";
import { env } from "@/lib/env";
import { AppError, badRequest, notFound } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { bestsellers, filterFacets, getProductBySlug, listCategories, listProducts, newArrivals, relatedProducts, routinePairings, zeroResultSuggestions, SORTS, type Sort } from "../catalog";
import { addToCart, cartCount, cartView, clearCart, removeFromCart, resolveCart, setCartCoupon, setCartQty } from "../cart";
import { CheckoutInput, createOrder, getOrderForCustomer, orderDetail } from "../orders";
import { submitPayment, paymentsConfigured } from "../payments";
import { cancelOrder } from "../fulfillment";
import { readMediaFile, saveEvidence } from "../storage";
import { getHome, getPage, PAGE_SLUGS } from "../content";
import { getPublicSettings, getPaymentSettings } from "../settings";
import { reviewsForProduct, reportReview, recommendRoutine, listKits, listSamples } from "../engagement";
import { signupBackInStock, unsubscribeByToken } from "../notifications";
import { emitEvent } from "../analytics";
import { loyaltyBalance } from "../loyalty";
import { dispatchDue, scheduleAbandonedCheckoutReminders, scheduleBirthdayOffers, scheduleReplenishmentReminders } from "../notifications";
import { expireStaleOrders } from "../payments";
import { purgeRateLimits } from "@/lib/rate-limit";

// ── File serving with Range support (video seeking) ────────
export function serveFile(req: Request, filePath: string, mime: string, size: number, cache: string): Response {
  const headers: Record<string, string> = { "content-type": mime, "accept-ranges": "bytes", "cache-control": cache, "x-content-type-options": "nosniff", "content-disposition": "inline" };
  const range = req.headers.get("range");
  const m = range && /^bytes=(\d*)-(\d*)$/.exec(range);
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(size - Number(m[2]), 0);
    let end = m[1] && m[2] ? Number(m[2]) : size - 1;
    end = Math.min(end, size - 1);
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${size}` } });
    const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end })) as unknown as ReadableStream;
    return new Response(stream, { status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  const stream = Readable.toWeb(fs.createReadStream(filePath)) as unknown as ReadableStream;
  return new Response(stream, { status: 200, headers: { ...headers, "content-length": String(size) } });
}

route("GET", "/media/:id", {}, async (c) => {
  if (!/^[0-9a-f-]{36}$/i.test(c.params.id)) throw notFound("Not found.");
  const w = Number(c.query.get("w")) || undefined;
  const f = await readMediaFile(c.params.id, w);
  if (!f?.filePath) throw notFound("Not found.");
  return serveFile(c.req, f.filePath, f.mime, f.bytes, "public, max-age=31536000, immutable");
});

// ── Public Health & Readiness Endpoint ──────────────────────
route("GET", "/health", {}, async () => {
  const dbHealth = await checkDatabaseHealth();
  const storageProvider = getStorageProvider();
  const storageHealth = await storageProvider.checkHealth();
  const emailProvider = getEmailProvider();
  const emailHealth = await emailProvider.checkHealth();

  const isHealthy = dbHealth.ok && storageHealth.ok;
  return {
    status: isHealthy ? "healthy" : "degraded",
    version: "0.1.0",
    uptimeSec: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    services: {
      database: {
        status: dbHealth.ok ? "connected" : "error",
        latencyMs: dbHealth.latencyMs,
      },
      storage: {
        status: storageHealth.ok ? "connected" : "degraded",
        driver: storageProvider.name,
        latencyMs: storageHealth.latencyMs,
      },
      email: {
        status: emailHealth.ok ? "ready" : "degraded",
        provider: emailProvider.name,
      },
    },
  };
});

// ── Catalog ────────────────────────────────────────────────
const csv = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12) : undefined);
const num = (v: string | null) => (v && /^\d+$/.test(v) ? Number(v) : undefined);

route("GET", "/products", { rate: { key: "catalog", limit: 300, windowSec: 60 } }, async (c) => {
  const q = c.query;
  const sort = (SORTS as readonly string[]).includes(q.get("sort") ?? "") ? (q.get("sort") as Sort) : undefined;
  const filters = {
    q: q.get("q")?.slice(0, 80) || undefined, category: q.get("category") || undefined, type: csv(q.get("type")), skin: csv(q.get("skin")), finish: csv(q.get("finish")), shade: csv(q.get("shade")),
    min: num(q.get("min")), max: num(q.get("max")), availability: q.get("availability") === "in_stock" ? ("in_stock" as const) : ("all" as const), sort, page: num(q.get("page")) ?? 1,
  };
  const res = await listProducts(filters);
  const suggestions = (res as any).total === 0 ? await zeroResultSuggestions(filters.q) : null;
  if (filters.q) await emitEvent(db, "search", { has_results: (res as any).total > 0, results: (res as any).total }).catch(() => {});
  return { ...res, suggestions };
});
route("GET", "/products/facets", {}, async () => filterFacets());
route("GET", "/categories", {}, async () => ({ categories: await listCategories(db, { onlyActive: true }) }));
route("GET", "/products/:slug", { customer: "optional" }, async (c) => {
  const p = await getProductBySlug(c.params.slug);
  if (!p) throw notFound("We couldn't find that product.");
  const [related, pairings, reviews] = await Promise.all([relatedProducts(p.id), routinePairings(p.id), reviewsForProduct(p.id)]);
  return { product: p, related, pairings, reviews };
});
route("GET", "/home", {}, async () => getHome());
route("GET", "/settings/public", {}, async () => getPublicSettings());
route("GET", "/pages/:slug", {}, async (c) => {
  if (!(PAGE_SLUGS as readonly string[]).includes(c.params.slug)) throw notFound("Page not found.");
  const p = await getPage(c.params.slug);
  if (!p) throw notFound("Page not found.");
  return p;
});
route("GET", "/arrivals", {}, async () => ({ items: await newArrivals(12) }));
route("GET", "/bestsellers", {}, async () => ({ items: await bestsellers(12) }));
route("GET", "/finder", { rate: { key: "finder", limit: 60, windowSec: 600 } }, async (c) => {
  const q = c.query;
  const r = await recommendRoutine({ skinType: q.get("skin") || undefined, budgetPaise: num(q.get("budget")), steps: num(q.get("steps")), finish: q.get("finish") || undefined });
  await emitEvent(db, "routine_finder_completed", {}).catch(() => {});
  return r;
});
route("GET", "/kits", {}, async () => ({ kits: await listKits() }));
route("GET", "/samples", {}, async () => listSamples());

// ── Cart (server-side; cookie holds only an opaque token) ──
const Line = z.object({ variantId: z.string().uuid(), qty: z.number().int().min(1).max(20), bundleId: z.string().uuid().nullable().optional() });

route("GET", "/cart", { customer: "optional" }, async (c) => {
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  if (cart?.setCookie) c.cookies.push(cart.setCookie);
  const pin = c.query.get("pincode");
  return { ...(await cartView(cart, { pincode: pin && /^\d{6}$/.test(pin) ? pin : null, email: c.customer?.user.email ?? null, redeemPoints: num(c.query.get("points")) })), coupon: cart?.couponCode ?? null };
});
route("GET", "/cart/count", { customer: "optional" }, async (c) => {
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  return { count: await cartCount(cart?.id) };
});
route("POST", "/cart/items", { customer: "optional", body: Line, rate: { key: "cart", limit: 120, windowSec: 60 } }, async (c) => {
  const cart = (await resolveCart(c.req, c.customer?.user.id ?? null, { create: true }))!;
  if (cart.setCookie) c.cookies.push(cart.setCookie);
  await addToCart(cart.id, c.body.variantId, c.body.qty, c.body.bundleId ?? null);
  await emitEvent(db, "add_to_cart", { variant_id: c.body.variantId, qty: c.body.qty }).catch(() => {});
  return { ok: true, count: await cartCount(cart.id) };
});
route("PATCH", "/cart/items", { customer: "optional", body: z.object({ variantId: z.string().uuid(), qty: z.number().int().min(0).max(20), bundleId: z.string().uuid().nullable().optional() }) }, async (c) => {
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  if (!cart) return { ok: true, count: 0 };
  if (c.body.qty === 0) await removeFromCart(cart.id, c.body.variantId, c.body.bundleId ?? null);
  else await setCartQty(cart.id, c.body.variantId, c.body.qty, c.body.bundleId ?? null);
  return { ok: true, count: await cartCount(cart.id) };
});
route("DELETE", "/cart/items", { customer: "optional", body: z.object({ variantId: z.string().uuid(), bundleId: z.string().uuid().nullable().optional() }) }, async (c) => {
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  if (cart) await removeFromCart(cart.id, c.body.variantId, c.body.bundleId ?? null);
  return { ok: true };
});
route("POST", "/cart/coupon", { customer: "optional", body: z.object({ code: z.string().max(40).nullable() }), rate: { key: "coupon", limit: 30, windowSec: 600 } }, async (c) => {
  const cart = (await resolveCart(c.req, c.customer?.user.id ?? null, { create: true }))!;
  if (cart.setCookie) c.cookies.push(cart.setCookie);
  await setCartCoupon(cart.id, c.body.code);
  return { ok: true };
});
route("POST", "/cart/quote", { customer: "optional", body: z.object({ pincode: z.string().regex(/^\d{6}$/).nullable().optional(), email: z.string().max(254).nullable().optional(), redeemPoints: z.number().int().min(0).max(1_000_000).optional() }) }, async (c) => {
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  return cartView(cart, { pincode: c.body.pincode ?? null, email: c.customer?.user.email ?? c.body.email ?? null, redeemPoints: c.body.redeemPoints });
});
route("GET", "/loyalty", { customer: "required" }, async (c) => ({ balance: await loyaltyBalance(db, c.customer!.user.id) }));

// ── Checkout ───────────────────────────────────────────────
route("GET", "/checkout/config", {}, async () => {
  const p = await getPaymentSettings();
  return { paymentsConfigured: await paymentsConfigured(), mode: p.mode, payeeName: p.payee_name, reservationNote: "Items are held for you while you complete payment. Stock is held, not guaranteed, until payment is verified." };
});

route("POST", "/checkout", { customer: "optional", body: CheckoutInput, rate: { key: "checkout", limit: 30, windowSec: 600 } }, async (c) => {
  const r = await createOrder(c.body, { userId: c.customer?.user.id ?? null, ip: c.ip });
  const cart = await resolveCart(c.req, c.customer?.user.id ?? null, { create: false });
  if (cart && !r.replay) await clearCart(cart.id);
  await emitEvent(db, "begin_checkout", {}).catch(() => {});
  return { number: r.number, accessToken: r.accessToken, replay: r.replay };
});

// ── Orders (owner or secret-token holder only; others get 404) ──
async function accessOrder(c: any) {
  const token = c.query.get("t") || c.req.headers.get("x-order-token");
  await rateLimit(`order-view:${c.ip}`, 120, 600);
  return getOrderForCustomer(c.params.number, { token, userId: c.customer?.user.id ?? null });
}
route("GET", "/orders/:number", { customer: "optional" }, async (c) => orderDetail(await accessOrder(c)));

route("GET", "/orders/:number/qr", { customer: "optional" }, async (c) => {
  const o = await accessOrder(c);
  const d = await orderDetail(o);
  if (!d.payment?.upi_uri || d.payment_status === "paid") throw notFound("No payment is open for this order.");
  const svg = await QRCode.toString(d.payment.upi_uri, { type: "svg", margin: 2, errorCorrectionLevel: "M" });
  return new Response(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "private, no-store" } });
});

route("POST", "/orders/:number/payment", { customer: "optional", body: z.object({ utr: z.string().max(40).nullable().optional(), evidenceId: z.string().uuid().nullable().optional(), note: z.string().max(500).nullable().optional() }), rate: { key: "pay-submit", limit: 20, windowSec: 600 } }, async (c) => {
  const o = await accessOrder(c);
  if (c.body.evidenceId) {
    const ev = await db.query("SELECT 1 FROM payment_evidence WHERE id = $1 AND order_id = $2", [c.body.evidenceId, o.id]);
    if (!ev.rowCount) throw badRequest("That upload does not belong to this order.");
  }
  const r = await submitPayment(db, o.id, { ...c.body, ip: c.ip });
  return {
    state: r.state,
    message: r.state === "awaiting_verification"
      ? "Payment submitted — awaiting verification. We confirm your order only after we see the money in our bank account. This is usually quick, but can take longer outside working hours."
      : "Thanks. Because the payment window had ended, our team will review this manually. Your order is not confirmed yet.",
  };
});

route("POST", "/orders/:number/evidence", { customer: "optional", rate: { key: "evidence", limit: 15, windowSec: 600 } }, async (c) => {
  const o = await accessOrder(c);
  const len = Number(c.req.headers.get("content-length") || 0);
  if (len > env().maxEvidenceBytes + 64 * 1024) throw new AppError("too_large", "That file is too large.", 413);
  const form = await c.req.formData();
  const f = form.get("file");
  if (!(f instanceof File)) throw badRequest("Choose a file to upload.");
  const r = await saveEvidence(db, o.id, Buffer.from(await f.arrayBuffer()));
  return { id: r.id };
});

route("POST", "/orders/:number/cancel", { customer: "optional", body: z.object({ reason: z.string().max(300).optional() }) }, async (c) => {
  const o = await accessOrder(c);
  await cancelOrder(null, o.id, c.body.reason || "Cancelled by customer", { byCustomer: true });
  return { ok: true };
});

// ── Engagement (public parts) ──────────────────────────────
route("POST", "/reviews/:id/report", { customer: "optional", body: z.object({ reason: z.string().min(3).max(300) }), rate: { key: "review-report", limit: 10, windowSec: 3600 } }, async (c) => {
  await reportReview(c.params.id, c.customer?.user.id ?? null, c.ip, c.body.reason);
  return { ok: true };
});
route("POST", "/back-in-stock", { customer: "optional", body: z.object({ variantId: z.string().uuid(), email: z.string().max(254) }), rate: { key: "bis", limit: 10, windowSec: 3600 } }, async (c) =>
  signupBackInStock(db, { variantId: c.body.variantId, email: c.body.email, userId: c.customer?.user.id ?? null, ip: c.ip }));
route("POST", "/unsubscribe", { body: z.object({ token: z.string().min(10).max(600) }), rate: { key: "unsub", limit: 20, windowSec: 600 } }, async (c) => {
  await unsubscribeByToken(c.body.token, c.ip);
  return { ok: true };
});
route("POST", "/analytics", { body: z.object({ name: z.string().max(40), props: z.record(z.string(), z.any()).optional() }), maxBodyBytes: 2048, rate: { key: "analytics", limit: 120, windowSec: 60 } }, async (c) => {
  await emitEvent(db, c.body.name, c.body.props ?? {});
  return { ok: true };
});

// ── Scheduled jobs (call from cron with the JOB_SECRET) ────
route("POST", "/jobs/run", { rate: { key: "jobs", limit: 30, windowSec: 600 } }, async (c) => {
  const secret = env().jobSecret;
  const given = c.req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const { timingSafeEq } = await import("@/lib/crypto");
  if (!secret || secret.length < 16 || !timingSafeEq(given, secret)) throw new AppError("forbidden", "Not allowed.", 403);
  const expired = await expireStaleOrders();
  await scheduleAbandonedCheckoutReminders(db);
  await scheduleReplenishmentReminders(db);
  await scheduleBirthdayOffers(db);
  const dispatched = await dispatchDue(db);
  await purgeRateLimits();
  return { expired, dispatched };
});

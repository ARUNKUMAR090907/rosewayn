import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { dispatch, loadRoutes } from "@/server/router";
import { createSession } from "@/lib/session";
import { setupDb, teardownDb, staff, customer, product, address } from "./helpers";
import fs from "node:fs";

beforeEach(setupDb);
afterAll(teardownDb);

const ORIGIN = "http://localhost:3000";
async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string>; raw?: BodyInit } = {}) {
  const headers: Record<string, string> = { origin: ORIGIN, host: "localhost:3000", ...(opts.headers ?? {}) };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const req = new Request(ORIGIN + "/api" + path, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) });
  const res = await dispatch(req, path.split("?")[0].split("/").filter(Boolean));
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, res };
}
const adminCookie = async (u: { id: string }, mfa = true) => `mb_admin=${(await createSession(db, u.id, "admin", { mfaVerified: mfa })).token}`;
const custCookie = async (id: string) => `mb_sess=${(await createSession(db, id, "customer", { mfaVerified: true })).token}`;
const sample = (pattern: string) => pattern.replace(/:id|:variantId|:attemptId|:mediaId/g, "00000000-0000-0000-0000-000000000000").replace(/:number/g, "MBXXXXXXXX").replace(/:slug|:key/g, "x");

describe("RBAC: every /admin route is enforced on the server", () => {
  it("rejects anonymous callers on every admin route except the sign-in endpoint", async () => {
    const routes = await loadRoutes();
    const admin = routes.filter((r) => r.pattern.startsWith("/admin"));
    expect(admin.length).toBeGreaterThan(60);
    for (const r of admin) {
      if (r.anonymousAdmin) continue;
      const out = await call(r.method, sample(r.pattern), { body: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
      expect(out.status, `${r.method} ${r.pattern}`).toBe(401);
    }
  });

  it("rejects customers and pending-MFA staff on every permissioned admin route", async () => {
    const routes = (await loadRoutes()).filter((r) => r.pattern.startsWith("/admin") && r.staff && !r.pattern.startsWith("/admin/auth") && r.pattern !== "/admin/me");
    const cust = await customer("c@example.com");
    const pending = await staff("owner", "pending@example.com");
    for (const r of routes) {
      const a = await call(r.method, sample(r.pattern), { cookie: await custCookie(cust), body: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
      expect([401, 403], `customer ${r.method} ${r.pattern}`).toContain(a.status);
      const b = await call(r.method, sample(r.pattern), { cookie: await adminCookie(pending, false), body: r.method === "GET" || r.method === "DELETE" ? undefined : {} });
      expect(b.status, `pending-mfa ${r.method} ${r.pattern}`).toBe(401);
    }
  });

  it("enforces role separation", async () => {
    const cat = await staff("catalog_manager"), ord = await staff("order_manager"), owner = await staff("owner");
    const catC = await adminCookie(cat), ordC = await adminCookie(ord), ownC = await adminCookie(owner);
    expect((await call("GET", "/admin/orders", { cookie: catC })).status).toBe(403);
    expect((await call("GET", "/admin/products", { cookie: ordC })).status).toBe(403);
    expect((await call("GET", "/admin/payments", { cookie: catC })).status).toBe(403);
    expect((await call("GET", "/admin/audit", { cookie: ordC })).status).toBe(403);
    expect((await call("GET", "/admin/users", { cookie: ordC })).status).toBe(403);
    expect((await call("GET", "/admin/export/orders.csv", { cookie: catC })).status).toBe(403);
    expect((await call("GET", "/admin/orders", { cookie: ordC })).status).toBe(200);
    expect((await call("GET", "/admin/products", { cookie: catC })).status).toBe(200);
    expect((await call("GET", "/admin/audit", { cookie: ownC })).status).toBe(200);
  });

  it("registration of an unprotected admin route throws", async () => {
    const { route } = await import("@/server/router");
    expect(() => route("GET", "/admin/oops", {}, async () => ({}))).toThrow(/permission/);
  });

  it("blocks cross-site state-changing requests", async () => {
    const owner = await staff("owner");
    const r = await call("POST", "/admin/auth/logout", { cookie: await adminCookie(owner), headers: { origin: "https://evil.example" } });
    expect(r.status).toBe(403);
  });
});

describe("payment destination is owner-only, needs recent reauth, and is audited", () => {
  it("order manager cannot; owner needs reauth; success writes history + audit", async () => {
    const om = await staff("order_manager"), owner = await staff("owner");
    const body = { payee_vpa: "newshop@okbank", payee_name: "New Shop", reason: "Moved to the business account" };
    expect((await call("PUT", "/admin/payment-settings", { cookie: await adminCookie(om), body })).status).toBe(403);
    const oc = await adminCookie(owner);
    const stale = await call("PUT", "/admin/payment-settings", { cookie: oc, body });
    expect(stale.status).toBe(403);
    expect(stale.json.error.code).toBe("reauth_required");
    await db.query("UPDATE sessions SET reauth_at = now()");
    const ok = await call("PUT", "/admin/payment-settings", { cookie: oc, body });
    expect(ok.status).toBe(200);
    expect((await db.query("SELECT new_vpa FROM payment_destination_history")).rows[0].new_vpa).toBe("newshop@okbank");
    expect((await db.query("SELECT 1 FROM audit_logs WHERE action = 'payment.destination.change'")).rowCount).toBe(1);
    // the generic settings endpoint can never touch payment
    const via = await call("PUT", "/admin/settings/payment", { cookie: oc, body: { payee_vpa: "evil@bank" } });
    expect(via.status).toBe(400);
  });
});

describe("acceptance 1+2: admin creates a product and the storefront shows it; media persists", () => {
  it("create → publish → visible; draft hidden; uploaded image served and survives re-read", async () => {
    const cat = await staff("catalog_manager");
    const c = await adminCookie(cat);
    const made = await call("POST", "/admin/products", { cookie: c, body: { name: "Rose Glow Serum", status: "draft" } });
    expect(made.status).toBe(200);
    const pid = made.json.id;
    const v = await call("POST", `/admin/products/${pid}/variants`, { cookie: c, body: { sku: "RGS-30", name: "30 ml", price_paise: 129900, initial_stock: 12 } });
    expect(v.status).toBe(200);
    expect((await call("GET", "/products/rose-glow-serum")).status).toBe(404); // draft is invisible
    expect((await call("PATCH", `/admin/products/${pid}`, { cookie: c, body: { status: "active" } })).status).toBe(200);
    const shown = await call("GET", "/products/rose-glow-serum");
    expect(shown.status).toBe(200);
    expect(shown.json.product.variants[0].price_paise).toBe(129900);
    expect((await call("GET", "/products?q=rose")).json.items.map((i: any) => i.slug)).toContain("rose-glow-serum");

    // upload a real PNG, attach, fetch it back
    const sharp = (await import("sharp")).default;
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#d8a7b1" } }).png().toBuffer();
    const fd = new FormData();
    fd.set("file", new File([new Uint8Array(png)], "p.png", { type: "image/png" })); fd.set("alt", "Rose serum bottle");
    const up = await call("POST", "/admin/media", { cookie: c, raw: fd });
    expect(up.status).toBe(200);
    await call("POST", `/admin/products/${pid}/media`, { cookie: c, body: { mediaId: up.json.id } });
    const img = await call("GET", `/media/${up.json.id}`);
    expect(img.status).toBe(200);
    expect(img.res.headers.get("content-type")).toBe("image/webp");
    const again = (await call("GET", "/products/rose-glow-serum")).json.product;
    expect(again.media[0].id).toBe(up.json.id);
    expect(again.media[0].alt_text).toBe("Rose serum bottle");
  });

  it("rejects a disguised non-image upload", async () => {
    const c = await adminCookie(await staff("catalog_manager"));
    const fd = new FormData();
    fd.set("file", new File([Buffer.from("<script>alert(1)</script>")], "x.png", { type: "image/png" }));
    const up = await call("POST", "/admin/media", { cookie: c, raw: fd });
    expect(up.status).toBe(400);
  });

  it("serves video with HTTP Range support", async () => {
    const c = await adminCookie(await staff("catalog_manager"));
    // minimal ftyp box is enough for sniffing
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(200, 1)]);
    const fd = new FormData(); fd.set("file", new File([new Uint8Array(mp4)], "h.mp4", { type: "video/mp4" }));
    const up = await call("POST", "/admin/media", { cookie: c, raw: fd });
    expect(up.status).toBe(200);
    const part = await call("GET", `/media/${up.json.id}`, { headers: { range: "bytes=0-9" } });
    expect(part.status).toBe(206);
    expect(part.res.headers.get("content-range")).toMatch(/^bytes 0-9\//);
    expect(part.res.headers.get("content-type")).toBe("video/mp4");
  });
});

describe("acceptance 11: orders are private", () => {
  it("a customer cannot read another customer's order; the token holder can; others get 404", async () => {
    const p = await product({ price: 100000, stock: 5 });
    const a = await customer("a@example.com"), b = await customer("b@example.com");
    const ck = await custCookie(a);
    const co = await call("POST", "/checkout", { cookie: ck, body: { email: "a@example.com", address: address(), checkoutKey: "key-key-key-key-key-1", lines: [{ variantId: p.variantId, qty: 1 }] } });
    expect(co.status).toBe(200);
    const num = co.json.number, token = co.json.accessToken;
    expect((await call("GET", `/orders/${num}`, { cookie: ck })).status).toBe(200);
    expect((await call("GET", `/orders/${num}`, { cookie: await custCookie(b) })).status).toBe(404);
    expect((await call("GET", `/orders/${num}`)).status).toBe(404);
    expect((await call("GET", `/orders/${num}?t=wrong-wrong-wrong-wrong`)).status).toBe(404);
    expect((await call("GET", `/orders/${num}?t=${token}`)).status).toBe(200);
    expect((await call("GET", `/account/orders/${num}`, { cookie: await custCookie(b) })).status).toBe(404);
    expect((await call("GET", `/orders/${num}/qr?t=${token}`)).res.headers.get("content-type")).toBe("image/svg+xml");
    // evidence is never publicly reachable
    expect((await call("GET", "/admin/evidence/00000000-0000-0000-0000-000000000000")).status).toBe(401);
  });

  it("guest checkout works and a payment claim stays 'awaiting verification' — never confirmed", async () => {
    const p = await product({ price: 80000, stock: 3 });
    const co = await call("POST", "/checkout", { body: { email: "guest@example.com", address: address(), checkoutKey: "guest-key-guest-key-1", lines: [{ variantId: p.variantId, qty: 1 }] } });
    expect(co.status).toBe(200);
    const sub = await call("POST", `/orders/${co.json.number}/payment?t=${co.json.accessToken}`, { body: { utr: "123456789012" } });
    expect(sub.json.state).toBe("awaiting_verification");
    const o = await call("GET", `/orders/${co.json.number}?t=${co.json.accessToken}`);
    expect(o.json.status).toBe("pending_payment");
    expect(o.json.payment_status).toBe("awaiting_verification");
  });
});

describe("acceptance 15: notifications, consent, unsubscribe", () => {
  it("back-in-stock signup records consent; unsubscribe link withdraws it and cancels pending signups", async () => {
    const p = await product({ stock: 0 });
    const r = await call("POST", "/back-in-stock", { body: { variantId: p.variantId, email: "Wish@Example.com" } });
    expect(r.status).toBe(200);
    expect((await db.query("SELECT status FROM consent_records WHERE purpose='back_in_stock'")).rows[0].status).toBe("granted");
    const { unsubscribeToken } = await import("@/server/notifications");
    const u = await call("POST", "/unsubscribe", { body: { token: unsubscribeToken("wish@example.com") } });
    expect(u.status).toBe(200);
    expect((await db.query("SELECT status FROM back_in_stock_signups")).rows[0].status).toBe("cancelled");
    expect((await call("POST", "/unsubscribe", { body: { token: "x".repeat(40) } })).status).toBe(400);
  });
  it("the jobs endpoint refuses without the secret", async () => {
    expect((await call("POST", "/jobs/run")).status).toBe(403);
    expect((await call("POST", "/jobs/run", { headers: { authorization: "Bearer nope" } })).status).toBe(403);
  });
});

describe("misc safety", () => {
  it("unknown routes 404 and wrong methods 405; analytics drops unknown props", async () => {
    expect((await call("GET", "/nope")).status).toBe(404);
    expect((await call("DELETE", "/home")).status).toBe(405);
    await call("POST", "/analytics", { body: { name: "product_view", props: { email: "a@b.com", product_id: "not-a-uuid" } } });
    const rows = (await db.query("SELECT props FROM analytics_events")).rows;
    expect(JSON.stringify(rows)).not.toContain("a@b.com");
  });
  it("CSV export neutralises spreadsheet formulas", async () => {
    const { csvCell } = await import("@/server/reports");
    expect(csvCell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvCell("+1")).toBe("'+1");
    void fs;
  });
});

import { z } from "zod";
import { route } from "../router";
import { db, withTx } from "@/lib/db";
import { notFound, badRequest } from "@/lib/errors";
import { adminCustomerDetail, adminCustomers, adminOrderFull, adminOrders, auditLog, dashboard, exportInventory, exportOrders, exportProducts, paymentsQueue } from "../reports";
import { markDisputed, rejectPayment, resolveReconciliation, updatePaymentDestination, verifyPayment } from "../payments";
import { addOrderNote, cancelOrder, createReturn, markDelivered, markRefundPaid, markShipped, recordRefund, setFulfillment, setReturnStatus, updateTracking } from "../fulfillment";
import { readEvidence } from "../storage";
import { addSuppression, adminWithdrawConsent, CONSENT_PURPOSES, listConsent, listJobs, removeSuppression } from "../notifications";
import { createStaffUser, disableUser, setStaffRole, assertRecentReauth } from "../auth";
import { audit } from "@/lib/audit";
import { getPaymentSettings, PaymentSettingsSchema } from "../settings";
import { adminAdjustPoints } from "../loyalty";
import { env } from "@/lib/env";

const id = z.string().uuid();
const A = (c: any) => c.staff.actor;
const uid = (v: string) => { if (!id.safeParse(v).success) throw notFound("Not found."); return v; };
const csvResponse = (name: string, body: string) => new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const date = (v: string | null, d: Date) => { const t = v ? new Date(v) : d; return Number.isNaN(t.getTime()) ? d : t; };

// ── Dashboard & reports ────────────────────────────────────
route("GET", "/admin/dashboard", { staff: "reports:read" }, async (c) => {
  const to = date(c.query.get("to"), new Date(Date.now() + 86400_000));
  const from = date(c.query.get("from"), new Date(Date.now() - 30 * 86400_000));
  return dashboard(from, to);
});
route("GET", "/admin/audit", { staff: "audit:read" }, async (c) => ({ entries: await auditLog({ action: c.query.get("action") || undefined, limit: Math.min(Number(c.query.get("limit")) || 200, 500) }) }));

// ── Exports ────────────────────────────────────────────────
route("GET", "/admin/export/orders.csv", { staff: "export:orders" }, async (c) => {
  const body = await exportOrders(c.query.get("from") ? new Date(c.query.get("from")!) : undefined, c.query.get("to") ? new Date(c.query.get("to")!) : undefined);
  await audit(db, A(c), "export.orders", { type: "export" });
  return csvResponse("orders.csv", body);
});
route("GET", "/admin/export/products.csv", { staff: "export:catalog" }, async (c) => { await audit(db, A(c), "export.products", { type: "export" }); return csvResponse("products.csv", await exportProducts()); });
route("GET", "/admin/export/inventory.csv", { staff: "export:catalog" }, async (c) => { await audit(db, A(c), "export.inventory", { type: "export" }); return csvResponse("inventory.csv", await exportInventory()); });

// ── Orders ─────────────────────────────────────────────────
route("GET", "/admin/orders", { staff: "orders:read" }, async (c) => {
  const fromStr = c.query.get("from");
  const toStr = c.query.get("to");
  return adminOrders({
    q: c.query.get("q") || undefined,
    status: c.query.get("status") || undefined,
    payment: c.query.get("payment") || undefined,
    fulfillment: c.query.get("fulfillment") || undefined,
    from: fromStr && !Number.isNaN(new Date(fromStr).getTime()) ? new Date(fromStr) : undefined,
    to: toStr && !Number.isNaN(new Date(toStr).getTime()) ? new Date(toStr) : undefined,
    sort: c.query.get("sort") || undefined,
    page: Number(c.query.get("page")) || 1,
  });
});
route("GET", "/admin/orders/:id", { staff: "orders:read" }, async (c) => {
  const o = await adminOrderFull(uid(c.params.id));
  if (!o) throw notFound("Order not found.");
  return o;
});
route("POST", "/admin/orders/:id/notes", { staff: "orders:write", body: z.object({ body: z.string().min(1).max(2000) }) }, async (c) => { await addOrderNote(A(c), uid(c.params.id), c.body.body); return { ok: true }; });
route("POST", "/admin/orders/:id/fulfillment", { staff: "orders:write", body: z.object({ to: z.enum(["processing", "packed"]), note: z.string().max(300).optional() }) }, async (c) => { await setFulfillment(A(c), uid(c.params.id), c.body.to, c.body.note); return { ok: true }; });
const Track = z.object({ carrier: z.string().max(60).optional(), trackingNumber: z.string().max(80).optional(), trackingUrl: z.string().url().max(300).refine((u) => /^https?:\/\//i.test(u), "Tracking links must be http(s)").optional() });
route("POST", "/admin/orders/:id/ship", { staff: "orders:write", body: Track }, async (c) => { await markShipped(A(c), uid(c.params.id), c.body); return { ok: true }; });
route("PUT", "/admin/orders/:id/tracking", { staff: "orders:write", body: Track }, async (c) => { await updateTracking(A(c), uid(c.params.id), c.body); return { ok: true }; });
route("POST", "/admin/orders/:id/deliver", { staff: "orders:write" }, async (c) => { await markDelivered(A(c), uid(c.params.id)); return { ok: true }; });
route("POST", "/admin/orders/:id/cancel", { staff: "orders:write", body: z.object({ reason: z.string().min(3).max(300) }) }, async (c) => cancelOrder(A(c), uid(c.params.id), c.body.reason));

// returns & refunds (records only: staff send money themselves, then mark it recorded)
route("POST", "/admin/orders/:id/returns", { staff: "orders:write", body: z.object({ reason: z.string().min(3).max(500), lines: z.array(z.object({ orderItemId: id, qty: z.number().int().min(1), restock: z.boolean() })).min(1) }) }, async (c) => createReturn(A(c), uid(c.params.id), c.body.lines, c.body.reason));
route("POST", "/admin/returns/:id/status", { staff: "orders:write", body: z.object({ to: z.enum(["approved", "rejected", "received", "closed"]) }) }, async (c) => { await setReturnStatus(A(c), uid(c.params.id), c.body.to); return { ok: true }; });
route("POST", "/admin/orders/:id/refunds", { staff: "refunds:record", body: z.object({ amountPaise: z.number().int().min(1), reason: z.string().min(3).max(300), returnId: id.nullable().optional() }) }, async (c) => recordRefund(A(c), uid(c.params.id), c.body.amountPaise, c.body.reason, c.body.returnId ?? null));
route("POST", "/admin/refunds/:id/paid", { staff: "refunds:record", body: z.object({ externalReference: z.string().min(3).max(80) }) }, async (c) => { await markRefundPaid(A(c), uid(c.params.id), c.body.externalReference); return { ok: true }; });

// ── Payments: verification & reconciliation ────────────────
route("GET", "/admin/payments", { staff: "payments:verify" }, async () => paymentsQueue());
route("POST", "/admin/payments/verify", {
  staff: "payments:verify", rate: { key: "verify", limit: 120, windowSec: 600 },
  body: z.object({ attemptId: id, bankTxnRef: z.string().min(4).max(60), bankTxnAmountPaise: z.number().int().min(1), bankTxnAt: z.string().datetime().nullable().optional(), beneficiaryMatch: z.boolean(), amountMatch: z.boolean(), referenceMatch: z.boolean(), notes: z.string().max(500).nullable().optional() }),
}, async (c) => verifyPayment(A(c), c.body));
route("POST", "/admin/payments/:attemptId/reject", { staff: "payments:verify", body: z.object({ reason: z.string().min(3).max(300) }) }, async (c) => { await rejectPayment(A(c), uid(c.params.attemptId), c.body.reason); return { ok: true }; });
route("POST", "/admin/payments/:attemptId/dispute", { staff: "payments:verify", body: z.object({ notes: z.string().min(3).max(500), reason: z.enum(["amount_mismatch", "unmatched", "duplicate_reference"]).default("amount_mismatch") }) }, async (c) => { await markDisputed(A(c), uid(c.params.attemptId), c.body.notes, c.body.reason); return { ok: true }; });
route("POST", "/admin/reconciliation/:id", { staff: "payments:verify", body: z.object({ resolution: z.enum(["dismiss", "refund_due", "note"]), notes: z.string().min(3).max(500) }) }, async (c) => { await resolveReconciliation(A(c), uid(c.params.id), c.body.resolution, c.body.notes); return { ok: true }; });

// Evidence is private: only staff who can read orders, never a public URL. Served as an attachment with a locked-down type.
route("GET", "/admin/evidence/:id", { staff: "orders:read" }, async (c) => {
  const e = await readEvidence(uid(c.params.id));
  if (!e) throw notFound("Not found.");
  await audit(db, A(c), "evidence.view", { type: "order", id: e.orderId });
  return new Response(new Uint8Array(e.data), { headers: { "content-type": e.mime, "content-disposition": "attachment", "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox" } });
});

// ── Owner-only payment destination ─────────────────────────
route("GET", "/admin/payment-settings", { staff: "payment_settings:write" }, async () => ({ settings: await getPaymentSettings(), history: (await db.query("SELECT h.*, u.email AS changed_by_email FROM payment_destination_history h LEFT JOIN users u ON u.id = h.changed_by ORDER BY h.created_at DESC LIMIT 50")).rows }));
route("PUT", "/admin/payment-settings", { staff: "payment_settings:write", body: PaymentSettingsSchema.partial().extend({ reason: z.string().min(3).max(500) }) }, async (c) => {
  const { reason, ...rest } = c.body;
  assertRecentReauth(c.staff.session);
  return updatePaymentDestination(c.staff.session, A(c), rest, reason);
});

// ── Customers, consent & loyalty ───────────────────────────
route("GET", "/admin/customers", { staff: "customers:read" }, async (c) => ({ customers: await adminCustomers(c.query.get("q") || undefined) }));
route("GET", "/admin/customers/:id", { staff: "customers:read" }, async (c) => {
  const detail = await adminCustomerDetail(uid(c.params.id));
  if (!detail) throw notFound("Customer not found.");
  return detail;
});
route("POST", "/admin/customers/:id/points", { staff: "customers:read", body: z.object({ points: z.number().int().min(-100000).max(100000), note: z.string().min(3).max(200) }) }, async (c) => withTx(async (tx) => { await adminAdjustPoints(tx, A(c), uid(c.params.id), c.body.points, c.body.note); return { ok: true }; }));
route("GET", "/admin/consent", { staff: "consent:manage" }, async (c) => ({
  consent: await listConsent(db, c.query.get("q") || undefined), suppressions: (await db.query("SELECT * FROM suppression_list ORDER BY created_at DESC LIMIT 200")).rows, jobs: await listJobs(db),
  providerNote: env().emailProvider === "mock"
    ? "Email provider is set to mock (local/dev). Set EMAIL_PROVIDER=resend or smtp for live delivery."
    : `Configured email provider: ${env().emailProvider.toUpperCase()}.`,
}));
route("POST", "/admin/consent/withdraw", { staff: "consent:manage", body: z.object({ subject: z.string().min(3).max(254), purpose: z.enum(CONSENT_PURPOSES as [string, ...string[]]) }) }, async (c) => withTx(async (tx) => { await adminWithdrawConsent(tx, A(c), c.body.subject, c.body.purpose as any); return { ok: true }; }));
route("POST", "/admin/suppressions", { staff: "consent:manage", body: z.object({ channel: z.enum(["email", "sms", "whatsapp"]), address: z.string().min(3).max(254), reason: z.string().min(3).max(200) }) }, async (c) => withTx(async (tx) => { await addSuppression(tx, A(c), c.body.channel, c.body.address, c.body.reason); return { ok: true }; }));
route("DELETE", "/admin/suppressions/:id", { staff: "consent:manage" }, async (c) => withTx(async (tx) => { await removeSuppression(tx, A(c), uid(c.params.id)); return { ok: true }; }));

// ── Staff users (owner only via users:manage) ──────────────
route("GET", "/admin/users", { staff: "users:manage" }, async () => ({ users: (await db.query("SELECT id, email, name, role, status, mfa_enabled, created_at FROM users WHERE role <> 'customer' ORDER BY created_at")).rows }));
route("POST", "/admin/users", { staff: "users:manage", body: z.object({ email: z.string().max(254), password: z.string().min(1).max(200), name: z.string().max(100).optional(), role: z.enum(["owner", "catalog_manager", "order_manager"]) }) }, async (c) => {
  assertRecentReauth(c.staff.session);
  return createStaffUser(A(c), c.body);
});
route("PATCH", "/admin/users/:id/role", { staff: "users:manage", body: z.object({ role: z.enum(["owner", "catalog_manager", "order_manager"]) }) }, async (c) => { assertRecentReauth(c.staff.session); await setStaffRole(A(c), uid(c.params.id), c.body.role); return { ok: true }; });
route("POST", "/admin/users/:id/disable", { staff: "users:manage" }, async (c) => {
  assertRecentReauth(c.staff.session);
  if (c.params.id === c.staff.session.user.id) throw badRequest("You can't disable your own account.");
  await disableUser(A(c), uid(c.params.id));
  return { ok: true };
});

// ── Ops info for the owner ─────────────────────────────────
route("GET", "/admin/system", { staff: "settings:write" }, async () => ({
  env: env().isProd ? "production" : "development", mediaDriver: env().mediaDriver,
  jobSecretConfigured: env().jobSecret.length >= 16, errorWebhookConfigured: !!env().errorWebhook, mfaRequired: env().requireMfa,
  migrations: (await db.query("SELECT name, applied_at FROM schema_migrations ORDER BY name")).rows,
}));

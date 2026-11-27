import { db, type Db } from "@/lib/db";
import { lowStock } from "./inventory";

/**
 * METRIC DEFINITIONS (shown verbatim on the dashboard — keep in sync):
 *  - Confirmed revenue: sum of order totals whose payment was VERIFIED by staff against a real bank credit
 *    (payment_status paid / partially_refunded / refunded), counted on the confirmation date. Includes shipping, excludes
 *    unpaid, awaiting-verification, disputed, needs-reconciliation, expired and cancelled-before-payment orders.
 *  - Refunds recorded: refunds staff have marked as paid (money already sent), same period by recorded date.
 *  - Net revenue: confirmed revenue − refunds recorded.
 *  - Orders: count of orders making up confirmed revenue.
 *  - Average order value: confirmed revenue ÷ orders.
 *  - Returning customers: customers with a confirmed order in the period who ALSO had a confirmed order before the period started.
 *  - Top products: units and line revenue from confirmed orders in the period.
 *  - Awaiting verification: orders where the customer says they paid but no staff has verified it yet. NOT revenue.
 */
export const METRIC_DEFINITIONS = {
  confirmedRevenue: "Order totals whose payment staff verified against a real bank credit, by confirmation date. Excludes unpaid, awaiting-verification, disputed, expired and cancelled-before-payment orders.",
  refunds: "Refunds staff have marked as sent (paid_recorded), by the date recorded.",
  netRevenue: "Confirmed revenue minus refunds recorded.",
  orders: "Number of orders included in confirmed revenue.",
  aov: "Confirmed revenue divided by orders.",
  returningCustomers: "Customers with a confirmed order in this period who also had a confirmed order before it.",
  awaitingVerification: "Orders where the customer submitted payment details but no staff member has verified the bank credit. Not counted as revenue.",
} as const;

const PAID = `('paid','partially_refunded','refunded')`;

export async function dashboard(from: Date, to: Date, d: Db = db) {
  const rev = (await d.query(
    `SELECT COALESCE(sum(total_paise),0)::bigint AS revenue, count(*)::int AS orders FROM orders WHERE payment_status IN ${PAID} AND confirmed_at >= $1 AND confirmed_at < $2`, [from, to])).rows[0];
  const refunds = (await d.query(`SELECT COALESCE(sum(amount_paise),0)::bigint AS s FROM refunds WHERE status = 'paid_recorded' AND paid_recorded_at >= $1 AND paid_recorded_at < $2`, [from, to])).rows[0].s;
  const returning = (await d.query(
    `WITH cur AS (SELECT DISTINCT COALESCE(user_id::text, lower(email)) AS k FROM orders WHERE payment_status IN ${PAID} AND confirmed_at >= $1 AND confirmed_at < $2)
     SELECT count(*)::int AS n FROM cur WHERE EXISTS (SELECT 1 FROM orders o WHERE o.payment_status IN ${PAID} AND o.confirmed_at < $1 AND COALESCE(o.user_id::text, lower(o.email)) = cur.k)`, [from, to])).rows[0].n;
  const customers = (await d.query(`SELECT count(DISTINCT COALESCE(user_id::text, lower(email)))::int AS n FROM orders WHERE payment_status IN ${PAID} AND confirmed_at >= $1 AND confirmed_at < $2`, [from, to])).rows[0].n;
  const top = (await d.query(
    `SELECT i.product_id, i.product_name AS name, sum(i.qty)::int AS units, sum(i.line_total_paise)::bigint AS revenue
       FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.payment_status IN ${PAID} AND o.confirmed_at >= $1 AND o.confirmed_at < $2 AND NOT i.is_sample
      GROUP BY i.product_id, i.product_name ORDER BY units DESC, revenue DESC LIMIT 10`, [from, to])).rows;
  const awaiting = (await d.query(`SELECT count(*)::int AS n, COALESCE(sum(total_paise),0)::bigint AS s FROM orders WHERE payment_status = 'awaiting_verification' AND status = 'pending_payment'`)).rows[0];
  const recon = (await d.query(`SELECT count(*)::int AS n FROM reconciliation_items WHERE status = 'open'`)).rows[0].n;
  const revenue = Number(rev.revenue), orders = rev.orders as number, refundsN = Number(refunds);

  // Status breakdown across all lifetime orders
  const statusCounts = (await d.query(`SELECT status, count(*)::int AS count FROM orders GROUP BY status`)).rows;
  const byStatus: Record<string, number> = { pending_payment: 0, confirmed: 0, completed: 0, cancelled: 0, expired: 0 };
  for (const row of statusCounts) byStatus[row.status] = row.count;

  // Catalog overview
  const catStats = (await d.query(`
    SELECT 
      (SELECT count(*)::int FROM products WHERE status = 'active') AS active_products,
      (SELECT count(*)::int FROM variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'active' AND (v.on_hand - v.reserved) <= 0) AS out_of_stock
  `)).rows[0];

  // New customers in period
  const newCust = (await d.query(`SELECT count(*)::int AS n FROM users WHERE role = 'customer' AND created_at >= $1 AND created_at < $2`, [from, to])).rows[0].n;

  // Daily sales trends in period
  const daily = (await d.query(`
    SELECT date_trunc('day', confirmed_at)::date::text AS day, count(*)::int AS orders, COALESCE(sum(total_paise),0)::bigint AS revenue
    FROM orders
    WHERE payment_status IN ${PAID} AND confirmed_at >= $1 AND confirmed_at < $2
    GROUP BY 1 ORDER BY 1
  `, [from, to])).rows.map((r: any) => ({ day: r.day, orders: r.orders, revenuePaise: Number(r.revenue) }));

  // Recent orders (latest 8)
  const recentOrders = (await d.query(`
    SELECT id, number, customer_name, email, total_paise, status, payment_status, fulfillment_status, created_at
    FROM orders
    ORDER BY created_at DESC
    LIMIT 8
  `)).rows;

  // Recent admin activity (latest 8)
  const recentActivity = (await d.query(`
    SELECT id, actor_email, actor_role, action, target_type, target_id, created_at
    FROM audit_logs
    ORDER BY id DESC
    LIMIT 8
  `)).rows;

  return {
    period: { from, to }, definitions: METRIC_DEFINITIONS,
    confirmedRevenuePaise: revenue, refundsPaise: refundsN, netRevenuePaise: revenue - refundsN, orders, aovPaise: orders ? Math.round(revenue / orders) : 0,
    customers, newCustomers: newCust, returningCustomers: returning, topProducts: top.map((t: any) => ({ ...t, revenue: Number(t.revenue) })),
    awaitingVerification: { count: awaiting.n, amountPaise: Number(awaiting.s) }, openReconciliation: recon, lowStock: await lowStock(d),
    ordersByStatus: byStatus,
    catalogStats: { activeProducts: catStats.active_products, outOfStock: catStats.out_of_stock },
    dailyTrends: daily,
    recentOrders,
    recentActivity,
  };
}

// ── CSV (with spreadsheet-formula injection protection) ────
export function csvCell(v: unknown): string {
  if (v == null) return "";
  let s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise =, +, -, @ so Excel/Sheets don't execute cell content
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (headers: string[], rows: unknown[][]) => "﻿" + [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const rupees = (p: number | null) => (p == null ? "" : (p / 100).toFixed(2));

export async function exportOrders(from?: Date, to?: Date) {
  const r = (await db.query(
    `SELECT o.number, o.created_at, o.confirmed_at, o.status, o.payment_status, o.fulfillment_status, o.refund_status, o.customer_name, o.email, o.phone,
            o.shipping_address->>'city' AS city, o.shipping_address->>'state' AS state, o.shipping_address->>'pincode' AS pincode,
            o.subtotal_paise, o.discount_paise, o.shipping_paise, o.tax_paise, o.total_paise, o.coupon_code,
            (SELECT string_agg(i.product_name || ' / ' || i.variant_name || ' x' || i.qty, '; ' ORDER BY i.id) FROM order_items i WHERE i.order_id = o.id) AS items,
            (SELECT v.bank_txn_ref FROM verified_bank_transactions v WHERE v.order_id = o.id LIMIT 1) AS bank_ref
       FROM orders o WHERE ($1::timestamptz IS NULL OR o.created_at >= $1) AND ($2::timestamptz IS NULL OR o.created_at < $2) ORDER BY o.created_at DESC LIMIT 50000`, [from ?? null, to ?? null])).rows;
  return toCsv(["Order", "Created", "Confirmed", "Status", "Payment", "Fulfilment", "Refund", "Customer", "Email", "Phone", "City", "State", "PIN", "Subtotal ₹", "Discount ₹", "Shipping ₹", "Tax ₹", "Total ₹", "Coupon", "Items", "Bank ref"],
    r.map((o: any) => [o.number, o.created_at, o.confirmed_at, o.status, o.payment_status, o.fulfillment_status, o.refund_status, o.customer_name, o.email, o.phone, o.city, o.state, o.pincode, rupees(o.subtotal_paise), rupees(o.discount_paise), rupees(o.shipping_paise), rupees(o.tax_paise), rupees(o.total_paise), o.coupon_code, o.items, o.bank_ref]));
}
export async function exportProducts() {
  const r = (await db.query(
    `SELECT p.slug, p.name, p.brand, p.status, c.name AS category, p.product_type, v.sku, v.name AS variant, v.shade_name, v.price_paise, v.compare_at_paise, v.on_hand, v.reserved, v.batch_no, v.expiry_date, p.country_of_origin, p.manufacturer_name, p.is_dev_sample
       FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN variants v ON v.product_id = p.id ORDER BY p.name, v.position`)).rows;
  return toCsv(["Slug", "Name", "Brand", "Status", "Category", "Type", "SKU", "Variant", "Shade", "Price ₹", "Compare-at ₹", "On hand", "Reserved", "Batch", "Expiry", "Country of origin", "Manufacturer", "Dev sample"],
    r.map((x: any) => [x.slug, x.name, x.brand, x.status, x.category, x.product_type, x.sku, x.variant, x.shade_name, rupees(x.price_paise), rupees(x.compare_at_paise), x.on_hand, x.reserved, x.batch_no, x.expiry_date, x.country_of_origin, x.manufacturer_name, x.is_dev_sample]));
}
export async function exportInventory() {
  const r = (await db.query(`SELECT v.sku, p.name AS product, v.name AS variant, v.on_hand, v.reserved, (v.on_hand - v.reserved) AS available, v.low_stock_threshold, v.batch_no, v.expiry_date FROM variants v JOIN products p ON p.id = v.product_id ORDER BY p.name, v.position`)).rows;
  return toCsv(["SKU", "Product", "Variant", "On hand", "Reserved", "Available", "Low-stock threshold", "Batch", "Expiry"], r.map((x: any) => [x.sku, x.product, x.variant, x.on_hand, x.reserved, x.available, x.low_stock_threshold, x.batch_no, x.expiry_date]));
}

// ── Admin lists ────────────────────────────────────────────
export async function adminOrders(
  opts: { q?: string; status?: string; payment?: string; fulfillment?: string; from?: Date; to?: Date; sort?: string; page?: number } = {},
  d: Db = db,
) {
  const where: string[] = [], params: unknown[] = [];
  const P = (v: unknown) => (params.push(v), `$${params.length}`);
  if (opts.q) {
    const q = P(`%${opts.q.toLowerCase().replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    where.push(`(lower(o.number) LIKE ${q} OR lower(o.email) LIKE ${q} OR lower(o.customer_name) LIKE ${q} OR o.phone LIKE ${q})`);
  }
  if (opts.status) where.push(`o.status = ${P(opts.status)}`);
  if (opts.payment) where.push(`o.payment_status = ${P(opts.payment)}`);
  if (opts.fulfillment) where.push(`o.fulfillment_status = ${P(opts.fulfillment)}`);
  if (opts.from) where.push(`o.created_at >= ${P(opts.from)}`);
  if (opts.to) where.push(`o.created_at < ${P(opts.to)}`);
  const wSql = where.length ? "WHERE " + where.join(" AND ") : "";

  const sortSql =
    opts.sort === "oldest" ? "o.created_at ASC"
    : opts.sort === "highest" ? "o.total_paise DESC, o.created_at DESC"
    : opts.sort === "lowest" ? "o.total_paise ASC, o.created_at DESC"
    : "o.created_at DESC";

  const pageSize = 50;
  const page = Math.max(opts.page ?? 1, 1);
  const total = (await d.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o ${wSql}`, params)).rows[0].n;
  const rows = (
    await d.query(
      `SELECT o.id, o.number, o.created_at, o.customer_name, o.email, o.status, o.payment_status, o.fulfillment_status, o.refund_status, o.total_paise,
              (SELECT COALESCE(sum(i.qty), 0)::int FROM order_items i WHERE i.order_id = o.id) AS item_count
         FROM orders o ${wSql} ORDER BY ${sortSql} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    )
  ).rows;
  return { orders: rows, total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
export async function paymentsQueue(d: Db = db) {
  const awaiting = (await d.query(
    `SELECT a.id AS attempt_id, a.status AS attempt_status, a.amount_paise, a.reference, a.submitted_at, a.expires_at, o.id AS order_id, o.number, o.customer_name, o.email, o.status AS order_status, o.payment_status,
            (SELECT json_agg(json_build_object('utr', s.customer_utr, 'evidence_id', s.evidence_id, 'note', s.note, 'at', s.created_at) ORDER BY s.created_at) FROM payment_submissions s WHERE s.attempt_id = a.id) AS submissions
       FROM payment_attempts a JOIN orders o ON o.id = a.order_id WHERE a.status IN ('submitted','late_pending_review','disputed') ORDER BY a.submitted_at NULLS LAST LIMIT 200`)).rows;
  const recon = (await d.query(`SELECT r.*, o.number, o.total_paise FROM reconciliation_items r JOIN orders o ON o.id = r.order_id WHERE r.status = 'open' ORDER BY r.created_at LIMIT 200`)).rows;
  return { awaiting, reconciliation: recon };
}
export async function adminOrderFull(id: string, d: Db = db) {
  const o = (await d.query("SELECT * FROM orders WHERE id = $1", [id])).rows[0];
  if (!o) return null;
  const [items, attempts, subs, vers, ships, refunds, returns, events, notes, bank, recon] = await Promise.all([
    d.query("SELECT * FROM order_items WHERE order_id = $1 ORDER BY id", [id]),
    d.query("SELECT * FROM payment_attempts WHERE order_id = $1 ORDER BY created_at", [id]),
    d.query("SELECT s.*, e.mime AS evidence_mime FROM payment_submissions s LEFT JOIN payment_evidence e ON e.id = s.evidence_id WHERE s.order_id = $1 ORDER BY s.created_at", [id]),
    d.query("SELECT v.*, u.email AS verifier_email FROM payment_verifications v JOIN users u ON u.id = v.verifier_id WHERE v.order_id = $1 ORDER BY v.created_at", [id]),
    d.query("SELECT * FROM shipments WHERE order_id = $1 ORDER BY created_at", [id]),
    d.query("SELECT * FROM refunds WHERE order_id = $1 ORDER BY created_at", [id]),
    d.query("SELECT * FROM returns WHERE order_id = $1 ORDER BY created_at", [id]),
    d.query("SELECT * FROM order_events WHERE order_id = $1 ORDER BY id", [id]),
    d.query("SELECT n.*, u.email AS author_email FROM order_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.order_id = $1 ORDER BY n.created_at DESC", [id]),
    d.query("SELECT bank_txn_ref, amount_paise, txn_at, created_at FROM verified_bank_transactions WHERE order_id = $1", [id]),
    d.query("SELECT * FROM reconciliation_items WHERE order_id = $1 ORDER BY created_at", [id]),
  ]);
  const { access_token_hash, ...safe } = o;
  return { order: safe, items: items.rows, attempts: attempts.rows, submissions: subs.rows, verifications: vers.rows, shipments: ships.rows, refunds: refunds.rows, returns: returns.rows, events: events.rows, notes: notes.rows, bankTransactions: bank.rows, reconciliation: recon.rows };
}
export async function adminCustomers(q?: string, d: Db = db) {
  const params: unknown[] = []; let w = "WHERE u.role = 'customer'";
  if (q) { params.push(`%${q.toLowerCase()}%`); w += ` AND (lower(u.email) LIKE $1 OR lower(u.name) LIKE $1)`; }
  return (await d.query(`SELECT u.id, u.email, u.name, u.status, u.created_at, (SELECT count(*)::int FROM orders o WHERE o.user_id = u.id AND o.payment_status IN ('paid','partially_refunded','refunded')) AS paid_orders, COALESCE((SELECT sum(o.total_paise) FROM orders o WHERE o.user_id = u.id AND o.payment_status IN ('paid','partially_refunded','refunded')),0)::bigint AS total_spent_paise, COALESCE((SELECT sum(points) FROM loyalty_ledger l WHERE l.user_id = u.id),0)::int AS points FROM users u ${w} ORDER BY u.created_at DESC LIMIT 200`, params)).rows;
}
export async function adminCustomerDetail(id: string, d: Db = db) {
  const user = (await d.query(`SELECT id, email, name, phone, status, birth_month, created_at FROM users WHERE id = $1 AND role = 'customer'`, [id])).rows[0];
  if (!user) return null;
  const [orders, addresses, loyalty, wishlistCount, consent] = await Promise.all([
    d.query(`SELECT id, number, total_paise, status, payment_status, fulfillment_status, created_at FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
    d.query(`SELECT id, full_name, phone, line1, line2, landmark, city, state, pincode, is_default FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`, [id]),
    d.query(`SELECT id, points, kind, note, created_at FROM loyalty_ledger WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [id]),
    d.query(`SELECT count(*)::int AS n FROM wishlist_items WHERE user_id = $1`, [id]),
    d.query(`SELECT DISTINCT ON (purpose) purpose, status, source, created_at FROM consent_records WHERE lower(subject) = lower($1) ORDER BY purpose, id DESC`, [user.email]),
  ]);
  const totalSpentPaise = orders.rows
    .filter((o: any) => ["paid", "partially_refunded", "refunded"].includes(o.payment_status))
    .reduce((acc: number, o: any) => acc + Number(o.total_paise), 0);
  const pointsBalance = loyalty.rows.reduce((acc: number, l: any) => acc + Number(l.points), 0);
  return {
    customer: user,
    totalSpentPaise,
    pointsBalance,
    wishlistCount: wishlistCount.rows[0]?.n ?? 0,
    orders: orders.rows,
    addresses: addresses.rows,
    loyaltyLedger: loyalty.rows,
    consent: consent.rows,
  };
}
export async function adminReviews(status = "pending", d: Db = db) { return (await d.query(`SELECT r.*, p.name AS product_name FROM reviews r JOIN products p ON p.id = r.product_id WHERE r.status = $1 ORDER BY r.created_at DESC LIMIT 200`, [status])).rows; }
export async function auditLog(opts: { action?: string; limit?: number } = {}, d: Db = db) {
  const params: unknown[] = [opts.limit ?? 200];
  let w = ""; if (opts.action) { params.push(`${opts.action}%`); w = "WHERE action LIKE $2"; }
  return (await d.query(`SELECT * FROM audit_logs ${w} ORDER BY id DESC LIMIT $1`, params)).rows;
}

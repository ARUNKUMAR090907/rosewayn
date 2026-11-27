"use client";
import { useState } from "react";
import { del, get, inr, patch, post, put } from "../api";
import { Busy, Confirm, Field, Msg, Pill, RecordForm, Section, useLoad, when } from "./Kit";

const t = (key: string, label: string, e: Partial<Field> = {}): Field => ({ key, label, type: "text", nullable: true, ...e });

function Editable({ title, rows, fields, base, label, onChange, defaults, hint, noDelete }: { title: string; rows: any[]; fields: Field[]; base: string; label: (r: any) => React.ReactNode; onChange: () => void; defaults?: any; hint?: string; noDelete?: boolean }) {
  const [edit, setEdit] = useState<string | null>(null); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  return (
    <Section title={title} right={<button className="btn ghost sm" onClick={() => setEdit(edit === "new" ? null : "new")}>{edit === "new" ? "Close" : "Add"}</button>}>
      {hint && <p className="small muted">{hint}</p>}<Msg m={m} />
      {edit === "new" && <div className="card" style={{ background: "#faf6f3", marginBottom: 12 }}><RecordForm fields={fields} value={defaults} saveLabel="Create" onSave={async (d) => { await post(`/admin/${base}`, d); setEdit(null); onChange(); }} onCancel={() => setEdit(null)} /></div>}
      {rows.length === 0 && <p className="muted small">None yet.</p>}
      {rows.map((r) => <div key={r.id} style={{ borderTop: "1px solid var(--line)", padding: "8px 0" }}>
        <div className="row between wrapflex"><span>{label(r)}</span><span className="row"><button className="btn ghost sm" onClick={() => setEdit(edit === r.id ? null : r.id)}>{edit === r.id ? "Close" : "Edit"}</button>{!noDelete && <Confirm label="Delete" onConfirm={async () => { try { const x = await del(`/admin/${base}/${r.id}`); if (x?.deactivated) setM({ k: "ok", t: "That coupon has been used, so it was deactivated instead of deleted." }); onChange(); } catch (e: any) { setM({ k: "error", t: e.message }); } }} />}</span></div>
        {edit === r.id && <div style={{ marginTop: 8 }}><RecordForm fields={fields} value={r} onSave={async (d) => { await put(`/admin/${base}/${r.id}`, d); onChange(); }} /></div>}</div>)}
    </Section>);
}
const idsToList = (rows: any[]) => rows.map((r) => ({ ...r, eligible_product_ids: r.eligible_product_ids ?? [], eligible_category_ids: r.eligible_category_ids ?? [] }));

export function Promotions() {
  const { data, err, reload } = useLoad<any>("/admin/promotions");
  if (!data) return <Busy err={err} />;
  const when2 = (r: any) => r.starts_at || r.ends_at ? `${r.starts_at ? new Date(r.starts_at).toLocaleDateString("en-IN") : "now"} → ${r.ends_at ? new Date(r.ends_at).toLocaleDateString("en-IN") : "no end"}` : "always on";
  return (
    <div><h1>Promotions &amp; shipping</h1>
      <Editable title="Coupons" base="coupons" rows={data.coupons} onChange={reload} hint="Percent values are in basis points: 1000 = 10%. Fixed and minimums are in rupees." defaults={{ is_active: true, kind: "percent", stackable_with_promotions: true }}
        label={(r) => <><strong>{r.code}</strong> · {r.kind === "percent" ? `${r.value / 100}%` : r.kind === "fixed" ? inr(r.value) : "free shipping"} · {when2(r)} {r.is_active ? <Pill s="active" /> : <Pill s="draft" />}</>}
        fields={[t("code", "Code", { nullable: false }), t("description", "Description"), { key: "kind", label: "Type", type: "select", nullable: false, options: [{ value: "percent", label: "Percent (basis points)" }, { value: "fixed", label: "Fixed amount (paise)" }, { value: "free_shipping", label: "Free shipping" }] }, { key: "value", label: "Value (percent: basis points; fixed: paise; free shipping: 0)", type: "number" },
          { key: "min_subtotal_paise", label: "Minimum subtotal", type: "money" }, { key: "max_discount_paise", label: "Maximum discount", type: "money", nullable: true }, { key: "starts_at", label: "Starts", type: "datetime" }, { key: "ends_at", label: "Ends", type: "datetime" },
          { key: "usage_limit", label: "Total uses allowed", type: "number", nullable: true }, { key: "per_customer_limit", label: "Uses per customer", type: "number", nullable: true },
          { key: "first_order_only", label: "First order only", type: "bool" }, { key: "requires_birthday_month", label: "Birthday month only", type: "bool" }, { key: "stackable_with_promotions", label: "Can combine with automatic offers", type: "bool" }, { key: "is_active", label: "Active", type: "bool" }]} />
      <Editable title="Scheduled offers (automatic)" base="promotions" rows={idsToList(data.promotions)} onChange={reload} noDelete hint="Applied automatically between the start and end times. Leave product/category lists empty to apply to everything. Percent in basis points." defaults={{ is_active: true, kind: "percent_off" }}
        label={(r) => <><strong>{r.name}</strong> · {r.kind === "percent_off" ? `${r.value / 100}% off` : `${inr(r.value)} off`} · {when2(r)} {r.is_active ? <Pill s="active" /> : <Pill s="draft" />}</>}
        fields={[t("name", "Name", { nullable: false }), { key: "kind", label: "Type", type: "select", nullable: false, options: [{ value: "percent_off", label: "Percent off" }, { value: "fixed_off", label: "Fixed off per unit (paise)" }] }, { key: "value", label: "Value", type: "number" }, { key: "starts_at", label: "Starts", type: "datetime" }, { key: "ends_at", label: "Ends", type: "datetime" },
          { key: "eligible_product_ids", label: "Product IDs (comma-separated, optional)", type: "list" }, { key: "eligible_category_ids", label: "Category IDs (optional)", type: "list" }, { key: "is_active", label: "Active", type: "bool" }]} />
      <Editable title="Shipping" base="shipping-zones" rows={data.shippingZones} onChange={reload} hint="A PIN prefix matches the start of the PIN code (e.g. 56 = Bengaluru region). Exactly one zone should be the default — it applies when no prefix matches." defaults={{ is_active: true, est_days_min: 3, est_days_max: 7 }}
        label={(r) => <><strong>{r.name}</strong> · {inr(r.flat_rate_paise)}{r.free_threshold_paise != null ? ` · free over ${inr(r.free_threshold_paise)}` : ""} · {r.est_days_min}–{r.est_days_max} days {r.is_default && <Pill s="active" />}</>}
        fields={[t("name", "Zone name", { nullable: false }), { key: "pincode_prefixes", label: "PIN prefixes", type: "list" }, { key: "flat_rate_paise", label: "Shipping charge", type: "money" }, { key: "free_threshold_paise", label: "Free shipping above", type: "money", nullable: true }, { key: "est_days_min", label: "Delivery days (min)", type: "number" }, { key: "est_days_max", label: "Delivery days (max)", type: "number" }, { key: "is_default", label: "Default zone", type: "bool" }, { key: "is_active", label: "Active", type: "bool" }]} />
      <Section title="Bundles & kits"><p className="small muted">Create from the API for now, or ask your developer; the storefront “Build my kit” page lists active kits. ({data.bundles.length} configured.)</p>
        {data.bundles.map((b: any) => <p key={b.id} className="small"><strong>{b.name}</strong> · {b.kind} · {b.discount_kind === "percent" ? `${b.discount_value / 100}%` : inr(b.discount_value)} off · min {b.min_items} {b.is_active ? <Pill s="active" /> : <Pill s="draft" />}</p>)}</Section>
    </div>);
}

export function Reviews() {
  const [status, setStatus] = useState("pending"); const { data, err, reload } = useLoad<any>(`/admin/reviews?status=${status}`);
  const mod = async (id: string, s: string) => { await post(`/admin/reviews/${id}/moderate`, { status: s }); reload(); };
  return (<div><h1>Reviews</h1><div className="chips" style={{ marginBottom: 12 }}>{["pending", "approved", "rejected"].map((s) => <button key={s} className={"chip" + (status === s ? " on" : "")} onClick={() => setStatus(s)}>{s}</button>)}</div>
    {!data ? <Busy err={err} /> : data.reviews.length === 0 ? <div className="card empty muted">No {status} reviews.</div> : data.reviews.map((r: any) => <div key={r.id} className="card" style={{ marginBottom: 10 }}><div className="row between"><strong>{r.product_name}</strong><span className="stars">{"★".repeat(r.rating)}</span></div>{r.title && <h3>{r.title}</h3>}<p style={{ whiteSpace: "pre-line" }}>{r.body}</p><div className="small muted">Verified purchase · {when(r.created_at)}</div>
      <div className="row" style={{ marginTop: 8 }}>{status !== "approved" && <button className="btn sm" onClick={() => mod(r.id, "approved")}>Approve</button>}{status !== "rejected" && <button className="btn ghost sm" onClick={() => mod(r.id, "rejected")}>Reject</button>}</div></div>)}
    {data?.reports?.length > 0 && <Section title="Abuse reports">{data.reports.map((r: any) => <p key={r.id} className="small">“{r.reason}” — on review: {String(r.body).slice(0, 100)} <span className="muted">({when(r.created_at)})</span></p>)}</Section>}</div>);
}

export function Customers() {
  const [q, setQ] = useState("");
  const { data, err, reload } = useLoad<any>(`/admin/customers?q=${encodeURIComponent(q)}`);
  const [adj, setAdj] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  return (
    <div>
      <h1>Customers</h1>
      <label className="sr-only" htmlFor="cq">Search</label>
      <input id="cq" type="search" placeholder="Name or email" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 320, marginBottom: 12 }} />
      {!data ? <Busy err={err} /> : data.customers.length === 0 ? <div className="card empty muted">No customers found.</div> : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Customer</th><th>Joined</th><th>Paid orders</th><th>Confirmed spend</th><th>Points</th><th /></tr>
            </thead>
            <tbody>
              {data.customers.map((c: any) => (
                <>
                  <tr key={c.id}>
                    <td><strong>{c.name || "—"}</strong><div className="small muted">{c.email}</div></td>
                    <td>{when(c.created_at)}</td>
                    <td>{c.paid_orders}</td>
                    <td>{inr(Number(c.total_spent_paise || 0))}</td>
                    <td>{c.points}</td>
                    <td className="row wrapflex">
                      <button className="btn ghost sm" onClick={() => setDetailId(detailId === c.id ? null : c.id)}>
                        {detailId === c.id ? "Hide profile" : "Profile"}
                      </button>
                      <button className="btn ghost sm" onClick={() => setAdj(adj === c.id ? null : c.id)}>
                        Adjust points
                      </button>
                    </td>
                  </tr>
                  {detailId === c.id && (
                    <tr key={c.id + "d"}>
                      <td colSpan={6}><CustomerProfile id={c.id} /></td>
                    </tr>
                  )}
                  {adj === c.id && (
                    <tr key={c.id + "a"}>
                      <td colSpan={6}>
                        <RecordForm
                          fields={[{ key: "points", label: "Points (negative to remove)", type: "number", required: true }, { key: "note", label: "Reason", type: "text", required: true }]}
                          saveLabel="Apply"
                          onSave={async (d) => { await post(`/admin/customers/${c.id}/points`, d); setAdj(null); reload(); }}
                        />
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CustomerProfile({ id }: { id: string }) {
  const { data, err } = useLoad<any>(`/admin/customers/${id}`);
  if (!data) return <Busy err={err} />;
  const c = data.customer;
  return (
    <div className="card" style={{ background: "#faf6f3" }}>
      <div className="grid g2">
        <div>
          <h3 style={{ fontSize: "1rem" }}>Profile &amp; consent</h3>
          <p className="small">Phone: {c.phone || "—"} · Wishlist items: {data.wishlistCount} · Confirmed spend: <strong>{inr(data.totalSpentPaise)}</strong> · Loyalty balance: <strong>{data.pointsBalance} pts</strong></p>
          {data.addresses.length > 0 && (
            <div className="small muted" style={{ marginBottom: 8 }}>
              <strong>Saved addresses:</strong>
              {data.addresses.map((a: any) => (
                <div key={a.id}>{a.full_name ? `${a.full_name} (${a.phone}): ` : ""}{[a.line1, a.line2, a.landmark, a.city, a.state, a.pincode].filter(Boolean).join(", ")}</div>
              ))}
            </div>
          )}
          {data.consent.length > 0 && (
            <div className="small">
              <strong>Consent:</strong>{" "}
              {data.consent.map((cs: any) => (
                <span key={cs.purpose} style={{ marginRight: 8 }}>{cs.purpose}: <Pill s={cs.status} /></span>
              ))}
            </div>
          )}
        </div>
        <div>
          <h3 style={{ fontSize: "1rem" }}>Recent orders ({data.orders.length})</h3>
          {data.orders.length === 0 ? <p className="small muted">No orders yet.</p> : (
            <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
              {data.orders.slice(0, 6).map((o: any) => (
                <li key={o.id}>
                  <a href={`/admin/orders/${o.id}`}><strong>{o.number}</strong></a> · {inr(o.total_paise)} · <Pill s={o.payment_status} /> · {when(o.created_at)}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export function Consent() {
  const { data, err, reload } = useLoad<any>("/admin/consent");
  if (!data) return <Busy err={err} />;
  return (<div><h1>Consent &amp; messages</h1>
    <div className="notice warn">{data.providerNote} Messages stay “held” until you configure a provider; “handed to provider” is never shown as delivered.</div>
    <Section title="Suppression list (never contact)"><RecordForm fields={[{ key: "channel", label: "Channel", type: "select", nullable: false, options: ["email", "sms", "whatsapp"].map((v) => ({ value: v, label: v })) }, t("address", "Address", { nullable: false }), t("reason", "Reason", { nullable: false })]} value={{ channel: "email" }} saveLabel="Add" onSave={async (d) => { await post("/admin/suppressions", d); reload(); }} />
      {data.suppressions.map((s: any) => <div key={s.id} className="row between small" style={{ borderTop: "1px solid var(--line)", padding: "6px 0" }}><span>{s.channel}: {s.address} — {s.reason}</span><Confirm danger={false} label="Remove" onConfirm={async () => { await del(`/admin/suppressions/${s.id}`); reload(); }} /></div>)}</Section>
    <Section title="Consent records (latest)"><div className="tablewrap"><table><thead><tr><th>Subject</th><th>Purpose</th><th>Status</th><th>Source</th><th>When</th></tr></thead><tbody>{data.consent.map((c: any) => <tr key={c.id}><td>{c.subject}</td><td>{c.purpose}</td><td><Pill s={c.status} /></td><td>{c.source}</td><td>{when(c.created_at)}</td></tr>)}</tbody></table></div></Section>
    <Section title="Message jobs"><div className="tablewrap"><table><thead><tr><th>Kind</th><th>To</th><th>Status</th><th>When</th></tr></thead><tbody>{data.jobs.map((j: any) => <tr key={j.id}><td>{j.kind}</td><td>{j.recipient}</td><td><Pill s={j.status} /></td><td>{when(j.created_at)}</td></tr>)}</tbody></table></div></Section></div>);
}

export function Exports() {
  const link = (href: string, label: string, desc: string) => <div className="card" style={{ marginBottom: 10 }}><a className="btn" href={href} download>{label}</a><p className="small muted" style={{ margin: "8px 0 0" }}>{desc}</p></div>;
  return (<div><h1>Exports</h1><p className="muted small">CSV files open in Excel or Google Sheets. Cells starting with = + - @ are neutralised so a malicious customer name can’t run as a formula. Exports contain personal data — handle them accordingly. Each download is logged.</p>
    {link("/api/admin/export/orders.csv", "Orders CSV", "All orders with status, totals, items and the verified bank reference (customer contact details included).")}{link("/api/admin/export/products.csv", "Products CSV", "Catalogue, prices and stock per variant.")}{link("/api/admin/export/inventory.csv", "Inventory CSV", "On-hand, reserved and available by variant.")}</div>);
}

export function Audit() {
  const [a, setA] = useState(""); const { data, err } = useLoad<any>(`/admin/audit?action=${encodeURIComponent(a)}`);
  return (<div><h1>Audit log</h1><p className="small muted">Append-only. Entries can’t be edited or deleted, even by an owner.</p><label className="sr-only" htmlFor="aa">Filter</label><input id="aa" placeholder="Filter by action, e.g. payment" value={a} onChange={(e) => setA(e.target.value)} style={{ maxWidth: 320, marginBottom: 12 }} />
    {!data ? <Busy err={err} /> : <div className="tablewrap"><table><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead><tbody>{data.entries.map((e: any) => <tr key={e.id}><td style={{ whiteSpace: "nowrap" }}>{when(e.created_at)}</td><td>{e.actor_email ?? "system"}<div className="small muted">{e.actor_role}</div></td><td><code>{e.action}</code></td><td>{e.target_type} {e.target_id ? String(e.target_id).slice(0, 8) : ""}</td><td className="small muted" style={{ maxWidth: 360, wordBreak: "break-word" }}>{e.details ? JSON.stringify(e.details) : ""}</td></tr>)}</tbody></table></div>}</div>);
}

export function Users() {
  const { data, err, reload } = useLoad<any>("/admin/users"); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setM(null); try { await fn(); reload(); } catch (e: any) { setM({ k: "error", t: e.message }); } };
  const roles = [{ value: "owner", label: "Owner (everything)" }, { value: "catalog_manager", label: "Catalog manager (products, media, content, promotions)" }, { value: "order_manager", label: "Order manager (orders, payments, fulfilment)" }];
  return (<div><h1>Staff</h1><Msg m={m} /><div className="notice info small">Changing staff requires you to have signed in or re-verified in the last 5 minutes. New staff must set up two-factor authentication at first sign-in.</div>
    {!data ? <Busy err={err} /> : <div className="tablewrap"><table><thead><tr><th>Staff</th><th>Role</th><th>2FA</th><th>Status</th><th /></tr></thead><tbody>{data.users.map((u: any) => <tr key={u.id}><td>{u.email}<div className="small muted">{u.name}</div></td><td><label className="sr-only" htmlFor={`ro${u.id}`}>Role</label><select id={`ro${u.id}`} value={u.role} onChange={(e) => run(() => patch(`/admin/users/${u.id}/role`, { role: e.target.value }))}>{roles.map((r) => <option key={r.value} value={r.value}>{r.value.replace(/_/g, " ")}</option>)}</select></td><td>{u.mfa_enabled ? "on" : "not yet"}</td><td><Pill s={u.status} /></td><td>{u.status === "active" && <Confirm label="Disable" onConfirm={() => run(() => post(`/admin/users/${u.id}/disable`))} />}</td></tr>)}</tbody></table></div>}
    <Section title="Add staff member"><RecordForm fields={[t("email", "Email", { nullable: false }), t("name", "Name"), { key: "password", label: "Temporary password (10+ characters)", type: "text", required: true }, { key: "role", label: "Role", type: "select", nullable: false, options: roles }]} value={{ role: "order_manager" }} saveLabel="Create" onSave={async (d) => { await post("/admin/users", d); reload(); }} /><p className="small muted">Share the temporary password through a different channel than the sign-in link, and ask them to change it.</p></Section></div>);
}

export function PaymentSettings() {
  const { data, err, reload } = useLoad<any>("/admin/payment-settings"); const [pw, setPw] = useState({ password: "", code: "" }); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!data) return <Busy err={err} />;
  const s = data.settings;
  return (<div><h1>Payment destination</h1>
    <div className="notice warn"><strong>Owner only.</strong> This is the bank/UPI account customers are told to pay. Changing it affects every new order, so it needs your password again and is permanently recorded.</div>
    <div className="notice info small">Mode: <strong>{s.mode === "manual_upi" ? "Manual verification (direct UPI)" : s.mode}</strong>. Customers pay your UPI ID directly; staff confirm each payment against the real bank credit. Automatic confirmation requires an approved bank/payment-provider integration, which is not configured.</div>
    <Msg m={m} />
    <Section title="Re-enter your password to unlock changes"><div className="grid g2"><div className="field"><label htmlFor="rp">Password</label><input id="rp" type="password" autoComplete="current-password" value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></div><div className="field"><label htmlFor="rc">Authenticator code</label><input id="rc" inputMode="numeric" value={pw.code} onChange={(e) => setPw({ ...pw, code: e.target.value })} /></div></div>
      <button className="btn ghost" onClick={async () => { try { await post("/admin/auth/reauth", { password: pw.password, code: pw.code || undefined }); setM({ k: "ok", t: "Unlocked for 5 minutes." }); } catch (e: any) { setM({ k: "error", t: e.message }); } }}>Unlock</button></Section>
    <Section title="Receiving account"><RecordForm fields={[t("payee_vpa", "UPI ID (VPA)", { nullable: false }), t("payee_name", "Name shown to customers (must match the account)", { nullable: false }), { key: "merchant_category_code", label: "Merchant category code (4 digits, optional)", type: "text", nullable: true }, { key: "attempt_expiry_minutes", label: "Payment window (minutes)", type: "number" }, { key: "require_customer_reference", label: "Require customers to enter a UTR before submitting", type: "bool" }, { key: "reason", label: "Reason for this change", type: "text", required: true }]} value={s} emptyStrings saveLabel="Save payment destination" onSave={async (d) => { await put("/admin/payment-settings", d); setM({ k: "ok", t: "Payment destination updated and logged." }); reload(); }} />
      <p className="small muted">The window is only how long stock is held for an unpaid order. A bank transfer made later is never “impossible”; late payments go to reconciliation.</p></Section>
    <Section title="Change history">{data.history.length === 0 ? <p className="muted small">No changes yet.</p> : data.history.map((h: any) => <p key={h.id} className="small">{when(h.created_at)} — {h.changed_by_email}: {h.old_vpa ?? "(none)"} → <strong>{h.new_vpa}</strong> — {h.reason}</p>)}</Section></div>);
}

export function Settings() {
  const { data, err, reload } = useLoad<any>("/admin/settings"); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!data) return <Busy err={err} />;
  const S = data.settings; const save = (key: string) => async (d: any) => { await put(`/admin/settings/${key}`, { ...S[key], ...d }); setM({ k: "ok", t: "Saved." }); reload(); };
  const n = (key: string, label: string, e: Partial<Field> = {}): Field => ({ key, label, type: "number", ...e });
  return (<div><h1>Settings</h1><Msg m={m} />
    <Section title="Business & contact"><p className="small muted">Shown in the footer, contact page and on invoices. Leave anything you don’t have blank — it simply won’t appear.</p>
      <RecordForm fields={[t("email", "Support email"), t("phone", "Phone"), t("address", "Address"), t("hours", "Support hours")]} value={S.contact} emptyStrings onSave={save("contact")} />
      <h3 style={{ marginTop: 16 }}>Legal</h3><RecordForm fields={[t("legal_name", "Registered business name"), t("gstin", "GSTIN (if registered)"), t("grievance_officer", "Grievance officer name & email"), t("licence_notes", "Licence / registration notes")]} value={S.business} emptyStrings onSave={save("business")} /></Section>
    <Section title="Inventory & cart"><RecordForm fields={[n("reservation_minutes", "Hold stock for unpaid orders (minutes)"), n("review_hold_hours", "Keep unconfirmed payment submissions on hold (hours)"), n("max_qty_per_line", "Max quantity per item")]} value={S.inventory} onSave={save("inventory")} /><p className="small muted">The hold and quantity cap discourage stock hoarding. Per-email/IP open-order limits are built in.</p></Section>
    <Section title="Loyalty"><RecordForm fields={[{ key: "enabled", label: "Loyalty enabled", type: "bool" }, n("points_per_100_rupees", "Points earned per ₹100 spent"), n("point_value_paise", "Value of one point (paise)"), { key: "earn_milestone", label: "Award points when order is", type: "select", nullable: false, options: [{ value: "shipped", label: "Shipped" }, { value: "delivered", label: "Delivered" }] }, n("max_redeem_percent", "Max % of an order payable in points"), n("min_redeem_points", "Minimum points to redeem")]} value={S.loyalty} onSave={save("loyalty")} /><p className="small muted">Points are reversed automatically if an order is cancelled or refunded.</p></Section>
    <Section title="Referrals"><RecordForm fields={[{ key: "enabled", label: "Referrals enabled", type: "bool" }, n("referrer_points", "Reward for the referrer (points)"), n("referee_points", "Reward for the new customer (points)"), { key: "min_order_paise", label: "Minimum first-order value", type: "money" }]} value={S.referral} onSave={save("referral")} /></Section>
    <Section title="Samples"><RecordForm fields={[{ key: "enabled", label: "Samples enabled", type: "bool" }, n("max_per_order", "Max samples per order"), n("credit_valid_days", "Credit valid for (days)"), { key: "default_credit_paise", label: "Default credit toward full size", type: "money" }]} value={S.samples} onSave={save("samples")} /></Section>
    <Section title="Reminders (only sent with consent, and only once a provider is configured)"><RecordForm fields={[{ key: "abandoned_checkout_enabled", label: "Abandoned-checkout reminders", type: "bool" }, n("abandoned_delay_minutes", "Wait before reminding (minutes)"), n("abandoned_max_reminders", "Max reminders per bag (0–3)"), n("min_gap_hours", "Minimum hours between any two reminders"), { key: "replenishment_enabled", label: "Replenishment reminders", type: "bool" }, { key: "birthday_enabled", label: "Birthday-month offers", type: "bool" }]} value={S.retention} onSave={save("retention")} /></Section>
    <Section title="Tax display"><RecordForm fields={[{ key: "enabled", label: "Itemise tax", type: "bool" }, { key: "inclusive", label: "Listed prices include tax", type: "bool" }, n("default_rate_bps", "Default rate (basis points, 1800 = 18%)"), { key: "reviewed_by_owner", label: "I have confirmed this GST treatment with my accountant", type: "bool" }]} value={S.tax} onSave={save("tax")} /><p className="small muted">Tax is only itemised when you’ve turned it on and confirmed it.</p></Section>
    <Section title="Analytics"><RecordForm fields={[{ key: "enabled", label: "First-party, anonymous event counts (no personal data)", type: "bool" }]} value={S.analytics} onSave={save("analytics")} /></Section>
    <details className="card"><summary>Raw settings (read-only)</summary><pre className="small" style={{ overflow: "auto" }}>{JSON.stringify(S, null, 2)}</pre></details><span hidden>{String(!!get)}</span></div>);
}

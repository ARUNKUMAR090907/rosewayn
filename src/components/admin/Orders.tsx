"use client";
import Link from "next/link";
import { useState } from "react";
import { inr, post, put } from "../api";
import { Busy, Confirm, Msg, Pill, RecordForm, Section, useLoad, when, type Field } from "./Kit";

export function OrderList() {
  const [q, setQ] = useState("");
  const [payment, setPayment] = useState("");
  const [status, setStatus] = useState("");
  const [fulfillment, setFulfillment] = useState("");
  const [sort, setSort] = useState("newest");
  const [page, setPage] = useState(1);

  const queryStr = `/admin/orders?q=${encodeURIComponent(q)}&payment=${payment}&status=${status}&fulfillment=${fulfillment}&sort=${sort}&page=${page}`;
  const { data, err } = useLoad<any>(queryStr);
  const sel = (v: string, set: (s: string) => void, label: string, opts: string[]) => (
    <>
      <label className="sr-only" htmlFor={label}>{label}</label>
      <select id={label} value={v} onChange={(e) => { set(e.target.value); setPage(1); }} style={{ maxWidth: 200 }}>
        <option value="">{label}: all</option>
        {opts.map((o) => <option key={o} value={o}>{o.replace(/_/g, " ")}</option>)}
      </select>
    </>
  );

  return (
    <div>
      <div className="row between wrapflex">
        <h1>Orders</h1>
        {data && <span className="small muted">{data.total ?? data.orders.length} total order(s)</span>}
      </div>
      <div className="row wrapflex" style={{ marginBottom: 12 }}>
        <label className="sr-only" htmlFor="oq">Search</label>
        <input id="oq" type="search" placeholder="Order no., name, email, phone" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={{ maxWidth: 280 }} />
        {sel(payment, setPayment, "Payment", ["unpaid", "awaiting_verification", "paid", "needs_reconciliation", "disputed", "partially_refunded", "refunded", "failed", "expired"])}
        {sel(status, setStatus, "Order", ["pending_payment", "confirmed", "completed", "cancelled", "expired"])}
        {sel(fulfillment, setFulfillment, "Fulfilment", ["unfulfilled", "processing", "packed", "shipped", "delivered"])}
        <label className="sr-only" htmlFor="osort">Sort</label>
        <select id="osort" value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }} style={{ maxWidth: 170 }}>
          <option value="newest">Sort: Newest</option>
          <option value="oldest">Sort: Oldest</option>
          <option value="highest">Sort: Highest total</option>
          <option value="lowest">Sort: Lowest total</option>
        </select>
      </div>
      {!data ? <Busy err={err} /> : data.orders.length === 0 ? <div className="card empty muted">No orders match.</div> : (
        <>
          <div className="tablewrap">
            <table>
              <thead>
                <tr><th>Order</th><th>Placed</th><th>Customer</th><th>Items</th><th>Order</th><th>Payment</th><th>Fulfilment</th><th>Refund</th><th style={{ textAlign: "right" }}>Total</th></tr>
              </thead>
              <tbody>
                {data.orders.map((o: any) => (
                  <tr key={o.id}>
                    <td><Link href={`/admin/orders/${o.id}`}><strong>{o.number}</strong></Link></td>
                    <td>{when(o.created_at)}</td>
                    <td>{o.customer_name}<div className="small muted">{o.email}</div></td>
                    <td>{o.item_count ?? "—"}</td>
                    <td><Pill s={o.status} /></td>
                    <td><Pill s={o.payment_status} /></td>
                    <td><Pill s={o.fulfillment_status} /></td>
                    <td>{o.refund_status !== "none" && <Pill s={o.refund_status} />}</td>
                    <td style={{ textAlign: "right" }}>{inr(o.total_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.totalPages > 1 && (
            <div className="row between wrapflex" style={{ marginTop: 12 }}>
              <span className="small muted">Page {data.page} of {data.totalPages}</span>
              <div className="row">
                <button type="button" className="btn ghost sm" disabled={data.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                <button type="button" className="btn ghost sm" disabled={data.page >= data.totalPages} onClick={() => setPage((p) => p + 1)}>Next</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function VerifyForm({ attempt, onDone }: { attempt: { id: string; amount_paise: number; reference: string }; onDone: () => void }) {
  const [f, setF] = useState({ ref: "", amount: "", at: "", ben: false, amt: false, refm: false, notes: "" }); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null); const [busy, setBusy] = useState(false);
  const ready = f.ref.trim().length >= 4 && f.amount !== "" && f.ben && f.amt && f.refm;
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setM(null);
    try {
      const r = await post("/admin/payments/verify", { attemptId: attempt.id, bankTxnRef: f.ref.trim(), bankTxnAmountPaise: Math.round(Number(f.amount) * 100), bankTxnAt: f.at ? new Date(f.at).toISOString() : null, beneficiaryMatch: f.ben, amountMatch: f.amt, referenceMatch: f.refm, notes: f.notes || null });
      setM({ k: r.outcome === "needs_reconciliation" ? "error" : "ok", t: r.outcome === "confirmed" ? "Payment verified. Order confirmed." : r.outcome === "already_confirmed" ? "Already confirmed earlier — nothing changed." : "Recorded, but the order couldn’t be confirmed automatically (stock or window). It’s in the reconciliation queue." }); onDone();
    } catch (x: any) { setM({ k: "error", t: x.message }); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="card" style={{ background: "#faf6f3" }}>
      <h3 style={{ fontSize: "1.05rem" }}>Verify against the bank</h3>
      <div className="notice warn small">Confirm only after you have seen this credit in the <strong>bank account or bank statement</strong>. A customer’s screenshot, typed UTR or “I paid” is not proof. Expected: <strong>{inr(attempt.amount_paise)}</strong>, reference <code>{attempt.reference}</code>.</div>
      <Msg m={m} />
      <div className="grid g2">
        <div className="field"><label htmlFor={`br${attempt.id}`}>Bank transaction reference (as on your statement)</label><input id={`br${attempt.id}`} value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} required /><div className="hint">One bank transaction can only ever confirm one order.</div></div>
        <div className="field"><label htmlFor={`ba${attempt.id}`}>Amount credited (₹)</label><input id={`ba${attempt.id}`} type="number" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></div>
        <div className="field"><label htmlFor={`bt${attempt.id}`}>Credit date/time on statement</label><input id={`bt${attempt.id}`} type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></div>
        <div className="field"><label htmlFor={`bn${attempt.id}`}>Notes</label><input id={`bn${attempt.id}`} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div></div>
      <label className="check"><input type="checkbox" checked={f.ben} onChange={(e) => setF({ ...f, ben: e.target.checked })} /> The credit is in our own bank account (correct beneficiary)</label>
      <label className="check"><input type="checkbox" checked={f.amt} onChange={(e) => setF({ ...f, amt: e.target.checked })} /> The amount credited equals the order total exactly</label>
      <label className="check"><input type="checkbox" checked={f.refm} onChange={(e) => setF({ ...f, refm: e.target.checked })} /> The order reference or customer details match this credit (required)</label>
      <div className="row" style={{ marginTop: 12 }}><button className="btn" disabled={!ready || busy}>{busy ? "Verifying…" : "Record verification & confirm order"}</button></div>
    </form>);
}

function AttemptActions({ a, onDone }: { a: any; onDone: () => void }) {
  const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null); const [reason, setReason] = useState("");
  const act = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); setM({ k: "ok", t: ok }); onDone(); } catch (e: any) { setM({ k: "error", t: e.message }); } };
  return (
    <div style={{ marginTop: 8 }}><Msg m={m} />
      <div className="field"><label htmlFor={`rs${a.id}`}>Reason / notes (for reject or dispute)</label><input id={`rs${a.id}`} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      <div className="row wrapflex"><Confirm danger={false} label="Reject (no matching credit)" onConfirm={() => act(() => post(`/admin/payments/${a.id}/reject`, { reason }), "Rejected.")} /><Confirm danger={false} label="Mark disputed" onConfirm={() => act(() => post(`/admin/payments/${a.id}/dispute`, { notes: reason, reason: "amount_mismatch" }), "Marked disputed.")} /></div></div>);
}

const Lines = ({ rows }: { rows: [string, any][] }) => <dl className="small" style={{ margin: 0 }}>{rows.filter(([, v]) => v != null && v !== "").map(([k, v]) => <div key={k} className="row" style={{ gap: 8, alignItems: "flex-start" }}><dt style={{ fontWeight: 600, minWidth: 130 }}>{k}</dt><dd style={{ margin: 0 }}>{v}</dd></div>)}</dl>;

export function OrderDetail({ id }: { id: string }) {
  const { data: d, err, reload } = useLoad<any>(`/admin/orders/${id}`); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!d) return <Busy err={err} />;
  const o = d.order; const paid = ["paid", "partially_refunded", "refunded"].includes(o.payment_status); const addr = o.shipping_address ?? {};
  const act = async (fn: () => Promise<unknown>, ok: string) => { setM(null); try { await fn(); setM({ k: "ok", t: ok }); reload(); } catch (e: any) { setM({ k: "error", t: e.message }); } };
  const openAttempt = d.attempts.filter((a: any) => ["open", "submitted", "late_pending_review", "disputed"].includes(a.status)).slice(-1)[0];
  const trackFields: Field[] = [{ key: "carrier", label: "Carrier", type: "text", nullable: true }, { key: "trackingNumber", label: "Tracking number", type: "text", nullable: true }, { key: "trackingUrl", label: "Tracking link (https://…)", type: "text", nullable: true }];
  return (
    <div>
      <p className="small"><Link href="/admin/orders">← Orders</Link></p>
      <div className="row between wrapflex"><div><h1 style={{ marginBottom: 4 }}>{o.number}</h1><div className="small muted">Placed {when(o.created_at)}</div></div><div className="row wrapflex"><Pill s={o.status} /><Pill s={o.payment_status} /><Pill s={o.fulfillment_status} />{o.refund_status !== "none" && <Pill s={o.refund_status} />}</div></div>
      <Msg m={m} />
      <div className="grid g2">
        <Section title="Customer & delivery"><Lines rows={[["Name", o.customer_name], ["Email", o.email], ["Phone", o.phone], ["Address", [addr.line1, addr.line2, addr.landmark, addr.city, addr.state, addr.pincode].filter(Boolean).join(", ")], ["Coupon", o.coupon_code]]} /></Section>
        <Section title="Totals"><Lines rows={[["Subtotal", inr(o.subtotal_paise)], ["Discount", o.discount_paise ? "−" + inr(o.discount_paise) : null], ["Shipping", inr(o.shipping_paise)], ["Tax", o.tax_paise ? inr(o.tax_paise) : null], ["Total", <strong key="t">{inr(o.total_paise)}</strong>]]} /></Section>
      </div>
      <Section title="Items">
        <div className="tablewrap">
          <table>
            <thead>
              <tr><th>Item</th><th>SKU</th><th>Unit price</th><th>Qty</th><th>Discount</th><th style={{ textAlign: "right" }}>Line total</th></tr>
            </thead>
            <tbody>
              {d.items.map((i: any) => (
                <tr key={i.id}>
                  <td>{i.product_name} — {i.variant_name} {i.is_sample && <span className="pill info">sample</span>}</td>
                  <td><code>{i.sku}</code></td>
                  <td>{inr(i.unit_price_paise)}</td>
                  <td>{i.qty}</td>
                  <td>{i.discount_paise ? "−" + inr(i.discount_paise) : "—"}</td>
                  <td style={{ textAlign: "right" }}>{inr(i.line_total_paise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Payment">
        {o.payment_status === "needs_reconciliation" && <div className="notice warn">This order needs manual reconciliation. See the Payments page.</div>}
        {d.attempts.map((a: any) => <div key={a.id} className="card" style={{ marginBottom: 10 }}>
          <div className="row between wrapflex"><div><strong>{a.reference}</strong> · {inr(a.amount_paise)}</div><Pill s={a.status} /></div>
          <div className="small muted">Created {when(a.created_at)} · window ends {when(a.expires_at)}{a.submitted_at ? ` · customer submitted ${when(a.submitted_at)}` : ""}</div>
          {d.submissions.filter((s: any) => s.attempt_id === a.id).map((s: any) => <div key={s.id} className="small" style={{ marginTop: 6 }}>Customer claim: UTR <code>{s.customer_utr || "—"}</code>{s.note ? ` · “${s.note}”` : ""}{s.evidence_id && <> · <a href={`/api/admin/evidence/${s.evidence_id}`} target="_blank" rel="noopener noreferrer">View evidence ↗</a></>} <span className="muted">({when(s.created_at)})</span></div>)}
        </div>)}
        {d.verifications.map((v: any) => <p key={v.id} className="small">{v.decision === "approved" ? "✔ Verified" : `✖ ${v.decision}`} by {v.verifier_email} at {when(v.created_at)} — bank ref <code>{v.bank_txn_ref}</code>, {inr(v.bank_txn_amount_paise)}{v.notes ? ` · ${v.notes}` : ""}</p>)}
        {openAttempt && !paid && <><VerifyForm attempt={openAttempt} onDone={reload} /><AttemptActions a={openAttempt} onDone={reload} /></>}
        {!openAttempt && !paid && <p className="small muted">No open payment attempt. If the customer paid after expiry, use Payments → reconciliation.</p>}
      </Section>

      <Section title="Fulfilment">
        <div className="row wrapflex">
          {paid && o.fulfillment_status === "unfulfilled" && <button className="btn ghost sm" onClick={() => act(() => post(`/admin/orders/${id}/fulfillment`, { to: "processing" }), "Marked processing.")}>Mark processing</button>}
          {paid && ["unfulfilled", "processing"].includes(o.fulfillment_status) && <button className="btn ghost sm" onClick={() => act(() => post(`/admin/orders/${id}/fulfillment`, { to: "packed" }), "Marked packed.")}>Mark packed</button>}
          {paid && o.fulfillment_status === "shipped" && <Confirm danger={false} label="Mark delivered" onConfirm={() => act(() => post(`/admin/orders/${id}/deliver`), "Marked delivered.")} />}
          {["pending_payment", "confirmed"].includes(o.status) && o.fulfillment_status !== "delivered" && <Confirm label="Cancel order" onConfirm={() => act(() => post(`/admin/orders/${id}/cancel`, { reason: "Cancelled by staff" }), "Order cancelled.")} />}</div>
        {paid && ["unfulfilled", "processing", "packed"].includes(o.fulfillment_status) && <div style={{ marginTop: 12 }}><h3 style={{ fontSize: "1rem" }}>Ship</h3><RecordForm fields={trackFields} saveLabel="Mark shipped" onSave={(x) => act(() => post(`/admin/orders/${id}/ship`, x), "Marked shipped.") as Promise<unknown>} /></div>}
        {d.shipments.map((s: any) => <div key={s.id} className="small" style={{ marginTop: 10 }}><strong>{s.carrier || "Courier"}</strong> {s.tracking_number} {s.tracking_url && <a href={s.tracking_url} target="_blank" rel="noopener noreferrer">link ↗</a>} · {s.status}
          <details><summary className="linkbtn">Edit tracking</summary><RecordForm fields={trackFields} value={{ carrier: s.carrier, trackingNumber: s.tracking_number, trackingUrl: s.tracking_url }} onSave={(x) => put(`/admin/orders/${id}/tracking`, x).then(reload)} /></details></div>)}
      </Section>

      {paid && <Section title="Returns & refunds"><p className="small muted">Refund records track money <em>you</em> have sent back (UPI/bank transfer). Recording a refund does not move money by itself.</p>
        {d.refunds.map((r: any) => <div key={r.id} className="row between wrapflex small" style={{ padding: "6px 0", borderTop: "1px solid var(--line)" }}><span>{inr(r.amount_paise)} — {r.reason} <Pill s={r.status} />{r.external_reference ? ` · ref ${r.external_reference}` : ""}</span>
          {r.status !== "paid_recorded" && <RefundPaid id={r.id} onDone={reload} />}</div>)}
        {d.returns.map((r: any) => <div key={r.id} className="small row between wrapflex" style={{ padding: "6px 0" }}><span>Return: {r.reason} <Pill s={r.status} /></span><span className="row">{["requested"].includes(r.status) && <><button className="btn ghost sm" onClick={() => act(() => post(`/admin/returns/${r.id}/status`, { to: "approved" }), "Approved.")}>Approve</button><button className="btn ghost sm" onClick={() => act(() => post(`/admin/returns/${r.id}/status`, { to: "rejected" }), "Rejected.")}>Reject</button></>}{r.status === "approved" && <button className="btn ghost sm" onClick={() => act(() => post(`/admin/returns/${r.id}/status`, { to: "received" }), "Marked received.")}>Mark received</button>}{r.status === "received" && <button className="btn ghost sm" onClick={() => act(() => post(`/admin/returns/${r.id}/status`, { to: "closed" }), "Closed.")}>Close</button>}</span></div>)}
        <details style={{ marginTop: 10 }}><summary className="linkbtn">Record a refund to be sent</summary>
          <RecordForm fields={[{ key: "amountPaise", label: "Amount", type: "money", required: true }, { key: "reason", label: "Reason", type: "text", required: true }]} saveLabel="Record refund" onSave={(x) => post(`/admin/orders/${id}/refunds`, x).then(reload)} /></details>
        {["delivered", "shipped"].includes(o.fulfillment_status) && <details style={{ marginTop: 10 }}><summary className="linkbtn">Create a return</summary>
          <ReturnForm items={d.items} onSave={(body) => post(`/admin/orders/${id}/returns`, body).then(reload)} /></details>}
      </Section>}

      <div className="grid g2">
        <Section title="Internal notes"><RecordForm fields={[{ key: "body", label: "Add a note (staff only)", type: "textarea", required: true }]} saveLabel="Add note" onSave={(x) => post(`/admin/orders/${id}/notes`, x).then(reload)} />{d.notes.map((n: any) => <p key={n.id} className="small" style={{ borderTop: "1px solid var(--line)", paddingTop: 6 }}>{n.body}<br /><span className="muted">{n.author_email} · {when(n.created_at)}</span></p>)}</Section>
        <Section title="History"><ol className="small" style={{ paddingLeft: 18, margin: 0 }}>{d.events.map((e: any) => <li key={e.id}>{e.kind} <span className="muted">· {when(e.created_at)}{e.actor_email ? ` · ${e.actor_email}` : ""}</span></li>)}</ol></Section>
      </div>
    </div>);
}
function RefundPaid({ id, onDone }: { id: string; onDone: () => void }) {
  const [ref, setRef] = useState(""); const [e, setE] = useState<string | null>(null);
  return <span className="row"><label className="sr-only" htmlFor={`rp${id}`}>Transfer reference</label><input id={`rp${id}`} value={ref} onChange={(x) => setRef(x.target.value)} placeholder="Your transfer ref" style={{ width: 170 }} /><button className="btn ghost sm" disabled={ref.length < 3} onClick={async () => { try { await post(`/admin/refunds/${id}/paid`, { externalReference: ref }); onDone(); } catch (x: any) { setE(x.message); } }}>Mark as sent</button>{e && <span className="err">{e}</span>}</span>;
}
function ReturnForm({ items, onSave }: { items: any[]; onSave: (b: any) => Promise<unknown> }) {
  const [sel, setSel] = useState<Record<string, { qty: number; restock: boolean }>>({}); const [reason, setReason] = useState(""); const [e, setE] = useState<string | null>(null);
  return <form onSubmit={async (ev) => { ev.preventDefault(); try { await onSave({ reason, lines: Object.entries(sel).filter(([, v]) => v.qty > 0).map(([orderItemId, v]) => ({ orderItemId, ...v })) }); } catch (x: any) { setE(x.message); } }}>
    {e && <div className="notice error">{e}</div>}{items.filter((i: any) => !i.is_sample).map((i: any) => <div key={i.id} className="row wrapflex small" style={{ padding: "4px 0" }}><span style={{ flex: 1 }}>{i.product_name} — {i.variant_name} (bought {i.qty})</span><label className="sr-only" htmlFor={`rq${i.id}`}>Qty</label><input id={`rq${i.id}`} type="number" min={0} max={i.qty} style={{ width: 70 }} value={sel[i.id]?.qty ?? 0} onChange={(x) => setSel({ ...sel, [i.id]: { qty: Number(x.target.value), restock: sel[i.id]?.restock ?? false } })} /><label className="check"><input type="checkbox" checked={sel[i.id]?.restock ?? false} onChange={(x) => setSel({ ...sel, [i.id]: { qty: sel[i.id]?.qty ?? 0, restock: x.target.checked } })} /> back to stock</label></div>)}
    <div className="field"><label htmlFor="rr">Reason</label><input id="rr" value={reason} onChange={(x) => setReason(x.target.value)} required /></div><button className="btn sm">Create return</button></form>;
}

export function PaymentsQueue() {
  const { data, err, reload } = useLoad<any>("/admin/payments"); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null);
  if (!data) return <Busy err={err} />;
  return (
    <div><h1>Payments</h1>
      <div className="notice info small"><strong>How to verify:</strong> open your bank app or statement, find the credit, and record it below. Nothing here moves money. A customer’s screenshot or typed UTR is only a hint for finding the credit — never proof.</div><Msg m={m} />
      <Section title={`Awaiting verification (${data.awaiting.length})`}>
        {data.awaiting.length === 0 ? <p className="muted small">Nothing waiting. 🎉</p> : data.awaiting.map((a: any) => (
          <div key={a.attempt_id} className="card" style={{ marginBottom: 12 }}>
            <div className="row between wrapflex"><div><Link href={`/admin/orders/${a.order_id}`}><strong>{a.number}</strong></Link> · {a.customer_name} · {inr(a.amount_paise)}<div className="small muted">Ref <code>{a.reference}</code> · submitted {when(a.submitted_at)}{new Date(a.expires_at) < new Date() ? " · after the payment window" : ""}</div></div><Pill s={a.attempt_status} /></div>
            {(a.submissions ?? []).map((s: any, i: number) => <div key={i} className="small" style={{ marginTop: 4 }}>Customer says UTR <code>{s.utr || "—"}</code>{s.note ? ` · “${s.note}”` : ""}{s.evidence_id && <> · <a href={`/api/admin/evidence/${s.evidence_id}`} target="_blank" rel="noopener noreferrer">evidence ↗</a></>}</div>)}
            <details style={{ marginTop: 8 }}><summary className="linkbtn">Verify this payment</summary><VerifyForm attempt={{ id: a.attempt_id, amount_paise: a.amount_paise, reference: a.reference }} onDone={() => { reload(); setM(null); }} /><AttemptActions a={{ id: a.attempt_id }} onDone={reload} /></details>
          </div>))}
      </Section>
      <Section title={`Reconciliation (${data.reconciliation.length})`}>
        <p className="small muted">Money that arrived but couldn’t be matched to a confirmed order automatically (late payment with no stock, amount mismatch, duplicate reference…). Decide with the customer, then resolve.</p>
        {data.reconciliation.length === 0 ? <p className="muted small">Nothing to reconcile.</p> : data.reconciliation.map((r: any) => <Recon key={r.id} r={r} onDone={reload} />)}
      </Section>
    </div>);
}
function Recon({ r, onDone }: { r: any; onDone: () => void }) {
  const [notes, setNotes] = useState(""); const [e, setE] = useState<string | null>(null);
  const go = async (resolution: string) => { try { await post(`/admin/reconciliation/${r.id}`, { resolution, notes }); onDone(); } catch (x: any) { setE(x.message); } };
  return <div className="card" style={{ marginBottom: 10 }}><div className="row between wrapflex"><div><Link href={`/admin/orders/${r.order_id}`}><strong>{r.number}</strong></Link> · {inr(r.total_paise)} · <Pill s={r.reason} /><div className="small muted">{when(r.created_at)}{r.details ? ` · ${typeof r.details === "string" ? r.details : JSON.stringify(r.details)}` : ""}</div></div></div>
    {e && <div className="err">{e}</div>}<div className="field" style={{ marginTop: 8 }}><label htmlFor={`rn${r.id}`}>Resolution notes</label><input id={`rn${r.id}`} value={notes} onChange={(x) => setNotes(x.target.value)} /></div>
    <div className="row wrapflex"><button className="btn ghost sm" disabled={notes.length < 3} onClick={() => go("refund_due")}>Needs refund</button><button className="btn ghost sm" disabled={notes.length < 3} onClick={() => go("note")}>Resolved with note</button><button className="btn ghost sm" disabled={notes.length < 3} onClick={() => go("dismiss")}>Dismiss</button></div></div>;
}

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, get, inr, post, upload } from "./api";

const when = (s: string) => new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const LABEL: Record<string, string> = { "order.created": "Order placed", "payment.submitted": "Payment details submitted", "payment.verified": "Payment verified", "order.expired": "Payment window ended", "fulfillment.shipped": "Shipped", "fulfillment.delivered": "Delivered", "order.cancelled": "Cancelled", "refund.recorded": "Refund recorded" };

function Copy({ label, value }: { label: string; value: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="field"><div className="small muted">{label}</div>
      <div className="copybox"><code style={{ flex: 1 }}>{value}</code>
        <button type="button" className="btn ghost sm" onClick={async () => { try { await navigator.clipboard.writeText(value); setOk(true); setTimeout(() => setOk(false), 1800); } catch {} }} aria-label={`Copy ${label}`}>{ok ? "Copied" : "Copy"}</button></div></div>);
}

export default function OrderClient({ number, token }: { number: string; token: string | null }) {
  const [o, setO] = useState<any>(null); const [err, setErr] = useState<string | null>(null); const [loading, setLoading] = useState(true);
  const q = token ? `?t=${encodeURIComponent(token)}` : "";
  const load = useCallback(async () => {
    try { setO(await get(`/orders/${number}${q}`)); setErr(null); } catch (e) { setErr(e instanceof ApiError && e.status === 404 ? "We couldn’t find that order. Check the link in your confirmation, or sign in if you ordered with an account." : (e as Error).message); } finally { setLoading(false); }
  }, [number, q]);
  useEffect(() => { load(); }, [load]);
  // Keep the page fresh while we wait for staff to verify the payment. Polling never changes order state — it only reads it.
  useEffect(() => { if (!o || !["awaiting_verification", "needs_reconciliation"].includes(o.payment_status)) return; const t = setInterval(load, 30000); return () => clearInterval(t); }, [o, load]);
  useEffect(() => { try { if (token) localStorage.setItem("mb_last_order", JSON.stringify({ number, token })); } catch {} }, [number, token]);

  if (loading) return <div className="wrap section"><div className="spinner" role="status"><span className="sr-only">Loading order</span></div></div>;
  if (err || !o) return <div className="wrap section empty" role="alert"><h1>Order not found</h1><p className="muted">{err}</p><a className="btn" href="/track">Track an order</a></div>;

  const pay = o.payment; const unpaid = o.payment_status === "unpaid"; const awaiting = o.payment_status === "awaiting_verification"; const recon = o.payment_status === "needs_reconciliation";
  const paid = ["paid", "partially_refunded", "refunded"].includes(o.payment_status);
  const closed = ["expired", "cancelled"].includes(o.status);
  const statusPill = paid ? <span className="pill ok">Payment confirmed</span> : awaiting ? <span className="pill info">Awaiting verification</span> : recon ? <span className="pill warn">Under review</span> : closed ? <span className="pill bad">{o.status === "expired" ? "Payment window ended" : "Cancelled"}</span> : <span className="pill warn">Payment pending</span>;

  return (
    <div className="wrap section" style={{ maxWidth: 980 }}>
      <div className="row between wrapflex"><div><div className="eyebrow">Order</div><h1 style={{ marginBottom: 4 }}>{o.number}</h1><div className="small muted">Placed {when(o.created_at)}</div></div>{statusPill}</div>

      {paid && <div className="notice ok" role="status"><strong>Thank you — your payment has been verified and your order is confirmed.</strong> We’ll email you when it ships.</div>}
      {awaiting && <div className="notice info" role="status"><strong>Payment submitted — awaiting verification.</strong> Your order is <em>not confirmed yet</em>. We confirm it after our team sees the payment in the bank account; this is usually quick but can take longer outside working hours. This page updates automatically.</div>}
      {recon && <div className="notice warn" role="status"><strong>We’re reviewing your payment.</strong> It arrived after the payment window or needs a manual check. Your order isn’t confirmed yet, and nothing is lost — we’ll contact you at {o.email}.</div>}
      {o.status === "expired" && unpaid === false && !recon ? null : null}
      {closed && !recon && !paid && <div className="notice warn" role="status">{o.status === "expired" ? "The payment window for this order ended, so we released the items. If you have already paid, use the form below to send us your transaction reference. We will check and, if the money reached us, we’ll sort it out with you." : "This order was cancelled."}</div>}

      {(unpaid || (o.status === "expired" && !paid && !awaiting && !recon)) && pay && (
        <section className="card" style={{ margin: "16px 0" }} aria-labelledby="pay">
          <h2 id="pay">Pay by UPI</h2>
          <div className="twocol" style={{ alignItems: "start" }}>
            <div>
              {unpaid && <>
                <div className="center" style={{ background: "#fff", padding: 12, borderRadius: 12, border: "1px solid var(--line)", maxWidth: 260, margin: "0 auto 12px" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`/api/orders/${o.number}/qr${q}`} alt={`UPI QR code to pay ${inr(pay.amount_paise)} to ${pay.payee_name}`} width={236} height={236} /></div>
                <a className="btn" style={{ width: "100%" }} href={pay.upi_uri}>Open my UPI app</a>
                <p className="small muted">The button opens a UPI app on your phone if one is installed. If it doesn’t, scan the QR with any UPI app, or copy the details and pay manually. Compatibility depends on your app and bank.</p></>}
              <div className="notice info small"><strong>Safety:</strong> we never ask for your UPI PIN, password or OTP. Only pay to the account shown here.</div>
            </div>
            <div>
              <Copy label="Pay to (UPI ID)" value={pay.payee_vpa} />
              <div className="small muted">Name on account</div><p><strong>{pay.payee_name}</strong></p>
              <Copy label="Exact amount" value={(pay.amount_paise / 100).toFixed(2)} />
              <Copy label="Reference / note" value={pay.reference} />
              {unpaid && <p className="small muted">Please pay within the window ending {when(pay.expires_at)} so we can hold your items. The window is only about how long we reserve stock — if you pay later, still tell us and we’ll check.</p>}
            </div>
          </div>
        </section>)}

      {(unpaid || awaiting || recon || (o.status === "expired" && !paid)) && !paid && <SubmitForm number={o.number} q={q} onDone={load} existing={awaiting} />}

      <section className="card" style={{ margin: "16px 0" }}>
        <h2 style={{ fontSize: "1.3rem" }}>Items</h2>
        <div className="tablewrap"><table><thead><tr><th>Item</th><th>Qty</th><th style={{ textAlign: "right" }}>Total</th></tr></thead><tbody>
          {o.items.map((i: any) => <tr key={i.id}><td>{i.product_name} — {i.variant_name}{i.is_sample && <span className="pill info" style={{ marginLeft: 6 }}>Sample</span>}</td><td>{i.qty}</td><td style={{ textAlign: "right" }}>{inr(i.line_total_paise)}</td></tr>)}</tbody></table></div>
        <div style={{ maxWidth: 320, marginLeft: "auto", marginTop: 12 }} className="small">
          <div className="row between"><span>Subtotal</span><span>{inr(o.totals.subtotal)}</span></div>
          {o.totals.discount > 0 && <div className="row between"><span>Discounts</span><span>−{inr(o.totals.discount)}</span></div>}
          <div className="row between"><span>Shipping</span><span>{o.totals.shipping ? inr(o.totals.shipping) : "Free"}</span></div>
          {o.totals.tax > 0 && <div className="row between"><span>{o.totals.tax_inclusive ? "Taxes (included)" : "Tax"}</span><span>{inr(o.totals.tax)}</span></div>}
          <div className="row between" style={{ fontWeight: 700, fontSize: "1.05rem", marginTop: 6 }}><span>Total</span><span>{inr(o.totals.total)}</span></div></div>
      </section>

      <div className="grid g2">
        <section className="card"><h2 style={{ fontSize: "1.2rem" }}>Delivery to</h2><p className="small">{o.shipping_address.full_name}<br />{o.shipping_address.line1}{o.shipping_address.line2 ? `, ${o.shipping_address.line2}` : ""}<br />{o.shipping_address.city}, {o.shipping_address.state} {o.shipping_address.pincode}</p>
          {o.shipments.map((s: any, i: number) => <p key={i} className="small"><strong>{s.carrier || "Courier"}</strong> {s.tracking_number && <>· {s.tracking_url ? <a href={s.tracking_url} target="_blank" rel="noopener noreferrer">{s.tracking_number}</a> : s.tracking_number}</>}<br /><span className="muted">{s.status}{s.shipped_at ? ` · shipped ${when(s.shipped_at)}` : ""}</span></p>)}</section>
        <section className="card"><h2 style={{ fontSize: "1.2rem" }}>Progress</h2>
          <ol className="small" style={{ paddingLeft: 18, margin: 0 }}>{o.timeline.map((t: any, i: number) => <li key={i}>{LABEL[t.kind] ?? t.kind} <span className="muted">· {when(t.created_at)}</span></li>)}</ol>
          {o.refunds.length > 0 && <div style={{ marginTop: 10 }}><strong className="small">Refunds</strong>{o.refunds.map((r: any, i: number) => <p key={i} className="small">{inr(r.amount_paise)} — {r.status === "paid_recorded" ? `sent ${r.paid_recorded_at ? when(r.paid_recorded_at) : ""}` : "being processed"}</p>)}</div>}</section>
      </div>
      {(unpaid || awaiting) && <CancelBox number={o.number} q={q} onDone={load} />}
    </div>
  );
}

function SubmitForm({ number, q, onDone, existing }: { number: string; q: string; onDone: () => void; existing: boolean }) {
  const [utr, setUtr] = useState(""); const [note, setNote] = useState(""); const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false); const [msg, setMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null); const fileRef = useRef<HTMLInputElement>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    try {
      let evidenceId: string | null = null;
      if (file) { const fd = new FormData(); fd.set("file", file); evidenceId = (await upload(`/orders/${number}/evidence${q}`, fd)).id; }
      const r = await post(`/orders/${number}/payment${q}`, { utr: utr.trim() || null, evidenceId, note: note.trim() || null });
      setMsg({ k: "ok", t: r.message }); setUtr(""); setNote(""); setFile(null); if (fileRef.current) fileRef.current.value = ""; await onDone();
    } catch (err: any) { setMsg({ k: "error", t: err.message }); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} className="card" style={{ margin: "16px 0" }} aria-labelledby="sub">
      <h2 id="sub">{existing ? "Add more payment details" : "I’ve paid — tell us the reference"}</h2>
      <p className="small muted">Enter the UTR / transaction reference from your UPI app (12 digits for most banks) and optionally attach a screenshot. This helps our team find your payment — <strong>it is not proof of payment</strong>; we confirm only after the money is seen in our bank account.</p>
      <div className="grid g2">
        <div className="field"><label htmlFor="utr">Transaction reference (UTR)</label><input id="utr" value={utr} onChange={(e) => setUtr(e.target.value)} inputMode="text" autoComplete="off" maxLength={30} placeholder="e.g. 412345678901" /></div>
        <div className="field"><label htmlFor="shot">Screenshot or PDF <span className="muted">(optional)</span></label><input id="shot" ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /><div className="hint">Up to 4 MB. Crop out anything not related to this payment.</div></div>
      </div>
      <div className="field"><label htmlFor="pn">Note <span className="muted">(optional)</span></label><input id="pn" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></div>
      {msg && <div className={"notice " + msg.k} role={msg.k === "error" ? "alert" : "status"}>{msg.t}</div>}
      <button className="btn" disabled={busy || (!utr.trim() && !file)}>{busy ? "Submitting…" : "Submit payment details"}</button>
    </form>
  );
}

function CancelBox({ number, q, onDone }: { number: string; q: string; onDone: () => void }) {
  const [open, setOpen] = useState(false); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  if (!open) return <p className="small"><button className="linkbtn" onClick={() => setOpen(true)}>Cancel this order</button></p>;
  return (
    <div className="notice warn"><p>Cancel order {number}? If you have already paid, contact us first so we can match your payment to a refund.</p>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row"><button className="btn danger sm" disabled={busy} onClick={async () => { setBusy(true); try { await post(`/orders/${number}/cancel${q}`, {}); await onDone(); } catch (e: any) { setErr(e.message); setBusy(false); } }}>Yes, cancel</button><button className="btn ghost sm" onClick={() => setOpen(false)}>Keep order</button></div></div>);
}

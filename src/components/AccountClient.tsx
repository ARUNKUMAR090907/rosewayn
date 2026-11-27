"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { del, get, inr, post, put } from "./api";

const TABS = ["Orders", "Beauty shelf", "Routines", "Points & credits", "Preferences", "Reviews", "Privacy"] as const;
const PURPOSES: [string, string][] = [["marketing", "Offers and new arrivals"], ["abandoned_checkout", "Reminders about items left in my bag"], ["back_in_stock", "Back-in-stock alerts"], ["replenishment", "Replenishment reminders"], ["birthday", "Birthday-month offer"]];

export default function AccountClient({ user }: { user: { name: string | null; email: string; referral_code: string | null } }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Orders");
  return (
    <div className="wrap section">
      <div className="row between wrapflex"><div><h1 style={{ marginBottom: 4 }}>Hello{user.name ? `, ${user.name.split(" ")[0]}` : ""}</h1><div className="muted small">{user.email}</div></div>
        <button className="btn ghost sm" onClick={async () => { await post("/auth/logout"); window.location.href = "/"; }}>Sign out</button></div>
      <div className="chips" role="tablist" aria-label="Account sections" style={{ margin: "20px 0" }}>{TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={"chip" + (tab === t ? " on" : "")} onClick={() => setTab(t)}>{t}</button>)}</div>
      <div role="tabpanel">
        {tab === "Orders" && <Orders />}{tab === "Beauty shelf" && <Shelf />}{tab === "Routines" && <Routines />}{tab === "Points & credits" && <Points code={user.referral_code} />}
        {tab === "Preferences" && <Prefs />}{tab === "Reviews" && <Reviews />}{tab === "Privacy" && <Privacy />}
      </div>
    </div>
  );
}
const useData = <T,>(path: string) => { const [d, setD] = useState<T | null>(null); const [e, setE] = useState<string | null>(null); const load = useCallback(() => get<T>(path).then(setD).catch((x) => setE(x.message)), [path]); useEffect(() => { load(); }, [load]); return { d, e, load }; };
const Loading = ({ e }: { e: string | null }) => e ? <div className="notice error" role="alert">{e}</div> : <div className="spinner" role="status"><span className="sr-only">Loading</span></div>;

function Orders() {
  const { d, e, load } = useData<any>("/account/orders"); const [msg, setMsg] = useState<string | null>(null);
  if (!d) return <Loading e={e} />;
  if (!d.orders.length) return <div className="empty"><p className="muted">No orders yet.</p><Link href="/shop" className="btn">Shop beauty</Link></div>;
  return (<>{msg && <div className="notice info" role="status">{msg}</div>}
    <div className="tablewrap"><table><thead><tr><th>Order</th><th>Placed</th><th>Payment</th><th>Fulfilment</th><th style={{ textAlign: "right" }}>Total</th><th /></tr></thead><tbody>
      {d.orders.map((o: any) => <tr key={o.number}><td><Link href={`/order/${o.number}`}>{o.number}</Link></td><td>{new Date(o.created_at).toLocaleDateString("en-IN")}</td><td>{o.payment_status.replace(/_/g, " ")}</td><td>{o.fulfillment_status.replace(/_/g, " ")}</td><td style={{ textAlign: "right" }}>{inr(o.total_paise)}</td>
        <td><button className="linkbtn small" onClick={async () => { const r = await post(`/account/orders/${o.number}/reorder`); const added = r.items.filter((i: any) => i.addedQty > 0).length, skip = r.items.length - added; setMsg(`Added ${added} item${added === 1 ? "" : "s"} at today’s prices and stock${skip ? `; ${skip} unavailable` : ""}. `); window.dispatchEvent(new Event("cart:changed")); load(); }}>Reorder</button></td></tr>)}</tbody></table></div></>);
}
function Shelf() {
  const { d, e, load } = useData<any>("/account/shelf"); const [days, setDays] = useState<Record<string, number>>({});
  if (!d) return <Loading e={e} />;
  return (<div><p className="muted small">Your reminders. Add one from an order — we’ll email a gentle nudge when you’re likely to run low. Delete any time.</p>
    {d.reminders.length === 0 ? <div className="empty muted">No reminders yet. Reorder something, then set a reminder from here.</div> : d.reminders.map((r: any) => <div key={r.variant_id} className="card row between wrapflex" style={{ marginBottom: 10 }}><div><strong>{r.product_name}</strong> <span className="muted">{r.variant_name}</span><div className="small muted">Every {r.interval_days} days · next {new Date(r.next_due_at).toLocaleDateString("en-IN")}</div></div>
      <div className="row"><input aria-label="Days" type="number" min={14} max={365} value={days[r.variant_id] ?? r.interval_days} onChange={(e) => setDays({ ...days, [r.variant_id]: Number(e.target.value) })} style={{ width: 90 }} /><button className="btn ghost sm" onClick={async () => { await post("/account/shelf/reminder", { variantId: r.variant_id, intervalDays: days[r.variant_id] ?? r.interval_days }); load(); }}>Update</button><button className="btn ghost sm" onClick={async () => { await del(`/account/shelf/reminder/${r.variant_id}`); load(); }}>Remove</button></div></div>)}</div>);
}
function Routines() {
  const { d, e, load } = useData<any>("/account/routines");
  if (!d) return <Loading e={e} />;
  if (!d.routines.length) return <div className="empty"><p className="muted">Save a routine from the finder to keep it here.</p><Link className="btn" href="/finder">Find my routine</Link></div>;
  return <div className="grid g3">{d.routines.map((r: any) => <div className="card" key={r.id}><h3>{r.name}</h3><ul className="small" style={{ paddingLeft: 18 }}>{r.items.map((i: any) => <li key={i.id}><Link href={`/p/${i.slug}`}>{i.product_name}</Link> — {i.name} {i.purchasable ? inr(i.price_paise) : <em>sold out</em>}</li>)}</ul>
    <div className="row"><button className="btn sm" onClick={async () => { for (const i of r.items.filter((x: any) => x.purchasable)) await post("/cart/items", { variantId: i.id, qty: 1 }).catch(() => {}); window.dispatchEvent(new Event("cart:changed")); window.location.href = "/cart"; }}>Add available to bag</button><button className="linkbtn small" onClick={async () => { await del(`/account/routines/${r.id}`); load(); }}>Delete</button></div></div>)}</div>;
}
function Points({ code }: { code: string | null }) {
  const { d, e } = useData<any>("/account/loyalty");
  if (!d) return <Loading e={e} />;
  return (<div className="grid g2"><div className="card"><h3>Points balance</h3><p style={{ fontSize: "2rem", margin: 0 }}>{d.balance}</p>
    <table className="small"><tbody>{d.history.slice(0, 12).map((h: any) => <tr key={h.id}><td>{new Date(h.created_at).toLocaleDateString("en-IN")}</td><td>{h.reason}</td><td style={{ textAlign: "right" }}>{h.points > 0 ? "+" : ""}{h.points}</td></tr>)}</tbody></table></div>
    <div className="card"><h3>Sample credits</h3>{d.credits.length === 0 ? <p className="small muted">None yet.</p> : d.credits.map((c: any) => <p key={c.id} className="small">{inr(c.credit_paise)} toward <Link href={`/p/${c.slug}`}>{c.full_size_name}</Link> · {c.status} · expires {new Date(c.expires_at).toLocaleDateString("en-IN")}</p>)}
      {code && <><h3 style={{ marginTop: 16 }}>Refer a friend</h3><p className="small">Share <code>{typeof window !== "undefined" ? window.location.origin : ""}/checkout?ref={code}</code>. Rewards are issued after their first order is delivered; self-referrals don’t qualify.</p></>}</div></div>);
}
function Prefs() {
  const { d, e, load } = useData<any>("/account/preferences"); const [msg, setMsg] = useState<string | null>(null);
  if (!d) return <Loading e={e} />;
  const save = async (patch: any) => { await put("/account/preferences", patch); setMsg("Saved."); load(); };
  return (<div className="card stack" style={{ maxWidth: 560 }}><h3>Email preferences</h3><p className="small muted">Order and payment emails are always sent. Everything else is your choice, off unless you tick it.</p>
    {PURPOSES.map(([k, label]) => <label key={k} className="check"><input type="checkbox" checked={!!d.consent[k]} onChange={(e) => save({ consent: { [k]: e.target.checked } })} /> {label}</label>)}
    <div className="field"><label htmlFor="bm">Birth month <span className="muted">(month only, for a birthday-month offer)</span></label><select id="bm" value={d.birth_month ?? ""} onChange={(e) => save({ birth_month: e.target.value ? Number(e.target.value) : null })}><option value="">Not set</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{new Date(2000, i, 1).toLocaleString("en", { month: "long" })}</option>)}</select></div>
    {msg && <div className="notice ok" role="status">{msg}</div>}</div>);
}
function Reviews() {
  const { d, e, load } = useData<any>("/account/reviewable"); const [open, setOpen] = useState<string | null>(null); const [r, setR] = useState({ rating: 5, title: "", body: "" }); const [msg, setMsg] = useState<string | null>(null);
  if (!d) return <Loading e={e} />;
  return (<div><p className="small muted">You can review products from delivered orders. Reviews are checked before they appear.</p>{msg && <div className="notice info" role="status">{msg}</div>}
    {d.items.length === 0 ? <p className="muted">Nothing to review right now.</p> : d.items.map((i: any) => <div key={i.order_item_id} className="card" style={{ marginBottom: 10 }}><div className="row between"><span>{i.product_name} — {i.variant_name} <span className="muted small">({i.number})</span></span><button className="btn ghost sm" onClick={() => setOpen(open === i.order_item_id ? null : i.order_item_id)}>Write review</button></div>
      {open === i.order_item_id && <form onSubmit={async (ev) => { ev.preventDefault(); try { await post("/account/reviews", { orderItemId: i.order_item_id, ...r }); setMsg("Thanks — your review is awaiting moderation."); setOpen(null); load(); } catch (x: any) { setMsg(x.message); } }} className="stack" style={{ marginTop: 12 }}>
        <div className="field"><label htmlFor="rt">Rating</label><select id="rt" value={r.rating} onChange={(e) => setR({ ...r, rating: Number(e.target.value) })}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} star{n > 1 ? "s" : ""}</option>)}</select></div>
        <div className="field"><label htmlFor="ti">Title</label><input id="ti" value={r.title} onChange={(e) => setR({ ...r, title: e.target.value })} maxLength={120} /></div>
        <div className="field"><label htmlFor="bd">Your review</label><textarea id="bd" required minLength={10} value={r.body} onChange={(e) => setR({ ...r, body: e.target.value })} /></div><button className="btn sm">Submit</button></form>}</div>)}</div>);
}
function Privacy() {
  const [c, setC] = useState(""); const [err, setErr] = useState<string | null>(null);
  return (<div className="card stack" style={{ maxWidth: 560 }}><h3>Delete my account</h3><p className="small muted">This removes your personal details and signs you out. Order records needed for tax and accounting are kept in anonymised form. This can’t be undone.</p>
    <div className="field"><label htmlFor="dc">Type DELETE to confirm</label><input id="dc" value={c} onChange={(e) => setC(e.target.value)} /></div>{err && <div className="notice error" role="alert">{err}</div>}
    <button className="btn danger" disabled={c !== "DELETE"} onClick={async () => { try { await del("/account", { confirm: "DELETE" }); window.location.href = "/"; } catch (e: any) { setErr(e.message); } }}>Delete my account</button></div>);
}

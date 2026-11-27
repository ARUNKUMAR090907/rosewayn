"use client";
import { useState } from "react";
import { post } from "../api";
import { Busy, Msg, Pill, useLoad, when } from "./Kit";

export default function Inventory() {
  const { data, err, reload } = useLoad<any>("/admin/inventory"); const [q, setQ] = useState(""); const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Busy err={err} />;
  const rows = data.items.filter((i: any) => !q || `${i.product_name} ${i.variant_name} ${i.sku}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div><h1>Inventory</h1>
      {data.low.length > 0 && <div className="notice warn"><strong>{data.low.length} item{data.low.length > 1 ? "s" : ""} at or below the low-stock threshold.</strong></div>}
      <label className="sr-only" htmlFor="iq">Search</label><input id="iq" type="search" placeholder="Search product, variant or SKU" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 360, marginBottom: 12 }} />
      <div className="tablewrap"><table><thead><tr><th>Item</th><th>SKU</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Threshold</th><th /></tr></thead><tbody>
        {rows.map((i: any) => <><tr key={i.id}><td>{i.product_name} — {i.variant_name}</td><td>{i.sku}</td><td>{i.on_hand}</td><td>{i.reserved}</td><td><strong>{i.on_hand - i.reserved}</strong>{i.on_hand - i.reserved <= 0 && <span className="pill bad" style={{ marginLeft: 6 }}>Sold out</span>}</td><td>{i.low_stock_threshold}</td><td><button className="btn ghost sm" onClick={() => setOpen(open === i.id ? null : i.id)}>Adjust / history</button></td></tr>
          {open === i.id && <tr key={i.id + "x"}><td colSpan={7}><Adjust id={i.id} onDone={reload} /></td></tr>}</>)}</tbody></table></div>
      <p className="small muted">Every change is written to an append-only ledger with who, when and why. “Reserved” is stock held for unpaid orders; it can’t be edited by hand.</p>
    </div>);
}
function Adjust({ id, onDone }: { id: string; onDone: () => void }) {
  const [delta, setDelta] = useState(""); const [reason, setReason] = useState(""); const [m, setM] = useState<{ k: "ok" | "error"; t: string } | null>(null); const h = useLoad<any>(`/admin/inventory/${id}/movements`);
  return (
    <div className="grid g2">
      <form onSubmit={async (e) => { e.preventDefault(); try { await post(`/admin/inventory/${id}/adjust`, { delta: Number(delta), reason }); setM({ k: "ok", t: "Stock updated." }); setDelta(""); setReason(""); onDone(); h.reload(); } catch (x: any) { setM({ k: "error", t: x.message }); } }}>
        <Msg m={m} /><div className="field"><label htmlFor={`d${id}`}>Change (use − to remove)</label><input id={`d${id}`} type="number" value={delta} onChange={(e) => setDelta(e.target.value)} required /></div>
        <div className="field"><label htmlFor={`r${id}`}>Reason</label><input id={`r${id}`} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} placeholder="e.g. Received shipment, damaged in storage" /></div><button className="btn sm">Apply</button></form>
      <div style={{ maxHeight: 220, overflow: "auto" }} className="small">{!h.data ? <Busy err={h.err} /> : <table><tbody>{h.data.movements.map((mv: any) => <tr key={mv.id}><td>{when(mv.created_at)}</td><td><Pill s={mv.kind} /></td><td>{mv.delta_on_hand ? `on hand ${mv.delta_on_hand > 0 ? "+" : ""}${mv.delta_on_hand}` : ""} {mv.delta_reserved ? `reserved ${mv.delta_reserved > 0 ? "+" : ""}${mv.delta_reserved}` : ""}</td><td className="muted">{mv.reason}</td></tr>)}</tbody></table>}</div>
    </div>);
}

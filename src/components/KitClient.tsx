"use client";
import { useState } from "react";
import { inr, post } from "./api";

export default function KitClient({ kits }: { kits: any[] }) {
  return <div className="stack">{kits.map((k) => <Kit key={k.id} k={k} />)}</div>;
}
function Kit({ k }: { k: any }) {
  const [sel, setSel] = useState<Record<string, boolean>>({}); const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null); const [busy, setBusy] = useState(false);
  const chosen = k.options.filter((o: any) => sel[o.variant_id]); const n = chosen.length; const sub = chosen.reduce((s: number, o: any) => s + o.price_paise, 0);
  const meets = n >= k.minItems && (!k.maxItems || n <= k.maxItems);
  const disc = !meets ? 0 : k.discountKind === "percent" ? Math.round((sub * k.discountValue) / 10000) : Math.min(k.discountValue, sub);
  async function add() { setBusy(true); try { for (const o of chosen) await post("/cart/items", { variantId: o.variant_id, qty: 1, bundleId: k.id }); window.dispatchEvent(new Event("cart:changed")); window.location.href = "/cart"; } catch (e: any) { setMsg({ t: e.message, ok: false }); setBusy(false); } }
  return (
    <section className="card"><h2 style={{ fontSize: "1.4rem" }}>{k.name}</h2>{k.description && <p className="muted">{k.description}</p>}
      <p className="small">Choose {k.minItems}{k.maxItems ? `–${k.maxItems}` : "+"} items. {k.discountKind === "percent" ? `${k.discountValue / 100}% off` : `${inr(k.discountValue)} off`} the kit when you meet the minimum.</p>
      <fieldset style={{ border: 0, padding: 0 }}><legend className="sr-only">Kit products</legend><div className="grid g3">{k.options.map((o: any) => <label key={o.variant_id} className="check card" style={{ padding: 12 }}><input type="checkbox" checked={!!sel[o.variant_id]} onChange={(e) => setSel({ ...sel, [o.variant_id]: e.target.checked })} /><span><strong>{o.name}</strong><br /><span className="small muted">{o.variant_name} · {inr(o.price_paise)}</span></span></label>)}</div></fieldset>
      <div className="row between wrapflex" style={{ marginTop: 12 }}><div aria-live="polite"><strong>{n} selected</strong> · {inr(sub)}{disc > 0 && <> − {inr(disc)} kit saving = <strong>{inr(sub - disc)}</strong></>}{!meets && n > 0 && <span className="small muted"> — {n < k.minItems ? `add ${k.minItems - n} more to unlock the saving` : "too many items for this kit"}</span>}</div><button className="btn" disabled={n === 0 || busy} onClick={add}>Add kit to bag</button></div>
      {msg && <div className={"notice " + (msg.ok ? "ok" : "error")} role="alert">{msg.t}</div>}</section>);
}

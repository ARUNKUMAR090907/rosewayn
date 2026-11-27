"use client";
import Link from "next/link";
import { useState } from "react";
import { get, inr, post } from "./api";

const SKIN = ["dry", "oily", "combination", "normal", "sensitive"]; const FINISH = ["matte", "dewy", "natural", "satin"];
export default function FinderClient({ signedIn }: { signedIn: boolean }) {
  const [a, setA] = useState({ skin: "", budget: "", steps: "4", finish: "" });
  const [res, setRes] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [msg, setMsg] = useState<string | null>(null);
  async function go(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setMsg(null);
    try { const u = new URLSearchParams(); if (a.skin) u.set("skin", a.skin); if (a.budget) u.set("budget", String(Number(a.budget) * 100)); if (a.steps) u.set("steps", a.steps); if (a.finish) u.set("finish", a.finish); setRes(await get(`/finder?${u}`)); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  }
  const addAll = async () => { for (const i of res.items) await post("/cart/items", { variantId: i.variantId, qty: 1 }).catch(() => {}); window.dispatchEvent(new Event("cart:changed")); window.location.href = "/cart"; };
  const save = async () => { try { await post("/account/routines", { name: `My ${a.skin || "beauty"} routine`, variantIds: res.items.map((i: any) => i.variantId) }); setMsg("Saved to your account."); } catch (x: any) { setMsg(x.message); } };
  return (
    <div className="wrap section" style={{ maxWidth: 900 }}>
      <div className="eyebrow">Routine finder</div><h1>Find my routine</h1><p className="muted">Four quick questions. We’ll suggest real products we have in stock, with a plain reason for each.</p>
      <form onSubmit={go} className="card grid g2">
        <div className="field"><label htmlFor="sk">Skin type</label><select id="sk" value={a.skin} onChange={(e) => setA({ ...a, skin: e.target.value })}><option value="">Not sure / skip</option>{SKIN.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div className="field"><label htmlFor="fi">Preferred finish</label><select id="fi" value={a.finish} onChange={(e) => setA({ ...a, finish: e.target.value })}><option value="">No preference</option>{FINISH.map((s) => <option key={s}>{s}</option>)}</select></div>
        <div className="field"><label htmlFor="st">How many steps?</label><select id="st" value={a.steps} onChange={(e) => setA({ ...a, steps: e.target.value })}>{[2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}</select></div>
        <div className="field"><label htmlFor="bu">Budget in ₹ <span className="muted">(optional)</span></label><input id="bu" inputMode="numeric" value={a.budget} onChange={(e) => setA({ ...a, budget: e.target.value.replace(/\D/g, "") })} placeholder="e.g. 3000" /></div>
        <div><button className="btn" disabled={busy}>{busy ? "Finding…" : "Show my routine"}</button></div>
      </form>
      {err && <div className="notice error" role="alert" style={{ marginTop: 16 }}>{err}</div>}
      {res && (
        <section style={{ marginTop: 28 }} aria-live="polite">
          {res.items.length === 0 ? <div className="empty card"><p>{res.note}</p><Link className="btn" href="/shop">Browse the shop</Link></div> : (<>
            <ol style={{ listStyle: "none", padding: 0 }}>{res.items.map((i: any, n: number) => <li key={i.variantId} className="card row between wrapflex" style={{ marginBottom: 10 }}><div><div className="eyebrow" style={{ marginBottom: 2 }}>Step {n + 1} · {i.slot}</div><Link href={`/p/${i.slug}`}><strong>{i.name}</strong></Link> <span className="muted small">{i.variantName}</span><ul className="small muted" style={{ margin: "4px 0 0", paddingLeft: 18 }}>{i.reasons.map((r: string) => <li key={r}>{r}</li>)}</ul></div><strong>{inr(i.pricePaise)}</strong></li>)}</ol>
            <div className="row between wrapflex"><strong>Total {inr(res.totalPaise)}</strong><div className="row"><button className="btn" onClick={addAll}>Add all to bag</button>{signedIn && <button className="btn ghost" onClick={save}>Save routine</button>}</div></div>
            {res.note && <p className="small muted">{res.note}</p>}{msg && <div className="notice info" role="status">{msg}</div>}</>)}
          <p className="small muted" style={{ marginTop: 16 }}>{res.disclaimer}</p>
        </section>)}
    </div>
  );
}

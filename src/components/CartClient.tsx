"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { del, get, inr, patch, post } from "./api";
import { Summary } from "./Summary";

export default function CartClient() {
  const [data, setData] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  const [code, setCode] = useState(""); const [couponMsg, setCouponMsg] = useState<string | null>(null);
  const load = useCallback(async () => { try { setData(await get("/cart")); setErr(null); } catch (e: any) { setErr(e.message); } }, []);
  useEffect(() => { load(); }, [load]);
  const changed = () => window.dispatchEvent(new Event("cart:changed"));

  async function setQty(it: any, qty: number) { try { await patch("/cart/items", { variantId: it.variantId, qty, bundleId: it.bundleId }); changed(); await load(); } catch (e: any) { setErr(e.message); await load(); } }
  async function remove(it: any) { await del("/cart/items", { variantId: it.variantId, bundleId: it.bundleId }); changed(); await load(); }
  async function applyCoupon(e: React.FormEvent) { e.preventDefault(); setCouponMsg(null); await post("/cart/coupon", { code: code.trim() || null }); setCode(""); await load(); }

  if (!data && !err) return <div className="wrap section" aria-busy="true"><div className="spinner" role="status"><span className="sr-only">Loading your bag</span></div></div>;
  if (err && !data) return <div className="wrap section empty" role="alert"><h1>Your bag</h1><p className="notice error">{err}</p><button className="btn" onClick={load}>Try again</button></div>;
  if (!data.items.length) return <div className="wrap section empty"><h1>Your bag is empty</h1><p className="muted">Nothing here yet — start with something you’ll love.</p><Link href="/shop" className="btn">Shop beauty</Link></div>;
  const q = data.quote; const blocked = data.items.some((i: any) => i.unavailable) || (q?.issues?.length ?? 0) > 0;
  return (
    <div className="wrap section">
      <h1>Your bag</h1>
      {err && <div className="notice error" role="alert">{err}</div>}
      {q?.issues?.map((i: any) => <div key={i.variantId + i.code} className="notice warn" role="alert">{i.message}</div>)}
      {q?.coupon && !q.coupon.ok && <div className="notice warn" role="alert">Coupon {q.coupon.code}: {q.coupon.reason}</div>}
      <div className="twocol">
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {data.items.map((it: any) => (
            <li key={it.variantId + (it.bundleId ?? "")} className="card row" style={{ marginBottom: 12, alignItems: "flex-start" }}>
              <div style={{ width: 84, aspectRatio: "4/5", background: "var(--blush)", borderRadius: 10, overflow: "hidden", flex: "none" }}>
                {it.imageId && /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/media/${it.imageId}?w=320`} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />}</div>
              <div style={{ flex: 1 }}>
                <Link href={`/p/${it.slug}`}><strong>{it.productName}</strong></Link>
                <div className="small muted">{it.variantName}{it.shadeName && it.shadeName !== it.variantName ? ` · ${it.shadeName}` : ""}</div>
                {it.unavailable ? <div className="small" style={{ color: "var(--danger)" }}>No longer available — remove it to continue.</div> : (
                  <div className="row wrapflex" style={{ marginTop: 8 }}>
                    <label className="sr-only" htmlFor={`q${it.variantId}`}>Quantity for {it.productName}</label>
                    <select id={`q${it.variantId}`} value={it.qty} onChange={(e) => setQty(it, Number(e.target.value))} style={{ width: 80 }}>{Array.from({ length: Math.max(it.qty, 10) }, (_, i) => i + 1).map((n) => <option key={n}>{n}</option>)}</select>
                    <button className="linkbtn small" onClick={() => remove(it)}>Remove</button></div>)}
                {it.unavailable && <button className="linkbtn small" onClick={() => remove(it)}>Remove</button>}
              </div>
              {!it.unavailable && <div style={{ textAlign: "right" }}><strong>{inr(it.total)}</strong>{it.discount > 0 && <div className="small muted" style={{ textDecoration: "line-through" }}>{inr(it.subtotal)}</div>}</div>}
            </li>))}
        </ul>
        <aside className="card sticky-sum" aria-label="Order summary">
          <h2 style={{ fontSize: "1.3rem" }}>Summary</h2>
          <form onSubmit={applyCoupon} className="row" style={{ marginBottom: 12 }}>
            <label className="sr-only" htmlFor="cp">Coupon code</label><input id="cp" value={code} onChange={(e) => setCode(e.target.value)} placeholder={data.coupon ? `Applied: ${data.coupon}` : "Coupon code"} autoCapitalize="characters" />
            <button className="btn ghost sm">Apply</button></form>
          {data.coupon && <button className="linkbtn small" onClick={async () => { await post("/cart/coupon", { code: null }); await load(); }}>Remove coupon {data.coupon}</button>}
          {couponMsg && <p className="small">{couponMsg}</p>}
          <Summary q={q} />
          <p className="small muted">Shipping is finalised once you enter your PIN code at checkout. Stock is held only after you place an order.</p>
          <Link href="/checkout" className="btn" style={{ width: "100%" }} aria-disabled={blocked} onClick={(e) => blocked && e.preventDefault()}>Checkout</Link>
          {blocked && <p className="small err">Resolve the items above to continue.</p>}
        </aside>
      </div>
    </div>
  );
}

"use client";
import { useMemo, useState } from "react";
import { inr, post } from "./api";

type V = { id: string; name: string; sku: string; size_text: string | null; shade_name: string | null; shade_hex: string | null; finish: string | null; undertone: string | null; price_paise: number; compare_at_paise: number | null; available: number; purchasable: boolean; low_stock_threshold: number; batch_no: string | null; expiry_date: string | null };
type M = { id: string; kind: string; alt_text: string; variant_id: string | null; is_placeholder: boolean; width: number | null; height: number | null; focal_x: number; focal_y: number };

export default function ProductBuy({ productId, productName, variants, media, maxQty, wishlisted, signedIn, delivery }: { productId: string; productName: string; variants: V[]; media: M[]; maxQty: number; wishlisted: boolean; signedIn: boolean; delivery: string | null }) {
  const firstBuyable = variants.find((v) => v.purchasable) ?? variants[0];
  const [vid, setVid] = useState(firstBuyable?.id);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [zoom, setZoom] = useState(false);
  const [wish, setWish] = useState(wishlisted);
  const v = variants.find((x) => x.id === vid)!;
  const images = useMemo(() => {
    const own = media.filter((m) => m.kind === "image" && m.variant_id === vid);
    const shared = media.filter((m) => m.kind === "image" && !m.variant_id);
    return [...own, ...shared];
  }, [media, vid]);
  const video = media.find((m) => m.kind === "video");
  const [idx, setIdx] = useState(0);
  const cur = images[Math.min(idx, images.length - 1)];
  const hasShades = variants.some((x) => x.shade_hex);
  const lowStock = v.purchasable && v.available <= v.low_stock_threshold;

  async function add() {
    setBusy(true); setMsg(null);
    try { await post("/cart/items", { variantId: v.id, qty }); window.dispatchEvent(new Event("cart:changed")); setMsg({ kind: "ok", text: "Added to your bag." }); }
    catch (e: any) { setMsg({ kind: "error", text: e.message }); } finally { setBusy(false); }
  }
  async function toggleWish() {
    if (!signedIn) { window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`; return; }
    try { const r = await post("/account/wishlist", { productId }); setWish(r.saved); } catch (e: any) { setMsg({ kind: "error", text: e.message }); }
  }
  return (
    <div className="pdp">
      <div className="gallery">
        <div className={"main" + (zoom ? " zoom" : "")} onClick={() => setZoom(!zoom)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setZoom(!zoom))} role="button" tabIndex={0} aria-label={zoom ? "Zoom out" : "Zoom in"} style={cur && zoom ? undefined : undefined}>
          {cur ? /* eslint-disable-next-line @next/next/no-img-element */ <img key={cur.id} src={`/api/media/${cur.id}?w=${zoom ? 2000 : 1200}`} alt={cur.alt_text || productName} width={cur.width ?? 1200} height={cur.height ?? 1200} style={{ objectPosition: `${cur.focal_x * 100}% ${cur.focal_y * 100}%` }} fetchPriority="high" /> : <div className="muted center" style={{ padding: 80 }}>Image coming soon</div>}
        </div>
        {(images.length > 1 || video) && (
          <div className="thumbs" aria-label="Product images">
            {images.map((m, i) => <button key={m.id} type="button" aria-label={`Image ${i + 1} of ${images.length}`} aria-current={i === idx} onClick={() => { setIdx(i); setZoom(false); }}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/media/${m.id}?w=320`} alt="" loading="lazy" /></button>)}
          </div>)}
        {video && <details className="acc"><summary>Watch product video</summary><video controls preload="none" playsInline style={{ width: "100%", borderRadius: 12 }} aria-label={`${productName} video`}><source src={`/api/media/${video.id}`} /></video></details>}
        {images.some((m) => m.is_placeholder) && <p className="small muted">Placeholder image — replace in Admin → Media.</p>}
      </div>

      <div className="buy">
        <div className="price-big" aria-live="polite">{inr(v.price_paise)}{v.compare_at_paise && v.compare_at_paise > v.price_paise ? <span className="was muted small" style={{ textDecoration: "line-through", marginLeft: 10 }}>{inr(v.compare_at_paise)}</span> : null}</div>
        <p className="small muted">Inclusive of applicable taxes where shown at checkout. Shipping is calculated before you pay — no surprises.</p>

        {variants.length > 1 && (
          <fieldset style={{ border: 0, padding: 0, margin: "16px 0" }}>
            <legend style={{ fontWeight: 600, marginBottom: 8 }}>{hasShades ? "Shade" : "Option"}: <span style={{ fontWeight: 400 }}>{v.shade_name ?? v.name}{v.undertone ? ` · ${v.undertone} undertone` : ""}{v.finish ? ` · ${v.finish}` : ""}</span></legend>
            {hasShades ? (
              <div className="swatches" role="radiogroup" aria-label="Shade">
                {variants.map((x) => <button key={x.id} type="button" role="radio" aria-checked={x.id === vid} aria-label={`${x.shade_name ?? x.name}${x.purchasable ? "" : ", sold out"}`} className="swatch" style={{ background: x.shade_hex ?? "#ddd" }} onClick={() => { setVid(x.id); setIdx(0); setQty(1); }} title={x.shade_name ?? x.name} />)}
              </div>
            ) : (
              <div className="chips" role="radiogroup" aria-label="Option">{variants.map((x) => <button key={x.id} type="button" role="radio" aria-checked={x.id === vid} className="chip" onClick={() => { setVid(x.id); setIdx(0); setQty(1); }}>{x.name}{x.purchasable ? "" : " (sold out)"}</button>)}</div>)}
          </fieldset>)}

        <dl className="small muted" style={{ margin: "8px 0" }}>
          {v.size_text && <><dt style={{ display: "inline" }}>Size: </dt><dd style={{ display: "inline", margin: 0 }}>{v.size_text}</dd><br /></>}
          <dt style={{ display: "inline" }}>SKU: </dt><dd style={{ display: "inline", margin: 0 }}>{v.sku}</dd>
        </dl>

        {v.purchasable ? (
          <>
            {lowStock && <p className="small" style={{ color: "var(--warn)" }} role="status">Only {v.available} left in stock.</p>}
            <div className="row" style={{ margin: "12px 0" }}>
              <label htmlFor="qty" className="sr-only">Quantity</label>
              <div className="row" style={{ gap: 0, border: "1.5px solid #cdbfb8", borderRadius: 999, background: "#fff" }}>
                <button type="button" className="iconbtn" aria-label="Decrease quantity" onClick={() => setQty(Math.max(1, qty - 1))}>−</button>
                <input id="qty" value={qty} readOnly aria-live="polite" style={{ width: 44, textAlign: "center", border: 0, background: "transparent", minHeight: 40, padding: 0 }} />
                <button type="button" className="iconbtn" aria-label="Increase quantity" onClick={() => setQty(Math.min(Math.min(maxQty, v.available), qty + 1))}>+</button>
              </div>
              <button className="btn" style={{ flex: 1 }} onClick={add} disabled={busy}>{busy ? "Adding…" : "Add to bag"}</button>
              <button type="button" className="iconbtn" aria-pressed={wish} aria-label={wish ? "Remove from wishlist" : "Save to wishlist"} onClick={toggleWish} style={{ border: "1.5px solid #cdbfb8" }}>{wish ? "♥" : "♡"}</button>
            </div>
          </>
        ) : (
          <SoldOut variantId={v.id} signedIn={signedIn} wish={wish} toggleWish={toggleWish} />
        )}
        {msg && <div className={"notice " + msg.kind} role={msg.kind === "error" ? "alert" : "status"}>{msg.text} {msg.kind === "ok" && <a href="/cart" style={{ marginLeft: 8 }}>View bag</a>}</div>}
        {delivery && <p className="small muted">{delivery}</p>}
        {(v.batch_no || v.expiry_date) && <p className="small muted">{v.batch_no ? `Batch: ${v.batch_no}. ` : ""}{v.expiry_date ? `Best before: ${new Date(v.expiry_date).toLocaleDateString("en-IN", { month: "short", year: "numeric" })}.` : ""}</p>}
      </div>
    </div>
  );
}

function SoldOut({ variantId, signedIn, wish, toggleWish }: { variantId: string; signedIn: boolean; wish: boolean; toggleWish: () => void }) {
  const [email, setEmail] = useState(""); const [state, setState] = useState<"idle" | "busy" | "done" | string>("idle");
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setState("busy");
    try { await post("/back-in-stock", { variantId, email }); setState("done"); } catch (err: any) { setState(err.message); }
  }
  return (
    <div className="card" style={{ margin: "12px 0" }}>
      <strong>Sold out</strong>
      <p className="small muted">Leave your email and we’ll send one note when it’s back. We’ll use it for that only, and you can unsubscribe any time.</p>
      {state === "done" ? <div className="notice ok" role="status">Thanks — you’re on the list for this item.</div> : (
        <form onSubmit={submit} className="row wrapflex">
          <div style={{ flex: 1, minWidth: 200 }}><label htmlFor="bis" className="sr-only">Email</label><input id="bis" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></div>
          <button className="btn" disabled={state === "busy"}>Notify me</button>
          <button type="button" className="iconbtn" aria-pressed={wish} aria-label={wish ? "Remove from wishlist" : "Save to wishlist"} onClick={toggleWish} style={{ border: "1.5px solid #cdbfb8" }}>{wish ? "♥" : "♡"}</button>
        </form>)}
      {state !== "idle" && state !== "busy" && state !== "done" && <div className="err" role="alert">{state}</div>}
      <span hidden>{String(signedIn)}</span>
    </div>
  );
}

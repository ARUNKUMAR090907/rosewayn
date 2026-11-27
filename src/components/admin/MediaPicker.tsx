"use client";
import { useState } from "react";
import { del, post, put, upload } from "../api";
import { Msg, useLoad } from "./Kit";

export default function MediaPicker({ productId, media, variants, onChange }: { productId: string; media: any[]; variants: any[]; onChange: () => void }) {
  const [msg, setMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null); const [busy, setBusy] = useState(false); const [alt, setAlt] = useState(""); const [variant, setVariant] = useState("");
  const lib = useLoad<any>("/admin/media");
  const run = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); setMsg(null); try { await fn(); if (ok) setMsg({ k: "ok", t: ok }); onChange(); lib.reload(); } catch (e: any) { setMsg({ k: "error", t: e.message }); } finally { setBusy(false); } };
  const move = (i: number, dir: -1 | 1) => { const ids = media.map((m) => m.id); const j = i + dir; if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]]; return run(() => put(`/admin/products/${productId}/media/order`, { mediaIds: ids })); };
  const attachedIds = new Set(media.map((m) => m.id));
  return (
    <div>
      <Msg m={msg} />
      {media.length === 0 && <p className="muted small">No images yet. The storefront shows “Image coming soon” until you add one.</p>}
      <div className="grid g3">{media.map((m, i) => (
        <div key={m.id} className="card" style={{ padding: 12 }}>
          {m.kind === "image" ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/media/${m.id}?w=320`} alt={m.alt_text} style={{ aspectRatio: "1", objectFit: "cover", width: "100%", borderRadius: 8 }} /> : <video src={`/api/media/${m.id}`} controls preload="none" style={{ width: "100%" }} />}
          <div className="small muted" style={{ margin: "6px 0" }}>{m.kind}{m.is_placeholder ? " · placeholder" : ""}{m.variant_id ? ` · ${variants.find((v) => v.id === m.variant_id)?.name ?? "variant"}` : ""}</div>
          <div className="row wrapflex"><button className="btn ghost sm" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label="Move earlier">←</button><button className="btn ghost sm" disabled={busy || i === media.length - 1} onClick={() => move(i, 1)} aria-label="Move later">→</button>
            <button className="btn ghost sm" disabled={busy} onClick={() => run(() => del(`/admin/products/${productId}/media/${m.id}`), "Removed from this product (file kept in the library).")}>Remove</button></div></div>))}</div>

      <h3 style={{ marginTop: 20 }}>Upload new</h3>
      <form className="grid g2" onSubmit={(e) => { e.preventDefault(); const f = (e.currentTarget.elements.namedItem("file") as HTMLInputElement).files?.[0]; if (!f) return; const fd = new FormData(); fd.set("file", f); fd.set("alt", alt); run(async () => { const up = await upload("/admin/media", fd); await post(`/admin/products/${productId}/media`, { mediaId: up.id, variantId: variant || null }); setAlt(""); (e.target as HTMLFormElement).reset(); }, "Uploaded and attached."); }}>
        <div className="field"><label htmlFor="mf">Image (JPEG, PNG, WebP) or MP4/WebM video</label><input id="mf" name="file" type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" required /></div>
        <div className="field"><label htmlFor="ma">Alt text (describe the image for screen readers)</label><input id="ma" value={alt} onChange={(e) => setAlt(e.target.value)} maxLength={300} /></div>
        <div className="field"><label htmlFor="mv">Show for variant</label><select id="mv" value={variant} onChange={(e) => setVariant(e.target.value)}><option value="">All variants</option>{variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></div>
        <div><button className="btn" disabled={busy}>{busy ? "Uploading…" : "Upload & attach"}</button><p className="small muted">Uploaded images are re-encoded (metadata stripped). Confirm you own or are licensed to use what you upload.</p></div>
      </form>

      {lib.data && lib.data.media.filter((m: any) => !attachedIds.has(m.id)).length > 0 && <>
        <h3 style={{ marginTop: 20 }}>Attach from library</h3>
        <div className="row wrapflex">{lib.data.media.filter((m: any) => !attachedIds.has(m.id) && m.kind === "image").slice(0, 24).map((m: any) => <button key={m.id} type="button" className="card" style={{ padding: 4, width: 76, cursor: "pointer" }} onClick={() => run(() => post(`/admin/products/${productId}/media`, { mediaId: m.id, variantId: variant || null }))} aria-label={`Attach ${m.alt_text || m.original_name || "image"}`}>{/* eslint-disable-next-line @next/next/no-img-element */}<img src={`/api/media/${m.id}?w=320`} alt="" style={{ width: "100%", aspectRatio: "1", objectFit: "cover" }} /></button>)}</div></>}
    </div>
  );
}

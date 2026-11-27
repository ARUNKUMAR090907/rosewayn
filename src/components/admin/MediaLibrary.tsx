"use client";
import { useState } from "react";
import { del, patch, post, put, upload } from "../api";
import { Busy, Confirm, Msg, Section, useLoad, when } from "./Kit";

export default function MediaLibrary() {
  const { data, err, reload } = useLoad<any>("/admin/media"); const { data: settings, reload: reloadS } = useLoad<any>("/admin/content");
  const [msg, setMsg] = useState<{ k: "ok" | "error"; t: string } | null>(null); const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); setMsg(null); try { await fn(); setMsg({ k: "ok", t: ok }); reload(); reloadS(); } catch (e: any) { setMsg({ k: "error", t: e.message }); } finally { setBusy(false); } };
  const hero = settings?.settings?.hero;
  const setHero = (patchObj: any) => run(() => put("/admin/content/settings/hero", { ...hero, ...patchObj }), "Homepage hero updated.");
  if (!data) return <Busy err={err} />;
  const videos = data.media.filter((m: any) => m.kind === "video"), images = data.media.filter((m: any) => m.kind === "image");
  return (
    <div><h1>Media</h1><Msg m={msg} />
      <Section title="Homepage hero video & poster">
        <p className="small muted">The hero plays muted and looped on the homepage. The poster shows while loading, when autoplay is blocked, for visitors who prefer reduced motion, and in data-saver mode — so always set a poster. To replace the video, upload a new one below and select it here; the page layout never moves.</p>
        <div className="grid g2">
          <div className="field"><label htmlFor="hv">Hero video</label><select id="hv" value={hero?.video_media_id ?? ""} onChange={(e) => setHero({ video_media_id: e.target.value || null })}><option value="">None (poster only)</option>{videos.map((v: any) => <option key={v.id} value={v.id}>{v.original_name || v.id.slice(0, 8)} — {when(v.created_at)}{v.is_placeholder ? " (placeholder)" : ""}</option>)}</select></div>
          <div className="field"><label htmlFor="hp">Hero poster image</label><select id="hp" value={hero?.poster_media_id ?? ""} onChange={(e) => setHero({ poster_media_id: e.target.value || null })}><option value="">None</option>{images.map((v: any) => <option key={v.id} value={v.id}>{v.alt_text || v.original_name || v.id.slice(0, 8)}{v.is_placeholder ? " (placeholder)" : ""}</option>)}</select></div>
        </div>
        {hero && <div className="row wrapflex">{hero.poster_media_id && /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/media/${hero.poster_media_id}?w=320`} alt="Current poster" style={{ width: 160, borderRadius: 8 }} />}{hero.video_media_id && <video src={`/api/media/${hero.video_media_id}`} controls muted preload="none" style={{ width: 240 }} />}</div>}
      </Section>
      <Section title="Upload">
        <form className="grid g2" onSubmit={(e) => { e.preventDefault(); const form = e.currentTarget; const fd = new FormData(form); run(async () => { await upload("/admin/media", fd); form.reset(); }, "Uploaded."); }}>
          <div className="field"><label htmlFor="uf">File (image or MP4/WebM)</label><input id="uf" name="file" type="file" required accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" /></div>
          <div className="field"><label htmlFor="ua">Alt text</label><input id="ua" name="alt" maxLength={300} /></div>
          <div className="field"><label htmlFor="us">Source / credit</label><input id="us" name="source" placeholder="Who made it, or where it came from" /></div>
          <div className="field"><label htmlFor="ul">Licence / permission</label><input id="ul" name="license" placeholder="e.g. owned by us; licensed from…" /></div>
          <label className="check"><input type="checkbox" name="is_placeholder" value="true" /> This is a placeholder to be replaced</label><div><button className="btn" disabled={busy}>Upload</button></div></form>
      </Section>
      <Section title={`Library (${data.media.length})`}>
        <div className="grid g3">{data.media.map((m: any) => <MediaCard key={m.id} m={m} run={run} />)}</div>
      </Section>
    </div>);
}
function MediaCard({ m, run }: { m: any; run: (fn: () => Promise<unknown>, ok: string) => void }) {
  const [alt, setAlt] = useState(m.alt_text ?? ""); const [fx, setFx] = useState(m.focal_x ?? 0.5); const [fy, setFy] = useState(m.focal_y ?? 0.5);
  return (
    <div className="card" style={{ padding: 12 }}>
      {m.kind === "image" ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={`/api/media/${m.id}?w=320`} alt={m.alt_text} style={{ aspectRatio: "1", objectFit: "cover", width: "100%", borderRadius: 8, objectPosition: `${fx * 100}% ${fy * 100}%` }} /> : <video src={`/api/media/${m.id}`} controls preload="none" style={{ width: "100%" }} />}
      <div className="small muted">{m.kind} · {m.width ? `${m.width}×${m.height} · ` : ""}{Math.round((m.bytes ?? 0) / 1024)} KB{m.is_placeholder ? " · placeholder" : ""}{m.source ? ` · ${m.source}` : ""}</div>
      {m.kind === "image" && <div className="field" style={{ marginTop: 8 }}><label htmlFor={`a${m.id}`}>Alt text</label><input id={`a${m.id}`} value={alt} onChange={(e) => setAlt(e.target.value)} />
        <div className="row" style={{ marginTop: 6 }}><label className="small" htmlFor={`x${m.id}`}>Focus X</label><input id={`x${m.id}`} type="range" min={0} max={1} step={0.05} value={fx} onChange={(e) => setFx(Number(e.target.value))} /><label className="small" htmlFor={`y${m.id}`}>Y</label><input id={`y${m.id}`} type="range" min={0} max={1} step={0.05} value={fy} onChange={(e) => setFy(Number(e.target.value))} /></div>
        <button className="btn ghost sm" style={{ marginTop: 6 }} onClick={() => run(() => patch(`/admin/media/${m.id}`, { alt_text: alt, focal_x: fx, focal_y: fy }), "Saved.")}>Save</button></div>}
      <div className="row wrapflex" style={{ marginTop: 8 }}>
        <label className="btn ghost sm" style={{ cursor: "pointer", margin: 0 }}>Replace file<input type="file" hidden accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" onChange={(e) => { const f = e.target.files?.[0]; if (!f) return; const fd = new FormData(); fd.set("file", f); run(() => upload(`/admin/media/${m.id}/replace`, fd), "Replaced. Every place that uses it now shows the new file."); }} /></label>
        <Confirm label="Delete" onConfirm={() => run(() => del(`/admin/media/${m.id}`), "Deleted.")} /></div>
    </div>);
}
void post;

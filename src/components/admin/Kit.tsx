"use client";
import { useCallback, useEffect, useState } from "react";
import { ApiError, fieldErrors, get } from "../api";

export type Opt = { value: string; label: string };
export type Field = { key: string; label: string; type: "text" | "textarea" | "number" | "money" | "bool" | "select" | "list" | "datetime" | "date" | "hex" | "multiline-list"; options?: Opt[]; hint?: string; required?: boolean; nullable?: boolean; span?: 2; step?: number };

const toLocal = (iso: string | null | undefined) => { if (!iso) return ""; const d = new Date(iso); const p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

/** Generic validated-by-the-server form. Money fields show rupees and are sent as integer paise. */
export function RecordForm({ fields, value, onSave, saveLabel = "Save", onCancel, busyLabel = "Saving…", emptyStrings = false }: {emptyStrings?: boolean;  fields: Field[]; value?: Record<string, any>; onSave: (data: Record<string, any>) => Promise<unknown>; saveLabel?: string; onCancel?: () => void; busyLabel?: string }) {
  const init = useCallback(() => {
    const o: Record<string, any> = {};
    for (const f of fields) {
      const v = value?.[f.key];
      o[f.key] = f.type === "money" ? (v == null ? "" : String(v / 100)) : f.type === "list" ? (v ?? []).join(", ") : f.type === "multiline-list" ? (v ?? []).join("\n") : f.type === "datetime" ? toLocal(v) : f.type === "date" ? (v ? String(v).slice(0, 10) : "") : f.type === "bool" ? !!v : v ?? "";
    }
    return o;
  }, [fields, value]);
  const [d, setD] = useState<Record<string, any>>(init); const [errs, setErrs] = useState<Record<string, string>>({}); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false); const [ok, setOk] = useState(false);
  useEffect(() => setD(init()), [init]);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null); setErrs({}); setOk(false);
    const out: Record<string, any> = {};
    for (const f of fields) {
      const raw = d[f.key];
      if (f.type === "money") out[f.key] = raw === "" ? (f.nullable ? null : undefined) : Math.round(Number(raw) * 100);
      else if (f.type === "number") out[f.key] = raw === "" ? (f.nullable ? null : undefined) : Number(raw);
      else if (f.type === "list") out[f.key] = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
      else if (f.type === "multiline-list") out[f.key] = String(raw).split("\n").map((s) => s.trim()).filter(Boolean);
      else if (f.type === "datetime") out[f.key] = raw ? new Date(raw).toISOString() : null;
      else if (f.type === "bool") out[f.key] = !!raw;
      else out[f.key] = raw === "" ? (emptyStrings ? "" : f.nullable ? null : f.required ? "" : undefined) : raw;
    }
    try { await onSave(out); setOk(true); } catch (x) { setErrs(fieldErrors(x)); setErr(x instanceof ApiError ? x.message : "Failed"); } finally { setBusy(false); }
  }
  return (
    <form onSubmit={submit} noValidate>
      {err && <div className="notice error" role="alert">{err}</div>}{ok && !err && <div className="notice ok" role="status">Saved.</div>}
      <div className="grid g2">
        {fields.map((f) => {
          const id = "f_" + f.key; const set = (v: any) => setD({ ...d, [f.key]: v });
          return (
            <div key={f.key} className="field" style={f.span === 2 || f.type === "textarea" || f.type === "multiline-list" ? { gridColumn: "1 / -1" } : undefined}>
              {f.type === "bool" ? <label className="check"><input id={id} type="checkbox" checked={!!d[f.key]} onChange={(e) => set(e.target.checked)} /> {f.label}</label> : <label htmlFor={id}>{f.label}{f.type === "money" ? " (₹)" : ""}</label>}
              {f.type === "textarea" || f.type === "multiline-list" ? <textarea id={id} value={d[f.key]} onChange={(e) => set(e.target.value)} rows={f.type === "multiline-list" ? 4 : 5} />
                : f.type === "select" ? <select id={id} value={d[f.key]} onChange={(e) => set(e.target.value)}>{f.nullable !== false && <option value="">—</option>}{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                : f.type === "bool" ? null
                : <input id={id} type={f.type === "number" || f.type === "money" ? "number" : f.type === "datetime" ? "datetime-local" : f.type === "date" ? "date" : f.type === "hex" ? "text" : "text"} step={f.type === "money" ? "0.01" : f.step} inputMode={f.type === "number" || f.type === "money" ? "decimal" : undefined} value={d[f.key]} placeholder={f.type === "hex" ? "#c98a8a" : f.type === "list" ? "comma, separated" : undefined} onChange={(e) => set(e.target.value)} aria-invalid={!!errs[f.key]} />}
              {f.hint && <div className="hint">{f.hint}</div>}{errs[f.key] && <div className="err" role="alert">{errs[f.key]}</div>}
            </div>);
        })}
      </div>
      <div className="row"><button className="btn" disabled={busy}>{busy ? busyLabel : saveLabel}</button>{onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}</div>
    </form>
  );
}

export function useLoad<T = any>(path: string | null) {
  const [data, setData] = useState<T | null>(null); const [err, setErr] = useState<string | null>(null);
  const reload = useCallback(async () => { if (!path) return; try { setData(await get<T>(path)); setErr(null); } catch (e: any) { setErr(e.message); } }, [path]);
  useEffect(() => { reload(); }, [reload]);
  return { data, err, reload, setData };
}
export const Busy = ({ err }: { err: string | null }) => err ? <div className="notice error" role="alert">{err}</div> : <div className="spinner" role="status"><span className="sr-only">Loading</span></div>;
export const Pill = ({ s }: { s: string }) => { const good = ["paid", "confirmed", "active", "approved", "delivered", "completed", "paid_recorded", "granted", "sent"].includes(s), bad = ["failed", "expired", "cancelled", "rejected", "disputed", "refunded", "withdrawn"].includes(s), warn = ["awaiting_verification", "needs_reconciliation", "pending_payment", "pending", "unpaid", "late_pending_review", "held_no_provider", "draft", "open", "submitted"].includes(s); return <span className={"pill " + (good ? "ok" : bad ? "bad" : warn ? "warn" : "info")}>{s.replace(/_/g, " ")}</span>; };
export const Section = ({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) => <section className="card" style={{ marginBottom: 16 }}><div className="row between wrapflex"><h2 style={{ fontSize: "1.25rem" }}>{title}</h2>{right}</div>{children}</section>;
export const when = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

/** Click-twice confirmation for destructive actions (no accidental deletes). */
export function Confirm({ label, onConfirm, danger = true, small = true }: { label: string; onConfirm: () => Promise<unknown> | void; danger?: boolean; small?: boolean }) {
  const [armed, setArmed] = useState(false); const [busy, setBusy] = useState(false);
  if (!armed) return <button type="button" className={`btn ${danger ? "danger" : "ghost"} ${small ? "sm" : ""}`} onClick={() => setArmed(true)}>{label}</button>;
  return <span className="row" style={{ display: "inline-flex" }}><button type="button" className={`btn ${danger ? "danger" : ""} ${small ? "sm" : ""}`} disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); setArmed(false); } }}>Confirm: {label}</button><button type="button" className="btn ghost sm" onClick={() => setArmed(false)}>Keep</button></span>;
}
export function Msg({ m }: { m: { k: "ok" | "error"; t: string } | null }) { return m ? <div className={"notice " + m.k} role={m.k === "error" ? "alert" : "status"}>{m.t}</div> : null; }

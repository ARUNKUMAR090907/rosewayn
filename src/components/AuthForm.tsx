"use client";
import Link from "next/link";
import { useState } from "react";
import { post } from "./api";

export default function AuthForm({ mode, next }: { mode: "login" | "register"; next: string }) {
  const [f, setF] = useState({ email: "", password: "", name: "", phone: "", marketing: false });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/account";
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      if (mode === "login") await post("/auth/login", { email: f.email, password: f.password });
      else await post("/auth/register", { email: f.email, password: f.password, name: f.name || undefined, phone: f.phone || undefined, marketingConsent: f.marketing });
      window.location.href = safeNext;
    } catch (e: any) { setErr(e.message); setBusy(false); }
  }
  return (
    <div className="wrap section" style={{ maxWidth: 460 }}>
      <h1>{mode === "login" ? "Sign in" : "Create account"}</h1>
      <form onSubmit={submit} className="card" noValidate>
        {err && <div className="notice error" role="alert">{err}</div>}
        {mode === "register" && <div className="field"><label htmlFor="n">Name</label><input id="n" autoComplete="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>}
        <div className="field"><label htmlFor="e">Email</label><input id="e" type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="p">Password</label><input id="p" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />{mode === "register" && <div className="hint">At least 10 characters. A passphrase works well.</div>}</div>
        {mode === "register" && <label className="check" style={{ marginBottom: 14 }}><input type="checkbox" checked={f.marketing} onChange={(e) => setF({ ...f, marketing: e.target.checked })} /> Email me occasional offers (optional; unsubscribe any time).</label>}
        <button className="btn" style={{ width: "100%" }} disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}</button>
        <p className="small center" style={{ marginTop: 14 }}>{mode === "login" ? <>New here? <Link href={`/register?next=${encodeURIComponent(safeNext)}`}>Create an account</Link></> : <>Already registered? <Link href={`/login?next=${encodeURIComponent(safeNext)}`}>Sign in</Link></>}</p>
      </form>
      <p className="small muted center">You can also check out as a guest — no account needed.</p>
    </div>
  );
}

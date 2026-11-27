"use client";
import { useState } from "react";
import { post } from "../api";

export default function AdminLogin({ stage: initial }: { stage: "login" | "mfa" | "enroll" }) {
  const [stage, setStage] = useState(initial); const [f, setF] = useState({ email: "", password: "", code: "" });
  const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [enroll, setEnroll] = useState<{ secret: string; qrSvg: string } | null>(null); const [codes, setCodes] = useState<string[] | null>(null);
  const run = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const startEnroll = () => run(async () => { setEnroll(await post("/admin/auth/mfa/enroll")); setStage("enroll"); });
  return (
    <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 16, background: "#f6f1ee" }}>
      <div className="card" style={{ width: "100%", maxWidth: 440 }}>
        <h1 style={{ fontSize: "1.6rem" }}>Store admin</h1>
        {err && <div className="notice error" role="alert">{err}</div>}
        {stage === "login" && <form onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await post("/admin/auth/login", { email: f.email, password: f.password }); if (r.next === "done") window.location.reload(); else if (r.next === "mfa") setStage("mfa"); else await startEnroll(); }); }}>
          <div className="field"><label htmlFor="ae">Email</label><input id="ae" type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></div>
          <div className="field"><label htmlFor="ap">Password</label><input id="ap" type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></div>
          <button className="btn" style={{ width: "100%" }} disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
          <p className="small muted center" style={{ marginTop: 14 }}>Have an admin invitation code? <a href="/admin/register" style={{ color: "#7c2d12", textDecoration: "underline" }}>Register</a></p>
        </form>}
        {stage === "mfa" && <form onSubmit={(e) => { e.preventDefault(); run(async () => { await post("/admin/auth/mfa", { code: f.code }); window.location.reload(); }); }}>
          <p className="small muted">Enter the 6-digit code from your authenticator app, or one of your recovery codes.</p>
          <div className="field"><label htmlFor="ac">Code</label><input id="ac" inputMode="numeric" autoComplete="one-time-code" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required autoFocus /></div>
          <button className="btn" style={{ width: "100%" }} disabled={busy}>Verify</button></form>}
        {stage === "enroll" && !codes && <form onSubmit={(e) => { e.preventDefault(); run(async () => { const r = await post("/admin/auth/mfa/confirm", { code: f.code }); setCodes(r.recoveryCodes); }); }}>
          <p>Two-factor authentication is required. Scan this with an authenticator app (Google Authenticator, Authy, 1Password…), then enter the code.</p>
          {enroll ? <><div style={{ background: "#fff", padding: 8, maxWidth: 220, margin: "0 auto" }} dangerouslySetInnerHTML={{ __html: enroll.qrSvg }} /><p className="small muted center">Can’t scan? Enter this key: <code>{enroll.secret}</code></p></> : <button type="button" className="btn" onClick={startEnroll}>Start setup</button>}
          <div className="field"><label htmlFor="ac2">6-digit code</label><input id="ac2" inputMode="numeric" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} required /></div>
          <button className="btn" style={{ width: "100%" }} disabled={busy || !enroll}>Confirm and continue</button></form>}
        {codes && <div><div className="notice warn"><strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They are shown only this time.</div><pre style={{ background: "#fff", padding: 12, border: "1px solid var(--line)" }}>{codes.join("\n")}</pre><button className="btn" onClick={() => window.location.reload()}>I’ve saved them — continue</button></div>}
      </div>
    </div>);
}

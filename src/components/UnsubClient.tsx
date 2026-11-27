"use client";
import { useState } from "react";
import { post } from "./api";
export default function UnsubClient({ token }: { token: string }) {
  const [s, setS] = useState<"idle" | "busy" | "done" | string>("idle");
  return <div className="wrap section" style={{ maxWidth: 520 }}><h1>Unsubscribe</h1>
    {s === "done" ? <div className="notice ok" role="status">You’re unsubscribed from marketing and reminder emails. Order and payment emails will still reach you.</div> : <>
      <p className="muted">Stop all offers, reminders and back-in-stock emails to this address. Order updates are not affected.</p>
      {s !== "idle" && s !== "busy" && <div className="notice error" role="alert">{s}</div>}
      <button className="btn" disabled={s === "busy" || !token} onClick={async () => { setS("busy"); try { await post("/unsubscribe", { token }); setS("done"); } catch (e: any) { setS(e.message); } }}>Confirm unsubscribe</button></>}</div>;
}
